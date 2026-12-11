#!/usr/bin/env bash
# Backs up the Postgres database, the uploads bucket, the agents' working dirs
# (agent_workspaces) and .env, with a MANIFEST.json and SHA256SUMS. The .env copy
# matters because Plane encrypts stored instance settings with SECRET_KEY, so a
# database restored without it loses those settings.
#
# Where backups go (set at least one):
#   BACKUP_DIR             keep backups on this server's disk, as BACKUP_DIR/<stamp>/,
#                          with daily/weekly/monthly rotation
#   BACKUP_REMOTE          send each backup to this rclone crypt remote as well
#                          (or only there, when BACKUP_DIR is not set)
#
# Settings, from the environment or .env (except ENV_FILE). README.md describes them all.
#   BACKUP_KEEP_DAILY / _WEEKLY / _MONTHLY  rotation of BACKUP_DIR (default: 7 / 4 / 6)
#   BACKUP_MIN_FREE_MB     disk to leave free beyond the backup's estimated size (default: 1024)
#   BACKUP_STATUS_FILE     JSON status of the last run (default: status.json in
#                          BACKUP_DIR, or else in BACKUP_STAGING_DIR)
#   BACKUP_ALERT_WEBHOOK_URL  POST the status here when a run fails
#   BACKUP_ALERT_ON_SUCCESS   true: POST it after a good run too (default: false)
#   BACKUP_POST_HOOK       executable run after a good local backup, with its directory
#                          as the only argument, such as an off-server copy
#   BACKUP_RETENTION_DAYS  BACKUP_REMOTE: delete remote backups older than this after a
#                          good run (default: 30)
#   BACKUP_STAGING_DIR     BACKUP_REMOTE only: where the backup is put together, which
#                          needs room for a full backup: not /tmp, often a small tmpfs
#                          (default: /var/backups/nexus-ops)
#   BACKUP_EXTRA_PATHS     more host paths to include, such as deployment config
#                          (space-separated, relative to this directory; optional)
#   BACKUP_WORKSPACES_MAX_BYTES  cap on the agents' working dirs archive (default: 20 GiB).
#                          An archive over it is left out, a WORKSPACES_OMITTED file in the
#                          backup says so, and the run exits with an error, so one agent's
#                          files can neither fill the disk nor stop the database being
#                          backed up.
#   BACKUP_DB_SERVICE      Postgres service (default: plane-db)
#   BACKUP_PG_USER, BACKUP_PG_DB  role and database to dump (default: the service's
#                          POSTGRES_USER and POSTGRES_DB)
#   BACKUP_COUNT_TABLES    tables whose row counts go in the manifest (space-separated)
#   BACKUP_MINIO_SERVICE   MinIO service (default: plane-minio)
#   BACKUP_UPLOADS_METHOD  volume: archive MinIO's data dir (default); mirror: copy the
#                          bucket's objects as plain files with mc
#   BACKUP_UPLOADS_PATH    volume: MinIO's data dir in its container (default: /export)
#   BACKUP_UPLOADS_BUCKET  the bucket (default: uploads)
#   BACKUP_WORKSPACES_SERVICE  service holding the agent workspaces (default:
#                          agent-runner; none to leave them out)
#   ENV_FILE               env file to read (default: ./.env)
#   COMPOSE_FILES          compose arguments (default: -f docker-compose.yml)
#   COMPOSE_PROJECT        compose project name (default: the file's own)
#   RCLONE_CONFIG_DIR      directory holding rclone.conf (default: ./rclone)
#   RCLONE_EXTRA_MOUNT     extra docker volume for rclone, for a local test remote
#
# Exit status: 0 for a good backup, 75 when another backup, verify or restore holds the
# lock, and 1 for any failure. Every run that gets past checking its settings and taking
# the lock writes BACKUP_STATUS_FILE.
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
cd "$here"

