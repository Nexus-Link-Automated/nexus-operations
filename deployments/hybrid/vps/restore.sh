#!/usr/bin/env bash
# Restores or verifies a backup made by backup.sh.
#
#   restore.sh list                 show available backups, oldest first
#   restore.sh verify [<backup>]    restore into a throwaway database; touches nothing live
#                                   (default: latest)
#   restore.sh restore <backup>     REPLACE live data; asks for confirmation
#
# <backup> is a backup's name, or latest for the newest. Backups are read from
# BACKUP_DIR when it is set, and otherwise from BACKUP_REMOTE; BACKUP_SOURCE=remote
# reads the remote copies when both are set. Reads the same settings as backup.sh, and:
#   BACKUP_VERIFY_STATUS_FILE  JSON status of the last verify (default: verify-status.json
#                              next to backup.sh's status file)
#   BACKUP_VERIFY_IMAGE        Postgres image for the throwaway database (default: the
#                              image the backup was made with, from its manifest)
#   BACKUP_VERIFY_MEMORY       memory limit of the throwaway database (default: 1g)
#   BACKUP_LOCK_WAIT_SECONDS   how long to wait for a running backup (default: 1800)
# A failed verify exits non-zero, writes its status file and calls BACKUP_ALERT_WEBHOOK_URL.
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
source_kind="${BACKUP_SOURCE:-}"
if [ -z "$source_kind" ]; then
  if [ -n "$backup_dir" ]; then source_kind=local; else source_kind=remote; fi
fi
case "$source_kind" in
  local) [ -n "$backup_dir" ] || { echo "BACKUP_DIR is not set." >&2; exit 1; } ;;
  remote) [ -n "$remote" ] || { echo "BACKUP_REMOTE is not set." >&2; exit 1; } ;;
  *) echo "BACKUP_SOURCE must be local or remote." >&2; exit 1 ;;
esac
staging_root="${BACKUP_STAGING_DIR:-/var/backups/nexus-ops}"
rclone_config_dir="${RCLONE_CONFIG_DIR:-$here/rclone}"
read -r -a compose_files <<<"${COMPOSE_FILES:--f docker-compose.yml}"
db_service="${BACKUP_DB_SERVICE:-plane-db}"
minio_service="${BACKUP_MINIO_SERVICE:-plane-minio}"
uploads_path="${BACKUP_UPLOADS_PATH:-/export}"
work_root="${backup_dir:-$staging_root}"
verify_status_file="${BACKUP_VERIFY_STATUS_FILE:-$(dirname "${BACKUP_STATUS_FILE:-$work_root/status.json}")/verify-status.json}"
app_services=(gateway agent-bridge agent-runner chat-gateway mcp api worker beat-worker live space admin)

usage() {
  sed -n '2,7p' "$0" | sed 's/^# \{0,1\}//' >&2
  exit 2
}

list_backups() {
  if [ "$source_kind" = "local" ]; then
    complete_backups "$backup_dir" | sed 's#$#/#'
  else
    # Only finished backups: backup.sh uploads SHA256SUMS last.
    rclone lsf -R --files-only --include SHA256SUMS "$remote" | sed 's#/SHA256SUMS$#/#' | sort
  fi
}

action="${1:-}"
backup="${2:-}"

if [ "$action" = "list" ]; then
  list_backups
  exit 0
fi
case "$action" in
  verify) backup="${backup:-latest}" ;;
  restore) [ -n "$backup" ] || usage ;;
  *) usage ;;
esac
backup="${backup%/}"

# Waits for a backup that is running, then keeps backup.sh from starting (and rotating
# this backup away) until this is done. Taken before latest is looked up, so a backup
# that finishes meanwhile is the one verified, and its rotation cannot remove the
# backup chosen here.
install -d -m 700 "$work_root"
exec 9>"$work_root/.lock"
if ! flock -w "${BACKUP_LOCK_WAIT_SECONDS:-1800}" 9; then
  echo "Another backup, verify or restore still holds $work_root/.lock." >&2
  exit 75
fi

if [ "$backup" = "latest" ]; then
  backup="$(list_backups | tail -n 1)"
  backup="${backup%/}"
  [ -n "$backup" ] || { echo "There are no finished backups." >&2; exit 1; }
