#!/usr/bin/env bash
# Deploys one build of the fork to staging and checks that it works.
#
#   staging-deploy.sh <commit or image tag>
#
# The images are the ones .github/workflows/build-hybrid.yml publishes, the same as
# production uses. A commit SHA (9 or more hex characters, or fewer if this checkout
# knows the commit) means the tag build-hybrid gives it by default, its first 9
# characters; anything else is taken as an image tag. If the images are not there, it
# says how to build them, and changes nothing.
#
# Then, in order: pull; stop the workers (no task runs against a half-migrated
# database); start the datastores; run migrations; start the API, then the workers and
# the services that call the API, then the web apps and the gateway; check that the
# anonymisation rules still cover the schema; and run the smoke check:
#   - the health endpoints, through the gateway over https;
#   - a sign-in as STAGING_ADMIN_EMAIL, and /api/users/me/ with that session;
#   - /api/v1/users/me/ and a workspace's projects with a personal access token made for
#     the check and deleted afterwards.
#
# APP_RELEASE in staging's .env is set to the new tag once the images are pulled. To go
# back, deploy the previous tag, which this prints. Migrations do not roll back.
#
#   --skip-smoke   deploy only
#   --smoke-only   only run the smoke check against what is running
set -euo pipefail

# shellcheck source-path=SCRIPTDIR source=staging-lib.sh
. "$(cd "$(dirname "$0")" && pwd)/staging-lib.sh"
require_commands docker flock

usage() {
  echo "usage: $0 [--skip-smoke | --smoke-only] <commit or image tag>" >&2
  exit 2
}

smoke=1
deploy=1
case "${1:-}" in
  --skip-smoke) smoke=0; shift ;;
  --smoke-only) deploy=0; shift ;;