env_file="${ENV_FILE:-$here/.env}"
set -a
# shellcheck disable=SC1090
. "$env_file"
set +a

# shellcheck source-path=SCRIPTDIR source=backup-lib.sh
. "$here/backup-lib.sh"
require_commands docker jq flock

backup_dir="${BACKUP_DIR:-}"
remote="${BACKUP_REMOTE:-}"
[ -n "$backup_dir" ] || [ -n "$remote" ] || { echo "Set BACKUP_DIR, BACKUP_REMOTE or both." >&2; exit 1; }
retention_days="${BACKUP_RETENTION_DAYS:-30}"
keep_daily="${BACKUP_KEEP_DAILY:-7}"
keep_weekly="${BACKUP_KEEP_WEEKLY:-4}"
keep_monthly="${BACKUP_KEEP_MONTHLY:-6}"
min_free_mb="${BACKUP_MIN_FREE_MB:-1024}"
workspaces_max_bytes="${BACKUP_WORKSPACES_MAX_BYTES:-$((20 * 1024 * 1024 * 1024))}"
staging_root="${BACKUP_STAGING_DIR:-/var/backups/nexus-ops}"
read -r -a extra_paths <<<"${BACKUP_EXTRA_PATHS:-}"
rclone_config_dir="${RCLONE_CONFIG_DIR:-$here/rclone}"
read -r -a compose_files <<<"${COMPOSE_FILES:--f docker-compose.yml}"
db_service="${BACKUP_DB_SERVICE:-plane-db}"
minio_service="${BACKUP_MINIO_SERVICE:-plane-minio}"
uploads_method="${BACKUP_UPLOADS_METHOD:-volume}"
uploads_path="${BACKUP_UPLOADS_PATH:-/export}"
uploads_bucket="${BACKUP_UPLOADS_BUCKET:-uploads}"
workspaces_service="${BACKUP_WORKSPACES_SERVICE:-agent-runner}"
count_tables="${BACKUP_COUNT_TABLES:-users workspaces workspace_members projects project_members states labels issues issue_comments issue_activities cycles modules pages file_assets api_tokens django_migrations}"
post_hook="${BACKUP_POST_HOOK:-}"

for n in "$keep_daily" "$keep_weekly" "$keep_monthly" "$min_free_mb" "$retention_days"; do
  [[ "$n" =~ ^[0-9]+$ ]] || { echo "Rotation, retention and BACKUP_MIN_FREE_MB settings must be whole numbers; got '$n'." >&2; exit 1; }
done
# The newest backup must survive its own rotation.
[ "$keep_daily" -ge 1 ] || { echo "BACKUP_KEEP_DAILY must be at least 1." >&2; exit 1; }
case "$uploads_method" in volume | mirror) ;; *) echo "BACKUP_UPLOADS_METHOD must be volume or mirror." >&2; exit 1 ;; esac
[[ "$count_tables" =~ ^[a-z0-9_\ ]*$ ]] || { echo "BACKUP_COUNT_TABLES may hold only lowercase table names." >&2; exit 1; }
[ -z "$post_hook" ] || [ -x "$post_hook" ] || { echo "BACKUP_POST_HOOK $post_hook is not an executable file." >&2; exit 1; }
[ -z "$post_hook" ] || [ -n "$backup_dir" ] || { echo "BACKUP_POST_HOOK needs BACKUP_DIR." >&2; exit 1; }
for path in "${extra_paths[@]}"; do
  [ -e "$path" ] || { echo "BACKUP_EXTRA_PATHS: $path does not exist." >&2; exit 1; }
done

# BACKUP_STAMP is for tests, which fake the date of each backup to exercise rotation.
stamp="${BACKUP_STAMP:-$(date -u +%Y%m%dT%H%M%SZ)}"
[[ "$stamp" =~ $stamp_pattern ]] || { echo "BACKUP_STAMP must look like 20260131T033000Z." >&2; exit 1; }

