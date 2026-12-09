#!/usr/bin/env bash
# Runs backup.sh and restore.sh verify for real, against running containers:
#
#  1. The API test stack (docker-compose-test.yml), whose MinIO keeps its data on a
#     tmpfs, so the uploads are copied with BACKUP_UPLOADS_METHOD=mirror. The test
#     uses a database and a bucket of its own, and removes them afterwards.
#  2. A throwaway compose project with the vps/ Postgres and MinIO images and the
#     default service names, where MinIO's data is a volume (the default method).
#
# It covers a good backup, restore-verify and its row-count check, a failed run, the
# lock, and rotation over backups with faked dates. Backups go to a temporary directory.
#
# Start the test stack first:
#   docker compose -p nexustest -f docker-compose-test.yml up -d test-db test-minio
# COMPOSE_PROJECT_NAME names another test stack project; SKIP_VOLUME_PROJECT=1 skips part 2.
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
vps="$here/../vps"
repo="$(cd "$here/../../.." && pwd)"
project="${COMPOSE_PROJECT_NAME:-nexustest}"

for tool in docker jq; do
  command -v "$tool" >/dev/null || { echo "SKIP: $tool is not installed"; exit 0; }
done
docker info >/dev/null 2>&1 || { echo "SKIP: the docker daemon is not reachable"; exit 0; }
[ -f "$repo/apps/api/.env" ] || { echo "SKIP: apps/api/.env is missing (run ./setup.sh); the test stack's compose file needs it"; exit 0; }
db_container="$(docker compose -p "$project" -f "$repo/docker-compose-test.yml" ps -q test-db 2>/dev/null || true)"
minio_container="$(docker compose -p "$project" -f "$repo/docker-compose-test.yml" ps -q test-minio 2>/dev/null || true)"
if [ -z "$db_container" ] || [ -z "$minio_container" ]; then
  echo "SKIP: test-db and test-minio of compose project $project are not running"
  exit 0
fi

suffix="$$$RANDOM"
test_db="backup_e2e_$suffix"
test_bucket="backup-e2e-$suffix"
volume_project="nexus-backup-e2e-$suffix"
other_verify="backup-e2e-other-verify-$suffix"
work="$(mktemp -d)"
holder=""
cleanup() {
  [ -z "$holder" ] || kill "$holder" 2>/dev/null || true
  docker exec "$db_container" psql -U plane -d postgres -qc "drop database if exists $test_db with (force)" >/dev/null 2>&1 || true
  mc_test 'mc rb --force "t/$1" >/dev/null' sh "$test_bucket" 2>/dev/null || true
  if [ -f "$work/volume-compose.yml" ]; then
    docker compose -p "$volume_project" -f "$work/volume-compose.yml" down -v >/dev/null 2>&1 || true
  fi
  docker rm -f -v "$other_verify" >/dev/null 2>&1 || true
  docker ps -aq --filter label=nexus-ops.restore-verify=1 --filter "name=nexus-ops-restore-verify" \
    | while read -r id; do docker rm -f -v "$id" >/dev/null 2>&1 || true; done
  rm -rf "$work"
}
trap cleanup EXIT

status=0
pass() { echo "PASS  $1"; }
fail() { echo "FAIL  $1"; status=1; }

# mc inside the test MinIO, which has it, with MinIO's own credentials.
mc_test() {
  docker exec "$minio_container" sh -c \
    'export MC_HOST_t="http://$MINIO_ROOT_USER:$MINIO_ROOT_PASSWORD@127.0.0.1:9000"; '"$1" "${@:2}"
}
psql_test() { docker exec -i "$db_container" psql -X -q -v ON_ERROR_STOP=1 -U plane -d "$test_db"; }

seed_sql() {
  cat <<'SQL'
create table users (id serial primary key, email text);
create table workspaces (id serial primary key, name text);
create table projects (id serial primary key, name text);
create table issues (id serial primary key, name text);
create table django_migrations (id serial primary key, app text, name text);
insert into users (email) select 'user' || g || '@example.invalid' from generate_series(1, 3) g;
insert into workspaces (name) values ('one');
insert into projects (name) select 'project ' || g from generate_series(1, 2) g;
insert into issues (name) select 'issue ' || g from generate_series(1, 57) g;
insert into django_migrations (app, name) select 'db', 'm' || g from generate_series(1, 9) g;
SQL
}

