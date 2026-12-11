# shellcheck shell=bash
# Helpers shared by backup.sh and restore.sh. Sourced, not run.
#
# The caller sets env_file, compose_files and rclone_config_dir first.
# shellcheck disable=SC2154

rclone_image="rclone/rclone:1.75.2"

compose() {
  docker compose ${COMPOSE_PROJECT:+-p "$COMPOSE_PROJECT"} --env-file "$env_file" "${compose_files[@]}" "$@"
}

rclone() {
  docker run --rm --user "$(id -u):$(id -g)" -e HOME=/tmp \
    -v "$rclone_config_dir:/config/rclone:ro,z" \
    ${RCLONE_DATA_MOUNT:+-v "$RCLONE_DATA_MOUNT"} \
    ${RCLONE_EXTRA_MOUNT:+-v "$RCLONE_EXTRA_MOUNT"} \
    "$rclone_image" "$@"
}

# A finished local backup is a directory named after its UTC start time that holds
# SHA256SUMS, which is written last.
stamp_pattern='^[0-9]{8}T[0-9]{6}Z$'

# Prints the names of the finished backups in a directory, oldest first.
complete_backups() {
  local dir="$1" path name
  [ -d "$dir" ] || return 0
  for path in "$dir"/*/; do
    name="$(basename "$path")"
    [[ "$name" =~ $stamp_pattern ]] || continue
    if [ -f "$path/SHA256SUMS" ] && [ ! -L "${path%/}" ]; then echo "$name"; fi
  done | sort
}

# Counts the objects in an uploads archive: plain files in a mirror archive, or the
# xl.meta file MinIO keeps for each object in its data dir.
#   count_upload_objects <archive> <volume|mirror> <bucket>
count_upload_objects() {
  if [ "$2" = "mirror" ]; then
    tar tzvf "$1" | grep -c '^-' || true
  else
    tar tzf "$1" | grep -c "^\./$3/.*/xl\.meta$" || true
  fi
}

# Exits with a clear message when a command the scripts need is missing, such as jq on
# a server set up before the scripts needed it (bootstrap.sh installs it).
require_commands() {
  local cmd
  for cmd in "$@"; do
    command -v "$cmd" >/dev/null 2>&1 || { echo "$(basename "$0") needs $cmd, which is not installed." >&2; exit 1; }
  done
}

now_iso() { date -u +%Y-%m-%dT%H:%M:%SZ; }

# Writes a file so that a reader sees either the old content or the new, never part.
write_atomic() {
  local file="$1" content="$2" tmp
  tmp="$(mktemp "$file.XXXXXX")"
  printf '%s\n' "$content" >"$tmp"
  chmod 600 "$tmp"
  mv -f "$tmp" "$file"
}

# Posts a JSON payload to BACKUP_ALERT_WEBHOOK_URL, if set. The payload carries "text"
# and "content", which Slack and Discord webhooks show as the message. The URL often
# holds a token, so it goes to curl in a config file rather than on its command line.
# A webhook that fails is reported but does not change the exit status.
send_alert() {
  local payload="$1"
  [ -n "${BACKUP_ALERT_WEBHOOK_URL:-}" ] || return 0
  if ! printf '%s' "$payload" | curl -fsS -m 20 --retry 2 -o /dev/null \
    -H 'Content-Type: application/json' --data-binary @- \
    -K <(printf 'url = "%s"\n' "$BACKUP_ALERT_WEBHOOK_URL"); then
    echo "Warning: the alert webhook failed." >&2
  fi
}

# The postgres image starts a temporary server on the Unix socket only while it
# initialises a new data directory, then restarts. A socket check can pass against
# that temporary server, so readiness is checked over TCP, which it never listens on.
wait_for_postgres() {
  local exec_cmd=("$@")
  for _ in $(seq 1 90); do
    "${exec_cmd[@]}" sh -c 'pg_isready -q -h 127.0.0.1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"' >/dev/null 2>&1 && return 0
    sleep 1
  done
  echo "Postgres did not become ready." >&2
  return 1
}

# Runs the MinIO client in a throwaway container that shares the MinIO container's
# network, so 127.0.0.1 is MinIO itself, with an alias "minio" for it. It uses MinIO's
# own image, which ships mc, and MinIO's root credentials, which reach mc through the
# environment and stdin, never a command line. mc reads them unescaped there, so any
# character in the password works.
#   minio_mc <minio container> [docker run args...] -- <sh script> [script args...]
minio_mc() {
  local container="$1" image env user="" password=""
  shift
  local run_args=()
  while [ "$#" -gt 0 ] && [ "$1" != "--" ]; do run_args+=("$1"); shift; done
  shift
  local script="$1"
  shift
  image="$(docker inspect -f '{{.Config.Image}}' "$container")"
  env="$(docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$container")"
  user="$(printf '%s\n' "$env" | awk '/^MINIO_ROOT_USER=/ { sub(/^[^=]*=/, ""); print; exit }')"
  password="$(printf '%s\n' "$env" | awk '/^MINIO_ROOT_PASSWORD=/ { sub(/^[^=]*=/, ""); print; exit }')"
  if [ -z "$user" ] || [ -z "$password" ]; then
    echo "Could not read MinIO's root credentials from its container." >&2
    return 1
  fi
  MC_USER="$user" MC_PASSWORD="$password" docker run --rm --network "container:$container" \
    -e MC_USER -e MC_PASSWORD -e HOME=/tmp -e "MC_PORT=${BACKUP_MINIO_PORT:-9000}" \
    "${run_args[@]}" --entrypoint sh "$image" -c \
    'printf "%s\n%s\n" "$MC_USER" "$MC_PASSWORD" | mc alias set minio "http://127.0.0.1:$MC_PORT" >/dev/null && unset MC_PASSWORD && '"$script" \
    sh "$@"
}

# Puts a mirror backup's objects back into the bucket through MinIO's API, and removes
# objects the backup does not have.
#   restore_uploads_mirror <minio container> <uploads-mirror.tar.gz> <bucket> <scratch dir>
restore_uploads_mirror() {
  local container="$1" archive="$2" bucket="$3" scratch="$4" unpacked
  unpacked="$(mktemp -d "$scratch/.restore-uploads.XXXXXX")"
  tar xzf "$archive" -C "$unpacked"
  mkdir -p "$unpacked/$bucket"
  minio_mc "$container" -v "$unpacked:/in:ro" -- \
    'mc mb --ignore-existing "minio/$1" >/dev/null && mc mirror --quiet --overwrite --remove "/in/$1" "minio/$1" >/dev/null' "$bucket"
  rm -rf "$unpacked"
}