# Everything a run writes goes under work_root: BACKUP_DIR, or the staging dir.
work_root="${backup_dir:-$staging_root}"
install -d -m 700 "$work_root"
status_file="${BACKUP_STATUS_FILE:-$work_root/status.json}"

# One backup, verify or restore at a time. A second run exits at once without
# touching the status file, which belongs to the run that holds the lock.
exec 9>"$work_root/.lock"
if ! flock -n 9; then
  echo "Another backup, verify or restore is running (lock $work_root/.lock); not starting." >&2
  exit 75
fi

started_at="$(now_iso)"
started_epoch="$(date +%s)"
step="starting"
error=""
stage=""
final=""
uploaded=""
psql_pid=""

# Also called in command substitutions, whose variables do not reach the EXIT trap,
# so the message goes through a file as well.
die() {
  error="$*"
  [ -z "$stage" ] || printf '%s' "$*" >"$stage/.error" 2>/dev/null || true
  echo "$*" >&2
  exit 1
}

# The time of the last good run is carried over, so a monitor can alert on its age.
previous_success() {
  [ -s "$status_file" ] || { echo '{}'; return; }
  jq -c '{last_success_stamp, last_success_at}' "$status_file" 2>/dev/null || echo '{}'
}

write_status() {
  local result="$1" exit_code="$2" message="$3" carried size=0 json
  carried="$(previous_success)"
  [ -z "$final" ] || [ ! -d "$final" ] || size="$(du -sb "$final" | cut -f1)"
  json="$(jq -n \
    --arg status "$result" --argjson exit_code "$exit_code" --arg message "$message" \
    --arg stamp "$stamp" --arg step "$step" --arg host "$(hostname)" \
    --arg started_at "$started_at" --arg finished_at "$(now_iso)" \
    --argjson duration "$(($(date +%s) - started_epoch))" \
    --arg backup "$final" --arg uploaded "$uploaded" --argjson size "$size" --argjson carried "$carried" \
    '{status: $status, exit_code: $exit_code, message: $message, stamp: $stamp,
      host: $host, started_at: $started_at, finished_at: $finished_at,
      duration_seconds: $duration,
      backup: (if $backup == "" then null else $backup end),
      uploaded_to: (if $uploaded == "" then null else $uploaded end), size_bytes: $size}
     + (if $status == "ok"
        then {last_success_stamp: $stamp, last_success_at: $finished_at}
        else {failed_step: $step} + $carried end)')"
  write_atomic "$status_file" "$json"
  if [ "$result" != "ok" ] || [ "${BACKUP_ALERT_ON_SUCCESS:-false}" = "true" ]; then
    send_alert "$(jq -c --arg text "Nexus Operations backup $stamp on $(hostname): $result. $message" \
      '. + {text: $text, content: $text}' <<<"$json")"
  fi
}

finish() {
  local status=$?
  if [ -n "$psql_pid" ]; then
    kill "$psql_pid" 2>/dev/null || true
    wait "$psql_pid" 2>/dev/null || true
  fi
  if [ -n "$stage" ]; then
    [ -n "$error" ] || [ ! -s "$stage/.error" ] || error="$(cat "$stage/.error")"
    rm -rf "$stage"
  fi
  if [ "$status" -ne 0 ]; then
    local message="${error:-Failed while $step (exit $status).}"
    message="${message%.}."
    if [ -n "$final" ] || [ -n "$uploaded" ]; then
      message="$message The backup was stored (${final:-}${final:+ }${uploaded:+uploaded to $uploaded}), but the run is not counted as good."
    else
      message="$message No backup was kept, and rotation and retention did not run."
    fi
    echo "Backup $stamp FAILED (exit $status) while $step. $message" >&2
    write_status failed "$status" "$message" || echo "Could not write $status_file." >&2
  fi
}
trap finish EXIT
# bash runs the EXIT trap on a fatal signal too, but with $? still 0, so a run that
# systemd stops (TimeoutStartSec, shutdown) would not be reported as failed.
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

