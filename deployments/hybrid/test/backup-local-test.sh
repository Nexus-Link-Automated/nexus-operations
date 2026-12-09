#!/usr/bin/env bash
# Tests backup.sh's local backups (BACKUP_DIR): rotation with faked dates, the status
# file and alert webhook, the lock, the disk-space check, the post hook, and how
# restore.sh finds and checks local backups. docker and curl are stubs on PATH, so it
# starts no containers, sends nothing, and changes nothing outside a temporary directory.
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
vps="$here/../vps"

work="$(mktemp -d)"
holder=""
cleanup() {
  [ -z "$holder" ] || kill "$holder" 2>/dev/null || true
  rm -rf "$work"
}
trap cleanup EXIT
mkdir -p "$work/bin" "$work/rclone" "$work/stubdata"
echo data >"$work/stubdata/file"

cat >"$work/bin/docker" <<'STUB'
#!/usr/bin/env bash
set -euo pipefail
echo "docker $*" >>"$STUB_DIR/calls"
valid_archive() { tar czf - -C "$STUB_DIR" stubdata; }

if [ "$1" = "compose" ]; then
  while [ "$#" -gt 0 ]; do
    case "$1" in exec | ps) break ;; esac
    shift
  done
  case "${1:-}" in
    ps) echo stub-container-id ;;
    exec)
      case "$*" in
        *'exec psql'*) "$STUB_HELPERS/fake-psql" ;;
        *pg_dump*)
          [ -z "${STUB_DUMP_FAIL:-}" ] || exit 3
          [ -z "${STUB_DUMP_SLEEP:-}" ] || sleep "$STUB_DUMP_SLEEP"
          printf 'PGDMP stub dump'
          ;;
        *AGENT_WORKSPACES_ROOT*) valid_archive ;;
      esac
      ;;
  esac
  exit 0
fi