fi
case "$backup" in */* | .*) echo "Not a backup name: $backup" >&2; exit 1 ;; esac

started_at="$(now_iso)"
step="starting"
error=""
stage=""
scratch_container=""
cleanup() {
  local status=$?
  [ -z "$scratch_container" ] || docker rm -f -v "$scratch_container" >/dev/null 2>&1 || true
  [ -z "$stage" ] || rm -rf "$stage"
  if [ "$action" = "verify" ] && [ "$status" -ne 0 ]; then
    local message="${error:-Failed while $step (exit $status).}" json
    echo "Verify of $backup FAILED while $step." >&2
    json="$(jq -n --arg backup "$backup" --arg message "$message" --arg step "$step" --argjson exit_code "$status" \
      --arg started_at "$started_at" --arg finished_at "$(now_iso)" --arg host "$(hostname)" \
      '{status: "failed", backup: $backup, exit_code: $exit_code, message: $message, failed_step: $step,
        host: $host, started_at: $started_at, finished_at: $finished_at}')"
    write_atomic "$verify_status_file" "$json" || echo "Could not write $verify_status_file." >&2
    send_alert "$(jq -c --arg text "Nexus Operations backup verify on $(hostname): failed. $message" \
      '. + {text: $text, content: $text}' <<<"$json")"
  fi
}
trap cleanup EXIT
# bash runs the EXIT trap on a fatal signal too, but with $? still 0, so a verify that
# systemd stops would not be reported as failed.
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

die() {
  error="$*"
  echo "$*" >&2
  exit 1
}

# The files of the backup: in place for a local one, downloaded for a remote one.
step="reading the backup"
if [ "$source_kind" = "local" ]; then
  src="$backup_dir/$backup"
  [ -d "$src" ] || die "There is no backup $backup in $backup_dir."
  [ -e "$src/SHA256SUMS" ] || die "Backup $backup is incomplete: it has no SHA256SUMS."
else
  install -d -m 700 "$staging_root"
  stage="$(mktemp -d "$staging_root/restore.XXXXXX")"
  chmod 700 "$stage"
  src="$stage"
  RCLONE_DATA_MOUNT="$stage:/stage:z" rclone copy "${remote}${backup}" /stage
  [ -e "$stage/SHA256SUMS" ] || die "Backup $backup is incomplete: its upload did not finish."
fi

step="checking the checksums"
(cd "$src" && sha256sum --quiet -c SHA256SUMS) || die "Backup $backup does not match its SHA256SUMS."
# Backups made before MANIFEST.json have uploads.tar.gz, and no manifest.
manifest="$src/MANIFEST.json"
has_manifest=0
[ -e "$manifest" ] && has_manifest=1
uploads_file="uploads.tar.gz"
[ "$has_manifest" -eq 0 ] || uploads_file="$(jq -r '.uploads.file' "$manifest")"
case "$uploads_file" in uploads.tar.gz | uploads-mirror.tar.gz) ;; *) die "Unknown uploads archive $uploads_file in the manifest." ;; esac
tar tzf "$src/$uploads_file" >/dev/null || die "The uploads archive is damaged."
# Backups made before the agent chat have no agent_workspaces archive, backup.sh
# leaves out one that is too large, recording that in WORKSPACES_OMITTED, and
# BACKUP_WORKSPACES_SERVICE=none leaves it out on purpose.
has_agent_workspaces=0
no_workspaces_reason="made before the agent chat"
if [ -e "$src/agent_workspaces.tar.gz" ]; then
  tar tzf "$src/agent_workspaces.tar.gz" >/dev/null || die "The agent workspaces archive is damaged."
  has_agent_workspaces=1
elif [ -e "$src/WORKSPACES_OMITTED" ]; then
  no_workspaces_reason="left out because the archive was too large"
elif [ "$has_manifest" -eq 1 ] && [ "$(jq -r '.agent_workspaces' "$manifest")" = "disabled" ]; then
  no_workspaces_reason="left out by BACKUP_WORKSPACES_SERVICE=none"
fi
echo "Checksums and the archives are good."

if [ "$action" = "verify" ]; then
  # The image the backup was made with, because pg_restore cannot read a dump made by
  # a newer major version. Older backups do not record it, so the compose file's is used.
  step="starting a throwaway database"
  postgres_image="${BACKUP_VERIFY_IMAGE:-}"
  [ -n "$postgres_image" ] || [ "$has_manifest" -eq 0 ] || postgres_image="$(jq -r '.postgres.image // empty' "$manifest")"
  [ -n "$postgres_image" ] || postgres_image="$(compose config --images "$db_service")"
  [ -n "$postgres_image" ] || die "Could not tell which Postgres image to verify with; set BACKUP_VERIFY_IMAGE."
  # The lock is held, so a throwaway database of this lock's still here was left by a
  # run that was killed. Another backup setup on this host (its own BACKUP_DIR, so its
  # own lock) may be verifying right now: its containers carry another lock label.
  lock_label="nexus-ops.restore-verify.lock=$work_root/.lock"
  docker ps -aq --filter label=nexus-ops.restore-verify=1 --filter "label=$lock_label" \
    | while read -r id; do docker rm -f -v "$id" >/dev/null; done
  # No network: nothing can reach it, and it reaches nothing. One CPU, so index builds
  # in parallel workers cannot crowd out the live stack.
  scratch_container="nexus-ops-restore-verify-$$"
  docker run -d --name "$scratch_container" --network none --memory "${BACKUP_VERIFY_MEMORY:-1g}" --cpus 1 \
    --label nexus-ops.restore-verify=1 --label "$lock_label" \
    -e POSTGRES_USER=plane -e POSTGRES_PASSWORD=verify -e POSTGRES_DB=plane \
    "$postgres_image" >/dev/null
  wait_for_postgres docker exec "$scratch_container"

  step="listing the dump"
  toc="$(docker exec -i "$scratch_container" pg_restore --list <"$src/postgres.dump")" \
    || die "pg_restore --list cannot read the dump."
  toc_tables="$(grep -c ' TABLE DATA ' <<<"$toc" || true)"
  [ "$toc_tables" -gt 0 ] || die "The dump's table of contents has no table data."

  step="restoring the dump"
  docker exec -i "$scratch_container" pg_restore -U plane -d plane --no-owner --no-acl --exit-on-error <"$src/postgres.dump" \
    || die "pg_restore failed."

  step="counting rows"
  psql_scratch() { docker exec "$scratch_container" psql -X -A -t -q -v ON_ERROR_STOP=1 -U plane -d plane -c "$1"; }
  tables="$(psql_scratch "select count(*) from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'")"
  [ "$tables" -gt 0 ] || die "The restored database has no tables."
  mismatches=()
  compared=0
  if [ "$has_manifest" -eq 1 ]; then
    expected_tables="$(jq -r '.postgres.public_tables' "$manifest")"
    [ "$tables" = "$expected_tables" ] || mismatches+=("tables: $tables restored, $expected_tables in the manifest")
    while read -r table expected; do
      [[ "$table" =~ ^[a-z0-9_]+$ ]] || die "Bad table name in the manifest: $table"
      actual="$(psql_scratch "select count(*) from public.\"$table\"" 2>/dev/null || echo missing)"
      compared=$((compared + 1))
      [ "$actual" = "$expected" ] || mismatches+=("$table: $actual restored, $expected in the manifest")
    done < <(jq -r '.postgres.row_counts | to_entries[] | "\(.key) \(.value)"' "$manifest")
    objects="$(count_upload_objects "$src/$uploads_file" "$(jq -r '.uploads.method' "$manifest")" "$(jq -r '.uploads.bucket' "$manifest")")"
    expected_objects="$(jq -r '.uploads.objects' "$manifest")"
    [ "$objects" = "$expected_objects" ] || mismatches+=("uploads: $objects objects in the archive, $expected_objects in the manifest")
  else
    objects="$(count_upload_objects "$src/$uploads_file" volume "${BACKUP_UPLOADS_BUCKET:-uploads}")"
    migrations="$(psql_scratch 'select count(*) from django_migrations')"
    [ "$migrations" -gt 0 ] || die "The restored database has no migrations."
  fi
  if [ "${#mismatches[@]}" -gt 0 ]; then
    die "The restored database does not match the manifest: $(IFS=';'; echo "${mismatches[*]}")."
  fi

  step="reporting"
  summary="Restored $backup into a throwaway database: $tables tables, $toc_tables with data in the dump; the row counts of $compared tables match the manifest. The uploads archive ($uploads_file) holds $objects objects."
  if [ "$has_agent_workspaces" -eq 1 ]; then
    summary="$summary The agent workspaces archive has $(tar tzf "$src/agent_workspaces.tar.gz" | grep -c . || true) entries."
  else
    summary="$summary This backup has no agent workspaces archive ($no_workspaces_reason)."
  fi
  [ "$has_manifest" -eq 1 ] || summary="$summary It has no manifest (made by an older backup.sh), so row counts were not compared."
  echo "$summary"
  json="$(jq -n --arg backup "$backup" --arg message "$summary" \
    --arg started_at "$started_at" --arg finished_at "$(now_iso)" --arg host "$(hostname)" \
    --argjson tables "$tables" --argjson compared "$compared" \
    '{status: "ok", exit_code: 0, backup: $backup, message: $message, tables: $tables,
      row_counts_compared: $compared, host: $host, started_at: $started_at, finished_at: $finished_at}')"
  write_atomic "$verify_status_file" "$json"
  if [ "${BACKUP_ALERT_ON_SUCCESS:-false}" = "true" ]; then
    send_alert "$(jq -c --arg text "Nexus Operations backup verify on $(hostname): ok. $summary" \
      '. + {text: $text, content: $text}' <<<"$json")"
  fi
  echo "Verified: $backup"
  exit 0
fi

echo "This REPLACES the live database and uploads with backup $backup, and empties Valkey and the task queues."
[ "$has_agent_workspaces" -eq 1 ] || echo "This backup has no agent workspaces archive ($no_workspaces_reason); agent_workspaces will be left as it is."
read -r -p "Type the backup name to continue: " confirmation
[ "$confirmation" = "$backup" ] || { echo "Cancelled; nothing changed." >&2; exit 1; }

# The API, workers and live server must not write while data is being replaced. Valkey
# and RabbitMQ go down with them, and stay down until they are emptied below.
compose stop "${app_services[@]}" plane-redis plane-mq
compose up -d --wait "$db_service" "$minio_service"
wait_for_postgres compose exec -T "$db_service"

compose exec -T "$db_service" sh -c 'psql -U "$POSTGRES_USER" -d postgres -v ON_ERROR_STOP=1 \
  -c "drop database if exists \"$POSTGRES_DB\" with (force)" \
  -c "create database \"$POSTGRES_DB\" owner \"$POSTGRES_USER\""'
compose exec -T "$db_service" sh -c 'pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --no-owner --exit-on-error' <"$src/postgres.dump"

minio_container="$(compose ps -q "$minio_service")"
if [ "$uploads_file" = "uploads.tar.gz" ]; then
  docker run --rm -i --volumes-from "$minio_container" alpine:3.22 \
    sh -c 'find "$1" -mindepth 1 -delete && tar xzf - -C "$1"' sh "$uploads_path" <"$src/$uploads_file"
  compose restart "$minio_service"
else
  # A mirror backup holds the bucket's objects: mc puts them back through MinIO's API
  # and removes objects the backup does not have.
  restore_uploads_mirror "$minio_container" "$src/$uploads_file" "$(jq -r '.uploads.bucket' "$manifest")" "$work_root"
fi

if [ "$has_agent_workspaces" -eq 1 ]; then
  # In a one-off runner container (the runner itself is stopped), so GNU tar restores
  # each dir's numeric owner and mode.
  compose run --rm -T --no-deps --entrypoint sh agent-runner -c \
    'find "$AGENT_WORKSPACES_ROOT" -mindepth 1 -delete && tar --numeric-owner -xpzf - -C "$AGENT_WORKSPACES_ROOT"' \
    <"$src/agent_workspaces.tar.gz"
else
  echo "This backup has no agent workspaces archive; agent_workspaces is left as it is."
fi

# Tasks queued before the restore refer to data that may no longer exist, and Valkey
# caches state from the same past, so both are emptied before anything can consume them.
# Deleting the vhost removes every queue at once; the workers declare theirs on start.
compose up -d --wait plane-redis plane-mq
compose exec -T plane-redis valkey-cli FLUSHALL
compose exec -T plane-mq sh -c 'rabbitmqctl delete_vhost "$RABBITMQ_DEFAULT_VHOST" \
  && rabbitmqctl add_vhost "$RABBITMQ_DEFAULT_VHOST" \
  && rabbitmqctl set_permissions -p "$RABBITMQ_DEFAULT_VHOST" "$RABBITMQ_DEFAULT_USER" ".*" ".*" ".*"'

compose up -d
echo "Restored $backup. The .env from that backup is not applied automatically:"
echo "compare it with the live .env if the secrets may have changed."
