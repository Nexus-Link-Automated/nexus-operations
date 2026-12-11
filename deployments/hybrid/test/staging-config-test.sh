#!/usr/bin/env bash
# Checks the staging kit's configuration without starting staging:
#   - generate-env.sh writes a usable .env and refuses bad input;
#   - `docker compose config` on vps/ plus the staging overlay: the services, the
#     published ports, the memory limits, Mailpit's network, and that production
#     settings in the env file (SMTP, webhooks, GitHub App, AI keys) do not reach the apps;
#   - `caddy validate` on the staging Caddyfile, then the real gateway in a throwaway
#     container: who gets 403, the Mailpit password, the redirects, the internal port.
# Needs docker; runs a Caddy container for a few seconds and nothing else.
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
hybrid="$(cd "$here/.." && pwd)"
staging="$hybrid/staging"
caddy_image="caddy:2.11.8-alpine"
curl_image="curlimages/curl:8.23.0"

for tool in docker jq; do
  command -v "$tool" >/dev/null || { echo "SKIP: $tool is not installed"; exit 0; }
done
docker info >/dev/null 2>&1 || { echo "SKIP: the docker daemon is not reachable"; exit 0; }

work="$(mktemp -d)"
gateway=""
cleanup() {
  [ -z "$gateway" ] || docker rm -f "$gateway" >/dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT

status=0
pass() { echo "PASS  $1"; }
fail() { echo "FAIL  $1"; status=1; }

# --- generate-env.sh ---------------------------------------------------------------
gen() { STAGING_ENV_FILE="$work/.env" "$staging/generate-env.sh" "$@" >"$work/out" 2>&1; }
if gen --domain staging.example.test --release abc123def --tls internal --allow "100.64.0.0/10 203.0.113.7/32" \
  && [ "$(stat -c %a "$work/.env")" = 600 ]; then
  pass "generate-env.sh writes a .env readable only by its owner"
else
  fail "generate-env.sh failed: $(cat "$work/out")"
fi
# shellcheck disable=SC1091
if (set -a && . "$work/.env" && [[ "$MAILPIT_UI_PASSWORD_HASH" == \$2a\$* ]] && [ ${#SECRET_KEY} -eq 64 ] \
  && [ "$STAGING_ALLOWED_CIDRS" = "100.64.0.0/10 203.0.113.7/32" ] && [ -z "$STAGING_GITHUB_APP_ID$STAGING_LLM_API_KEY" ]); then
  pass "the .env parses as shell, with a bcrypt Mailpit hash, fresh secrets and no GitHub App or AI key"
else
  fail "the generated .env is wrong"
fi
if gen --domain staging.example.test --release abc123def --tls internal --allow 10.0.0.0/8; then
  fail "generate-env.sh replaced an existing .env"
else
  pass "generate-env.sh refuses to replace an existing .env"
fi
bad=0
for args in "--domain a.test --release x --tls internal" \
  "--domain a.test --release x --tls nope --allow 10.0.0.0/8" \
  "--domain https://a.test --release x --tls internal --allow 10.0.0.0/8" \
  "--domain a.test --release feat/x --tls internal --allow 10.0.0.0/8" \
  "--domain a.test --release x --tls internal --allow 10.0.0.0/8;rm" \
  "--domain a.test --release x --tls internal --allow 0.0.0.0/0" \
  "--domain a.test --release x --tls internal --allow ::/0"; do
  # shellcheck disable=SC2086
  if STAGING_ENV_FILE="$work/other.env" "$staging/generate-env.sh" $args >/dev/null 2>&1; then
    bad=1
    echo "      accepted: $args"
  fi
done
rm -f "$work/other.env"
if [ "$bad" -eq 0 ]; then pass "generate-env.sh refuses missing or malformed arguments"; else fail "generate-env.sh accepted bad arguments"; fi
cp "$work/.env" "$work/env.before"
sed -i '/^VALKEY_PASSWORD=/d' "$work/.env"
if STAGING_ENV_FILE="$work/.env" "$staging/generate-env.sh" --add-missing >"$work/out" 2>&1 \
  && grep -q '^Added VALKEY_PASSWORD' "$work/out" && [ "$(grep -c '^AGENT_BRIDGE_SECRET=' "$work/.env")" = 1 ] \
  && grep -q "^SECRET_KEY=$(sed -n 's/^SECRET_KEY=//p' "$work/env.before")\$" "$work/.env"; then
  pass "generate-env.sh --add-missing adds what is missing and changes nothing else"
else
  fail "generate-env.sh --add-missing: $(cat "$work/out")"
fi

# --- docker compose config ---------------------------------------------------------
# Production values someone might paste in. None of them may reach a service.
cat >>"$work/.env" <<'EOF'
EMAIL_HOST=smtp.production.example
EMAIL_HOST_PASSWORD=production-smtp-password
WEBHOOK_ALLOWED_HOSTS=intranet.example
WEBHOOK_ALLOWED_IPS=10.0.0.0/8
GITHUB_APP_ID=999999
GITHUB_APP_PRIVATE_KEY=production-github-key
LLM_API_KEY=production-llm-key
OPENAI_API_KEY=production-openai-key
ANTHROPIC_API_KEY=production-anthropic-key
GOOGLE_CLIENT_SECRET=production-google-secret
GITHUB_APP_WEBHOOK_SECRET=production-github-webhook-secret
INBOUND_IMAP_ALLOWED_HOSTS=imap.intranet.example
EOF
compose_config() {
  docker compose -p nexus-staging --env-file "$work/.env" \
    -f "$hybrid/vps/docker-compose.yml" -f "$staging/docker-compose.staging.yml" config --format json
}
if compose_config >"$work/config.json" 2>"$work/out"; then
  pass "docker compose config parses vps/ with the staging overlay"
else
  fail "docker compose config: $(cat "$work/out")"
  exit 1
fi
cfg() { jq -r "$1" "$work/config.json"; }

[ "$(cfg .name)" = nexus-staging ] && pass "the project is nexus-staging, apart from production's volumes" \
  || fail "the project name is $(cfg .name)"
want="admin agent-bridge agent-runner api beat-worker chat-gateway gateway live mailpit mcp migrator plane-db plane-minio plane-mq plane-redis space web worker"
[ "$(cfg '.services | keys | join(" ")')" = "$want" ] && pass "all of production's services, plus web and mailpit" \
  || fail "services: $(cfg '.services | keys | join(" ")')"
[ "$(cfg '[.services | to_entries[] | select(.value.ports) | .key] | join(" ")')" = gateway ] \
  && [ "$(cfg '[.services.gateway.ports[] | "\(.published)/\(.protocol)"] | sort | join(" ")')" = "443/tcp 443/udp 80/tcp" ] \
  && pass "only the gateway publishes ports, 80 and 443" \
  || fail "published ports: $(cfg '[.services | to_entries[] | select(.value.ports) | {(.key): .value.ports}]')"
[ -z "$(cfg '[.services | to_entries[] | select(.value.mem_limit == null) | .key] | join(" ")')" ] \
  && pass "every service has a memory limit" \
  || fail "no memory limit: $(cfg '[.services | to_entries[] | select(.value.mem_limit == null) | .key] | join(" ")')"
limits_mb="$(cfg '[.services | to_entries[] | select(.key != "migrator") | .value.mem_limit | tonumber] | add / 1048576 | floor')"
echo "      memory limits of the long-running services add up to ${limits_mb} MiB"
[ "$(cfg '.services.mailpit.networks | keys | join(" ")')" = data ] && pass "Mailpit is only on the data network, which has no route out" \
  || fail "Mailpit's networks: $(cfg '.services.mailpit.networks | keys')"
[ "$(cfg '.networks.data.internal')" = true ] || fail "the data network is not internal"

leaks=""
for service in api worker beat-worker migrator; do
  env_json="$(cfg ".services[\"$service\"].environment")"
  for pair in EMAIL_HOST=mailpit EMAIL_PORT=1025 EMAIL_HOST_USER= EMAIL_HOST_PASSWORD= EMAIL_USE_TLS=0 \
    WEBHOOK_ALLOWED_HOSTS= WEBHOOK_ALLOWED_IPS= GITHUB_APP_ID= GITHUB_APP_PRIVATE_KEY= GITHUB_APP_PRIVATE_KEY_PATH= \
    LLM_API_KEY= OPENAI_API_KEY= ANTHROPIC_API_KEY= GOOGLE_CLIENT_SECRET= GITHUB_CLIENT_SECRET= \
    GITHUB_APP_WEBHOOK_SECRET= INBOUND_IMAP_ALLOWED_HOSTS=; do
    key="${pair%%=*}"
    [ "$(jq -r --arg k "$key" '.[$k] // "UNSET"' <<<"$env_json")" = "${pair#*=}" ] || leaks="$leaks $service:$key"
  done
done
[ -z "$leaks" ] && pass "SMTP, webhook, GitHub App, AI and OAuth settings come from the overlay, not the env file" \
  || fail "settings not pinned by the overlay:$leaks"
[ "$(cfg '.services.mcp.environment.PLANE_INTERNAL_BASE_URL')" = http://gateway:8081 ] \
  && pass "the MCP server calls Plane through the gateway's internal port" || fail "mcp's PLANE_INTERNAL_BASE_URL"
[ "$(cfg '[.services.gateway.volumes[].target] | sort | join(" ")')" = "/data /etc/caddy/Caddyfile" ] \
  && cfg '.services.gateway.volumes[] | select(.target == "/etc/caddy/Caddyfile") | .source' | grep -q '/staging/Caddyfile$' \
  && pass "the gateway runs the staging Caddyfile, not production's" || fail "gateway volumes: $(cfg '.services.gateway.volumes')"

# --- Caddy ---------------------------------------------------------------------------
caddy_env=(-e APP_DOMAIN=staging.example.test -e STAGING_TLS=internal -e BUCKET_NAME=uploads -e MAILPIT_UI_USER=staging)
caddy_env+=(-e "MAILPIT_UI_PASSWORD_HASH=$(sed -n "s/^MAILPIT_UI_PASSWORD_HASH='\(.*\)'$/\1/p" "$work/.env")")
mailpit_password="$(sed -n 's/^MAILPIT_UI_PASSWORD=//p' "$work/.env")"
if docker run --rm "${caddy_env[@]}" -e "STAGING_ALLOWED_CIDRS=100.64.0.0/10" -v "$staging/Caddyfile:/etc/caddy/Caddyfile:ro" \
  "$caddy_image" caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >"$work/out" 2>&1; then
  pass "caddy validate accepts the staging Caddyfile"
else
  fail "caddy validate: $(tail -n 5 "$work/out")"
fi

# The real gateway on a network of its own. Requests come from a curl container on the
# same network, whose address is allowed or not depending on the run.
net="staging-config-test-$$"
docker network create "$net" >/dev/null
subnet="$(docker network inspect -f '{{(index .IPAM.Config 0).Subnet}}' "$net")"
gateway_run() {
  [ -z "$gateway" ] || docker rm -f "$gateway" >/dev/null
  gateway="$(docker run -d --network "$net" "${caddy_env[@]}" -e "STAGING_ALLOWED_CIDRS=$1" \
    -v "$staging/Caddyfile:/etc/caddy/Caddyfile:ro" "$caddy_image")"
  for _ in $(seq 1 50); do
    docker exec "$gateway" wget -q -O /dev/null http://127.0.0.1:8081/__gateway/health 2>/dev/null && return 0
    sleep 0.2
  done
  echo "the gateway did not start: $(docker logs "$gateway" 2>&1 | tail -n 5)"
  return 1
}
gateway_ip() { docker inspect -f "{{(index .NetworkSettings.Networks \"$net\").IPAddress}}" "$gateway"; }
# code <url> [curl args]: the status code, from a client on the test network.
code() {
  local url="$1"
  shift
  docker run --rm --network "$net" "$curl_image" -sk -o /dev/null -w '%{http_code}' --max-time 10 \
    --resolve "staging.example.test:443:$(gateway_ip)" --resolve "staging.example.test:80:$(gateway_ip)" "$@" "$url" || true
}
check_code() {
  local name="$1" want="$2" got="$3"
  if [ "$got" = "$want" ]; then pass "$name"; else fail "$name (HTTP $got, wanted $want)"; fi
}
cleanup_net() { docker network rm "$net" >/dev/null 2>&1 || true; }
trap 'cleanup; cleanup_net' EXIT

if gateway_run "203.0.113.0/24"; then
  check_code "an address outside STAGING_ALLOWED_CIDRS gets 403 for the app" 403 "$(code https://staging.example.test/)"
  check_code "... and for the API" 403 "$(code https://staging.example.test/api/instances/)"
  check_code "... and for uploads" 403 "$(code https://staging.example.test/uploads/x)"
  check_code "... and for Mailpit, even with its password" 403 \
    "$(code https://staging.example.test/__mailpit/ -u "staging:$mailpit_password")"
  # Single-path handles (/live/*, /spaces/*, /god-mode/*) sort before named matchers in
  # Caddy, so check that the allowlist still comes first for every route.
  outsider_codes=""
  for path in /live/health /chat/ws /chat/health /mcp /agents/acp /spaces/ /god-mode/ /static/x /auth/sign-in/; do
    outsider_codes="$outsider_codes $path=$(code "https://staging.example.test$path" -H 'Connection: Upgrade' -H 'Upgrade: websocket')"
  done
  [ "$outsider_codes" = " /live/health=403 /chat/ws=403 /chat/health=403 /mcp=403 /agents/acp=403 /spaces/=403 /god-mode/=403 /static/x=403 /auth/sign-in/=403" ] \
    && pass "... and for live, the chat and agent websockets, mcp, spaces, god-mode, static and auth" \
    || fail "outsiders got:$outsider_codes"
  check_code "... though the trailing-slash redirects still answer" 301 "$(code https://staging.example.test/god-mode)"
  check_code "plain http redirects to https" 308 "$(code http://staging.example.test/)"
  if docker exec "$gateway" wget -q -O - http://127.0.0.1:8081/__gateway/health 2>/dev/null | grep -qx ok; then
    pass "the internal port answers the healthcheck"
  else
    fail "the internal port does not answer the healthcheck"
  fi
  # The smoke check's path: from the gateway's own network namespace, over loopback.
  loopback="$(docker run --rm --network "container:$gateway" "$curl_image" -sk -o /dev/null -w '%{http_code}' --max-time 10 \
    --resolve staging.example.test:443:127.0.0.1 https://staging.example.test/__mailpit/ || true)"
  check_code "loopback is always allowed (staging-deploy.sh's smoke check)" 401 "$loopback"
fi
if gateway_run "$subnet 100.64.0.0/10"; then
  check_code "an allowed address reaches the routes (502: no backend here)" 502 "$(code https://staging.example.test/api/instances/)"
  check_code "the web bundle is the fallback route (502: no backend here)" 502 "$(code https://staging.example.test/some/deep/link)"
  check_code "Mailpit asks for a password" 401 "$(code https://staging.example.test/__mailpit/)"
  check_code "Mailpit refuses a wrong password" 401 "$(code https://staging.example.test/__mailpit/ -u staging:wrong)"
  check_code "Mailpit opens with the password (502: no Mailpit here)" 502 \
    "$(code https://staging.example.test/__mailpit/ -u "staging:$mailpit_password")"
  check_code "/api/internal is not reachable from outside" 404 "$(code https://staging.example.test/api/internal/agent-sessions/)"
fi

exit "$status"
