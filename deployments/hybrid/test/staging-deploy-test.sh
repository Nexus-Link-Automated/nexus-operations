#!/usr/bin/env bash
# Tests staging-deploy.sh, and the order of staging-restore.sh's steps, with docker and
# curl stubbed (stubs/staging-docker and stubs/staging-curl). Starts no containers and
# changes nothing on the machine.
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
hybrid="$(cd "$here/.." && pwd)"
for tool in jq flock git; do
  command -v "$tool" >/dev/null || { echo "SKIP: $tool is not installed"; exit 0; }
done

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
# A copy of the kit in a git repository of its own, so the test's .env and lock stay
# out of the checkout and the test knows which commits exist.
repo="$tmp/repo"
work="$repo/deployments/hybrid"
mkdir -p "$work"
cp -r "$hybrid/staging" "$hybrid/vps" "$work/"
rm -f "$work/staging/.env" "$work/staging/.lock"
git -C "$repo" init -q
git -C "$repo" add -A
git -C "$repo" -c user.email=test@example.invalid -c user.name=test commit -qm kit
mkdir -p "$work/bin"
ln -s "$here/stubs/staging-docker" "$work/bin/docker"

admin_password='p@ss word&=+%x'
mailpit_password='mailpit-secret-1234'
write_env() {
  cat >"$work/staging/.env" <<EOF
APP_DOMAIN=staging.example.test
IMAGE_REGISTRY=ghcr.io/example
APP_RELEASE=aaaaaaaaa
STAGING_TLS=${1:-internal}
STAGING_ALLOWED_CIDRS="100.64.0.0/10 203.0.113.7/32"
STAGING_ADMIN_EMAIL=admin@staging.invalid
STAGING_ADMIN_PASSWORD='$admin_password'
MAILPIT_UI_USER=staging
MAILPIT_UI_PASSWORD=$mailpit_password
MAILPIT_UI_PASSWORD_HASH='\$2a\$14\$stub'
POSTGRES_USER=plane
POSTGRES_DB=plane
SECRET_KEY=staging-secret
AWS_S3_BUCKET_NAME=uploads
EOF
  chmod 600 "$work/staging/.env"
}

status=0
pass() { echo "PASS  $1"; }
fail() { echo "FAIL  $1"; status=1; }

export STUB_LOG="$work/log" STUB_ADMIN_EMAIL=admin@staging.invalid STUB_ADMIN_PASSWORD="$admin_password"
export STUB_MAILPIT_PASSWORD="$mailpit_password" STUB_TOKEN=plane_api_stubtoken0123456789
deploy() {
  : >"$STUB_LOG"
  PATH="$work/bin:$PATH" "$work/staging/staging-deploy.sh" "$@" >"$work/out" 2>&1
}
release() { sed -n 's/^APP_RELEASE=//p' "$work/staging/.env"; }
# The compose subcommands and services, in order, e.g. "up api".
steps() {
  sed -n 's/^docker compose .* -f [^ ]*docker-compose.staging.yml //p' "$STUB_LOG" \
    | sed -E 's/--wait --wait-timeout [0-9]+ //; s/ --quiet//' | grep -vE '^(ps|exec) ' | tr '\n' ';'
}

# --- A deploy ----------------------------------------------------------------------
write_env
if deploy 0123456789abcdef0123456789abcdef01234567 && grep -q 'All smoke checks passed' "$work/out"; then
  pass "a deploy of a commit pulls, migrates, starts everything and passes the smoke check"
else
  fail "the deploy failed: $(cat "$work/out")"
fi
[ "$(release)" = 012345678 ] && [ "$(stat -c %a "$work/staging/.env")" = 600 ] \
  && pass "APP_RELEASE becomes the commit's first 9 characters; .env stays mode 600" \
  || fail "APP_RELEASE is $(release), mode $(stat -c %a "$work/staging/.env")"
grep -qx 'APP_RELEASE=012345678' "$STUB_LOG" && pass "the images are pulled with the new tag" || fail "pull did not use the new tag"
want="pull api worker beat-worker migrator live space admin web mcp agent-bridge chat-gateway agent-runner;stop worker beat-worker;up -d plane-db plane-redis plane-mq plane-minio mailpit;run --rm --no-deps migrator;up -d api;up -d worker beat-worker live mcp agent-runner;up -d agent-bridge chat-gateway space admin web;up -d gateway;"
[ "$(steps)" = "$want" ] && pass "the order: pull, stop the workers, datastores, migrate, API, workers, web apps, gateway" \
  || fail "the order was: $(steps)"
grep -qx 'anonymise check' "$STUB_LOG" && ! grep -qx 'anonymise apply' "$STUB_LOG" \
  && pass "it checks the anonymisation rules against the new schema, and changes no data" || fail "the anonymisation check did not run as a check"
