#!/usr/bin/env bash
# Runs the staging refresh's database part for real, against the API test stack:
#
#  1. a database with the API's full schema, seeded with a row in every table the
#     anonymisation handles (staging-anonymise-seed.sql);
#  2. a backup of it, made by vps/backup.sh;
#  3. staging-restore.sh --db-only into another database, then checks that every
#     secret and personal detail is gone while the content is unchanged, and that
#     running the rules again changes nothing;
#  4. the check for sensitive-looking columns that no rule covers: a refresh fails on a
#     new one and leaves nothing behind, and passes once the column is allowlisted;
#  5. the uploads: a volume archive made by one MinIO restored into another with other
#     root credentials (a throwaway compose project, as staging's is), then the profile
#     photos and exports whose rows the anonymisation deletes are deleted from it.
#
# The feature tables that preview does not have yet (automations, inbound intake, GitHub
# link-back) are created by the seed in their migrations' shape. Point
# STAGING_TEST_SCHEMA_DB at a database migrated on such a branch to run against the real
# tables (SKIP_UPLOADS=1 for just the database part).
#
# Start the test stack first:
#   docker compose -p nexustest -f docker-compose-test.yml up -d test-db test-minio
# STAGING_TEST_SCHEMA_DB names a database in test-db that already has the migrations
# applied, to copy instead of migrating one with the api-tests image (which takes a few
# minutes). COMPOSE_PROJECT_NAME names another test stack project; SKIP_UPLOADS=1 skips 5.
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
hybrid="$(cd "$here/.." && pwd)"
vps="$hybrid/vps"
staging="$hybrid/staging"
repo="$(cd "$hybrid/../.." && pwd)"
project="${COMPOSE_PROJECT_NAME:-nexustest}"

for tool in docker jq; do
  command -v "$tool" >/dev/null || { echo "SKIP: $tool is not installed"; exit 0; }
done
docker info >/dev/null 2>&1 || { echo "SKIP: the docker daemon is not reachable"; exit 0; }
[ -f "$repo/apps/api/.env" ] || { echo "SKIP: apps/api/.env is missing (run ./setup.sh); the test stack's compose file needs it"; exit 0; }
test_compose=(docker compose -p "$project" -f "$repo/docker-compose-test.yml")
db_container="$("${test_compose[@]}" ps -q test-db 2>/dev/null || true)"
minio_container="$("${test_compose[@]}" ps -q test-minio 2>/dev/null || true)"
if [ -z "$db_container" ] || [ -z "$minio_container" ]; then
  echo "SKIP: test-db and test-minio of compose project $project are not running"
  exit 0
fi

