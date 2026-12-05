#!/usr/bin/env bash
# Login and register through the real Caddy path of an already-running
# acceptance project. It checks the product limits (register 8 per source,
# login 8 per account), that a client-supplied X-Forwarded-For does not
# choose another bucket, that closed registration is 403, and that a database
# missing the RC2 columns comes back through SchemaPatch on the next start.
#
# The stack must already be up. FLOW_ENV_FILE names its env file. The project
# must not be flow-deploy or flow-accept. This script restarts only that
# project's spring, and only after it has recorded the other two projects.
#
#   FLOW_ENV_FILE=.env.joint deploy/test/edge-auth.sh
set -euo pipefail
cd "$(dirname "$0")/.."
unset http_proxy https_proxy HTTP_PROXY HTTPS_PROXY ALL_PROXY all_proxy no_proxy NO_PROXY
export LC_ALL=C

ENV_FILE=${FLOW_ENV_FILE:?set FLOW_ENV_FILE to the acceptance env, not deploy/.env}
export FLOW_ENV_FILE
case "$ENV_FILE" in
  .env|.env.acceptance|*/.env|*/.env.acceptance) echo "refusing: $ENV_FILE is a live or candidate env file" >&2; exit 1 ;;
esac

env_value() {
  awk -v k="$1" 'index($0, k "=") == 1 { v = substr($0, length(k) + 2) } END { print v }' "$ENV_FILE"
}
set_env() {
  awk -v k="$1" -v v="$2" 'index($0, k "=") == 1 { print k "=" v; done = 1; next } { print } END { if (!done) print k "=" v }' "$ENV_FILE" > "$ENV_FILE.tmp" && cat "$ENV_FILE.tmp" > "$ENV_FILE" && rm -f "$ENV_FILE.tmp"
}

STAMP=$(date +%Y%m%d-%H%M%S)
EVIDENCE="../docs/deployment-evidence/$STAMP-edge-auth"
LOG="$EVIDENCE/edge-auth.log"
mkdir -p "$EVIDENCE"
say() { printf '%s\n' "$*" | tee -a "$LOG"; }
fail() { say "FAIL: $*"; printf '%s\n' "${RESULTS[@]}" > "$EVIDENCE/results.txt"; exit 1; }
ok() { say "ok: $*"; RESULTS+=("ok $*"); }
RESULTS=()

COMPOSE=(docker compose --env-file "$ENV_FILE" -f docker-compose.yml)
PROJECT=$("${COMPOSE[@]}" config --format json | jq -r .name)
DB_NAME=$(env_value DB_NAME)
SITE=$(env_value FLOW_SITE_ADDRESS)
case "$PROJECT" in
  flow-deploy|flow-deploy-*|flow-accept|flow-accept-*) fail "refusing project $PROJECT" ;;
esac
case "$DB_NAME" in
  flow_deploy|flow_accept|flow_capstone|flow_capstone_test|txhy_meeting|"") fail "refusing database ${DB_NAME:-empty}" ;;
esac
[ -s flow-root.crt ] || fail "flow-root.crt is not in this directory"

others() {
  {
    docker ps -a --format '{{.Names}}' | grep -E '^flow-(deploy|accept)-' | sort | while read -r c; do
      docker inspect --format '{{.Name}} {{.Id}} {{.State.StartedAt}}' "$c"
    done
    docker volume ls -q | grep -E '^flow-(deploy|accept)_' | sort || true
  } || true
}
OTHERS0=$(others)
printf '%s\n' "$OTHERS0" > "$EVIDENCE/others-before.txt"

sql() {
  MYSQL_PWD="$(env_value DB_PASSWORD)" "${COMPOSE[@]}" exec -T -e MYSQL_PWD mysql mysql -uroot -N -B "$DB_NAME" -e "$1"
}
healthy() {
  local cid
  cid=$("${COMPOSE[@]}" ps -q "$1")
  [ "$(docker inspect --format '{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{end}}' "$cid")" = "running healthy" ]
}
wait_healthy() {
  local waited=0
  until healthy "$1"; do
    sleep 2; waited=$((waited + 2))
    [ "$waited" -lt 180 ] || fail "$1 did not become healthy in 180s"
  done
}

PASS=$(openssl rand -hex 12)
cleanup_secret() {
  # The password and the deployment secrets must not land in the evidence.
  local key value
  for key in $(grep -E '^[A-Z_]*(SECRET|PASSWORD|TOKEN)[A-Z_]*=' "$ENV_FILE" | cut -d= -f1); do
    value=$(env_value "$key")
    [ -n "$value" ] || continue
    if grep -rqF -- "$value" "$EVIDENCE"; then
      say "FAIL: the value of $key is in the evidence"
      exit 1
    fi
  done
  if grep -rqF -- "$PASS" "$EVIDENCE"; then
    say "FAIL: the password of this run is in the evidence"
    exit 1
  fi
}