n="$(grep -c '^PASS' "$work/out" || true)"
[ "$n" -eq 16 ] && ! grep -q '^FAIL' "$work/out" && pass "all $n smoke checks pass against a healthy host" || fail "smoke checks: $(grep -E '^(PASS|FAIL)' "$work/out")"
for path in "GET /" "GET /api/instances/" "GET /live/health" "GET /agents/health" "GET /chat/health" "POST /auth/sign-in/" \
  "GET /api/users/me/" "GET /api/v1/users/me/" "GET /api/v1/workspaces/acme/projects/" "GET /__mailpit/"; do
  grep -q "^curl $path cacert\$" "$STUB_LOG" || { fail "the smoke check did not request $path with the internal CA"; break; }
done
grep -q '^token dropped$' "$STUB_LOG" && pass "the smoke check's token is deleted afterwards" || fail "the token was not deleted"
if grep -qF -e "$admin_password" -e "$mailpit_password" -e "$STUB_TOKEN" "$STUB_LOG"; then
  fail "a password or the token appeared on a command line"
else
  pass "no password or token is ever on a command line"
fi
grep -q 'To go back: .*staging-deploy.sh aaaaaaaaa' "$work/out" && pass "it says how to go back to the previous release" \
  || fail "no way back printed"

# --- What it deploys ---------------------------------------------------------------
write_env
short="$(git -C "$repo" rev-parse --short=7 HEAD)"
if deploy --skip-smoke "$short" && [ "$(release)" = "$(git -C "$repo" rev-parse HEAD | cut -c1-9)" ]; then
  pass "a short SHA this checkout knows becomes its 9-character tag"
else
  fail "short SHA $short gave $(release): $(tail -n 3 "$work/out")"
fi
write_env
deploy --skip-smoke pr-123.build && [ "$(release)" = pr-123.build ] && ! grep -q '^curl' "$STUB_LOG" \
  && pass "anything else is an image tag; --skip-smoke skips the smoke check" || fail "tag pr-123.build: $(tail -n 3 "$work/out")"
write_env
if deploy 'feat/x'; then
  fail "a branch name was accepted as a tag"
else
  [ ! -s "$STUB_LOG" ] && [ "$(release)" = aaaaaaaaa ] && pass "a ref that is neither a SHA nor a tag is refused before anything runs" \
    || fail "feat/x: $(cat "$STUB_LOG")"
fi

# --- Failures --------------------------------------------------------------------------
write_env
if STUB_PULL_FAIL=1 deploy 0123456789abcdef; then
  fail "a failed pull went on"
elif [ "$(release)" = aaaaaaaaa ] && [ "$(steps)" = "pull api worker beat-worker migrator live space admin web mcp agent-bridge chat-gateway agent-runner;" ] \
  && grep -q 'gh workflow run build-hybrid.yml' "$work/out"; then
  pass "missing images change nothing and say how to build them"
else
  fail "a failed pull: $(steps) / $(cat "$work/out")"
fi
write_env
if STUB_MIGRATE_FAIL=1 deploy 0123456789abcdef; then
  fail "a failed migration went on"
elif ! grep -q 'up -d .*api' <<<"$(steps)" && grep -q 'Deploy FAILED while running migrations' "$work/out" \
  && grep -q 'To go back: .*staging-deploy.sh aaaaaaaaa' "$work/out"; then
  pass "a failed migration stops the deploy before the API starts, and says how to go back"
else
  fail "a failed migration: $(steps) / $(cat "$work/out")"
fi
write_env
if STUB_ANON_FAIL=1 deploy --skip-smoke 0123456789abcdef && grep -q 'WARNING: the anonymisation rules do not cover' "$work/out" \
  && grep -q 'projects.deploy_secret' "$work/out"; then
  pass "a schema the rules do not cover is a warning that names the column, not a failed deploy"
else
  fail "uncovered schema: $(cat "$work/out")"
fi

# --- The smoke check -------------------------------------------------------------------
write_env
if STUB_FAIL_PATH=/chat/health deploy --smoke-only; then
  fail "a failing health endpoint passed"
elif grep -q '^FAIL  chat gateway: /chat/health (HTTP 500' "$work/out" && grep -q '^token dropped$' "$STUB_LOG" \
  && [ -z "$(steps)" ]; then
  pass "--smoke-only deploys nothing; a failing endpoint fails the check, and the token is still deleted"
else
  fail "a failing endpoint: $(cat "$work/out")"
fi
write_env
if STUB_ADMIN_PASSWORD=other deploy --smoke-only; then
  fail "a sign-in with the wrong password passed"
else
  grep -q '^FAIL  auth: the staging admin signs in (HTTP 302, to .*error_code' "$work/out" && grep -q '^FAIL  auth: the session is accepted' "$work/out" \
    && pass "a sign-in that Plane refuses fails the check" || fail "wrong password: $(grep -E '^(PASS|FAIL)' "$work/out")"
