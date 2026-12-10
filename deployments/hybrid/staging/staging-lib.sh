# shellcheck shell=bash
# Shared by staging-restore.sh and staging-deploy.sh. Sourced, not run.
# shellcheck disable=SC2034  # variables the callers and backup-lib.sh use
#
# Settings, from the environment:
#   ENV_FILE         staging's env file (default: staging/.env)
#   COMPOSE_PROJECT  compose project (default: nexus-staging)
#   COMPOSE_FILES    compose arguments (default: vps/docker-compose.yml plus the overlay)
#   STAGING_DB_SERVICE  Postgres service (default: plane-db)

staging_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
vps_dir="$(cd "$staging_dir/../vps" && pwd)"
repo_dir="$(cd "$staging_dir/../../.." && pwd)"

die() {
  echo "$*" >&2
  exit 1
}

env_file="${ENV_FILE:-$staging_dir/.env}"
[ -r "$env_file" ] || die "$env_file does not exist; run staging/generate-env.sh first."
set -a
# shellcheck disable=SC1090
. "$env_file"
set +a
# A production .env has neither, so these scripts cannot be pointed at production.
if [ -z "${STAGING_TLS:-}" ] || [ -z "${STAGING_ALLOWED_CIDRS:-}" ]; then
  die "$env_file is not a staging env file (no STAGING_TLS or STAGING_ALLOWED_CIDRS)."
fi
for cidr in $STAGING_ALLOWED_CIDRS; do
  case "$cidr" in */0) die "STAGING_ALLOWED_CIDRS must not let everyone in ($cidr)." ;; esac
done

COMPOSE_PROJECT="${COMPOSE_PROJECT:-nexus-staging}"
if [ -n "${COMPOSE_FILES:-}" ]; then
  read -r -a compose_files <<<"$COMPOSE_FILES"
else
  compose_files=(-f "$vps_dir/docker-compose.yml" -f "$staging_dir/docker-compose.staging.yml")
fi

# compose, wait_for_postgres, restore_uploads_mirror, count_upload_objects, require_commands.
# shellcheck source-path=SCRIPTDIR source=../vps/backup-lib.sh
. "$vps_dir/backup-lib.sh"

db_service="${STAGING_DB_SERVICE:-plane-db}"
# The service whose image has the API's Python (create_admin.py, the SECRET_KEY check).
api_service="${STAGING_API_SERVICE:-api}"

# Everything but the datastores, in the order they can be stopped.
app_services=(gateway web mailpit agent-bridge chat-gateway agent-runner mcp space admin live beat-worker worker api)

# One staging refresh or deploy at a time.
take_lock() {
  exec 8>"$staging_dir/.lock"
  flock -n 8 || die "Another staging restore or deploy is running (lock $staging_dir/.lock)."
}

# Runs the anonymisation rules on a database, in one transaction.
#   anonymise <database>           apply them
#   anonymise <database> check     only check that they cover every sensitive column
anonymise() {
  local db="$1" mode="${2:-apply}"
  {
    # The rules are SELECTs; only the NOTICEs (stderr) and errors are worth showing.
    echo '\o /dev/null'
    echo 'begin;'
    [ "$mode" != "check" ] || echo 'set local staging_anon.check_only = on;'
    cat "$staging_dir/anonymise/rules.sql" "$staging_dir/anonymise/apply.sql"
    if [ "$mode" = "check" ]; then echo 'rollback;'; else echo 'commit;'; fi
  } | compose exec -T "$db_service" sh -c 'psql -X -q -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$1"' sh "$db"
}

# psql as the database owner, on the maintenance database.
psql_admin() {
  compose exec -T "$db_service" sh -c 'psql -X -q -A -t -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d postgres -c "$1"' sh "$1"
}

# psql as the database owner, on one database: psql_db <database> <sql>
psql_db() {
  compose exec -T "$db_service" sh -c 'psql -X -q -A -t -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$1" -c "$2"' sh "$1" "$2"
}

