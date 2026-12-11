#!/usr/bin/env bash
# Refreshes staging from a production backup made by vps/backup.sh, and anonymises it.
#
#   staging-restore.sh [--yes] <backup dir>
#   staging-restore.sh --db-only <database> <backup dir>
#
# <backup dir> is one backup directory (with SHA256SUMS, MANIFEST.json, postgres.dump and
# the uploads archive), copied to this host. Copy only those files: see README.md.
#
# Steps, all on staging's own compose project:
#   1. check the backup's checksums and that it fits this staging setup;
#   2. stop staging's services;
#   3. restore the database into a scratch database, check that staging's SECRET_KEY
#      cannot decrypt production's settings, and anonymise it there, in one transaction
#      (anonymise/rules.sql). If that fails, the scratch database is dropped and
#      staging's current data is left as it was;
#   4. swap the scratch database in, and replace the uploads, without the profile photos
#      and exports whose rows the anonymisation deleted;
#   5. empty Valkey and the task queues, run migrations, anonymise again (the rules are
#      idempotent, and this also covers anything the migrations added);
#   6. create staging's admin (STAGING_ADMIN_EMAIL / STAGING_ADMIN_PASSWORD), then start
#      everything.
#
# Never restored: the backup's env (production's secrets) and extra files, and the
# agent workspaces (members' AI sign-ins and agents' files).
#
# --yes skips the confirmation, for scheduled refreshes.
# --db-only does steps 1 and 3 only, into a new database of that name, and touches
# nothing else: an anonymised copy to inspect, or to dump for a developer.
# Settings: see staging-lib.sh.
set -euo pipefail

# shellcheck source-path=SCRIPTDIR source=staging-lib.sh
. "$(cd "$(dirname "$0")" && pwd)/staging-lib.sh"
require_commands docker jq flock sha256sum

usage() {
  echo "usage: $0 [--yes] <backup dir>" >&2
  echo "       $0 --db-only <database> <backup dir>" >&2
  exit 2
}

assume_yes=0
db_only=""
case "${1:-}" in
  --yes) assume_yes=1; shift ;;
  --db-only) db_only="${2:-}"; shift 2 || usage ;;
esac
[ $# -eq 1 ] || usage
src="$(cd "$1" 2>/dev/null && pwd -P)" || die "No such directory: $1"

db="${POSTGRES_DB:-plane}"
scratch_db="${db}_staging_restore"
bucket="${AWS_S3_BUCKET_NAME:-uploads}"
if [ -n "$db_only" ]; then
  [[ "$db_only" =~ ^[a-z_][a-z0-9_]{0,62}$ ]] || die "--db-only needs a database name of lowercase letters, digits and _."
  [ "$db_only" != "$db" ] || die "--db-only must not name staging's live database ($db)."
  scratch_db="$db_only"
fi

# --- 1. The backup ------------------------------------------------------------------
[ -f "$src/SHA256SUMS" ] || die "$src has no SHA256SUMS: not a finished backup."
[ -f "$src/postgres.dump" ] || die "$src has no postgres.dump."
# Only the files that were copied: a staging host should not have the env file.
(cd "$src" && sha256sum --quiet --ignore-missing -c SHA256SUMS) || die "$src does not match its SHA256SUMS."
covered() { grep -q " \*\{0,1\}$1\$" "$src/SHA256SUMS"; }
covered postgres.dump || die "SHA256SUMS does not cover postgres.dump."

manifest="$src/MANIFEST.json"
uploads_file="uploads.tar.gz"
uploads_method="volume"
backup_bucket="$bucket"
backup_stamp="$(basename "$src")"
if [ -f "$manifest" ]; then
  covered MANIFEST.json || die "SHA256SUMS does not cover MANIFEST.json."
  uploads_file="$(jq -r '.uploads.file' "$manifest")"
  uploads_method="$(jq -r '.uploads.method' "$manifest")"
  backup_bucket="$(jq -r '.uploads.bucket' "$manifest")"
  backup_stamp="$(jq -r '.stamp // empty' "$manifest")"
  backup_stamp="${backup_stamp:-$(basename "$src")}"
fi
case "$uploads_file" in uploads.tar.gz | uploads-mirror.tar.gz) ;; *) die "Unknown uploads archive $uploads_file in the manifest." ;; esac
case "$uploads_method" in volume | mirror) ;; *) die "Unknown uploads method $uploads_method in the manifest." ;; esac
has_uploads=0
if [ -z "$db_only" ] && [ -f "$src/$uploads_file" ]; then
  [ "$backup_bucket" = "$bucket" ] \
    || die "The backup's uploads are in bucket $backup_bucket, and staging uses $bucket: set AWS_S3_BUCKET_NAME=$backup_bucket in $env_file."
  covered "$uploads_file" || die "SHA256SUMS does not cover $uploads_file."
  tar tzf "$src/$uploads_file" >/dev/null || die "The uploads archive is damaged."
  has_uploads=1