# --- Part 1: the test stack --------------------------------------------------------
docker exec "$db_container" psql -U plane -d postgres -qc "create database $test_db" >/dev/null
seed_sql | psql_test >/dev/null
mc_test 'mc mb "t/$1" >/dev/null && echo one | mc pipe "t/$1/a/one.txt" >/dev/null && echo two | mc pipe "t/$1/b/two.txt" >/dev/null' sh "$test_bucket"

export ENV_FILE="$work/env"
: >"$ENV_FILE"
export BACKUP_DIR="$work/backups"
export COMPOSE_PROJECT="$project"
export COMPOSE_FILES="-f $repo/docker-compose-test.yml"
export BACKUP_DB_SERVICE=test-db BACKUP_MINIO_SERVICE=test-minio BACKUP_PG_DB="$test_db"
export BACKUP_UPLOADS_METHOD=mirror BACKUP_UPLOADS_BUCKET="$test_bucket" BACKUP_WORKSPACES_SERVICE=none
export BACKUP_MIN_FREE_MB=64

backup() { "$vps/backup.sh" >"$work/out" 2>&1; }
verify() { "$vps/restore.sh" verify "$@" >"$work/out" 2>&1; }
field() { jq -r "$1" "$BACKUP_DIR/status.json"; }
names() { (cd "$BACKUP_DIR" && find . -mindepth 1 -maxdepth 1 -type d -name '2*' | sed 's#^\./##' | sort | tr '\n' ' '); }
no_scratch_left() { [ -z "$(docker ps -aq --filter label=nexus-ops.restore-verify=1 --filter name=nexus-ops-restore-verify)" ]; }

if BACKUP_STAMP=20260101T033000Z backup; then
  dir="$BACKUP_DIR/20260101T033000Z"
  if [ "$(jq -c '.postgres.row_counts' "$dir/MANIFEST.json")" = '{"django_migrations":9,"issues":57,"projects":2,"users":3,"workspaces":1}' ] \
    && [ "$(jq -r '.postgres.public_tables, .uploads.objects' "$dir/MANIFEST.json" | tr '\n' ' ')" = "5 2 " ] \
    && (cd "$dir" && sha256sum --quiet -c SHA256SUMS) && [ "$(field .status)" = ok ]; then
    pass "a backup of the test stack records the real row counts and both objects, and checks out"
  else
    fail "the test stack backup is wrong: $(cat "$dir/MANIFEST.json")"
  fi
  if [ "$(tar xzOf "$dir/uploads-mirror.tar.gz" "./$test_bucket/b/two.txt")" = two ]; then
    pass "the mirrored uploads hold the objects as plain files"
  else
    fail "the mirrored uploads do not hold the objects"
  fi
  if docker run --rm -i "$(jq -r .postgres.image "$dir/MANIFEST.json")" pg_restore --list <"$dir/postgres.dump" | grep -q 'TABLE DATA public issues'; then
    pass "the dump is in pg_dump's custom format"
  else
    fail "pg_restore --list cannot read the dump"
  fi
else
  fail "the test stack backup failed: $(cat "$work/out")"
fi

# The throwaway database of another backup setup on this host (its own lock), which
# this verify must leave alone.
docker create --name "$other_verify" --label nexus-ops.restore-verify=1 \
  --label nexus-ops.restore-verify.lock=/elsewhere/.lock alpine:3.22 true >/dev/null
if verify latest && grep -q 'row counts of 5 tables match' "$work/out" \
  && [ "$(jq -r '.status, .backup' "$BACKUP_DIR/verify-status.json" | tr '\n' ' ')" = "ok 20260101T033000Z " ] && no_scratch_left; then
  pass "restore-verify restores the newest backup, matches the row counts and removes its container"
else
  fail "restore-verify failed: $(cat "$work/out")"
fi
if [ -n "$(docker ps -aq --filter "name=^$other_verify\$")" ]; then
  pass "restore-verify leaves the throwaway database of another backup setup alone"
else
  fail "restore-verify removed another setup's throwaway database"
fi
docker rm -f -v "$other_verify" >/dev/null 2>&1 || true

# systemd stops a verify with SIGTERM to all its processes.
setsid "$vps/restore.sh" verify 20260101T033000Z >"$work/out" 2>&1 &
run=$!
for _ in $(seq 1 300); do
  [ -z "$(docker ps -q --filter label=nexus-ops.restore-verify=1 --filter name=nexus-ops-restore-verify)" ] || break
  sleep 0.1