fi
write_env
if STUB_TOKEN=other deploy --smoke-only; then
  fail "a refused token passed"
else
  grep -q '^FAIL  api: a personal access token is accepted (HTTP 401' "$work/out" && pass "a token the API refuses fails the check" \
    || fail "refused token: $(grep -E '^(PASS|FAIL)' "$work/out")"
fi
write_env "ops@example.com"
deploy --smoke-only && ! grep -q 'cacert' "$STUB_LOG" && ! grep -q 'root.crt' "$STUB_LOG" \
  && pass "with a Let's Encrypt certificate, curl uses the system CAs" || fail "ACME TLS: $(cat "$work/out")"

# --- Guards ----------------------------------------------------------------------------
write_env
sed -i '/^STAGING_TLS=/d' "$work/staging/.env"
if deploy --smoke-only; then
  fail "an env file without STAGING_TLS (production's, say) was accepted"
else
  grep -q 'is not a staging env file' "$work/out" && [ ! -s "$STUB_LOG" ] && pass "a non-staging env file is refused before anything runs" \
    || fail "non-staging env: $(cat "$work/out")"
fi
write_env
exec 7>"$work/staging/.lock"
flock 7
if deploy --smoke-only; then
  fail "a deploy ran while another held the lock"
else
  grep -q 'Another staging restore or deploy is running' "$work/out" && pass "one restore or deploy at a time" || fail "lock: $(cat "$work/out")"
fi
exec 7>&-

# --- staging-restore.sh, in order ------------------------------------------------------
backup="$work/backup/20261201T033000Z"
mkdir -p "$backup"
echo dump >"$backup/postgres.dump"
tar czf "$backup/uploads.tar.gz" -C "$work" bin
jq -n '{stamp: "20261201T033000Z", postgres: {server_version_num: 180006}, uploads: {file: "uploads.tar.gz", method: "volume", bucket: "uploads"}}' \
  >"$backup/MANIFEST.json"
(cd "$backup" && sha256sum postgres.dump uploads.tar.gz MANIFEST.json >SHA256SUMS)
restore() {
  : >"$STUB_LOG"
  PATH="$work/bin:$PATH" "$work/staging/staging-restore.sh" "$@" >"$work/out" 2>&1
}
write_env
if restore --yes "$backup"; then
  pass "staging-restore.sh runs through with --yes"
else
  fail "staging-restore.sh: $(cat "$work/out")"
fi
order="$(grep -oE '^(docker compose .* (stop|up -d|run --rm --no-deps|exec -T plane-redis|exec -T plane-mq)|anonymise apply|sql (create|drop|alter) database|sql select (value|asset) from|secret key check|purge:|docker (stop|start|run --rm -i --volumes-from)).*' "$STUB_LOG" \
  | sed -E 's/^docker compose .* -f [^ ]*docker-compose.staging.yml //; s/--wait( --wait-timeout [0-9]+)? //; s/ -T -e STAGING_ADMIN_EMAIL -e STAGING_ADMIN_PASSWORD api python manage.py shell -c .*/ create_admin/; s/ -T -e SECRET_KEY api python -c .*/ secret_key_check/; s/^(sql select [a-z]+ from [a-z_]+).*/\1/; s/ sh -c .*//; s/(docker run --rm -i --volumes-from [^ ]*) .*/\1/' \
  | tr '\n' ';')"
want="stop gateway web mailpit agent-bridge chat-gateway agent-runner mcp space admin live beat-worker worker api plane-redis plane-mq;up -d plane-db plane-minio;sql drop database if exists \"plane_staging_restore\" with (force);sql create database \"plane_staging_restore\" owner \"plane\";sql select value from instance_configurations;run --rm --no-deps secret_key_check;secret key check: 1 values;sql select asset from file_assets;anonymise apply;sql drop database if exists \"plane\" with (force);sql alter database \"plane_staging_restore\" rename to \"plane\";docker stop plane-minio-container;docker run --rm -i --volumes-from plane-minio-container;docker start plane-minio-container;up -d plane-minio;purge: a1b2c3-avatar.png ;up -d plane-redis plane-mq;exec -T plane-redis valkey-cli FLUSHALL;exec -T plane-mq;run --rm --no-deps migrator;anonymise apply;run --rm --no-deps create_admin;up -d gateway web mailpit agent-bridge chat-gateway agent-runner mcp space admin live beat-worker worker api;"
if [ "$order" = "$want" ]; then
  pass "restore order: stop, restore into a scratch database, check the SECRET_KEY, note the files to delete, anonymise, swap, uploads without those files, empty the queues, migrate, anonymise again, admin, start"