args=("$@")
stage=""
for i in "${!args[@]}"; do
  case "${args[$i]}" in
    *:/stage:*) stage="${args[$i]%%:*}" ;;
    rclone/rclone:*)
      rest=("${args[@]:$((i + 1))}")
      case "${rest[0]}" in
        config) echo "type = crypt" ;;
        copy) mkdir -p "$STUB_DIR/remote/${rest[2]#*:}" && cp "$stage"/* "$STUB_DIR/remote/${rest[2]#*:}/" ;;
      esac
      exit 0
      ;;
    alpine:*) valid_archive; exit 0 ;;
  esac
done
STUB

# Records each webhook call: the URL, which must arrive in a config file and not on the
# command line, and the payload.
cat >"$work/bin/curl" <<'STUB'
#!/usr/bin/env bash
config=""
while [ "$#" -gt 0 ]; do
  case "$1" in -K) config="$2"; shift ;; esac
  printf '%s\n' "$1" >>"$STUB_DIR/curl-argv"
  shift
done
{
  sed -n 's/^url = "\(.*\)"$/\1/p' "$config"
  cat
  echo
} >>"$STUB_DIR/webhooks"
STUB
chmod +x "$work/bin/docker" "$work/bin/curl"
export PATH="$work/bin:$PATH"
[ "$(command -v docker)" = "$work/bin/docker" ] || { echo "The docker stub is not first on PATH." >&2; exit 1; }

export STUB_DIR="$work"
export STUB_HELPERS="$here/stubs"
export ENV_FILE="$work/env"
export RCLONE_CONFIG_DIR="$work/rclone"
export BACKUP_DIR="$work/backups"
export BACKUP_MIN_FREE_MB=0
cat >"$ENV_FILE" <<'ENV'
POSTGRES_USER=plane
ENV

status=0
pass() { echo "PASS  $1"; }
fail() { echo "FAIL  $1"; status=1; }

reset() { rm -rf "$BACKUP_DIR" "$work/remote" "$work/calls" "$work/webhooks" "$work/curl-argv"; }
backup() { "$vps/backup.sh" >"$work/out" 2>&1; }
names() { (cd "$BACKUP_DIR" && find . -mindepth 1 -maxdepth 1 -type d -name '2*' | sed 's#^\./##' | sort | tr '\n' ' '); }
field() { jq -r "$1" "$BACKUP_DIR/status.json"; }

# A finished backup with a faked date, as backup.sh leaves one.
fake_backup() {
  mkdir -p "$BACKUP_DIR/$1"
  echo dump >"$BACKUP_DIR/$1/postgres.dump"
  (cd "$BACKUP_DIR/$1" && sha256sum postgres.dump >SHA256SUMS)
}

# --- A good backup ------------------------------------------------------------------
reset
if backup; then
  name="$(readlink "$BACKUP_DIR/latest")"
  dir="$BACKUP_DIR/$name"
  if [ -n "$name" ] && (cd "$dir" && sha256sum --quiet -c SHA256SUMS) \
    && [ "$(awk '{ print $2 }' "$dir/SHA256SUMS" | sort | tr '\n' ' ')" = "MANIFEST.json agent_workspaces.tar.gz env postgres.dump uploads.tar.gz " ]; then
    pass "a local backup holds every file, checksummed, and latest points at it"
  else
    fail "the local backup is incomplete: $(ls -A "$dir" 2>&1)"
  fi
  if [ "$(jq -c '.postgres.row_counts' "$dir/MANIFEST.json")" = '{"issues":10,"users":3}' ] \
    && [ "$(jq -r '.postgres.public_tables, .uploads.method, .agent_workspaces' "$dir/MANIFEST.json" | tr '\n' ' ')" = "42 volume included " ] \
    && [ "$(jq -r '.files[] | select(.name == "postgres.dump") | .sha256' "$dir/MANIFEST.json")" = "$(sha256sum "$dir/postgres.dump" | cut -d' ' -f1)" ]; then
    pass "the manifest records row counts, the uploads method and each file's sha256"
  else
    fail "the manifest is wrong: $(cat "$dir/MANIFEST.json")"
  fi
  if grep 'pg_dump' "$work/calls" | grep -q -- '--snapshot=.* 00000003-0000001B-1$'; then
    pass "pg_dump reads the snapshot the row counts were taken in"
  else
    fail "pg_dump did not use the exported snapshot"
  fi
  if [ "$(stat -c %a "$dir")" = 700 ] && [ "$(stat -c %a "$dir/env")" = 600 ] && [ "$(stat -c %a "$BACKUP_DIR")" = 700 ]; then
    pass "the backup is readable by its owner only"
  else
    fail "the backup's permissions are too open"
  fi
  if [ "$(field .status)" = ok ] && [ "$(field .last_success_stamp)" = "$name" ] && [ "$(field .backup)" = "$dir" ] \
    && [ ! -e "$work/webhooks" ]; then
    pass "a good run writes an ok status and sends no alert"
  else
    fail "the status after a good run is wrong: $(cat "$BACKUP_DIR/status.json")"
  fi
else
  fail "the local backup failed: $(cat "$work/out")"
fi

# --- Failures -----------------------------------------------------------------------
last_good="$(readlink "$BACKUP_DIR/latest")"
before="$(names)"
if STUB_PSQL_FAIL=1 BACKUP_STAMP=20300101T000001Z BACKUP_ALERT_WEBHOOK_URL='https://hooks.example.invalid/secret-token' backup; then
  fail "a database the backup cannot log in to did not fail the run"
else
  if [ "$(names)" = "$before" ] && [ "$(readlink "$BACKUP_DIR/latest")" = "$last_good" ] \
    && [ -z "$(find "$BACKUP_DIR" -name '.incomplete-*')" ]; then
    pass "a failed run leaves no backup and no half-built directory, and latest is unchanged"
  else
    fail "a failed run left something behind: $(ls -A "$BACKUP_DIR")"
  fi
  if [ "$(field .status)" = failed ] && [ "$(field .failed_step)" = "connecting to Postgres" ] \
    && field .message | grep -q 'role "nobody" does not exist' && [ "$(field .last_success_stamp)" = "$last_good" ]; then
    pass "the status file names the failed step and psql's error, and keeps the last good backup"
  else
    fail "the failure status is wrong: $(cat "$BACKUP_DIR/status.json")"
  fi
  if [ -f "$work/webhooks" ] && head -n 1 "$work/webhooks" | grep -qx 'https://hooks.example.invalid/secret-token' \
    && sed -n 2p "$work/webhooks" | jq -e '.status == "failed" and (.text | test("failed")) and .content == .text' >/dev/null \
    && ! grep -q secret-token "$work/curl-argv"; then
    pass "a failure posts the status to the webhook, with the URL kept off curl's command line"
  else
    fail "the alert webhook was not called properly: $(cat "$work/webhooks" "$work/curl-argv" 2>&1)"
  fi
fi

if STUB_DUMP_FAIL=1 BACKUP_STAMP=20300101T000002Z backup; then
  fail "a failed pg_dump did not fail the run"
elif [ "$(names)" = "$before" ] && [ "$(field .failed_step)" = "dumping Postgres" ]; then
  pass "a failed pg_dump fails the run and keeps nothing"
else
  fail "a failed pg_dump was not handled: $(cat "$work/out")"
fi

rm -f "$work/calls"
if BACKUP_MIN_FREE_MB=999999999 BACKUP_STAMP=20300101T000003Z backup; then
  fail "the disk-space check did not stop a backup that cannot fit"
elif [ "$(names)" = "$before" ] && [ "$(field .failed_step)" = "checking free disk space" ] \
  && field .message | grep -q 'Not enough free space' && ! grep -q pg_dump "$work/calls"; then
  pass "the disk-space check stops the run before anything is dumped"
else
  fail "the disk-space check failed in the wrong way: $(cat "$BACKUP_DIR/status.json")"
fi
rm -f "$work/calls"

# systemd stops a run with SIGTERM to all its processes (TimeoutStartSec, shutdown).
rm -f "$BACKUP_DIR/status.json"
STUB_DUMP_SLEEP=20 BACKUP_STAMP=20300101T000005Z setsid "$vps/backup.sh" >"$work/out" 2>&1 &
run=$!
for _ in $(seq 1 100); do grep -q pg_dump "$work/calls" 2>/dev/null && break; sleep 0.1; done
kill -TERM -- "-$run"
term_status=0
wait "$run" || term_status=$?
if [ "$term_status" -eq 143 ] && [ "$(field .status)" = failed ] && [ "$(field .failed_step)" = "dumping Postgres" ] \
  && [ "$(field .exit_code)" = 143 ] && [ "$(names)" = "$before" ] && [ -z "$(find "$BACKUP_DIR" -name '.incomplete-*')" ]; then
  pass "a run stopped with SIGTERM is reported as failed, and keeps nothing"
else
  fail "a run stopped with SIGTERM was not reported (exit $term_status): $(cat "$BACKUP_DIR/status.json" 2>&1)"
fi
rm -f "$work/calls"

# --- The lock -----------------------------------------------------------------------
status_before="$(sha256sum "$BACKUP_DIR/status.json" 2>/dev/null || true)"
# The sleep itself holds the lock, so killing it frees the lock.
bash -c 'exec 8>"$1" && flock 8 && exec sleep 30' sh "$BACKUP_DIR/.lock" &
holder=$!
for _ in $(seq 1 50); do flock -n "$BACKUP_DIR/.lock" true || break; sleep 0.1; done
lock_status=0
BACKUP_STAMP=20300101T000004Z backup || lock_status=$?
if [ "$lock_status" -eq 75 ] && [ "$(names)" = "$before" ] && [ "$(sha256sum "$BACKUP_DIR/status.json" 2>/dev/null || true)" = "$status_before" ] \
  && grep -q 'Another backup' "$work/out"; then
  pass "a second run exits 75 while the lock is held, and leaves the status alone"
else
  fail "the lock did not stop an overlapping run (exit $lock_status): $(cat "$work/out")"
fi
verify_status=0
BACKUP_LOCK_WAIT_SECONDS=1 "$vps/restore.sh" verify >"$work/out" 2>&1 || verify_status=$?
if [ "$verify_status" -eq 75 ]; then
  pass "restore.sh waits for the same lock"
else
  fail "restore.sh did not respect the lock (exit $verify_status)"
fi
kill "$holder"
wait "$holder" 2>/dev/null || true
holder=""
if backup; then
  pass "a run starts once the lock is free"
else
  fail "a run failed after the lock was freed: $(cat "$work/out")"
fi

# A verify that waits for a running backup checks the backup that run makes, which
# may also have rotated away the one that was newest when the verify started.
reset
fake_backup 20260101T033000Z
bash -c 'exec 8>"$1" && flock 8 && exec sleep 30' sh "$BACKUP_DIR/.lock" &
holder=$!
for _ in $(seq 1 50); do flock -n "$BACKUP_DIR/.lock" true || break; sleep 0.1; done
BACKUP_LOCK_WAIT_SECONDS=20 "$vps/restore.sh" verify >"$work/out" 2>&1 &
waiting=$!
for _ in $(seq 1 100); do [ "$(readlink "/proc/$waiting/fd/9" 2>/dev/null)" = "$BACKUP_DIR/.lock" ] && break; sleep 0.1; done
fake_backup 20260102T033000Z
rm -rf "$BACKUP_DIR/20260101T033000Z"
kill "$holder"
wait "$holder" 2>/dev/null || true
holder=""
wait "$waiting" || true
if [ "$(jq -r .backup "$BACKUP_DIR/verify-status.json")" = 20260102T033000Z ]; then
  pass "restore.sh looks up latest only once it holds the lock"
else
  fail "restore.sh chose its backup before taking the lock: $(cat "$work/out")"
fi

# --- Rotation -----------------------------------------------------------------------
# A year of nightly backups, then one more on Sunday 2026-02-01. Kept: the 7 newest
# days; the newest of ISO weeks 5, 4, 3 and 2 of 2026 (Sundays 02-01, 01-25, 01-18 and
# 01-11); and the newest of each of the 6 newest months (02-01, 01-31, 12-31, 11-30,
# 10-31, 09-30).
reset
day=2025-01-01
while [ "$day" != 2026-02-01 ]; do
  fake_backup "$(date -u -d "$day" +%Y%m%d)T033000Z"
  day="$(date -u -d "$day + 1 day" +%Y-%m-%d)"
done
fake_backup 20260131T150000Z
mkdir -p "$BACKUP_DIR/.incomplete-20260131T033000Z.abc123" "$BACKUP_DIR/operator-notes"
expected="20250930T033000Z 20251031T033000Z 20251130T033000Z 20251231T033000Z 20260111T033000Z 20260118T033000Z 20260125T033000Z 20260126T033000Z 20260127T033000Z 20260128T033000Z 20260129T033000Z 20260130T033000Z 20260131T150000Z 20260201T033000Z "
if BACKUP_STAMP=20260201T033000Z backup && [ "$(names)" = "$expected" ]; then
  pass "rotation keeps 7 daily, 4 weekly and 6 monthly backups by default"
else
  fail "rotation kept the wrong backups: $(names) $(tail -n 3 "$work/out")"
fi
if [ -d "$BACKUP_DIR/operator-notes" ] && [ -z "$(find "$BACKUP_DIR" -name '.incomplete-*')" ]; then
  pass "rotation leaves other directories alone, and a killed run's leftovers are removed"
else
  fail "rotation touched the wrong directories: $(ls -A "$BACKUP_DIR")"
fi

if BACKUP_KEEP_DAILY=2 BACKUP_KEEP_WEEKLY=0 BACKUP_KEEP_MONTHLY=2 BACKUP_STAMP=20260202T033000Z backup \
  && [ "$(names)" = "20260131T150000Z 20260201T033000Z 20260202T033000Z " ]; then
  pass "BACKUP_KEEP_DAILY, _WEEKLY and _MONTHLY change the rotation"
else
  fail "the rotation settings were not applied: $(names)"
fi

# Nightly runs from Monday 2026-03-02 to Sunday 2026-04-05, each rotating as it goes.
reset
day=2026-03-02
while :; do
  BACKUP_STAMP="$(date -u -d "$day" +%Y%m%d)T033000Z" backup || { fail "the nightly run for $day failed: $(cat "$work/out")"; break; }
  [ "$day" != 2026-04-05 ] || break
  day="$(date -u -d "$day + 1 day" +%Y-%m-%d)"
done
if [ "$(names)" = "20260315T033000Z 20260322T033000Z 20260329T033000Z 20260330T033000Z 20260331T033000Z 20260401T033000Z 20260402T033000Z 20260403T033000Z 20260404T033000Z 20260405T033000Z " ]; then
  pass "five weeks of nightly runs end with 7 daily backups and the Sundays of the 3 weeks before"
else
  fail "nightly rotation kept the wrong backups: $(names)"
fi

if BACKUP_STAMP=20260405T033000Z backup; then
  fail "a backup that would overwrite an existing one did not fail"
elif [ -f "$BACKUP_DIR/20260405T033000Z/SHA256SUMS" ]; then
  pass "an existing backup is never overwritten"
else
  fail "an existing backup was damaged"
fi

# A clock that is behind (say, at boot before NTP) names the new backup older than
# the ones there.
if BACKUP_KEEP_DAILY=1 BACKUP_KEEP_WEEKLY=0 BACKUP_KEEP_MONTHLY=0 BACKUP_STAMP=20250101T033000Z backup \
  && [ -f "$BACKUP_DIR/20250101T033000Z/SHA256SUMS" ] && [ -f "$BACKUP_DIR/latest/SHA256SUMS" ] \
  && [ "$(field .backup)" = "$BACKUP_DIR/20250101T033000Z" ]; then
  pass "rotation never removes the backup the run has just written"
else
  fail "rotation removed the new backup: $(names) $(tail -n 3 "$work/out")"
fi

# --- Options ------------------------------------------------------------------------
reset
cat >"$work/hook" <<'HOOK'
#!/usr/bin/env bash
echo "$1" >"$STUB_DIR/hook-arg"
[ -z "${HOOK_FAIL:-}" ] || exit 4
HOOK
chmod +x "$work/hook"
if BACKUP_POST_HOOK="$work/hook" backup && [ "$(cat "$work/hook-arg")" = "$BACKUP_DIR/$(readlink "$BACKUP_DIR/latest")" ]; then
  pass "BACKUP_POST_HOOK runs with the finished backup's directory"
else
  fail "the post hook was not run with the backup: $(cat "$work/out")"
fi
cat >"$work/bg-hook" <<'HOOK'
#!/usr/bin/env bash
sleep 30 >/dev/null 2>&1 </dev/null &
echo $! >"$STUB_DIR/bg-hook-pid"
HOOK
chmod +x "$work/bg-hook"
hook_ok=0
BACKUP_POST_HOOK="$work/bg-hook" BACKUP_STAMP=20290101T000000Z backup && BACKUP_STAMP=20290101T000001Z backup && hook_ok=1
kill "$(cat "$work/bg-hook-pid")" 2>/dev/null || true
if [ "$hook_ok" -eq 1 ]; then
  pass "a post hook that leaves a process in the background does not hold the lock"
else
  fail "a background process of the post hook kept the next run from starting: $(cat "$work/out")"
fi
if HOOK_FAIL=1 BACKUP_POST_HOOK="$work/hook" BACKUP_STAMP=20300101T000000Z backup; then
  fail "a failing post hook did not fail the run"
elif [ "$(field .failed_step)" = "running BACKUP_POST_HOOK" ] && [ -f "$BACKUP_DIR/20300101T000000Z/SHA256SUMS" ] \
  && field .message | grep -q 'The backup was stored'; then
  pass "a failing post hook fails the run but keeps the local backup"
else
  fail "a failing post hook was not reported: $(cat "$BACKUP_DIR/status.json")"
fi

reset
if BACKUP_WORKSPACES_SERVICE=none BACKUP_ALERT_ON_SUCCESS=true BACKUP_ALERT_WEBHOOK_URL=https://hooks.example.invalid/x backup; then
  dir="$BACKUP_DIR/$(readlink "$BACKUP_DIR/latest")"
  if [ ! -e "$dir/agent_workspaces.tar.gz" ] && [ "$(jq -r .agent_workspaces "$dir/MANIFEST.json")" = disabled ] \
    && ! grep -q AGENT_WORKSPACES_ROOT "$work/calls"; then
    pass "BACKUP_WORKSPACES_SERVICE=none leaves the workspaces out and says so in the manifest"
  else
    fail "the workspaces were not left out"
  fi
  if sed -n 2p "$work/webhooks" | jq -e '.status == "ok"' >/dev/null; then
    pass "BACKUP_ALERT_ON_SUCCESS posts good runs too"
  else
    fail "no webhook after a good run with BACKUP_ALERT_ON_SUCCESS"
  fi
else
  fail "a backup without workspaces failed: $(cat "$work/out")"
fi

reset
if BACKUP_REMOTE=crypt-test: backup; then
  name="$(readlink "$BACKUP_DIR/latest")"
  if [ -f "$work/remote/$name/SHA256SUMS" ] && [ -f "$BACKUP_DIR/$name/SHA256SUMS" ] \
    && [ "$(field .uploaded_to)" = "crypt-test:$name" ] && grep -F "$BACKUP_DIR/$name:/stage" "$work/calls" >/dev/null; then
    pass "with BACKUP_REMOTE as well, the finished local backup is uploaded"
  else
    fail "the local backup was not uploaded: $(cat "$work/out")"
  fi
else
  fail "a local backup with a remote failed: $(cat "$work/out")"
fi

# --- restore.sh with local backups --------------------------------------------------
reset
fake_backup 20260101T033000Z
fake_backup 20260102T033000Z
mkdir -p "$BACKUP_DIR/20260103T033000Z"
if [ "$("$vps/restore.sh" list | tr '\n' ' ')" = "20260101T033000Z/ 20260102T033000Z/ " ]; then
  pass "restore.sh list shows finished local backups only"
else
  fail "restore.sh list is wrong: $("$vps/restore.sh" list)"
fi
echo damaged >>"$BACKUP_DIR/20260102T033000Z/postgres.dump"
rm -f "$work/calls"
if BACKUP_ALERT_WEBHOOK_URL=https://hooks.example.invalid/v "$vps/restore.sh" verify >"$work/out" 2>&1; then
  fail "verify accepted a damaged backup"
elif [ "$(jq -r '.status, .backup, .failed_step' "$BACKUP_DIR/verify-status.json" | tr '\n' ' ')" = "failed 20260102T033000Z checking the checksums " ] \
  && sed -n 2p "$work/webhooks" | jq -e '.status == "failed"' >/dev/null && [ ! -s "$work/calls" ]; then
  pass "verify picks the newest backup, and a damaged one fails with a status file and an alert"
else
  fail "verify did not report the damaged backup: $(tail -5 "$work/out")"
fi

# --- The systemd units ---------------------------------------------------------------
units="$vps/systemd"
if grep -qx 'ExecStart=@INSTALL_DIR@/backup.sh' "$units/nexus-ops-backup.service" \
  && grep -qx 'ExecStart=@INSTALL_DIR@/restore.sh verify latest' "$units/nexus-ops-backup-verify.service" \
  && grep -qx 'OnCalendar=\*-\*-\* 03:30:00 UTC' "$units/nexus-ops-backup.timer" \
  && grep -qx 'Persistent=true' "$units/nexus-ops-backup.timer" && grep -q '^RandomizedDelaySec=' "$units/nexus-ops-backup.timer" \
  && grep -qx 'IOSchedulingClass=idle' "$units/nexus-ops-backup.service" && grep -qx 'Nice=10' "$units/nexus-ops-backup.service" \
  && grep -q 'nexus-ops-backup-verify.timer' "$vps/bootstrap.sh" \
  && grep -qx 'Persistent=false' "$units/nexus-ops-backup-verify.timer" \
  && grep -q '^After=.* nexus-ops-backup-verify.service' "$units/nexus-ops-backup.service"; then
  pass "the units run the scripts nightly at 03:30 UTC and weekly (not caught up at boot, and never alongside the backup), at low priority, and bootstrap.sh installs them"
else
  fail "the systemd units are not as expected"
fi
if command -v systemd-analyze >/dev/null; then
  mkdir -p "$work/units"
  for unit in "$units"/*; do sed "s#@INSTALL_DIR@#$vps#g" "$unit" >"$work/units/$(basename "$unit")"; done
  if (cd "$work/units" && systemd-analyze verify --man=no ./*.service ./*.timer) >"$work/out" 2>&1; then
    pass "systemd-analyze accepts the units"
  else
    fail "systemd-analyze rejects the units: $(cat "$work/out")"
  fi
fi

exit "$status"