suffix="$$$RANDOM"
src_db="staging_e2e_src_$suffix"
dst_db="staging_e2e_dst_$suffix"
dst2_db="staging_e2e_dst2_$suffix"
bucket="staging-e2e-$suffix"
uploads_project="nexus-staging-e2e-$suffix"
work="$(mktemp -d)"
cleanup() {
  local name
  for name in "$src_db" "$dst_db" "$dst2_db" "${dst2_db}_x" "${dst2_db}_y"; do
    docker exec "$db_container" psql -U plane -d postgres -qc "drop database if exists $name with (force)" >/dev/null 2>&1 || true
  done
  docker exec "$minio_container" sh -c \
    'export MC_HOST_t="http://$MINIO_ROOT_USER:$MINIO_ROOT_PASSWORD@127.0.0.1:9000"; mc rb --force "t/$1" >/dev/null' sh "$bucket" 2>/dev/null || true
  [ ! -f "$work/uploads-compose.yml" ] \
    || docker compose -p "$uploads_project" -f "$work/uploads-compose.yml" down -v >/dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT

status=0
pass() { echo "PASS  $1"; }
fail() { echo "FAIL  $1"; status=1; }
q() { docker exec "$db_container" psql -X -A -t -q -v ON_ERROR_STOP=1 -U plane -d "$1" -c "$2"; }
psql_in() { docker exec -i "$db_container" psql -X -q -v ON_ERROR_STOP=1 -U plane -d "$1"; }
exists_db() { [ -n "$(q postgres "select 1 from pg_database where datname = '$1'")" ]; }

# --- 1. A database with the full schema, seeded --------------------------------------
if [ -n "${STAGING_TEST_SCHEMA_DB:-}" ]; then
  docker exec "$db_container" createdb -U plane -T "$STAGING_TEST_SCHEMA_DB" "$src_db"
else
  echo "Migrating a database with the api-tests image..."
  docker exec "$db_container" createdb -U plane "$src_db"
  "${test_compose[@]}" run --rm --no-deps -e "POSTGRES_DB=$src_db" \
    -e "DATABASE_URL=postgresql://plane:plane@test-db:5432/$src_db" api-tests python manage.py migrate --noinput >"$work/migrate.log" 2>&1 \
    || { echo "FAIL  migrating the database: $(tail -n 20 "$work/migrate.log")"; exit 1; }
fi
psql_in "$src_db" <"$here/staging-anonymise-seed.sql" >/dev/null
echo "      seeded $src_db: $(q "$src_db" "select count(*) from information_schema.tables where table_schema = 'public'") tables"

# --- 2. A backup of it, made by backup.sh --------------------------------------------
docker exec "$minio_container" sh -c \
  'export MC_HOST_t="http://$MINIO_ROOT_USER:$MINIO_ROOT_PASSWORD@127.0.0.1:9000"; mc mb "t/$1" >/dev/null && echo avatar | mc pipe "t/$1/a/avatar.png" >/dev/null' sh "$bucket"
# The backup's own env file, as production's would be.
printf 'SECRET_KEY=production-secret-key\n' >"$work/prod.env"
backup() {
  ENV_FILE="$work/prod.env" BACKUP_DIR="$work/backups" COMPOSE_PROJECT="$project" COMPOSE_FILES="-f $repo/docker-compose-test.yml" \
    BACKUP_DB_SERVICE=test-db BACKUP_MINIO_SERVICE=test-minio BACKUP_PG_DB="$src_db" BACKUP_UPLOADS_METHOD=mirror \
    BACKUP_UPLOADS_BUCKET="$bucket" BACKUP_WORKSPACES_SERVICE=none BACKUP_MIN_FREE_MB=64 BACKUP_STAMP="$1" \
    "$vps/backup.sh" >"$work/backup.out" 2>&1
}
if backup 20261201T033000Z; then
  backup_a="$work/backups/20261201T033000Z"
  pass "backup.sh backs up the seeded database"
else
  fail "backup.sh: $(cat "$work/backup.out")"
  exit 1
fi

# Staging's env file and compose settings, pointed at the test stack's Postgres.
cat >"$work/staging.env" <<EOF
APP_DOMAIN=staging.example.test
APP_RELEASE=test
STAGING_TLS=internal
STAGING_ALLOWED_CIDRS="10.0.0.0/8 100.64.0.0/10"
POSTGRES_USER=plane
POSTGRES_DB=plane
SECRET_KEY=staging-secret-key
AWS_S3_BUCKET_NAME=$bucket
EOF
restore_db() {
  ENV_FILE="$work/staging.env" COMPOSE_PROJECT="$project" COMPOSE_FILES="-f $repo/docker-compose-test.yml" STAGING_DB_SERVICE=test-db \
    STAGING_API_SERVICE=api-tests "${kit:-$staging}/staging-restore.sh" --db-only "$@" >"$work/restore.out" 2>&1
}

# --- 3. Restore and anonymise --------------------------------------------------------
if restore_db "$dst_db" "$backup_a" && exists_db "$dst_db"; then
  pass "staging-restore.sh --db-only restores and anonymises the backup into a new database"
else
  fail "staging-restore.sh --db-only: $(tail -n 30 "$work/restore.out")"
  exit 1
fi

leftovers="$(docker exec "$db_container" pg_dump -U plane --data-only "$dst_db" 2>/dev/null | grep -iE 'sekret|realcorp|7700 900|198\.51\.100' || true)"
if [ -z "$leftovers" ]; then
  pass "no seeded secret, address, name, phone number or IP address is left anywhere in the data"
else
  fail "the anonymised data still holds seeded values:"
  head -n 20 <<<"$leftovers" | sed 's/^/      /'
fi

check() {
  local name="$1" sql="$2" want="$3" got
  got="$(q "$dst_db" "$sql" 2>&1 | tr '\n' ' ' | sed 's/ $//')"
  if [ "$got" = "$want" ]; then pass "$name"; else fail "$name: got '$got', wanted '$want'"; fi
}
check "users: unique fake addresses, numbered in order of creation" \
  "select string_agg(email, ',' order by created_at) from users" \
  "user-1@staging.invalid,user-2@staging.invalid,user-3@staging.invalid,user-4@staging.invalid"
check "users: names are User <n>; the bot keeps its name" \
  "select string_agg(first_name || ' ' || last_name || '/' || display_name, ',' order by created_at) from users" \
  "User 1/user-1,User 2/user-2,User 3/user-3,Coding agent/Coding agent"
check "users: no password can be used, no reset token, phone, IP or avatar" \
  "select count(*) from users where password <> '!staging-anonymised' or token <> '' or mobile_number is not null or last_login_ip <> '' or avatar <> ''
     or avatar_asset_id is not null or cover_image_asset_id is not null" "0"
check "file assets: uploaded profile photos and covers are gone, attachments stay" \
  "select string_agg(entity_type, ',' order by entity_type) from file_assets" "ISSUE_ATTACHMENT"
check "activity: assignees appear under their anonymised names" \
  "select string_agg(coalesce(old_value, '') || '>' || coalesce(new_value, ''), ',' order by comment) from issue_activities where field = 'assignees'" \
  ">user-3,user-2>"
check "coding audit trail: people under their anonymised names, bots as they were" \
  "select string_agg(actor_name, ',' order by action) from coding_audit_events" "Coding (bot),user-1"
check "coding machines and the jobs that ran on them: no person's machine name" \
  "select (select string_agg(name, ',') from coding_machines) || ' ' || (select string_agg(ran_on_name, ',') from coding_jobs)" "Machine 1 Machine 1"
check "profiles: no billing address or company" \
  "select count(*) from profiles where billing_address is not null or company_name <> ''" "0"
emptied="sessions django_session device_sessions devices accounts social_login_connections api_tokens api_activity_logs
  agent_provider_credentials github_repository_syncs github_repositories slack_project_syncs importers exporters workspace_integrations
  webhook_logs workspace_member_invites project_member_invites email_notification_logs chat_pending_mention_emails notifications chat_message_exports
  coding_github_deliveries"
counts="$(for t in $emptied; do printf '%s ' "$(q "$dst_db" "select '$t=' || count(*) from $t")"; done)"
if ! grep -qvE '=0$' <<<"$(tr ' ' '\n' <<<"$counts" | sed '/^$/d')"; then
  pass "sessions, tokens, OAuth accounts, integrations, invitations, queued emails and notifications are deleted"
else
  fail "rows left: $counts"
fi
check "webhooks: off, pointed at .invalid, with a new secret" \
  "select is_active::text || ' ' || (url like 'https://webhook.staging.invalid/%')::text || ' ' || (secret_key <> 'SEKRETwebhook')::text from webhooks" \
  "false true true"
check "instance settings: SMTP is Mailpit, secrets and Google sign-in are off, other settings unchanged" \
  "select string_agg(key || '=' || coalesce(value, 'null'), ',' order by key) from instance_configurations" \
  "EMAIL_FROM=Nexus Staging <noreply@staging.invalid>,EMAIL_HOST=mailpit,EMAIL_HOST_PASSWORD=,EMAIL_HOST_USER=,EMAIL_PORT=1025,EMAIL_USE_SSL=0,EMAIL_USE_TLS=0,ENABLE_SIGNUP=0,GOOGLE_CLIENT_ID=,GOOGLE_CLIENT_SECRET=,IS_GOOGLE_ENABLED=0,LLM_API_KEY=,POSTHOG_API_KEY=,UNSPLASH_ACCESS_KEY="
check "instance: no sign-up allowlist, no telemetry" \
  "select coalesce(whitelist_emails, 'null') || ' ' || is_telemetry_enabled::text from instances" "null false"
check "coding machines: revoked, without keys or pairing codes" \
  "select state || ' ' || (key_hash is null)::text || ' ' || (join_code_hash is null)::text || ' ' || (revoked_at is not null)::text from coding_machines" \
  "revoked true true true"
check "agents: no keys, switched off, still listed" \
  "select name || ' ' || (env = '')::text || ' ' || is_enabled::text from agent_definitions" "Claude true false"
check "customers: names kept, contact address masked" \
  "select string_agg(name || '=' || coalesce(email, 'null'), ',' order by name) from nexus_customers" \
  "Globex=customer-1@staging.invalid,Initech="
check "customer properties: email and phone masked, others kept" \
  "select string_agg(p.name || '=' || v.value, ',' order by p.name) from nexus_customer_property_values v join nexus_customer_properties p on p.id = v.property_id" \
  "billing_email=contact-1@staging.invalid,phone=+1 555 0101,plan=Enterprise"
check "work item properties: email values masked, others kept" \
  "select string_agg(p.name || '=' || v.value_text, ',' order by p.name) from nexus_work_item_property_values v join nexus_work_item_properties p on p.id = v.property_id" \
  "browser=Safari 18,reporter_email=contact-1@staging.invalid"
check "intake: the sender's address is masked" "select source_email from intake_issues" "intake-1@staging.invalid"
check "automations: every rule is switched off, the scheduled one too" \
  "select string_agg(name || '=' || enabled::text, ',' order by name) from automation_rules" "Morning triage=false,Notify CRM=false"
check "automations: call_webhook actions lose their secret and URL; other actions are kept" \
  "select actions::text from automation_rules where name = 'Notify CRM'" \
  '[{"type": "set_priority", "config": {"priority": "high"}}, {"type": "call_webhook", "config": {"url": "https://webhook.staging.invalid/", "include_work_item": true}}]'
check "automation runs: the copy of the rule loses them too" \
  "select definition::text from automation_runs" \
  '{"name": "Notify CRM", "actions": [{"type": "call_webhook", "config": {"url": "https://webhook.staging.invalid/", "include_work_item": true}}]}'
check "inbound intake: channels off, without mailbox credentials or errors naming the mailbox" \
  "select is_enabled::text || '|' || imap_host || '|' || imap_username || '|' || imap_password_encrypted || '|' || webhook_token_hash || '|' || mailgun_signing_key_encrypted || '|' || last_error from inbound_channels" \
  "false||||||"
check "inbound intake: senders and error details masked, subjects kept" \
  "select sender_email || ' ' || sender_name || ' ' || subject || '|' || detail from inbound_messages" "sender-1@staging.invalid Sender 1 Cannot sign in|"
check "GitHub link-back: handled-event keys are kept" "select key from coding_github_handled_events" "pr_merged:acme/site#7"

# Content, row for row.
content="workspaces projects states issues issue_comments pages chat_channels chat_messages nexus_customer_requests intakes"
digest() {
  local db="$1" t out=""
  for t in $content; do out="$out $t=$(q "$db" "select md5(coalesce(string_agg(x::text, '|' order by x::text), '')) from $t x")"; done
  echo "$out"
}
if [ "$(digest "$src_db")" = "$(digest "$dst_db")" ]; then
  pass "content (workspaces, projects, work items, comments, pages, channels, messages) is unchanged"
else
  fail "content changed: $(diff <(digest "$src_db" | tr ' ' '\n') <(digest "$dst_db" | tr ' ' '\n') | tr '\n' ' ')"
fi
check "the work item and message text are intact" \
  "select (select description_html from issues) || ' ' || (select body_stripped from chat_messages)" "<p>It fails on Safari.</p> Deploy at 5?"

# Idempotent: every table digested, then the rules again, then compared. Webhook secrets
# are random on each run, so that column is left out.
all_digest() {
  q "$dst_db" "select string_agg(t || '=' || d, ' ' order by t) from (
    select c.relname as t, (xpath('/row/d/text()', query_to_xml(format(
      'select md5(coalesce(string_agg(x::text, ''|'' order by x::text), '''')) as d from (select %s from public.%I) x',
      case when c.relname = 'webhooks' then 'id, url, is_active' else '*' end, c.relname), false, true, '')))[1]::text as d
    from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r') s"
}
before="$(all_digest)"
if { echo 'begin;'; cat "$staging/anonymise/rules.sql" "$staging/anonymise/apply.sql"; echo 'commit;'; } | psql_in "$dst_db" >/dev/null 2>&1 \
  && [ "$(all_digest)" = "$before" ]; then
  pass "running the rules again on the anonymised copy changes nothing"
else
  fail "a second run changed data or failed"
fi

# --- 4. Sensitive-looking columns no rule covers -------------------------------------
q "$src_db" "alter table projects add column deploy_secret text; update projects set deploy_secret = 'SEKRETnew'" >/dev/null
if backup 20261202T033000Z; then backup_b="$work/backups/20261202T033000Z"; else fail "the second backup: $(cat "$work/backup.out")"; exit 1; fi
if restore_db "$dst2_db" "$backup_b"; then
  fail "a refresh went ahead with projects.deploy_secret uncovered"
elif grep -q 'projects.deploy_secret (text)' "$work/restore.out" && grep -q 'no anonymisation rule covers them' "$work/restore.out" \
  && ! exists_db "$dst2_db"; then
  pass "a new sensitive-looking column fails the refresh, names the column, and leaves no database behind"
else
  fail "the uncovered column was not reported: $(tail -n 15 "$work/restore.out")"
fi

# The same, with the column allowlisted in a copy of the kit.
kit_root="$work/kit"
mkdir -p "$kit_root"
cp -r "$staging" "$vps" "$kit_root/"
kit="$kit_root/staging"
rm -f "$kit/.lock" "$kit/.env"
printf "select pg_temp.rule_keep('projects', 'deploy_secret', 'test: allowlisted on purpose');\n" >>"$kit/anonymise/rules.sql"
if kit="$kit" restore_db "$dst2_db" "$backup_b" && [ "$(q "$dst2_db" "select deploy_secret from projects")" = SEKRETnew ]; then
  pass "once allowlisted with a reason, the column passes and is kept as it is"
else
  fail "the allowlisted column still fails: $(tail -n 15 "$work/restore.out")"
fi
q postgres "drop database if exists $dst2_db with (force)" >/dev/null

cp "$staging/anonymise/rules.sql" "$kit/anonymise/rules.sql"
printf "select pg_temp.rule_keep('projects', 'deploy_secret', ' ');\n" >>"$kit/anonymise/rules.sql"
if kit="$kit" restore_db "${dst2_db}_x" "$backup_b"; then
  fail "an allowlist entry without a reason was accepted"
elif grep -q 'staging_anon_rule_reason_check' "$work/restore.out" && ! exists_db "${dst2_db}_x"; then
  pass "an allowlist entry needs a reason"
else
  fail "an allowlist entry without a reason: $(tail -n 10 "$work/restore.out")"
fi

cp "$staging/anonymise/rules.sql" "$kit/anonymise/rules.sql"
printf "select pg_temp.rule_keep('projects', 'deploy_secret', 'test');\nselect pg_temp.rule_set('users', 'no_such_column', \$\$''\$\$, 'stale');\n" \
  >>"$kit/anonymise/rules.sql"
if kit="$kit" restore_db "${dst2_db}_y" "$backup_b"; then
  fail "a rule for a column that does not exist was accepted"
elif grep -q 'rules name columns that do not exist: users.no_such_column' "$work/restore.out" && ! exists_db "${dst2_db}_y"; then
  pass "a rule for a column that does not exist fails the refresh"
else
  fail "a stale rule: $(tail -n 10 "$work/restore.out")"
fi
kit=""

# --- Guards of --db-only ---------------------------------------------------------------
if restore_db "$dst_db" "$backup_a"; then
  fail "--db-only overwrote an existing database"
elif grep -q "Database $dst_db already exists" "$work/restore.out" && exists_db "$dst_db"; then
  pass "--db-only refuses a database that exists, and leaves it alone"
else
  fail "--db-only into an existing database: $(tail -n 5 "$work/restore.out")"
fi
if restore_db plane "$backup_a"; then
  fail "--db-only accepted staging's live database"
else
  grep -q "must not name staging's live database" "$work/restore.out" && pass "--db-only refuses staging's live database" \
    || fail "--db-only plane: $(tail -n 5 "$work/restore.out")"
fi
cp "$work/prod.env" "$backup_a/env"
sed -i 's/^SECRET_KEY=.*/SECRET_KEY=production-secret-key/' "$work/staging.env"
if restore_db "${dst2_db}_x" "$backup_a"; then
  fail "a staging setup with production's SECRET_KEY was accepted"
else
  grep -q "Staging's SECRET_KEY is production's" "$work/restore.out" && pass "staging refuses to run with production's SECRET_KEY" \
    || fail "production's SECRET_KEY: $(tail -n 5 "$work/restore.out")"
fi
rm -f "$backup_a/env"
if restore_db "${dst2_db}_x" "$backup_a"; then
  fail "a staging setup with production's SECRET_KEY was accepted when the backup's env file is not there"
elif grep -q "Staging's SECRET_KEY decrypts production's settings" "$work/restore.out" && ! exists_db "${dst2_db}_x"; then
  pass "without the backup's env file, staging still refuses production's SECRET_KEY: it decrypts production's settings"
else
  fail "production's SECRET_KEY without the env file: $(tail -n 5 "$work/restore.out")"
fi
sed -i 's/^SECRET_KEY=.*/SECRET_KEY=staging-secret-key/' "$work/staging.env"
echo tampered >>"$backup_a/postgres.dump"
if restore_db "${dst2_db}_x" "$backup_a"; then
  fail "a dump that does not match SHA256SUMS was restored"
else
  grep -q "does not match its SHA256SUMS" "$work/restore.out" && pass "a dump that does not match SHA256SUMS is refused" \
    || fail "tampered dump: $(tail -n 5 "$work/restore.out")"
fi

# --- 5. Uploads: a volume archive into a MinIO with other root credentials ------------
if [ -n "${SKIP_UPLOADS:-}" ]; then
  echo "SKIP  uploads (SKIP_UPLOADS is set)"
  exit "$status"
fi
postgres_image="$(sed -n 's/^ *image: *\(postgres:[^ ]*\)$/\1/p' "$vps/docker-compose.yml" | head -n 1)"
minio_image="$(sed -n 's/^ *image: *\(docker.io\/pgsty\/silo:[^ ]*\)$/\1/p' "$vps/docker-compose.yml" | head -n 1)"
# "production" (prod-minio) and "staging" (plane-minio), with different root users.
cat >"$work/uploads-compose.yml" <<EOF
services:
  plane-db:
    image: $postgres_image
    environment: { POSTGRES_USER: plane, POSTGRES_PASSWORD: e2e, POSTGRES_DB: plane }
    tmpfs: [/var/lib/postgresql]
  prod-minio:
    image: $minio_image
    command: server /export
    environment: { MINIO_ROOT_USER: production-user, MINIO_ROOT_PASSWORD: production-password }
    volumes: [prod-uploads:/export]
  plane-minio:
    image: $minio_image
    command: server /export
    environment: { MINIO_ROOT_USER: staging-user, MINIO_ROOT_PASSWORD: staging-password }
    volumes: [staging-uploads:/export]
volumes:
  prod-uploads:
  staging-uploads:
EOF
uploads_compose=(docker compose -p "$uploads_project" -f "$work/uploads-compose.yml")
"${uploads_compose[@]}" up -d >/dev/null 2>&1
mc_in() {
  docker exec "$("${uploads_compose[@]}" ps -q "$1")" sh -c \
    'printf "%s\n%s\n" "$MINIO_ROOT_USER" "$MINIO_ROOT_PASSWORD" | mc alias set m http://127.0.0.1:9000 >/dev/null && '"$2"
}
for _ in $(seq 1 60); do
  mc_in prod-minio 'mc ls m' >/dev/null 2>&1 && mc_in plane-minio 'mc ls m' >/dev/null 2>&1 \
    && docker exec "$("${uploads_compose[@]}" ps -q plane-db)" pg_isready -q -h 127.0.0.1 -U plane 2>/dev/null && break
  sleep 1
done
mc_in prod-minio 'mc mb m/uploads >/dev/null && echo one | mc pipe m/uploads/ws/one.txt >/dev/null && echo two | mc pipe m/uploads/ws/two.txt >/dev/null'
mc_in plane-minio 'mc mb m/uploads >/dev/null && echo stale | mc pipe m/uploads/stale.txt >/dev/null'
if ENV_FILE="$work/prod.env" BACKUP_DIR="$work/volume-backups" COMPOSE_PROJECT="$uploads_project" COMPOSE_FILES="-f $work/uploads-compose.yml" \
  BACKUP_MINIO_SERVICE=prod-minio BACKUP_WORKSPACES_SERVICE=none BACKUP_MIN_FREE_MB=64 "$vps/backup.sh" >"$work/backup.out" 2>&1; then
  volume_backup="$work/volume-backups/$(readlink "$work/volume-backups/latest")"
else
  fail "the volume backup: $(cat "$work/backup.out")"
  exit 1
fi
if (
  export ENV_FILE="$work/staging.env" COMPOSE_PROJECT="$uploads_project" COMPOSE_FILES="-f $work/uploads-compose.yml"
  # shellcheck source-path=SCRIPTDIR source=../staging/staging-lib.sh
  . "$staging/staging-lib.sh"
  restore_uploads "$volume_backup/uploads.tar.gz" volume uploads "$("${uploads_compose[@]}" ps -q plane-minio)"
) >"$work/uploads.out" 2>&1; then
  for _ in $(seq 1 60); do mc_in plane-minio 'mc ls m' >/dev/null 2>&1 && break; sleep 1; done
  listing="$(mc_in plane-minio 'mc ls --recursive m/uploads' | awk '{ print $NF }' | sort | tr '\n' ' ')"
  if [ "$listing" = "ws/one.txt ws/two.txt " ] && [ "$(mc_in plane-minio 'mc cat m/uploads/ws/two.txt')" = two ]; then
    pass "production's uploads replace staging's, and staging's MinIO serves them with its own root credentials"
  else
    fail "staging's MinIO after the restore lists: $listing"
  fi
else
  fail "restore_uploads: $(cat "$work/uploads.out")"
fi

# The files of rows the anonymisation deletes (profile photos and covers, exports) are
# read from the restored database, then deleted from the restored uploads, with
# everything under chat-exports/.
if (
  export ENV_FILE="$work/staging.env" COMPOSE_PROJECT="$project" COMPOSE_FILES="-f $repo/docker-compose-test.yml" STAGING_DB_SERVICE=test-db
  # shellcheck source-path=SCRIPTDIR source=../staging/staging-lib.sh
  . "$staging/staging-lib.sh"
  upload_keys_to_purge "$src_db"
) >"$work/purge-keys" 2>"$work/purge.out" \
  && [ "$(sort "$work/purge-keys" | tr '\n' ' ')" = "a1b2c3-realcorp-alice-photo.png d4e5f6-realcorp-alice-cover.jpg exports/SEKRET.csv exports/SEKRET.zip " ]; then
  pass "the files to delete are the profile photo, the cover and the exports"
else
  fail "files to delete: $(cat "$work/purge-keys" "$work/purge.out")"
fi
mc_in plane-minio 'for k in a1b2c3-realcorp-alice-photo.png d4e5f6-realcorp-alice-cover.jpg exports/SEKRET.csv chat-exports/ws/old.zip; do
  echo x | mc pipe "m/uploads/$k" >/dev/null; done'
if (
  export ENV_FILE="$work/staging.env" COMPOSE_PROJECT="$uploads_project" COMPOSE_FILES="-f $work/uploads-compose.yml"
  # shellcheck source-path=SCRIPTDIR source=../staging/staging-lib.sh
  . "$staging/staging-lib.sh"
  purge_uploads "$("${uploads_compose[@]}" ps -q plane-minio)" uploads <"$work/purge-keys"
) >"$work/purge.out" 2>&1; then
  listing="$(mc_in plane-minio 'mc ls --recursive m/uploads' | awk '{ print $NF }' | sort | tr '\n' ' ')"
  if [ "$listing" = "ws/one.txt ws/two.txt " ]; then
    pass "profile photos, exports and chat-exports/ are deleted from the uploads; other files stay"
  else
    fail "the uploads after the purge: $listing"
  fi
else
  fail "purge_uploads: $(cat "$work/purge.out")"
fi

exit "$status"