else
  fail "restore order:"
  diff <(tr ';' '\n' <<<"$want") <(tr ';' '\n' <<<"$order") | sed 's/^/      /' || true
fi
if STUB_ANON_FAIL=1 restore --yes "$backup"; then
  fail "a failed anonymisation went on"
elif ! grep -q 'rename to' "$STUB_LOG" && grep -q 'sql drop database if exists "plane_staging_restore"' <<<"$(tail -n 3 "$STUB_LOG")" \
  && grep -q "staging's data is unchanged" "$work/out"; then
  pass "a failed anonymisation drops the scratch database and never swaps it in"
else
  fail "failed anonymisation: $(cat "$STUB_LOG")"
fi
if STUB_KEY_DECRYPTS=1 restore --yes "$backup"; then
  fail "a staging setup whose SECRET_KEY decrypts production's settings went on"
elif grep -q "Staging's SECRET_KEY decrypts production's settings" "$work/out" && ! grep -q 'anonymise apply' "$STUB_LOG" \
  && ! grep -q 'rename to' "$STUB_LOG" && grep -q 'sql drop database if exists "plane_staging_restore"' <<<"$(tail -n 3 "$STUB_LOG")"; then
  pass "production's SECRET_KEY is refused after the restore into the scratch database, which is dropped"
else
  fail "SECRET_KEY decrypts: $(cat "$work/out")"
fi
if STUB_PURGE_FAIL=1 restore --yes "$backup"; then
  fail "a restore went on although profile photos and exports were left in the uploads"
elif grep -q 'FAILED after the new data was in place' "$work/out" && ! grep -q 'up -d .*gateway' "$STUB_LOG"; then
  pass "files that could not be deleted from the uploads fail the restore, and staging stays stopped"
else
  fail "purge failure: $(cat "$work/out")"
fi
if STUB_PG_VERSION=150020 restore --yes "$backup"; then
  fail "a dump from a newer Postgres was restored"
else
  grep -q 'The backup is from Postgres 18 and staging runs Postgres 15' "$work/out" && ! grep -q 'create database' "$STUB_LOG" \
    && pass "a dump from a newer Postgres major version is refused before restoring" || fail "newer Postgres: $(cat "$work/out")"
fi
sed -i 's/"bucket": "uploads"/"bucket": "other"/' "$backup/MANIFEST.json"
(cd "$backup" && sha256sum postgres.dump uploads.tar.gz MANIFEST.json >SHA256SUMS)
if restore --yes "$backup"; then
  fail "uploads from another bucket were restored"
else
  grep -q 'staging uses uploads: set AWS_S3_BUCKET_NAME=other' "$work/out" && [ ! -s "$STUB_LOG" ] \
    && pass "a backup of another bucket is refused before anything runs" || fail "other bucket: $(cat "$work/out")"
fi
sed -i 's/"bucket": "other"/"bucket": "uploads"/' "$backup/MANIFEST.json"
(cd "$backup" && sha256sum postgres.dump uploads.tar.gz MANIFEST.json >SHA256SUMS)
# The backup's env file, if it was copied too: no shared secret may be production's.
printf 'SECRET_KEY=production-secret\nAGENT_BRIDGE_SECRET=shared-bridge-secret\n' >"$backup/env"
echo "AGENT_BRIDGE_SECRET=shared-bridge-secret" >>"$work/staging/.env"
if restore --yes "$backup"; then
  fail "a staging setup sharing AGENT_BRIDGE_SECRET with production went on"
else
  grep -q "Staging's AGENT_BRIDGE_SECRET is production's" "$work/out" && [ ! -s "$STUB_LOG" ] \
    && pass "a secret shared with the backup's env file (not only SECRET_KEY) is refused before anything runs" \
    || fail "shared AGENT_BRIDGE_SECRET: $(cat "$work/out")"
fi
rm -f "$backup/env"
write_env
sed -i 's|^STAGING_ALLOWED_CIDRS=.*|STAGING_ALLOWED_CIDRS="100.64.0.0/10 0.0.0.0/0"|' "$work/staging/.env"
if restore --yes "$backup"; then
  fail "an allowlist that lets everyone in was accepted"
else
  grep -q "must not let everyone in (0.0.0.0/0)" "$work/out" && [ ! -s "$STUB_LOG" ] \
    && pass "an allowlist of 0.0.0.0/0 is refused before anything runs" || fail "0.0.0.0/0: $(cat "$work/out")"
fi
write_env
if echo wrong | restore "$backup"; then
  fail "a restore went on without the hostname typed"
else
  grep -q 'Cancelled; nothing changed' "$work/out" && [ ! -s "$STUB_LOG" ] && pass "without --yes it asks for the hostname, and a wrong answer changes nothing" \
    || fail "confirmation: $(cat "$work/out")"
fi

exit "$status"
