#!/usr/bin/env bash
# Starts the e2e stack (e2e/stack/docker-compose.yml), waits until the app answers through the
# proxy, and seeds it. The seed's output (users, workspace, project, personal access tokens) is
# written to e2e/.auth/seed.json, which the Playwright specs read.
#
#   bash e2e/bin/stack-up.sh             # build missing images, start, seed
#   bash e2e/bin/stack-up.sh --build     # rebuild the API and chat gateway images first
#   bash e2e/bin/stack-up.sh --no-build  # use the images already loaded (CI builds them)
#
# The web bundle must already exist: pnpm install && pnpm turbo run build --filter=web
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
e2e="$(cd "$here/.." && pwd)"
repo="$(cd "$e2e/.." && pwd)"
base_url="${E2E_BASE_URL:-http://localhost:${E2E_PORT:-8080}}"
build_flag=""
case "${1:-}" in
  --build) build_flag="--build" ;;
  --no-build) build_flag="--no-build" ;;
  "") ;;
  *) echo "unknown option: $1" >&2; exit 2 ;;
esac

compose() {
  docker compose -f "$e2e/stack/docker-compose.yml" "$@"
}

web_build="${E2E_WEB_BUILD:-$repo/apps/web/build/client}"
if [ ! -f "$web_build/index.html" ]; then
  echo "No web bundle at $web_build. Build it first: pnpm turbo run build --filter=web" >&2
  exit 1
fi

# shellcheck disable=SC2086
compose up -d $build_flag

echo "Waiting for the API and the chat gateway at $base_url..."
ready=0
for _ in $(seq 1 180); do
  if [ "$(curl -s -o /dev/null -w '%{http_code}' "$base_url/api/instances/" || true)" = "200" ] \
    && [ "$(curl -s -o /dev/null -w '%{http_code}' "$base_url/chat/health" || true)" = "200" ] \
    && [ "$(curl -s -o /dev/null -w '%{http_code}' "$base_url/" || true)" = "200" ]; then
    ready=1
    break
  fi
  sleep 2
done
if [ "$ready" -ne 1 ]; then
  echo "The stack never became ready." >&2
  compose ps -a >&2
  compose logs --tail 60 migrator api chat-gateway proxy >&2 || true
  exit 1
fi

echo "Seeding..."
mkdir -p "$e2e/.auth"
output="$(compose exec -T api python manage.py shell <"$e2e/seed/seed.py")"
json="$(printf '%s\n' "$output" | sed -n 's/^E2E_SEED_JSON=//p' | tail -n 1)"
if [ -z "$json" ]; then
  echo "The seed printed no result:" >&2
  printf '%s\n' "$output" >&2
  exit 1
fi
printf '%s\n' "$json" >"$e2e/.auth/seed.json"
echo "Seeded; wrote $e2e/.auth/seed.json. The app is at $base_url."