# Fails if staging's SECRET_KEY decrypts any of production's encrypted settings in a
# restored (not yet anonymised) database, i.e. staging was set up with production's
# key. Plane encrypts with Fernet under PBKDF2(SECRET_KEY), as in
# plane/license/utils/encryption.py. The values reach Python on stdin.
#   check_secret_key <database>
check_secret_key() {
  local db="$1" values hits
  values="$(psql_db "$db" "select value from instance_configurations where is_encrypted and coalesce(value, '') <> '' union all select env from agent_definitions where coalesce(env, '') <> '' limit 50")"
  if [ -z "$values" ]; then
    echo "The backup holds no encrypted settings, so the SECRET_KEY check has nothing to try."
    return 0
  fi
  hits="$(printf '%s\n' "$values" | compose run --rm --no-deps -T -e SECRET_KEY "$api_service" python -c '
import base64, hashlib, os, sys
from cryptography.fernet import Fernet
key = base64.urlsafe_b64encode(hashlib.pbkdf2_hmac("sha256", os.environ["SECRET_KEY"].encode(), b"salt", 100000))
fernet, hits = Fernet(key), 0
for line in sys.stdin:
    try:
        fernet.decrypt(line.strip().encode())
        hits += 1
    except Exception:
        pass
print("decrypted", hits)
')" || die "Could not check staging's SECRET_KEY against the backup (see above)."
  hits="$(sed -n 's/^decrypted \([0-9][0-9]*\)\r*$/\1/p' <<<"$hits")"
  [ -n "$hits" ] || die "Could not check staging's SECRET_KEY against the backup: no answer from the $api_service image."
  [ "$hits" -eq 0 ] || die "Staging's SECRET_KEY decrypts production's settings: it is production's key. Generate staging's own .env (generate-env.sh)."
}

# The upload files that anonymisation orphans and that hold personal data: profile
# photos and covers, and exports (Plane's CSV exports, Messages exports with everyone's
# address). Read from a restored database before anonymising it, one key per line.
#   upload_keys_to_purge <database>
upload_keys_to_purge() {
  local sql="select asset from file_assets where entity_type in ('USER_AVATAR', 'USER_COVER') and coalesce(asset, '') <> ''"
  sql="$sql union select key from exporters where coalesce(key, '') <> ''"
  sql="$sql union select storage_key from chat_message_exports where coalesce(storage_key, '') <> ''"
  psql_db "$1" "$sql"
}

# Deletes those keys (on stdin) and everything under chat-exports/ from the bucket, and
# fails if any of them is still there afterwards.
#   purge_uploads <minio container> <bucket> <keys
purge_uploads() {
  local container="$1" bucket="$2"
  minio_mc "$container" -i -- '
    left=0
    while IFS= read -r key; do
      [ -n "$key" ] || continue
      mc rm --quiet "minio/$1/$key" >/dev/null 2>&1 || true
      if mc stat "minio/$1/$key" >/dev/null 2>&1; then echo "still there: $key" >&2; left=1; fi
    done
    mc rm --recursive --force --quiet "minio/$1/chat-exports/" >/dev/null 2>&1 || true
    if [ -n "$(mc ls --recursive "minio/$1/chat-exports/" 2>/dev/null)" ]; then echo "still there: chat-exports/" >&2; left=1; fi
    exit "$left"' "$bucket"
}

# Restores a backup's dump into a new database, which must not exist yet.
#   restore_dump <postgres.dump> <database>
restore_dump() {
  local dump="$1" target="$2"
  [ -z "$(psql_admin "select 1 from pg_database where datname = '$target'")" ] || die "Database $target already exists."
  psql_admin "create database \"$target\" owner \"$POSTGRES_USER\"" >/dev/null
  compose exec -T "$db_service" sh -c 'pg_restore -U "$POSTGRES_USER" -d "$1" --no-owner --no-acl --exit-on-error' sh "$target" <"$dump"
}

# Replaces everything in MinIO with a backup's uploads archive.
#   restore_uploads <archive> <volume|mirror> <bucket> <minio container>
# A volume archive is MinIO's data dir, put back while MinIO is stopped; it does not
# depend on MinIO's root credentials, so staging's own work with it.
restore_uploads() {
  local archive="$1" method="$2" bucket="$3" container="$4"
  if [ "$method" = "volume" ]; then
    docker stop "$container" >/dev/null
    docker run --rm -i --volumes-from "$container" alpine:3.22 \
      sh -c 'find "$1" -mindepth 1 -delete && tar xzf - -C "$1"' sh "${BACKUP_UPLOADS_PATH:-/export}" <"$archive"
    docker start "$container" >/dev/null
  else
    restore_uploads_mirror "$container" "$archive" "$bucket" "$staging_dir"
  fi
}