if [ -n "$remote" ]; then
  # These backups include every secret in .env, so plain storage is not acceptable.
  step="checking BACKUP_REMOTE"
  remote_name="${remote%%:*}"
  remote_type="$(rclone config show "$remote_name" | awk -F' *= *' '$1 == "type" { print $2 }')"
  [ "$remote_type" = "crypt" ] || die "BACKUP_REMOTE must be an rclone crypt remote; '$remote_name' has type '${remote_type:-unknown}'."
fi

if [ -n "$backup_dir" ]; then
  [ ! -e "$backup_dir/$stamp" ] || die "A backup named $stamp already exists."
  # The lock is held, so anything half-built here was left by a run that was killed.
  find "$backup_dir" -mindepth 1 -maxdepth 1 -name '.incomplete-*' -exec rm -rf {} +
  stage="$(mktemp -d "$backup_dir/.incomplete-$stamp.XXXXXX")"
else
  # A run that was killed leaves its directory behind, and this disk is not cleared at reboot.
  find "$staging_root" -mindepth 1 -maxdepth 1 -name 'backup.*' -mtime +0 -exec rm -rf {} +
  stage="$(mktemp -d "$staging_root/backup.XXXXXX")"
fi
chmod 700 "$stage"

# --- Postgres -------------------------------------------------------------------
# One psql session holds a repeatable-read transaction open while pg_dump runs with
# its exported snapshot, so the row counts in the manifest describe exactly the data
# in the dump, even while the application keeps writing.
step="connecting to Postgres"
pg_env=()
[ -z "${BACKUP_PG_USER:-}" ] || pg_env+=(-e "BACKUP_PG_USER=$BACKUP_PG_USER")
[ -z "${BACKUP_PG_DB:-}" ] || pg_env+=(-e "BACKUP_PG_DB=$BACKUP_PG_DB")
coproc PSQL {
  compose exec -T "${pg_env[@]}" "$db_service" sh -c \
    'exec psql -X -A -t -q -v ON_ERROR_STOP=1 -U "${BACKUP_PG_USER:-$POSTGRES_USER}" -d "${BACKUP_PG_DB:-$POSTGRES_DB}"' 2>&1
}
psql_pid="$PSQL_PID"
exec {psql_in}>&"${PSQL[1]}" {psql_out}<&"${PSQL[0]}"

# Sends one line of SQL and prints the rows it returns. psql's errors arrive on the
# same stream, and ON_ERROR_STOP ends the session, so a missing end marker means the
# query failed. The write is in a subshell that ignores SIGPIPE, so a session that
# has already ended is reported here instead of killing the script.
psql_query() {
  local line out=()
  if ! (trap '' PIPE; printf '%s\n' "$1" "select '__END__';" >&"$psql_in") 2>/dev/null; then
    out+=("the session has ended")
  fi
  while IFS= read -r -t 600 line <&"$psql_out"; do
    if [ "$line" = "__END__" ]; then
      [ "${#out[@]}" -eq 0 ] || printf '%s\n' "${out[@]}"
      return 0
    fi
    out+=("$line")
  done
  die "Postgres query failed: ${out[*]:-no output}"
}

psql_query "begin transaction isolation level repeatable read read only;" >/dev/null
info="$(psql_query "select current_setting('server_version_num'), current_database(), current_user, pg_database_size(current_database()), pg_export_snapshot();")"
IFS='|' read -r pg_version_num pg_database pg_user db_bytes snapshot <<<"$info"
[[ "${snapshot:-}" =~ ^[0-9A-F-]+$ ]] || die "Could not export a Postgres snapshot."