fi

# Staging must never run with production's secrets. If the backup's env file was copied
# too, make sure this staging setup did not start from it. (Without it, step 3 still
# checks that staging's SECRET_KEY cannot decrypt production's settings.)
if [ -f "$src/env" ]; then
  for name in SECRET_KEY LIVE_SERVER_SECRET_KEY AGENT_BRIDGE_SECRET AGENT_RUNNER_SECRET POSTGRES_PASSWORD \
    VALKEY_PASSWORD RABBITMQ_PASSWORD AWS_SECRET_ACCESS_KEY; do
    backup_secret="$(sed -n "s/^$name=//p" "$src/env" | tail -n 1)"
    if [ -n "$backup_secret" ] && [ "$backup_secret" = "${!name:-}" ]; then
      die "Staging's $name is production's. Generate staging's own .env (generate-env.sh) first."
    fi
  done
fi

take_lock

# The scratch database goes whenever this fails, so production's data never stays
# behind un-anonymised.
phase="checking"
tmp_dir="$(mktemp -d)"
cleanup() {
  local status=$?
  rm -rf "$tmp_dir"
  [ "$status" -ne 0 ] || return 0
  case "$phase" in
    restoring)
      psql_admin "drop database if exists \"$scratch_db\" with (force)" >/dev/null 2>&1 \
        || echo "Could not drop $scratch_db; drop it by hand: it holds data that is not anonymised." >&2
      if [ -z "$db_only" ]; then
        echo "staging-restore FAILED before replacing anything; staging's data is unchanged." >&2
        echo "Staging is stopped. Start it again with: staging-deploy.sh $APP_RELEASE" >&2
      fi
      ;;
    swapped)
      echo "staging-restore FAILED after the new data was in place. Staging is left stopped;" >&2
      echo "fix the problem and run staging-restore.sh again." >&2
      ;;
  esac
}
trap cleanup EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

if [ -n "$db_only" ]; then
  wait_for_postgres compose exec -T "$db_service"
  [ -z "$(psql_admin "select 1 from pg_database where datname = '$db_only'")" ] || die "Database $db_only already exists."
  phase="restoring"
  echo "Restoring backup $backup_stamp into $db_only..."
  restore_dump "$src/postgres.dump" "$db_only"
  check_secret_key "$db_only"
  echo "Anonymising..."
  anonymise "$db_only" || die "Anonymisation failed (see above); $db_only was dropped."
  phase="done"
  echo "$db_only holds backup $backup_stamp, anonymised."
  exit 0
fi

echo "Backup $backup_stamp from $src"
echo "This REPLACES staging's database and uploads ($APP_DOMAIN, compose project $COMPOSE_PROJECT)."
if [ "$assume_yes" -ne 1 ]; then
  read -r -p "Type the staging hostname to continue: " confirmation
  [ "$confirmation" = "$APP_DOMAIN" ] || die "Cancelled; nothing changed."
fi

# --- 2. Stop staging ----------------------------------------------------------------
phase="restoring"
compose stop "${app_services[@]}" plane-redis plane-mq
compose up -d --wait "$db_service" plane-minio
wait_for_postgres compose exec -T "$db_service"

