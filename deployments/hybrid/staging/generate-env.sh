#!/usr/bin/env bash
# Writes deployments/hybrid/staging/.env for a staging host, with fresh random secrets.
# Refuses to replace an existing file. Never copy production's .env here: staging must
# not hold production's SECRET_KEY, SMTP password, GitHub App or AI keys.
#
#   generate-env.sh --domain <staging hostname> --release <image tag> \
#     --tls <internal|acme email> --allow "<cidr> [<cidr>...]" [--registry <registry>]
#
# --tls internal uses Caddy's own CA (a host on a tailnet or private network); an email
# address gets a Let's Encrypt certificate, which needs the hostname in public DNS and
# ports 80 and 443 reachable. --allow lists who may open staging at all.
#
# --add-missing appends settings a newer staging kit needs, and never changes a value.
set -euo pipefail

usage() {
  echo "usage: $0 --domain <hostname> --release <tag> --tls <internal|email> --allow \"<cidr>...\" [--registry <registry>]" >&2
  echo "       $0 --add-missing" >&2
  exit 2
}

domain=""
release=""
tls=""
allow=""
registry="ghcr.io/nexus-link-automated"
add_missing=0
while [ $# -gt 0 ]; do
  case "$1" in
    --domain) domain="${2:-}"; shift 2 ;;
    --release) release="${2:-}"; shift 2 ;;
    --tls) tls="${2:-}"; shift 2 ;;
    --allow) allow="${2:-}"; shift 2 ;;
    --registry) registry="${2:-}"; shift 2 ;;
    --add-missing) add_missing=1; shift ;;
    *) usage ;;
  esac
done

here="$(cd "$(dirname "$0")" && pwd)"
env_file="${STAGING_ENV_FILE:-$here/.env}"
caddy_image="caddy:2.11.8-alpine"

# Hex only, so the values are safe inside DATABASE_URL, AMQP_URL and REDIS_URL.
secret() { openssl rand -hex "$1"; }

# Caddy's basic_auth wants a bcrypt hash. The password reaches caddy on stdin.
hash_password() {
  printf '%s\n' "$1" | docker run --rm -i "$caddy_image" caddy hash-password | tail -n 1
}

umask 077

# Settings added after the first staging kit, each safe to add with a fresh value.
added_settings() {
  echo "AGENT_BRIDGE_SECRET=$(secret 32)"
  echo "AGENT_RUNNER_SECRET=$(secret 32)"
  echo "VALKEY_PASSWORD=$(secret 32)"
}

if [ "$add_missing" -eq 1 ]; then
  [ -z "$domain$release$tls$allow" ] || usage
  [ -e "$env_file" ] || { echo "$env_file does not exist; run without --add-missing first." >&2; exit 1; }
  added=0
  while IFS= read -r line; do
    key="${line%%=*}"
    if ! grep -q "^$key=" "$env_file"; then
      printf '%s\n' "$line" >>"$env_file"
      echo "Added $key."
      added=1
    fi
  done < <(added_settings)
  [ "$added" -eq 1 ] || echo "Nothing to add."
  exit 0
fi

if [ -z "$domain" ] || [ -z "$release" ] || [ -z "$tls" ] || [ -z "$allow" ]; then usage; fi
[[ "$domain" =~ ^[A-Za-z0-9.-]+$ ]] || { echo "--domain must be a bare hostname." >&2; exit 1; }
[[ "$release" =~ ^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$ ]] || { echo "--release must be an image tag." >&2; exit 1; }
case "$tls" in internal | *@*.*) ;; *) echo "--tls must be internal or an email address." >&2; exit 1 ;; esac
[[ "$allow" =~ ^[0-9A-Fa-f.:/\ ]+$ ]] || { echo "--allow must be CIDRs separated by spaces." >&2; exit 1; }
for cidr in $allow; do
  case "$cidr" in */0) echo "--allow must not let everyone in ($cidr)." >&2; exit 1 ;; esac
done
if [ -e "$env_file" ]; then
  echo "$env_file already exists; leaving it untouched." >&2
  exit 1
fi

mailpit_password="$(secret 16)"
mailpit_hash="$(hash_password "$mailpit_password")"
[[ "$mailpit_hash" == \$2* ]] || { echo "Could not hash the Mailpit password with $caddy_image." >&2; exit 1; }

cat >"$env_file" <<EOF
# Staging only. Never copy values from production's .env into this file.
APP_DOMAIN=$domain
IMAGE_REGISTRY=$registry
APP_RELEASE=$release

# The gateway's certificate: internal, or the ACME account email.
STAGING_TLS=$tls
# Who may open staging at all (space-separated CIDRs).
STAGING_ALLOWED_CIDRS="$allow"

# The instance admin staging-restore.sh creates after each refresh, and the account
# staging-deploy.sh's smoke check signs in with.
STAGING_ADMIN_EMAIL=admin@staging.invalid
STAGING_ADMIN_PASSWORD=$(secret 16)

# Mailpit, at https://$domain/__mailpit/. The hash is single-quoted because it holds \$.
MAILPIT_UI_USER=staging
MAILPIT_UI_PASSWORD=$mailpit_password
MAILPIT_UI_PASSWORD_HASH='$mailpit_hash'

POSTGRES_USER=plane
POSTGRES_DB=plane
POSTGRES_PASSWORD=$(secret 32)

RABBITMQ_USER=plane
RABBITMQ_VHOST=plane
RABBITMQ_PASSWORD=$(secret 32)

AWS_REGION=
AWS_ACCESS_KEY_ID=$(secret 16)
AWS_SECRET_ACCESS_KEY=$(secret 32)
AWS_S3_BUCKET_NAME=uploads
FILE_SIZE_LIMIT=5242880

SECRET_KEY=$(secret 32)
LIVE_SERVER_SECRET_KEY=$(secret 32)

$(added_settings)
AGENT_SESSION_TOKEN_TTL_MINUTES=120
AGENT_RUNNER_CPUS=1
AGENT_RUNNER_MEMORY=1g
AGENT_RUNNER_PIDS=512
# Its own bridge name, so staging can share a host with another stack.
AGENTS_BRIDGE_NAME=br-nxstg-agents

GUNICORN_WORKERS=1
API_KEY_RATE_LIMIT=60/minute

# Staging's own GitHub App and AI keys, if it should have any. Empty turns them off.
STAGING_GITHUB_APP_ID=
STAGING_GITHUB_APP_SLUG=
STAGING_GITHUB_APP_PRIVATE_KEY=
STAGING_GITHUB_APP_ALLOWED_OWNERS=
STAGING_GITHUB_APP_WEBHOOK_SECRET=
STAGING_LLM_PROVIDER=
STAGING_LLM_MODEL=
STAGING_LLM_API_KEY=
EOF

echo "Wrote $env_file (mode 600)."
echo "Mailpit: https://$domain/__mailpit/ as staging, password in MAILPIT_UI_PASSWORD."