post() {
  local out=$1 code
  shift
  code=$(curl -sS -o "$out" -w '%{http_code}' --cacert flow-root.crt \
    -H 'Content-Type: application/json' "$@")
  printf '%s' "$code"
}

say "edge auth $STAMP"
say "project $PROJECT database $DB_NAME site https://$SITE"
say "evidence $EVIDENCE"

USER_A="ea$(date +%s | cut -c 6-10)a"
USER_B="ea$(date +%s | cut -c 6-10)b"
code=$(post "$EVIDENCE/register-a.json" -d "{\"username\":\"$USER_A\",\"password\":\"$PASS\",\"displayName\":\"A\"}" "https://$SITE/api/auth/register")
[ "$code" = 200 ] || fail "first register returned $code"
code=$(post "$EVIDENCE/register-b.json" -d "{\"username\":\"$USER_B\",\"password\":\"$PASS\",\"displayName\":\"B\"}" "https://$SITE/api/auth/register")
[ "$code" = 200 ] || fail "second register returned $code"
ok "two accounts registered through Caddy"

login_code() {
  local user=$1 secret=$2
  shift 2
  post "$EVIDENCE/login-body.json" -d "{\"username\":\"$user\",\"password\":\"$secret\"}" "$@" "https://$SITE/api/auth/login"
}
bad=0
i=0
while [ "$i" -lt 8 ]; do
  code=$(login_code "$USER_A" "wrong-pass")
  [ "$code" = 401 ] || fail "bad password $((i + 1)) returned $code, want 401"
  i=$((i + 1))
  bad=$((bad + 1))
done
code=$(login_code "$USER_A" "wrong-pass")
[ "$code" = 429 ] || fail "the 9th bad password returned $code, want 429"
grep -q '尝试过多，请稍后再试' "$EVIDENCE/login-body.json" || fail "login 429 body is not the product message"
code=$(login_code "$USER_A" "wrong-pass" -H 'X-Forwarded-For: 203.0.113.50')
[ "$code" = 429 ] || fail "a spoofed X-Forwarded-For cleared the account limit (got $code)"
code=$(login_code "$USER_B" "wrong-pass" -H 'X-Forwarded-For: 203.0.113.50')
[ "$code" = 401 ] || fail "another account was limited with the first (got $code)"
ok "login: 8 bad passwords are 401, the 9th is 429, a spoofed forwarding header stays 429, another account is still 401"

# Eight successes per source, then 429. Two accounts already count.
n=2
while [ "$n" -lt 8 ]; do
  code=$(post "$EVIDENCE/register-fill.json" -d "{\"username\":\"ea${n}x$(date +%s | cut -c 8-10)\",\"password\":\"$PASS\",\"displayName\":\"N\"}" "https://$SITE/api/auth/register")
  [ "$code" = 200 ] || fail "register $((n + 1)) returned $code, want 200"
  n=$((n + 1))
done
code=$(post "$EVIDENCE/register-limited.json" -d "{\"username\":\"ealimit$(date +%s | cut -c 8-10)\",\"password\":\"$PASS\",\"displayName\":\"L\"}" "https://$SITE/api/auth/register")
[ "$code" = 429 ] || fail "register past 8 per source returned $code, want 429"
grep -q '尝试过多，请稍后再试' "$EVIDENCE/register-limited.json" || fail "register 429 body is not the product message"
code=$(post "$EVIDENCE/register-spoof.json" -H 'X-Forwarded-For: 203.0.113.50' -d "{\"username\":\"easpoof$(date +%s | cut -c 8-10)\",\"password\":\"$PASS\",\"displayName\":\"S\"}" "https://$SITE/api/auth/register")
[ "$code" = 429 ] || fail "a spoofed X-Forwarded-For opened a new register bucket (got $code)"
ok "register: the 9th from one source is 429, and X-Forwarded-For: 203.0.113.50 does not open another bucket"

line=$("${COMPOSE[@]}" logs --no-color --no-log-prefix --tail 80 web | grep '"uri":"/api/auth/register"' | tail -1 || true)
seen=$(printf '%s' "$line" | sed -n 's/.*"client_ip":"\([^"]*\)".*/\1/p')
[ -n "$seen" ] || seen=$(printf '%s' "$line" | sed -n 's/.*"remote_ip":"\([^"]*\)".*/\1/p')
printf 'edge client address: %s\n' "${seen:-missing}" > "$EVIDENCE/edge-client.txt"
[ -n "$seen" ] || fail "the edge log names no client address"
case "$seen" in
  203.0.113.50) fail "Caddy recorded the spoofed address as the client" ;;
esac
ok "Caddy's own client address is $seen, not the spoofed 203.0.113.50"