# pg_restore cannot read a dump made by a newer major version.
if [ -f "$manifest" ]; then
  backup_major="$(($(jq -r '.postgres.server_version_num' "$manifest") / 10000))"
  staging_major="$(($(psql_admin 'show server_version_num') / 10000))"
  [ "$staging_major" -ge "$backup_major" ] \
    || die "The backup is from Postgres $backup_major and staging runs Postgres $staging_major; use the same image as production."
fi

# --- 3. Restore and anonymise, in a scratch database --------------------------------
echo "Restoring the database into $scratch_db..."
psql_admin "drop database if exists \"$scratch_db\" with (force)" >/dev/null
restore_dump "$src/postgres.dump" "$scratch_db"
check_secret_key "$scratch_db"
# Files of rows the anonymisation deletes (profile photos, exports), for step 4.
upload_keys_to_purge "$scratch_db" >"$tmp_dir/purge"
echo "Anonymising..."
anonymise "$scratch_db" || die "Anonymisation failed (see above)."

# --- 4. Swap it in, and the uploads -------------------------------------------------
phase="swapped"
psql_admin "drop database if exists \"$db\" with (force)" >/dev/null
psql_admin "alter database \"$scratch_db\" rename to \"$db\"" >/dev/null

if [ "$has_uploads" -eq 1 ]; then
  echo "Replacing the uploads..."
  restore_uploads "$src/$uploads_file" "$uploads_method" "$bucket" "$(compose ps -q plane-minio)"
  compose up -d --wait plane-minio
  echo "Deleting $(grep -c . "$tmp_dir/purge" || true) profile photos and exports, and chat-exports/, from the uploads..."
  purge_uploads "$(compose ps -q plane-minio)" "$bucket" <"$tmp_dir/purge"
else
  echo "No uploads archive in $src; staging's uploads are left as they are."
fi

# --- 5. Queues, migrations, anonymise again -----------------------------------------
# Tasks and caches from before the refresh refer to data that is gone.
compose up -d --wait plane-redis plane-mq
compose exec -T plane-redis valkey-cli FLUSHALL >/dev/null
compose exec -T plane-mq sh -c 'rabbitmqctl -q delete_vhost "$RABBITMQ_DEFAULT_VHOST" \
  && rabbitmqctl -q add_vhost "$RABBITMQ_DEFAULT_VHOST" \
  && rabbitmqctl -q set_permissions -p "$RABBITMQ_DEFAULT_VHOST" "$RABBITMQ_DEFAULT_USER" ".*" ".*" ".*"' >/dev/null

echo "Running migrations ($APP_RELEASE)..."
compose run --rm --no-deps migrator
echo "Anonymising again after the migrations..."
anonymise "$db"

# --- 6. Admin, start ----------------------------------------------------------------
compose run --rm --no-deps -T -e STAGING_ADMIN_EMAIL -e STAGING_ADMIN_PASSWORD api \
  python manage.py shell -c "$(cat "$staging_dir/create_admin.py")"

compose up -d --wait --wait-timeout "${STAGING_WAIT_SECONDS:-900}" "${app_services[@]}"
phase="done"

echo "Staging now holds backup $backup_stamp, anonymised."
echo "Sign in at https://$APP_DOMAIN as $STAGING_ADMIN_EMAIL (password: STAGING_ADMIN_PASSWORD in $env_file)."
echo "Everyone else's password is invalid; \"forgot password\" emails land in https://$APP_DOMAIN/__mailpit/."
if [ -f "$src/agent_workspaces.tar.gz" ]; then
  echo "The backup's agent workspaces were NOT restored: they hold members' sign-ins."
fi
if [ -f "$src/env" ] || [ -f "$src/extra.tar.gz" ] || [ -f "$src/agent_workspaces.tar.gz" ]; then
  echo "WARNING: $src holds production secrets (env, extra.tar.gz or agent_workspaces.tar.gz)." >&2
  echo "Delete them from this host; staging needs only the dump, the uploads, MANIFEST.json and SHA256SUMS." >&2
fi
echo "Delete $src when you no longer need it: it is production's data before anonymisation."