step="counting rows"
tables_sql="'{$(tr -s ' ' ',' <<<"$count_tables" | sed 's/^,//; s/,$//')}'::text[]"
row_counts="$(psql_query "select t, (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from public.%I', t), false, true, '')))[1]::text from unnest($tables_sql) t where to_regclass(format('public.%I', t)) is not null order by t;" \
  | jq -R -s -c 'split("\n") | map(select(length > 0) | split("|") | {(.[0]): (.[1] | tonumber)}) | add // {}')"
public_tables="$(psql_query "select count(*) from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE';")"

# --- Disk space -----------------------------------------------------------------
# The last backup's size is the best guess at this one's. Before there is one, the
# database's size on disk stands in: the compressed dump is smaller than that.
step="checking free disk space"
previous_bytes=0
if [ -n "$backup_dir" ]; then
  previous="$(complete_backups "$backup_dir" | tail -n 1)"
  [ -z "$previous" ] || previous_bytes="$(du -sb "$backup_dir/$previous" | cut -f1)"
fi
needed=$(((previous_bytes > db_bytes ? previous_bytes + previous_bytes / 5 : db_bytes) + min_free_mb * 1024 * 1024))
available="$(df -B1 --output=avail "$work_root" | tail -n 1 | tr -d ' ')"
if [ "$available" -lt "$needed" ]; then
  die "Not enough free space in $work_root: $((available / 1048576)) MiB free, about $((needed / 1048576)) MiB needed (the estimated backup plus BACKUP_MIN_FREE_MB=$min_free_mb)."
fi

step="dumping Postgres"
compose exec -T "${pg_env[@]}" "$db_service" sh -c \
  'exec pg_dump -U "${BACKUP_PG_USER:-$POSTGRES_USER}" -d "${BACKUP_PG_DB:-$POSTGRES_DB}" -Fc --snapshot="$1"' sh "$snapshot" \
  >"$stage/postgres.dump"
psql_query "commit;" >/dev/null
(trap '' PIPE; printf '\\q\n' >&"$psql_in") 2>/dev/null || true
exec {psql_in}>&- {psql_out}<&-
wait "$psql_pid" 2>/dev/null || true
psql_pid=""
db_image="$(docker inspect -f '{{.Config.Image}}' "$(compose ps -q "$db_service")" 2>/dev/null || true)"

# --- Uploads --------------------------------------------------------------------
step="copying the uploads bucket"
minio_container="$(compose ps -q "$minio_service")"
[ -n "$minio_container" ] || die "$minio_service is not running."
if [ "$uploads_method" = "volume" ]; then
  # MinIO's whole data dir, which restore.sh puts back as it was, bucket settings included.
  uploads_file="uploads.tar.gz"
  docker run --rm --volumes-from "$minio_container:ro" alpine:3.22 tar czf - -C "$uploads_path" . >"$stage/$uploads_file"
else
  # The bucket's objects as plain files, readable without MinIO. This also works when
  # MinIO's data dir is not a volume.
  uploads_file="uploads-mirror.tar.gz"
  mkdir -m 700 "$stage/mirror"
  minio_mc "$minio_container" -v "$stage/mirror:/out" -- \
    'mc mirror --quiet --preserve "minio/$1" "/out/$1" >/dev/null' "$uploads_bucket"
  tar czf "$stage/$uploads_file" -C "$stage/mirror" .
  rm -rf "$stage/mirror"
fi
uploads_objects="$(count_upload_objects "$stage/$uploads_file" "$uploads_method" "$uploads_bucket")"

# --- Agent workspaces -----------------------------------------------------------
# Every working dir belongs to its own uid, so the archive keeps numeric owners and
# modes (GNU tar from the runner image). Agents may be writing meanwhile: a file that
# changes while it is read is not an error (tar exit status 1). .tmp is scratch space.
# --sparse stores a sparse file's holes as holes, so its apparent size costs nothing.
# head reads one byte past the cap, so an archive that big is told apart from one that fits.
workspaces_oversized=0
workspaces_state="included"
if [ "$workspaces_service" = "none" ]; then
  workspaces_state="disabled"
else
  step="archiving the agent workspaces"
  [ -n "$(compose ps -q "$workspaces_service")" ] || die "$workspaces_service is not running."
  workspaces_status=0
  compose exec -T "$workspaces_service" sh -c \
    'tar --sparse --numeric-owner --warning=no-file-changed --exclude=./.tmp -czf - -C "$AGENT_WORKSPACES_ROOT" . || [ $? -eq 1 ]' \
    | head -c "$((workspaces_max_bytes + 1))" >"$stage/agent_workspaces.tar.gz" || workspaces_status=$?
  if [ "$(stat -c %s "$stage/agent_workspaces.tar.gz")" -gt "$workspaces_max_bytes" ]; then
    rm "$stage/agent_workspaces.tar.gz"
    workspaces_oversized=1
    workspaces_state="omitted"
  elif [ "$workspaces_status" -ne 0 ]; then
    die "The agent workspaces archive failed."
  fi
fi

step="copying .env and the extra paths"
cp "$env_file" "$stage/env"
if [ "${#extra_paths[@]}" -gt 0 ]; then
  tar czPf "$stage/extra.tar.gz" "${extra_paths[@]}"
fi

# --- Checks, manifest, checksums ------------------------------------------------
# A failed or empty dump must not replace good history through rotation or retention.
step="checking the archives"
[ -s "$stage/postgres.dump" ] || die "Postgres dump is empty."
[ "$(head -c 5 "$stage/postgres.dump")" = "PGDMP" ] || die "The Postgres dump is not in pg_dump's custom format."
tar tzf "$stage/$uploads_file" >/dev/null
checksummed=(postgres.dump "$uploads_file" env)
if [ "$workspaces_oversized" -eq 1 ]; then
  # So that a restore can tell this from a backup made before the agent chat.
  echo "The agent workspaces archive passed BACKUP_WORKSPACES_MAX_BYTES ($workspaces_max_bytes bytes) and was left out of this backup." >"$stage/WORKSPACES_OMITTED"
  checksummed+=(WORKSPACES_OMITTED)
elif [ "$workspaces_state" = "included" ]; then
  tar tzf "$stage/agent_workspaces.tar.gz" >/dev/null
  checksummed+=(agent_workspaces.tar.gz)
fi
[ "${#extra_paths[@]}" -eq 0 ] || checksummed+=(extra.tar.gz)

step="writing the manifest"
files_json="$(cd "$stage" && for f in "${checksummed[@]}"; do
  printf '%s %s %s\n' "$f" "$(stat -c %s "$f")" "$(sha256sum "$f" | cut -d' ' -f1)"
done | jq -R -s -c 'split("\n") | map(select(length > 0) | split(" ") | {name: .[0], bytes: (.[1] | tonumber), sha256: .[2]})')"
jq -n \
  --arg stamp "$stamp" --arg created_at "$started_at" --arg finished_at "$(now_iso)" --arg host "$(hostname)" \
  --arg database "$pg_database" --arg role "$pg_user" --arg version "$pg_version_num" --arg image "$db_image" \
  --argjson tables "${public_tables:-0}" --argjson counts "$row_counts" \
  --arg method "$uploads_method" --arg uploads_file "$uploads_file" --arg bucket "$uploads_bucket" \
  --argjson objects "${uploads_objects:-0}" --arg workspaces "$workspaces_state" --argjson files "$files_json" \
  '{format: 1, stamp: $stamp, created_at: $created_at, finished_at: $finished_at, host: $host,
    postgres: {file: "postgres.dump", database: $database, role: $role, server_version_num: $version,
               image: (if $image == "" then null else $image end), public_tables: $tables, row_counts: $counts},
    uploads: {file: $uploads_file, method: $method, bucket: $bucket, objects: $objects},
    agent_workspaces: $workspaces, files: $files}' >"$stage/MANIFEST.json"