done
sleep 1
kill -TERM -- "-$run" 2>/dev/null || true
term_status=0
wait "$run" || term_status=$?
if [ "$term_status" -eq 143 ] && no_scratch_left \
  && [ "$(jq -r '.status, .exit_code' "$BACKUP_DIR/verify-status.json" | tr '\n' ' ')" = "failed 143 " ]; then
  pass "a verify stopped with SIGTERM removes its container and reports the failure"
else
  fail "a verify stopped with SIGTERM (exit $term_status): $(cat "$BACKUP_DIR/verify-status.json") $(docker ps -a --filter label=nexus-ops.restore-verify=1)"
fi

# A backup whose manifest disagrees with its dump, with checksums that still match.
cp -a "$BACKUP_DIR/20260101T033000Z" "$BACKUP_DIR/20260101T040000Z"
jq '.postgres.row_counts.issues = 58' "$BACKUP_DIR/20260101T040000Z/MANIFEST.json" >"$work/manifest"
cp "$work/manifest" "$BACKUP_DIR/20260101T040000Z/MANIFEST.json"
(cd "$BACKUP_DIR/20260101T040000Z" && awk '{ print $2 }' SHA256SUMS | xargs sha256sum >SHA256SUMS.new && mv SHA256SUMS.new SHA256SUMS)
if verify 20260101T040000Z; then
  fail "restore-verify accepted a dump whose row counts differ from the manifest"
elif grep -q 'issues: 57 restored, 58 in the manifest' "$work/out" \
  && [ "$(jq -r '.status, .failed_step' "$BACKUP_DIR/verify-status.json" | tr '\n' ' ')" = "failed counting rows " ] && no_scratch_left; then
  pass "restore-verify fails on a row count that differs from the manifest, and still removes its container"
else
  fail "restore-verify did not report the row count: $(cat "$work/out")"
fi
rm -rf "$BACKUP_DIR/20260101T040000Z"

before="$(names)"
if BACKUP_PG_USER=no_such_role BACKUP_STAMP=20260102T033000Z backup; then
  fail "a backup with a role that does not exist did not fail"
elif [ "$(field .status)" = failed ] && [ "$(field .failed_step)" = "connecting to Postgres" ] \
  && field .message | grep -q 'role "no_such_role" does not exist' && [ "$(field .last_success_stamp)" = 20260101T033000Z ] \
  && [ "$(names)" = "$before" ] && [ -z "$(find "$BACKUP_DIR" -name '.incomplete-*')" ]; then
  pass "a database login failure exits non-zero, writes a failed status, and keeps nothing"
else
  fail "the login failure was not reported: $(cat "$work/out") $(cat "$BACKUP_DIR/status.json")"
fi

bash -c 'exec 8>"$1" && flock 8 && exec sleep 60' sh "$BACKUP_DIR/.lock" &
holder=$!
for _ in $(seq 1 50); do flock -n "$BACKUP_DIR/.lock" true || break; sleep 0.1; done
lock_status=0
BACKUP_STAMP=20260102T033000Z backup || lock_status=$?
kill "$holder"
wait "$holder" 2>/dev/null || true
holder=""
if [ "$lock_status" -eq 75 ] && [ "$(names)" = "$before" ] && [ "$(field .status)" = failed ]; then
  pass "a run that finds the lock held exits 75 and changes nothing"
else
  fail "the lock did not stop a second run (exit $lock_status)"
fi

# Ten nightly runs from Monday 2026-01-05 with 3 daily, 1 weekly and 2 monthly kept.
for day in 05 06 07 08 09 10 11 12 13 14; do
  BACKUP_KEEP_DAILY=3 BACKUP_KEEP_WEEKLY=1 BACKUP_KEEP_MONTHLY=2 BACKUP_STAMP="202601${day}T033000Z" backup \
    || { fail "the run for 2026-01-$day failed: $(cat "$work/out")"; break; }
done
if [ "$(names)" = "20260112T033000Z 20260113T033000Z 20260114T033000Z " ]; then
  pass "rotation over real backups with faked dates keeps what the settings ask for"
else
  fail "rotation kept the wrong backups: $(names)"
fi

# --- Part 2: MinIO's data in a volume, with the default service names ------------
if [ -n "${SKIP_VOLUME_PROJECT:-}" ]; then
  echo "SKIP  part 2 (SKIP_VOLUME_PROJECT is set)"
  exit "$status"
