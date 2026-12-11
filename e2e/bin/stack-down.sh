#!/usr/bin/env bash
# Stops the e2e stack and deletes its data (it lives in tmpfs anyway) and the seed output.
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
e2e="$(cd "$here/.." && pwd)"

docker compose -f "$e2e/stack/docker-compose.yml" down -v --remove-orphans
rm -rf "$e2e/.auth"