saved=$(env_value FLOW_REGISTRATION)
set_env FLOW_REGISTRATION closed
./flow up > "$EVIDENCE/registration-closed-up.txt" 2>&1 || { tail -30 "$EVIDENCE/registration-closed-up.txt" | tee -a "$LOG"; fail "./flow up with registration closed"; }
code=$(post "$EVIDENCE/register-closed.json" -d "{\"username\":\"eaclosed$(date +%s | cut -c 8-10)\",\"password\":\"$PASS\",\"displayName\":\"C\"}" "https://$SITE/api/auth/register")
[ "$code" = 403 ] || fail "closed registration returned $code, want 403"
grep -q '注册已关闭' "$EVIDENCE/register-closed.json" || fail "closed registration is not the server's 403"
code=$(post "$EVIDENCE/register-closed-2.json" -H 'X-Forwarded-For: 203.0.113.50' -d "{\"username\":\"eaclosedb$(date +%s | cut -c 8-10)\",\"password\":\"$PASS\",\"displayName\":\"C\"}" "https://$SITE/api/auth/register")
[ "$code" = 403 ] || fail "closed registration with a spoofed header returned $code, want 403"
grep -q '注册已关闭' "$EVIDENCE/register-closed-2.json" || fail "the spoofed closed registration is not the server's 403"
ok "closed registration is 403 注册已关闭, including with a spoofed forwarding header"
set_env FLOW_REGISTRATION "${saved:-open}"
./flow up > "$EVIDENCE/registration-open-up.txt" 2>&1 || { tail -30 "$EVIDENCE/registration-open-up.txt" | tee -a "$LOG"; fail "./flow up with registration open again"; }
wait_healthy spring
ok "registration is open again"

say "schema before the downgrade:"
{
  echo "tables=$(sql "SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_TYPE='BASE TABLE'")"
  echo "fks=$(sql "SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS WHERE TABLE_SCHEMA=DATABASE() AND CONSTRAINT_TYPE='FOREIGN KEY'")"
  echo "admit_seq=$(sql "SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='meeting_room' AND COLUMN_NAME='admit_seq'")"
  echo "conn_gen=$(sql "SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='meeting_participant' AND COLUMN_NAME='conn_gen'")"
  echo "media_revoke=$(sql "SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='media_revoke'")"
  echo "failed_at=$(sql "SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='media_revoke' AND COLUMN_NAME='failed_at'")"
} | tee "$EVIDENCE/schema-before.txt" | tee -a "$LOG"

sql "DROP TABLE IF EXISTS media_revoke"
sql "ALTER TABLE meeting_room DROP COLUMN admit_seq"
sql "ALTER TABLE meeting_participant DROP COLUMN conn_gen"
"${COMPOSE[@]}" restart spring > "$EVIDENCE/schema-restart.txt" 2>&1 || fail "restart of spring"
wait_healthy spring
{
  echo "tables=$(sql "SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_TYPE='BASE TABLE'")"
  echo "fks=$(sql "SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS WHERE TABLE_SCHEMA=DATABASE() AND CONSTRAINT_TYPE='FOREIGN KEY'")"
  echo "admit_seq=$(sql "SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='meeting_room' AND COLUMN_NAME='admit_seq'")"
  echo "conn_gen=$(sql "SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='meeting_participant' AND COLUMN_NAME='conn_gen'")"
  echo "media_revoke=$(sql "SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='media_revoke'")"
  echo "failed_at=$(sql "SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='media_revoke' AND COLUMN_NAME='failed_at'")"
} | tee "$EVIDENCE/schema-after.txt" | tee -a "$LOG"
grep -q 'tables=7' "$EVIDENCE/schema-after.txt" || fail "SchemaPatch did not leave 7 tables"
grep -q 'fks=6' "$EVIDENCE/schema-after.txt" || fail "foreign keys are not the 6 of the RC2 schema"
grep -q 'admit_seq=1' "$EVIDENCE/schema-after.txt" || fail "admit_seq was not added back"
grep -q 'conn_gen=1' "$EVIDENCE/schema-after.txt" || fail "conn_gen was not added back"
grep -q 'media_revoke=1' "$EVIDENCE/schema-after.txt" || fail "media_revoke was not created again"
grep -q 'failed_at=1' "$EVIDENCE/schema-after.txt" || fail "failed_at was not added"
code=$(login_code "$USER_B" "$PASS")
[ "$code" = 200 ] || fail "login after SchemaPatch returned $code"
ok "an old database without admit_seq, conn_gen and media_revoke is patched on spring start: 7 tables, 6 foreign keys, and login works"

OTHERS1=$(others)
if [ "$OTHERS0" = "$OTHERS1" ]; then
  ok "flow-deploy and flow-accept are unchanged"
else
  fail "flow-deploy or flow-accept changed"
fi
printf '%s\n' "${RESULTS[@]}" > "$EVIDENCE/results.txt"
cleanup_secret
say "all ${#RESULTS[@]} checks passed. evidence in $EVIDENCE"