fi
postgres_image="$(sed -n 's/^ *image: *\(postgres:[^ ]*\)$/\1/p' "$vps/docker-compose.yml" | head -n 1)"
minio_image="$(sed -n 's/^ *image: *\(docker.io\/pgsty\/silo:[^ ]*\)$/\1/p' "$vps/docker-compose.yml" | head -n 1)"
cat >"$work/volume-compose.yml" <<EOF
services:
  plane-db:
    image: $postgres_image
    environment:
      POSTGRES_USER: plane
      POSTGRES_PASSWORD: e2e
      POSTGRES_DB: plane
    tmpfs: [/var/lib/postgresql]
  plane-minio:
    image: $minio_image
    command: server /export
    environment:
      MINIO_ROOT_USER: e2e-user
      MINIO_ROOT_PASSWORD: e2e-p@ss:w/rd+x
    volumes: [uploads:/export]
volumes:
  uploads:
EOF
docker compose -p "$volume_project" -f "$work/volume-compose.yml" up -d >/dev/null 2>&1
volume_db="$(docker compose -p "$volume_project" -f "$work/volume-compose.yml" ps -q plane-db)"
volume_minio="$(docker compose -p "$volume_project" -f "$work/volume-compose.yml" ps -q plane-minio)"
mc_volume() {
  docker exec "$volume_minio" sh -c \
    'printf "%s\n%s\n" "$MINIO_ROOT_USER" "$MINIO_ROOT_PASSWORD" | mc alias set v http://127.0.0.1:9000 >/dev/null && '"$1"
}
for _ in $(seq 1 60); do
  docker exec "$volume_db" pg_isready -q -h 127.0.0.1 -U plane -d plane 2>/dev/null \
    && mc_volume 'mc ls v' >/dev/null 2>&1 && break
  sleep 1
done
seed_sql | docker exec -i "$volume_db" psql -X -q -v ON_ERROR_STOP=1 -U plane -d plane >/dev/null
mc_volume 'mc mb v/uploads >/dev/null && for n in 1 2 3; do echo "$n" | mc pipe "v/uploads/f$n.txt" >/dev/null; done'

unset BACKUP_DB_SERVICE BACKUP_MINIO_SERVICE BACKUP_PG_DB BACKUP_UPLOADS_METHOD BACKUP_UPLOADS_BUCKET
export COMPOSE_PROJECT="$volume_project" COMPOSE_FILES="-f $work/volume-compose.yml" BACKUP_DIR="$work/volume-backups"
if backup; then
  dir="$BACKUP_DIR/$(readlink "$BACKUP_DIR/latest")"
  if [ "$(jq -r '.uploads.method, .uploads.objects, .postgres.image, .postgres.row_counts.issues' "$dir/MANIFEST.json" | tr '\n' ' ')" = "volume 3 $postgres_image 57 " ]; then
    pass "a backup with the default settings archives MinIO's volume and counts its objects"
  else
    fail "the volume backup's manifest is wrong: $(cat "$dir/MANIFEST.json")"
  fi
else
  fail "the volume backup failed: $(cat "$work/out")"
fi
if verify && grep -q 'holds 3 objects' "$work/out" && no_scratch_left; then
  pass "restore-verify passes on Postgres $(jq -r .postgres.server_version_num "$dir/MANIFEST.json") with the volume archive"
else
  fail "restore-verify of the volume backup failed: $(cat "$work/out")"
fi

# Mirror over MinIO's API, with a password that would need escaping in a URL.
if BACKUP_UPLOADS_METHOD=mirror BACKUP_STAMP=20260301T000000Z backup \
  && [ "$(tar xzOf "$BACKUP_DIR/20260301T000000Z/uploads-mirror.tar.gz" ./uploads/f3.txt)" = 3 ]; then
  pass "the mirror method logs in with a password full of URL delimiters"
else
  fail "the mirror method failed against the volume project: $(cat "$work/out")"
fi

# Restoring a mirror backup: objects added since are removed, removed ones come back.
mc_volume 'mc rm v/uploads/f1.txt >/dev/null && echo new | mc pipe v/uploads/f9.txt >/dev/null'
if (
  # restore_uploads_mirror needs only docker.
  # shellcheck source=../vps/backup-lib.sh
  . "$vps/backup-lib.sh"
  restore_uploads_mirror "$volume_minio" "$BACKUP_DIR/20260301T000000Z/uploads-mirror.tar.gz" uploads "$work"
) && [ "$(mc_volume 'mc ls --recursive v/uploads' | awk '{ print $NF }' | sort | tr '\n' ' ')" = "f1.txt f2.txt f3.txt " ]; then
  pass "a mirror backup's uploads restore into the bucket exactly"
else
  fail "restoring the mirrored uploads did not bring the bucket back: $(mc_volume 'mc ls --recursive v/uploads')"
fi

exit "$status"