esac
[ $# -eq 1 ] || { [ "$deploy" -eq 0 ] && [ $# -eq 0 ]; } || usage
ref="${1:-$APP_RELEASE}"

curl_image="curlimages/curl:8.23.0"
app_images=(api worker beat-worker migrator live space admin web mcp agent-bridge chat-gateway agent-runner)

# The image tag for a commit or tag the operator gave.
resolve_tag() {
  local ref="$1" sha
  if [[ "$ref" =~ ^[0-9a-f]{9,40}$ ]]; then
    echo "${ref:0:9}"
  elif [[ "$ref" =~ ^[0-9a-f]{4,8}$ ]] && sha="$(git -C "$repo_dir" rev-parse --verify -q "$ref^{commit}" 2>/dev/null)"; then
    echo "${sha:0:9}"
  elif [[ "$ref" =~ ^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$ ]]; then
    echo "$ref"
  else
    die "$ref is neither a commit SHA nor an image tag."
  fi
}

# Writes APP_RELEASE into the env file, keeping its mode.
set_release() {
  local tmp
  tmp="$(mktemp "$env_file.XXXXXX")"
  chmod 600 "$tmp"
  if grep -q '^APP_RELEASE=' "$env_file"; then
    sed "s/^APP_RELEASE=.*/APP_RELEASE=$1/" "$env_file" >"$tmp"
  else
    cat "$env_file" >"$tmp"
    echo "APP_RELEASE=$1" >>"$tmp"
  fi
  mv -f "$tmp" "$env_file"
}

wait_seconds="${STAGING_WAIT_SECONDS:-900}"
up() { compose up -d --wait --wait-timeout "$wait_seconds" "$@"; }

deploy_release() {
  local tag="$1" previous="$APP_RELEASE"
  echo "Pulling $IMAGE_REGISTRY/plane-*:$tag..."
  if ! APP_RELEASE="$tag" compose pull --quiet "${app_images[@]}"; then
    echo "Could not pull the images for $tag; staging is unchanged." >&2
    echo "Build them with build-hybrid (the run summary shows the tag), then deploy again:" >&2
    echo "  gh workflow run build-hybrid.yml -R Nexus-Link-Automated/nexus-operations --ref preview -f ref=<commit or branch>" >&2
    exit 1
  fi
  set_release "$tag"
  export APP_RELEASE="$tag"
  echo "APP_RELEASE: $previous -> $tag"
  previous_release="$previous"

  deploy_step="stopping the workers"
  compose stop worker beat-worker
  deploy_step="starting the datastores"
  up plane-db plane-redis plane-mq plane-minio mailpit
  deploy_step="running migrations"
  echo "Running migrations..."
  compose run --rm --no-deps migrator
  deploy_step="starting the API"
  up api
  deploy_step="starting the workers, live, mcp and the agent runner"
  up worker beat-worker live mcp agent-runner
  deploy_step="starting the agent bridge, chat gateway and web apps"
  up agent-bridge chat-gateway space admin web
  deploy_step="starting the gateway"
  up gateway
  deploy_step=""

  # A new feature's secret column would be copied from production at the next refresh.
  if ! anonymise "$db" check >/dev/null 2>"$work/anon-check"; then
    echo "WARNING: the anonymisation rules do not cover this commit's schema. The next" >&2
    echo "staging-restore.sh will refuse to run until anonymise/rules.sql covers:" >&2
    grep -v '^NOTICE' "$work/anon-check" >&2 || true
  fi
  echo "Deployed $tag. To go back: $0 $previous"
}

# --- Smoke check ---------------------------------------------------------------------
# curl runs in the gateway's network namespace, so it reaches staging the way a browser
# does (https, the public hostname, the gateway's routes) from 127.0.0.1, which the
# gateway always allows. Headers with secrets go in files, never on a command line.
failures=0
pass() { echo "PASS  $1"; }
fail() { echo "FAIL  $1"; failures=$((failures + 1)); }

# http <method> <path> [curl args...]: prints the status code; the body is in $work/body.
http() {
  local method="$1" path="$2"
  shift 2
  docker run --rm --network "container:$gateway_container" --user "$(id -u):$(id -g)" \
    -v "$work:/work" "$curl_image" \
    -s -o /work/body -w '%{http_code}' --max-time 30 \
    --resolve "$APP_DOMAIN:443:127.0.0.1" ${cacert:+--cacert /work/ca.crt} \
    -b /work/cookies -c /work/cookies -X "$method" "$@" "https://$APP_DOMAIN$path" || echo 000
}

expect() {
  local name="$1" want="$2" got="$3"
  if [[ "$got" =~ ^($want)$ ]]; then pass "$name"; else fail "$name (HTTP $got, wanted $want)"; fi
}

# Runs Python in the API container: prints a PAT for the staging admin and a workspace slug.
pat_script='
import os
from datetime import timedelta
from django.utils import timezone
from plane.db.models import APIToken, User, WorkspaceMember
user = User.objects.get(email=os.environ["STAGING_ADMIN_EMAIL"].strip().lower())
token = APIToken.objects.create(user=user, label="staging-deploy smoke check", expired_at=timezone.now() + timedelta(minutes=15))
member = WorkspaceMember.objects.filter(member=user, is_active=True).select_related("workspace").first()
print("TOKEN", token.token)
print("SLUG", member.workspace.slug if member else "")
'
drop_pat_script='
from plane.db.models import APIToken
APIToken.all_objects.filter(label="staging-deploy smoke check").delete()
'

smoke_check() {
  local status csrf token slug location
  gateway_container="$(compose ps -q gateway)"
  [ -n "$gateway_container" ] || { fail "the gateway is running"; return; }
  cacert=""
  if [ "$STAGING_TLS" = "internal" ]; then
    compose exec -T gateway cat /data/caddy/pki/authorities/local/root.crt >"$work/ca.crt"
    cacert=1
  fi
  : >"$work/cookies"

  # The first request may wait for a certificate.
  for _ in $(seq 1 30); do
    status="$(http GET /)"
    [ "$status" = 000 ] || break
    sleep 2
  done
  if [ "$status" = 200 ] && grep -qi '<html' "$work/body"; then pass "web: / serves the app"; else fail "web: / serves the app (HTTP $status)"; fi
  expect "api: /api/instances/" 200 "$(http GET /api/instances/)"
  expect "live: /live/health" 200 "$(http GET /live/health)"
  expect "agent bridge: /agents/health" 200 "$(http GET /agents/health)"
  expect "chat gateway: /chat/health" 200 "$(http GET /chat/health)"
  expect "admin: /god-mode/" 200 "$(http GET /god-mode/)"
  expect "space: /spaces/" 200 "$(http GET /spaces/)"
  expect "uploads: MinIO refuses an anonymous listing" 403 "$(http GET /uploads/)"
  expect "mcp: /mcp wants a token" 401 "$(http POST /mcp -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' --data '{}')"
  expect "mailpit: needs the password" 401 "$(http GET /__mailpit/)"
  printf 'user = "%s:%s"\n' "${MAILPIT_UI_USER:-staging}" "${MAILPIT_UI_PASSWORD:-}" >"$work/mailpit.cfg"
  expect "mailpit: opens with the password" 200 "$(http GET /__mailpit/ -K /work/mailpit.cfg)"

  # Sign in as the staging admin, as the web app does.
  http GET /auth/get-csrf-token/ >/dev/null
  csrf="$(sed -n 's/.*"csrf_token" *: *"\([^"]*\)".*/\1/p' "$work/body")"
  {
    printf 'csrfmiddlewaretoken=%s&' "$csrf"
    printf 'email=%s&' "$(jq -rn --arg v "$STAGING_ADMIN_EMAIL" '$v|@uri')"
    printf 'password=%s' "$(jq -rn --arg v "$STAGING_ADMIN_PASSWORD" '$v|@uri')"
  } >"$work/signin"
  status="$(http POST /auth/sign-in/ -H "Origin: https://$APP_DOMAIN" -H "Referer: https://$APP_DOMAIN/" \
    -H 'Content-Type: application/x-www-form-urlencoded' --data-binary @/work/signin -D /work/headers)"
  location="$(sed -n 's/^[Ll]ocation: *//p' "$work/headers" | tr -d '\r')"
  if [ "$status" = 302 ] && [[ "$location" != *error_code* ]] && grep -q 'session-id' "$work/cookies"; then
    pass "auth: the staging admin signs in"
  else
    fail "auth: the staging admin signs in (HTTP $status, to ${location:-nowhere})"
  fi
  status="$(http GET /api/users/me/)"
  if [ "$status" = 200 ] && jq -e --arg e "$STAGING_ADMIN_EMAIL" '.email == ($e | ascii_downcase)' "$work/body" >/dev/null 2>&1; then
    pass "auth: the session is accepted"
  else
    fail "auth: the session is accepted (HTTP $status)"
  fi
  : >"$work/cookies"

  # A personal access token, made for this check and deleted afterwards.
  if ! compose exec -T -e STAGING_ADMIN_EMAIL api python manage.py shell -c "$pat_script" >"$work/pat" 2>"$work/pat.err"; then
    fail "api: make a token for the check ($(tail -n 1 "$work/pat.err"))"
    return
  fi
  token="$(sed -n 's/^TOKEN //p' "$work/pat" | tr -d '\r')"
  slug="$(sed -n 's/^SLUG //p' "$work/pat" | tr -d '\r')"
  printf 'X-API-Key: %s\n' "$token" >"$work/pat-header"
  status="$(http GET /api/v1/users/me/ -H @/work/pat-header)"
  if [ "$status" = 200 ] && jq -e --arg e "$STAGING_ADMIN_EMAIL" '.email == ($e | ascii_downcase)' "$work/body" >/dev/null 2>&1; then
    pass "api: a personal access token is accepted"
  else
    fail "api: a personal access token is accepted (HTTP $status)"
  fi
  if [ -n "$slug" ]; then
    expect "api: list a workspace's projects with the token" 200 "$(http GET "/api/v1/workspaces/$slug/projects/" -H @/work/pat-header)"
  else
    echo "SKIP  api: the staging admin is in no workspace (restore a backup first)"
  fi
  status="$(http GET /api/v1/users/me/ -H 'X-API-Key: plane_api_not_a_real_token')"
  expect "api: a wrong token is refused" 401 "$status"
}

drop_pat() {
  compose exec -T api python manage.py shell -c "$drop_pat_script" >/dev/null 2>&1 \
    || echo "Warning: could not delete the smoke check's token; it expires in 15 minutes." >&2
}

work="$(mktemp -d)"
deploy_step=""
previous_release=""
cleanup() {
  local status=$?
  if [ "$status" -ne 0 ] && [ -n "$deploy_step" ]; then
    echo "Deploy FAILED while $deploy_step; staging may be partly stopped." >&2
    echo "Logs: docker compose -p $COMPOSE_PROJECT logs <service>. To go back: $0 $previous_release" >&2
    echo "(migrations that ran stay applied)." >&2
  fi
  [ "$smoke" -eq 0 ] || [ ! -f "$work/pat" ] || drop_pat
  rm -rf "$work"
}
trap cleanup EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

db="${POSTGRES_DB:-plane}"
take_lock
if [ "$deploy" -eq 1 ]; then
  tag="$(resolve_tag "$ref")"
  deploy_release "$tag"
fi
if [ "$smoke" -eq 1 ]; then
  require_commands jq
  echo "Smoke check of https://$APP_DOMAIN ($APP_RELEASE):"
  smoke_check
  if [ "$failures" -gt 0 ]; then
    echo "$failures smoke check(s) failed. Logs: docker compose -p $COMPOSE_PROJECT logs <service>" >&2
    exit 1
  fi
  echo "All smoke checks passed."
fi