checksummed+=(MANIFEST.json)
chmod 600 "$stage"/*
# The checksums go last: their presence marks a backup as complete.
(cd "$stage" && sha256sum "${checksummed[@]}") >"$stage/SHA256SUMS"
chmod 600 "$stage/SHA256SUMS"

# --- Keep it ----------------------------------------------------------------------
if [ -n "$backup_dir" ]; then
  # A rename within one filesystem: the backup appears complete or not at all. The
  # files reach the disk first, so a crash cannot leave a "complete" backup of empty files.
  step="storing the backup"
  sync "$stage" "$stage"/*
  mv -T "$stage" "$backup_dir/$stamp"
  stage=""
  final="$backup_dir/$stamp"
  ln -sfn "$stamp" "$backup_dir/.latest.tmp"
  mv -T "$backup_dir/.latest.tmp" "$backup_dir/latest"
  sync "$backup_dir"
  echo "Backup $stamp written to $final"
fi
source_dir="${final:-$stage}"

# Keeps the newest backup of each of the last BACKUP_KEEP_DAILY days that have one,
# of each of the last BACKUP_KEEP_WEEKLY ISO weeks and of each of the last
# BACKUP_KEEP_MONTHLY months, and deletes the rest. Dates come from the names.
rotate_local() {
  local -a names
  local -A keep=()
  local name
  mapfile -t names < <(complete_backups "$backup_dir" | sort -r)
  pick() {
    local limit="$1" period="$2" last="" count=0 key
    for name in "${names[@]}"; do
      [ "$count" -lt "$limit" ] || break
      case "$period" in
        day) key="${name:0:8}" ;;
        week) key="$(date -u -d "${name:0:4}-${name:4:2}-${name:6:2}" +%G%V)" ;;
        month) key="${name:0:6}" ;;
      esac
      if [ "$key" != "$last" ]; then
        keep[$name]=1
        last="$key"
        count=$((count + 1))
      fi
    done
  }
  pick "$keep_daily" day
  pick "$keep_weekly" week
  pick "$keep_monthly" month
  # The backup this run wrote is never removed, even when the clock was behind the
  # names of older backups.
  keep[$stamp]=1
  for name in "${names[@]}"; do
    if [ -z "${keep[$name]:-}" ]; then
      rm -rf "${backup_dir:?}/$name"
      echo "Rotation removed backup $name"
    fi
  done
}

if [ -n "$backup_dir" ] && [ "$workspaces_oversized" -eq 0 ]; then
  step="rotating local backups"
  rotate_local
fi

if [ -n "$remote" ]; then
  # SHA256SUMS goes last, so an upload that dies partway leaves a directory that
  # restore.sh does not offer.
  step="uploading to $remote"
  RCLONE_DATA_MOUNT="$source_dir:/stage:ro,z" rclone copy /stage "${remote}${stamp}" --exclude SHA256SUMS
  RCLONE_DATA_MOUNT="$source_dir:/stage:ro,z" rclone copy /stage "${remote}${stamp}" --include SHA256SUMS
  uploaded="${remote}${stamp}"
  if [ "$workspaces_oversized" -eq 0 ]; then
    step="applying remote retention"
    rclone delete "${remote}" --min-age "${retention_days}d"
    rclone rmdirs "${remote}" --leave-root
  fi
  echo "Backup $stamp uploaded to $remote"
fi

if [ -n "$post_hook" ]; then
  step="running BACKUP_POST_HOOK"
  # Without the lock's descriptor: a hook that leaves a process running in the
  # background must not keep every later backup from starting.
  "$post_hook" "$final" 9>&-
fi

if [ "$workspaces_oversized" -eq 1 ]; then
  step="archiving the agent workspaces"
  # Rotation and retention are skipped: this backup is missing the workspaces older ones have.
  die "Backup $stamp has no agent workspaces: the archive passed BACKUP_WORKSPACES_MAX_BYTES ($workspaces_max_bytes bytes)."
fi

step="done"
write_status ok 0 "Backup $stamp is complete."
