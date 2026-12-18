#!/usr/bin/env bash
# Self-hosting acceptance for an isolated compose project, flow-accept.
# It boots that stack through deploy/flow, drives the edge over HTTPS with
# its own internal CA, and checks isolation, persistence, restart recovery,
# backup/restore of the database and of the certificate volume, a
# configuration change, a site address change, registration policy, the
# optional TURN relay, an upgrade and its rollback. Every step prints what
# it did and writes everything to docs/deployment-evidence/<stamp>/.
#
# It does not read deploy/.env. It does not start, stop, recreate, or delete
# the live project flow-deploy, its volumes, or its certificates. down -v,
# restore, and the upgrade run only against the acceptance project.
#
#   deploy/test/acceptance.sh             # leaves flow-accept running
#   deploy/test/acceptance.sh --teardown  # ends with ./flow down (its volumes kept)
#
# The default project is flow-accept. A joint run that must leave a candidate
# named flow-accept alone sets FLOW_ACCEPT_PROJECT, FLOW_ACCEPT_DB,
# FLOW_ACCEPT_ENV and the FLOW_ACCEPT_* port variables below, and is started
# from a copy of deploy/ so its certificates and backups are not the ones in
# deploy/. When the project is not flow-accept, this script compares
# flow-accept's containers and volumes before and after, as it does for
# flow-deploy.
#
# Needs: bash, docker, curl, jq, openssl. The script writes its env file
# (mode 600) when that file is missing. Ports 29080 and 29443 must be free:
# one step moves the edge there. The steady ports are 19080, 19443, 13317,
# 18281, 17301 and UDP 50100, so they do not collide with flow-deploy.
# It registers accounts in the acceptance database and restores that database
# from a dump twice. Accounts of a run stay behind, with passwords nobody
# knows and without the ADMIN role. A healthy run is not a WebRTC check;
# deploy/test/e2e-https.js makes a call.
set -euo pipefail
cd "$(dirname "$0")/.."
# A developer proxy (http_proxy) makes curl report a loopback port as reachable
# on the LAN address: the proxy answers, not MySQL. This run talks to the
# machine directly.
unset http_proxy https_proxy HTTP_PROXY HTTPS_PROXY ALL_PROXY all_proxy no_proxy NO_PROXY
# Sort order of addresses must not depend on the operator's locale.
export LC_ALL=C

case "${1:-}" in
  "") TEARDOWN=0 ;;
  --teardown) TEARDOWN=1 ;;
  *) echo "usage: $0 [--teardown]" >&2; exit 2 ;;
esac

STEP=0
RESULTS=()
STAMP=$(date +%Y%m%d-%H%M%S)
EVIDENCE="../docs/deployment-evidence/$STAMP"
LOG="$EVIDENCE/acceptance.log"
mkdir -p "$EVIDENCE"

say() { printf '%s\n' "$*" | tee -a "$LOG"; }
step() { STEP=$((STEP + 1)); say ""; say "[$(printf '%02d' "$STEP")] $*"; }
ok() { say "  ok: $*"; RESULTS+=("ok $STEP $*"); }
fail() { say "  FAIL: $*"; RESULTS+=("FAIL $STEP $*"); restore_env; demote; exit 1; }
# Step 6 gives the test account the ADMIN role. Whatever ends the run early,
# a failed step or --teardown, must not leave it with that role. Says what
# became of it: without a running database nothing can be removed.
demote() {
  [ -n "${USER_A:-}" ] || return 0
  if sql "UPDATE user SET role='USER' WHERE username='$USER_A'" >/dev/null 2>&1; then
    say "  the ADMIN role of $USER_A is removed; the account stays with a password nobody knows"
  else
    say "  $USER_A keeps its ADMIN role: remove it by hand"
  fi
}
# Ctrl-C or a kill in a step that edits the acceptance env: that file comes back.
# deploy/.env is never opened.
trap 'restore_env; demote; say "  interrupted in step $STEP"; exit 130' INT
trap 'restore_env; demote; say "  stopped by SIGTERM in step $STEP"; exit 143' TERM
# expect_eq WANT GOT MESSAGE
expect_eq() { [ "$2" = "$1" ] || fail "$3: got '$2', want '$1'"; }
# Run a command, keep its output in the log, return its status.
run() {
  local out status
  out=$("$@" 2>&1) && status=0 || status=$?
  printf '%s\n' "$out" | sed 's/^/      | /' | tee -a "$LOG"
  return "$status"
}
run_quiet() {
  local out status
  out=$("$@" 2>&1) && status=0 || status=$?
  [ "$status" = 0 ] || printf '%s\n' "$out" | tail -40 | sed 's/^/      | /' | tee -a "$LOG"
  return "$status"
}
# ./flow up with its output kept in UP_OUT and its exit in UP_STATUS: for
# the two steps where exit 1 is what is expected.
flow_up_captured() {
  UP_OUT=$(./flow up 2>&1) && UP_STATUS=0 || UP_STATUS=$?
  printf '%s\n' "$UP_OUT" | sed 's/^/      | /' | tee -a "$LOG" >/dev/null
}
flow_up_said() { printf '%s\n' "$UP_OUT" | grep -q -- "$1" || fail "./flow up does not say: $1"; }
fingerprint() { printf '%s' "$1" | tr -d ' :' | sed 's/.*=//'; }
root_fp() { fingerprint "$(openssl x509 -in flow-root.crt -noout -fingerprint -sha256)"; }
# The certificate fingerprint in the output of ./flow ca (its file hash line
# does not have the colons).
ca_fp() { fingerprint "$(grep -m1 -o '  [0-9A-F:]\{40,\}' "$1" | tr -d ' ')"; }

# Isolated from the operator's deploy/.env. flow reads this via FLOW_ENV_FILE.
# Unset, these are the candidate project. A joint run overrides them.
ACCEPT_PROJECT=${FLOW_ACCEPT_PROJECT:-flow-accept}
ACCEPT_DB=${FLOW_ACCEPT_DB:-flow_accept}
ACCEPT_HTTP=${FLOW_ACCEPT_HTTP:-19080}
ACCEPT_HTTPS=${FLOW_ACCEPT_HTTPS:-19443}
ACCEPT_MYSQL=${FLOW_ACCEPT_MYSQL:-13317}
ACCEPT_SPRING=${FLOW_ACCEPT_SPRING:-18281}
ACCEPT_SFU=${FLOW_ACCEPT_SFU:-17301}
ACCEPT_UDP=${FLOW_ACCEPT_UDP:-50100}
ENV_FILE=${FLOW_ACCEPT_ENV:-.env.acceptance}
export FLOW_ENV_FILE="$ENV_FILE"
ENV_SAVED=$ENV_FILE.saved
case "$ACCEPT_PROJECT" in
  flow|flow-deploy|flow-deploy-*) echo "refusing: acceptance project $ACCEPT_PROJECT is the live deployment" >&2; exit 1 ;;
esac
case "$ACCEPT_DB" in
  flow_deploy|flow_capstone|flow_capstone_test|txhy_meeting) echo "refusing: database $ACCEPT_DB is not an acceptance database" >&2; exit 1 ;;
esac

env_value() {
  awk -v k="$1" 'index($0, k "=") == 1 { v = substr($0, length(k) + 2) } END { print v }' "$ENV_FILE"
}
# Rewrite KEY=VALUE in the acceptance env, adding the line when the key is missing.
set_env() {
  awk -v k="$1" -v v="$2" 'index($0, k "=") == 1 { print k "=" v; done = 1; next } { print } END { if (!done) print k "=" v }' "$ENV_FILE" > "$ENV_FILE.tmp" && cat "$ENV_FILE.tmp" > "$ENV_FILE" && rm -f "$ENV_FILE.tmp"
}
# A step that edits the acceptance env keeps a copy here; a failed step puts it back.
restore_env() { [ -f "$ENV_SAVED" ] || return 0; mv "$ENV_SAVED" "$ENV_FILE"; }
save_env() { cp "$ENV_FILE" "$ENV_SAVED"; }

prepare_env() {
  if [ -f .env ] && [ .env -ef "$ENV_FILE" ]; then
    echo "refusing: $ENV_FILE is the live deploy/.env" >&2
    exit 1
  fi
  if [ ! -f "$ENV_FILE" ]; then
    umask 077
    local jwt admission internal db
    jwt=$(openssl rand -hex 32)
    admission=$(openssl rand -hex 32)
    internal=$(openssl rand -hex 24)
    db=$(openssl rand -hex 24)
    # 127.0.0.1 makes the loopback-only check look at the same address Spring
    # is bound on, so the acceptance site is this computer's LAN address.
    lan=$(ipconfig getifaddr en0 2>/dev/null || true)
    [ -n "$lan" ] || lan=$(ipconfig getifaddr en1 2>/dev/null || true)
    [ -n "$lan" ] || { echo "refusing: no LAN address; acceptance will not bind the site to 127.0.0.1" >&2; exit 1; }
    cat > "$ENV_FILE" <<EOF
# Generated by deploy/test/acceptance.sh. Not the live deployment.
FLOW_PROJECT_NAME=$ACCEPT_PROJECT
FLOW_EDGE_MODE=lan
FLOW_SITE_ADDRESS=$lan:$ACCEPT_HTTPS
SFU_NAT_IPS=$lan
FLOW_HTTP_PORT=$ACCEPT_HTTP
FLOW_HTTPS_PORT=$ACCEPT_HTTPS
FLOW_MYSQL_HOST_PORT=$ACCEPT_MYSQL
FLOW_SPRING_HOST_PORT=$ACCEPT_SPRING
FLOW_SFU_HOST_PORT=$ACCEPT_SFU
SFU_UDP_MUX_PORT=$ACCEPT_UDP
SFU_UDP_PORT_MIN=
SFU_UDP_PORT_MAX=
DB_NAME=$ACCEPT_DB
DB_PASSWORD=$db
JWT_SECRET=$jwt
FLOW_ADMISSION_SECRET=$admission
FLOW_INTERNAL_TOKEN=$internal
FLOW_REGISTER_CIDRS=
FLOW_REGISTRATION=open
FLOW_BOOTSTRAP_USERNAME=
FLOW_BOOTSTRAP_PASSWORD=
FLOW_STUN_URLS=
COMPOSE_PROFILES=
FLOW_TURN_URLS=
FLOW_TURN_SECRET=
FLOW_MYSQL_PERFORMANCE_SCHEMA=on
FLOW_TZ=Asia/Shanghai
FLOW_IMAGE_PREFIX=$ACCEPT_PROJECT
FLOW_IMAGE_TAG=accept
EOF
  fi
  chmod 600 "$ENV_FILE"
  local project https http mysql
  project=$(env_value FLOW_PROJECT_NAME)
  https=$(env_value FLOW_HTTPS_PORT)
  http=$(env_value FLOW_HTTP_PORT)
  mysql=$(env_value DB_NAME)
  [ "$project" = "$ACCEPT_PROJECT" ] || { echo "refusing: $ENV_FILE names project $project, not $ACCEPT_PROJECT" >&2; exit 1; }
  case "$https" in 80|443|"") echo "refusing: acceptance HTTPS port must not be 80 or 443" >&2; exit 1 ;; esac
  case "$http" in 80|443|"") echo "refusing: acceptance HTTP port must not be 80 or 443" >&2; exit 1 ;; esac
  [ "$mysql" = "$ACCEPT_DB" ] || { echo "refusing: acceptance database is $mysql, not $ACCEPT_DB" >&2; exit 1; }
  case "$(env_value FLOW_IMAGE_PREFIX)" in "$ACCEPT_PROJECT") ;; *) echo "refusing: acceptance must not retag the live flow/ images" >&2; exit 1 ;; esac
}
prepare_env
SITE=$(env_value FLOW_SITE_ADDRESS)
DB_NAME=$(env_value DB_NAME); DB_NAME=${DB_NAME:-flow_deploy}
MUX=$(env_value SFU_UDP_MUX_PORT); MUX=${MUX:-50000}
HTTP_PORT=$(env_value FLOW_HTTP_PORT); HTTP_PORT=${HTTP_PORT:-80}
HTTPS_PORT=$(env_value FLOW_HTTPS_PORT); HTTPS_PORT=${HTTPS_PORT:-443}
PREFIX=$(env_value FLOW_IMAGE_PREFIX); PREFIX=${PREFIX:-flow}
TAG=$(env_value FLOW_IMAGE_TAG); TAG=${TAG:-local}
COMPOSE="docker compose --env-file $ENV_FILE -f docker-compose.yml"
if [ -n "$(env_value SFU_UDP_PORT_MIN)" ] && [ -n "$(env_value SFU_UDP_PORT_MAX)" ]; then
  COMPOSE="$COMPOSE -f compose.udp-range.yml"
fi
[ -n "$SITE" ] || { echo "FLOW_SITE_ADDRESS is empty in $ENV_FILE" >&2; exit 1; }
# The address without its port, for the HTTP port of the same host.
HOST=${SITE%%:*}

tls() { curl -sS --cacert flow-root.crt "$@"; }
code() { curl -sS -o /dev/null -w '%{http_code}' --cacert flow-root.crt "$@"; }
sql() {
  MYSQL_PWD="$(env_value DB_PASSWORD)" $COMPOSE exec -T -e MYSQL_PWD mysql mysql -uroot -N -B "$DB_NAME" -e "$1"
}
sfu_internal() {
  MYSQL_PWD=x $COMPOSE exec -T spring wget -qO- --content-on-error --header "X-Flow-Internal: $(env_value FLOW_INTERNAL_TOKEN)" "http://sfu:7100$1" 2>/dev/null
}
# HTTP status the SFU gives Spring for an internal path with the given token.
sfu_status() {
  MYSQL_PWD=x $COMPOSE exec -T spring wget -qO- --server-response --header "X-Flow-Internal: $2" "http://sfu:7100$1" 2>&1 | awk '/^  HTTP\// { code = $2 } END { print code }'
}
healthy() {
  local cid
  cid=$($COMPOSE ps -q "$1")
  [ "$(docker inspect --format '{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{end}}' "$cid")" = "running healthy" ]
}
wait_healthy() {
  local waited=0
  until healthy "$1"; do
    sleep 2; waited=$((waited + 2))
    [ "$waited" -lt 180 ] || fail "$1 did not become healthy in 180s"
  done
  echo "$waited"
}
api() { tls -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' "$@"; }
login() {
  TOKEN=$(tls -H 'Content-Type: application/json' -d "{\"username\":\"$1\",\"password\":\"$2\"}" "https://$SITE/api/auth/login" | jq -r '.data.token')
  [ -n "$TOKEN" ] && [ "$TOKEN" != null ] || fail "login as $1 did not return a token"
}

PROJECT=$($COMPOSE config --format json | jq -r .name)
[ "$PROJECT" = "$ACCEPT_PROJECT" ] || { echo "refusing to touch compose project $PROJECT" >&2; exit 1; }
case "$PROJECT" in
  flow-deploy|flow-deploy-*) echo "refusing to touch the live project $PROJECT" >&2; exit 1 ;;
esac

live_ids() { docker ps -aq --filter name=flow-deploy- --no-trunc | sort; }
live_vols() { docker volume ls -q | grep '^flow-deploy_' | sort || true; }
candidate_ids() { docker ps -aq --filter name=flow-accept- --no-trunc | sort; }
candidate_vols() { docker volume ls -q | grep '^flow-accept_' | sort || true; }
live_ids > "$EVIDENCE/live-containers.txt"
live_vols > "$EVIDENCE/live-volumes.txt"
# The default project is the candidate, so its containers are this run.
CANDIDATE_WATCH=0
if [ "$ACCEPT_PROJECT" != flow-accept ]; then
  CANDIDATE_WATCH=1
  candidate_ids > "$EVIDENCE/candidate-containers.txt"
  candidate_vols > "$EVIDENCE/candidate-volumes.txt"
fi
assert_live_untouched() {
  local now
  now=$(mktemp)
  live_ids > "$now"
  cmp -s "$EVIDENCE/live-containers.txt" "$now" || fail "flow-deploy containers changed during acceptance"
  live_vols > "$now"
  cmp -s "$EVIDENCE/live-volumes.txt" "$now" || fail "flow-deploy volumes changed during acceptance"
  if [ "$CANDIDATE_WATCH" = 1 ]; then
    candidate_ids > "$now"
    cmp -s "$EVIDENCE/candidate-containers.txt" "$now" || fail "flow-accept containers changed during acceptance"
    candidate_vols > "$now"
    cmp -s "$EVIDENCE/candidate-volumes.txt" "$now" || fail "flow-accept volumes changed during acceptance"
  fi
  rm -f "$now"
}

say "Flow self-hosting acceptance $STAMP"
say "project $PROJECT (live flow-deploy is not this run)"
say "site https://$SITE  evidence $EVIDENCE"
say "docker: $(docker version --format '{{.Server.Version}}') / $(docker compose version --short)"
say "git: $(git rev-parse --short HEAD 2>/dev/null || echo unknown)"

step "flow check"
run ./flow check || fail "flow check"

step "boot: ./flow up --build (first boot creates the database and the CA)"
SECONDS=0
if ! ./flow up --build > "$EVIDENCE/build-and-up.log" 2>&1; then
  tail -60 "$EVIDENCE/build-and-up.log" | sed 's/^/      | /' | tee -a "$LOG"
  fail "boot failed (full output in build-and-up.log)"
fi
ok "all services healthy after ${SECONDS}s"
$COMPOSE ps > "$EVIDENCE/compose-ps.txt"
for svc in mysql spring sfu web; do healthy "$svc" || fail "$svc is not healthy"; done
ok "mysql, spring, sfu and web report healthy"
docker image ls --format '{{.Repository}}:{{.Tag}} {{.Size}}' | grep "^${PREFIX}/" > "$EVIDENCE/images.txt"
say "      images: $(tr '\n' ' ' < "$EVIDENCE/images.txt")"

step "LAN root certificate: export, fingerprint, chain, and trust is required"
./flow ca | tee "$EVIDENCE/ca.txt" | sed 's/^/      | /' | tee -a "$LOG"
Fingerprint1=$(openssl x509 -in flow-root.crt -noout -fingerprint -sha256)
expect_eq "$(ca_fp "$EVIDENCE/ca.txt")" "$(fingerprint "$Fingerprint1")" "ca fingerprint mismatch between openssl and ./flow ca"
# The chain has to verify and the certificate has to name the site address.
is_ipv4() { [[ $1 =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}$ ]]; }
if is_ipv4 "$HOST"; then name_check=(-verify_ip "$HOST"); else name_check=(-verify_hostname "$HOST"); fi
expect_eq "2" "$(echo | openssl s_client -connect "$HOST:$HTTPS_PORT" -servername "$HOST" "${name_check[@]}" -CAfile flow-root.crt 2>/dev/null | grep -c 'Verify return code: 0 (ok)')" "the served chain does not verify against flow-root.crt for $HOST"
if curl -sS "https://$SITE/api/health" >/dev/null 2>&1; then fail "the edge answered without the root being trusted"; else untrusted_exit=$?; fi
ok "a client without the root is refused (curl exit $untrusted_exit), so a phone must install flow-root.crt first"
expect_eq "$(cat flow-root.crt)" "$(curl -sS "http://$HOST:$HTTP_PORT/flow-root.crt")" "http root download differs from the exported root"
ok "http://$HOST:$HTTP_PORT/flow-root.crt serves the same bytes as ./flow ca"

step "edge: SPA, API, SFU health, redirects, blocked internal API"
expect_eq "200" "$(code "https://$SITE/api/health")" "GET /api/health"
tls "https://$SITE/api/health" | tee "$EVIDENCE/api-health.json"
expect_eq "ok" "$(tls "https://$SITE/sfu/health" | jq -r .status)" "GET /sfu/health through the edge"
tls "https://$SITE/sfu/health" | tee "$EVIDENCE/sfu-health.json"
tls "https://$SITE/" | grep -q '<div id="app"></div>' || fail "SPA shell not served at /"
asset=$(tls "https://$SITE/" | grep -o 'assets/index-[^"]*\.js' | head -1)
expect_eq "200" "$(code "https://$SITE/$asset")" "hashed asset $asset"
tls -I "https://$SITE/$asset" | grep -qi 'cache-control: public, max-age=31536000, immutable' || fail "hashed asset is not cached immutably"
tls -I "https://$SITE/" | tee "$EVIDENCE/index-headers.txt" | grep -qi 'x-content-type-options: nosniff' || fail "security headers missing"
expect_eq "301" "$(curl -s -o /dev/null -w '%{http_code}' "http://$HOST:$HTTP_PORT/")" "http to https redirect"
expect_eq "https://$SITE/x?y=1" "$(curl -s -o /dev/null -w '%{redirect_url}' "http://$HOST:$HTTP_PORT/x?y=1")" "redirect keeps the path"
expect_eq "https://$SITE/" "$(curl -s -o /dev/null -w '%{redirect_url}' -H 'Host: other.example' "http://127.0.0.1:$HTTP_PORT/")" "unknown Host redirects to the configured site"
tls "https://$SITE/api/config/public" | tee "$EVIDENCE/config-public.json"
expect_eq "https://$SITE" "$(jq -r '.data.publicBaseUrl' "$EVIDENCE/config-public.json")" "publicBaseUrl"
expect_eq "true" "$(jq -r '.data.secureContextRequired' "$EVIDENCE/config-public.json")" "secureContextRequired"
expect_eq "open" "$(jq -r '.data.registration' "$EVIDENCE/config-public.json")" "registration"
expect_eq "404" "$(code -H 'X-Flow-Internal: x' "https://$SITE/sfu/internal/rooms/000000000")" "/sfu/internal through the edge"
expect_eq "404" "$(code -H "X-Flow-Internal: $(env_value FLOW_INTERNAL_TOKEN)" "https://$SITE/sfu/internal/rooms/000000000")" "/sfu/internal through the edge with the real token"
if tls -H 'X-Flow-Internal: x' "https://$SITE/internal/rooms/000000000" | jq -e . >/dev/null 2>&1; then fail "/internal is routed to the SFU"; fi
expect_eq "404" "$(code -H 'X-Flow-Internal: x' "https://$SITE/internal/rooms/000000000")" "/internal through the edge"
tls "https://$SITE/meeting/000000000" | grep -q '<div id="app">' || fail "meeting link does not serve the SPA"
expect_eq "$(sfu_internal /internal/rooms/000000000)" '{"peers":0,"present":false}' "Spring reaches the SFU internal API over the compose network"
expect_eq "$(sfu_status /internal/rooms/000000000 wrong-token)" "401" "the SFU refuses a wrong internal token"
ok "SPA, /api, /sfu/health, redirects, public config; /internal and /sfu/internal are not reachable through the edge, Spring reaches them inside"
# The SFU serves a demo page and a token protected API of its own. Browsers
# use two paths; the rest is not routed.
expect_eq "404" "$(code "https://$SITE/sfu/")" "/sfu/ (the SFU's demo page)"
expect_eq "404" "$(code "https://$SITE/sfu/api/rooms")" "/sfu/api/rooms"
expect_eq "404" "$(code -X POST "https://$SITE/sfu/api/room/create")" "/sfu/api/room/create"
expect_eq "401" "$(code "https://$SITE/sfu/ws?ticket=no-such-ticket")" "/sfu/ws is still routed"
ok "of the SFU only /sfu/ws and /sfu/health are routed; its demo page and its own API answer 404 at the edge"

step "isolation: the edge and the UDP port are on every interface; MySQL, Spring and the SFU only on loopback"
ports=$($COMPOSE ps --format '{{.Ports}}' | tr ',' '\n')
printf '%s\n' "$ports" | tee "$EVIDENCE/published-ports.txt"
MYSQL_PORT=$(env_value FLOW_MYSQL_HOST_PORT); MYSQL_PORT=${MYSQL_PORT:-3307}
SPRING_PORT=$(env_value FLOW_SPRING_HOST_PORT); SPRING_PORT=${SPRING_PORT:-8280}
SFU_PORT=$(env_value FLOW_SFU_HOST_PORT); SFU_PORT=${SFU_PORT:-7300}
UDP_HOST=$MUX; [ -z "$(env_value SFU_UDP_PORT_MIN)" ] || UDP_HOST="$(env_value SFU_UDP_PORT_MIN)-$(env_value SFU_UDP_PORT_MAX)"
# Host ports published on every interface must be exactly the edge and the UDP port.
everywhere=$(printf '%s\n' "$ports" | grep -E '^ *(0\.0\.0\.0|\[::\]):' | sed -E 's/^ *(0\.0\.0\.0|\[::\]):([0-9]+(-[0-9]+)?)->.*/\2/' | sort -u | tr '\n' ' ')
expect_eq "$(printf '%s\n' "$HTTP_PORT" "$HTTPS_PORT" "$UDP_HOST" | sort -u | tr '\n' ' ')" "$everywhere" "host ports published on every interface"
loopback=$(printf '%s\n' "$ports" | grep -E '^ *127\.0\.0\.1:' | sed -E 's/^ *127\.0\.0\.1:([0-9]+)->([0-9]+)\/tcp.*/\1->\2/' | sort | tr '\n' ' ')
expect_eq "$(printf '%s\n' "$MYSQL_PORT->3306" "$SFU_PORT->7100" "$SPRING_PORT->8080" | sort | tr '\n' ' ')" "$loopback" "loopback-only publications"
expect_eq "200" "$(curl -sS -o /dev/null -w '%{http_code}' --max-time 3 "http://127.0.0.1:$SPRING_PORT/api/health")" "Spring on loopback $SPRING_PORT"
expect_eq "ok" "$(curl -sS --max-time 3 "http://127.0.0.1:$SFU_PORT/health" | jq -r .status)" "SFU on loopback $SFU_PORT"
for probe in "http://$HOST:$SPRING_PORT/api/health" "http://$HOST:$SFU_PORT/health" "http://$HOST:$MYSQL_PORT/"; do
  if curl -sS --max-time 3 "$probe" >/dev/null 2>&1; then fail "reachable on the LAN address: $probe"; fi
done
ok "on every interface only $HTTP_PORT/$HTTPS_PORT (tcp) and $UDP_HOST/udp; MySQL, Spring and the SFU answer on loopback only, not on $HOST"
expect_eq "$DB_NAME" "$(sql 'SELECT DATABASE()')" "database name in the MySQL container"
expect_eq "$DB_NAME" "$(sql "SELECT TABLE_SCHEMA FROM information_schema.TABLES WHERE TABLE_NAME='media_revoke' LIMIT 1")" "schema patched in $DB_NAME"
ok "schema is patched in $DB_NAME (SchemaPatch accepted the deployment catalog)"

step "control plane: register, login, room, ICE config, admin, SFU health through Spring"
USER_A="ft-a$(date +%s | cut -c6-10)"
USER_B="ft-b$(date +%s | cut -c6-10)"
# Random for every run: the account stays in the operator's database, and
# a password nobody knows makes it inert. Its ADMIN role is removed at the end.
PASS="Acc-$(openssl rand -hex 10)"
tls -H 'Content-Type: application/json' -d "{\"username\":\"$USER_A\",\"password\":\"$PASS\",\"displayName\":\"Acceptance A\"}" "https://$SITE/api/auth/register" | tee "$EVIDENCE/register.json"
expect_eq "200" "$(jq -r .code "$EVIDENCE/register.json")" "register $USER_A"
login "$USER_A" "$PASS"
expect_eq "$USER_A" "$(api "https://$SITE/api/auth/me" | jq -r '.data.username')" "/api/auth/me"
ROOM=$(api -d '{"roomName":"ft-accept","maxParticipants":4}' "https://$SITE/api/meeting/create" | jq -r '.data.roomId')
[[ $ROOM =~ ^[0-9]{9}$ ]] || fail "room id is not nine digits: $ROOM"
expect_eq "1" "$(sql "SELECT COUNT(*) FROM meeting_room WHERE room_id='$ROOM'")" "room row in $DB_NAME"
api "https://$SITE/api/meeting/ice" | tee "$EVIDENCE/ice.json"
jq -e '.data.iceServers | length > 0' "$EVIDENCE/ice.json" >/dev/null || fail "no ICE servers for the browser"
jq -e '.data.iceServers | map(.urls) | flatten | any(test("^stun:|^turn:"))' "$EVIDENCE/ice.json" >/dev/null || fail "ICE server urls are not stun:/turn:"
ok "ICE servers for the browser: $(jq -c '.data.iceServers' "$EVIDENCE/ice.json")"
run ./flow admin "$USER_A" || fail "./flow admin"
login "$USER_A" "$PASS"   # the role is a claim of the login token
expect_eq "ADMIN" "$(api "https://$SITE/api/auth/me" | jq -r '.data.role')" "role after ./flow admin"
api "https://$SITE/api/admin/health" | tee "$EVIDENCE/admin-health.json"
expect_eq "ok" "$(jq -r '.data.spring' "$EVIDENCE/admin-health.json")" "admin health spring"
expect_eq "ok" "$(jq -r '.data.sfu' "$EVIDENCE/admin-health.json")" "admin health sfu (Spring reached the SFU with the internal token)"
expect_eq "$DB_NAME" "$(jq -r '.data.databaseName' "$EVIDENCE/admin-health.json")" "admin health database"
expect_eq "200" "$(api -X POST "https://$SITE/api/meeting/end/$ROOM" | jq -r .code)" "end room (POST)"
expect_eq "0" "$(sql "SELECT status FROM meeting_room WHERE room_id='$ROOM'")" "room ended"
if tls -H 'Authorization: Bearer not-a-token' "https://$SITE/api/auth/me" | grep -q '"data":{'; then fail "garbage token was accepted"; fi
ok "register, login, room create/end, admin promotion, Spring to SFU health all work through the edge; a garbage token is rejected"

step "log hygiene: tickets, Authorization, Cookie and internal token headers are in neither edge log"
curl -s -o /dev/null "https://$SITE/sfu/ws?ticket=TICKET-SHOULD-NOT-LOG" --cacert flow-root.crt -H 'Connection: Upgrade' -H 'Upgrade: websocket' -H 'Sec-WebSocket-Version: 13' -H 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==' || true
curl -s -o /dev/null -H 'Authorization: Bearer BEARER-SHOULD-NOT-LOG' --cacert flow-root.crt "https://$SITE/api/auth/me" || true
curl -s -o /dev/null -H 'Cookie: token=COOKIE-SHOULD-NOT-LOG' --cacert flow-root.crt "https://$SITE/" || true
curl -s -o /dev/null -H 'X-Flow-Internal: INTERNAL-SHOULD-NOT-LOG' --cacert flow-root.crt "https://$SITE/api/auth/me" || true
sleep 1
$COMPOSE logs --no-log-prefix web > "$EVIDENCE/web.log"
# The evidence is committed with the branch: the operator's own address is not evidence.
sed -i.bak -E 's/"remote_ip":"[^"]*"/"remote_ip":"REDACTED"/g; s/"remote_port":"[0-9]*"/"remote_port":"0"/g; s/"client_ip":"[^"]*"/"client_ip":"REDACTED"/g' "$EVIDENCE/web.log" && rm -f "$EVIDENCE/web.log.bak"
grep -q 'sfu/ws' "$EVIDENCE/web.log" || fail "no access log line for /sfu/ws"
grep -q 'TICKET-SHOULD-NOT-LOG' "$EVIDENCE/web.log" && fail "ticket in access log"
grep -q 'BEARER-SHOULD-NOT-LOG' "$EVIDENCE/web.log" && fail "Authorization header in access log"
grep -q 'COOKIE-SHOULD-NOT-LOG' "$EVIDENCE/web.log" && fail "Cookie header in access log"
grep -q 'INTERNAL-SHOULD-NOT-LOG' "$EVIDENCE/web.log" && fail "X-Flow-Internal header in access log"
ok "access log has /sfu/ws without the ticket, Authorization, Cookie or X-Flow-Internal values"
# A request to an upstream that is down is logged by the error logger with the
# whole request. The invite page carries the ticket in its address, so the
# Referer of requests made from it repeats the ticket.
$COMPOSE stop sfu >/dev/null
expect_eq "502" "$(code -H 'X-Flow-Internal: INTERNAL-SHOULD-NOT-LOG' -H 'Authorization: Bearer BEARER-SHOULD-NOT-LOG' -H 'Cookie: token=COOKIE-SHOULD-NOT-LOG' -H "Referer: https://$SITE/join?ticket=REFERER-SHOULD-NOT-LOG" "https://$SITE/sfu/ws?ticket=TICKET-SHOULD-NOT-LOG")" "/sfu/ws while the SFU is stopped"
expect_eq "502" "$(code "https://$SITE/sfu/health?ticket=TICKET-SHOULD-NOT-LOG")" "/sfu/health while the SFU is stopped"
sleep 1
run_quiet ./flow up || fail "./flow up with the SFU back"
healthy sfu || fail "sfu is not healthy after ./flow up"
$COMPOSE logs --no-log-prefix web > "$EVIDENCE/web.log"
sed -i.bak -E 's/"remote_ip":"[^"]*"/"remote_ip":"REDACTED"/g; s/"remote_port":"[0-9]*"/"remote_port":"0"/g; s/"client_ip":"[^"]*"/"client_ip":"REDACTED"/g' "$EVIDENCE/web.log" && rm -f "$EVIDENCE/web.log.bak"
grep -q '"logger":"http.log.error' "$EVIDENCE/web.log" || fail "no error log line for the request that hit a stopped upstream"
for value in TICKET-SHOULD-NOT-LOG BEARER-SHOULD-NOT-LOG COOKIE-SHOULD-NOT-LOG INTERNAL-SHOULD-NOT-LOG REFERER-SHOULD-NOT-LOG; do
  grep -q -- "$value" "$EVIDENCE/web.log" && fail "$value is in the edge log"
done
grep -q '"uri":"/sfu/ws?ticket=REDACTED"' "$EVIDENCE/web.log" || fail "the access log does not keep the key with the value removed"
ok "error log has the failed upstream request without ticket, Referer, Authorization, Cookie or X-Flow-Internal values; the access log shows ticket=REDACTED"
$COMPOSE logs --no-log-prefix spring sfu mysql > "$EVIDENCE/services.log"
if grep -q -i -E 'JWT_SECRET|FLOW_ADMISSION_SECRET|FLOW_INTERNAL_TOKEN|DB_PASSWORD|MYSQL_ROOT_PASSWORD' "$EVIDENCE/services.log"; then fail "service logs mention a secret variable"; fi
# Step 4 sends the real internal token through the edge on purpose. Its value,
# like every other secret's, must not end up in a log that is kept as evidence.
for key in $(grep -E '^[A-Z_]*(SECRET|PASSWORD|TOKEN)[A-Z_]*=' "$ENV_FILE" | cut -d= -f1); do
  value=$(env_value "$key")
  [ -n "$value" ] || continue
  if grep -rqF -- "$value" "$EVIDENCE"; then fail "the value of $key is in the evidence"; fi
done
ok "service logs do not print secret variables; no value of a secret, password or token in .env is in the evidence"

step "persistence: down keeps volumes, up brings data and the same root"
run_quiet ./flow down || fail "./flow down"
expect_eq "" "$($COMPOSE ps -a -q | tr -d '[:space:]')" "containers after down"
docker volume ls --format '{{.Name}}' | grep -E "^${PROJECT}_(mysql-data|caddy-data)$" > "$EVIDENCE/volumes.txt"
[ "$(wc -l < "$EVIDENCE/volumes.txt" | tr -d ' ')" = 2 ] || fail "volumes were not kept: $(cat "$EVIDENCE/volumes.txt")"
SECONDS=0
run_quiet ./flow up || fail "./flow up after down"
ok "healthy after ${SECONDS}s without a rebuild; volumes kept: $(tr '\n' ' ' < "$EVIDENCE/volumes.txt")"
./flow ca > "$EVIDENCE/ca-after-down.txt"
expect_eq "$(fingerprint "$Fingerprint1")" "$(root_fp)" "root certificate changed"
login "$USER_A" "$PASS"
expect_eq "ADMIN" "$(api "https://$SITE/api/auth/me" | jq -r '.data.role')" "role kept"
ok "user, password and role survive down/up; root certificate fingerprint unchanged"

step "restart recovery: each service's process exits, the restart policy brings it back"
# docker kill and docker stop are manual stops in Docker's terms: no automatic
# restart. To exercise the policy the main process has to exit on its own, so
# PID 1 is signalled from inside the container. kill is a shell builtin in the
# MySQL image, hence sh -c. The SFU image has no shell; a throwaway container
# in its PID namespace sends the signal.
: > "$EVIDENCE/restart.txt"
instance() { docker inspect --format '{{.RestartCount}} {{.State.StartedAt}}' "$($COMPOSE ps -a -q "$1")"; }
for svc in sfu spring mysql web; do
  before=$(instance "$svc")
  case $svc in
    sfu) docker run --rm --pid=container:"$($COMPOSE ps -q sfu)" alpine:3.20 kill -TERM 1 >/dev/null ;;
    *) $COMPOSE exec -T "$svc" sh -c 'kill -TERM 1' || fail "$svc: signalling PID 1 failed" ;;
  esac
  SECONDS=0
  until [ "$(instance "$svc")" != "$before" ]; do
    sleep 1
    [ "$SECONDS" -lt 60 ] || fail "$svc was not restarted by the restart policy"
  done
  wait_healthy "$svc" >/dev/null
  say "      $svc healthy again after ${SECONDS}s" | tee -a "$EVIDENCE/restart.txt"
  for other in mysql spring sfu web; do healthy "$other" || fail "$other unhealthy after $svc exited"; done
done
expect_eq "ok" "$(tls "https://$SITE/sfu/health" | jq -r .status)" "SFU health after restarts"
expect_eq "$USER_A" "$(api "https://$SITE/api/auth/me" | jq -r '.data.username')" "API after MySQL restart"
expect_eq "ok" "$(api "https://$SITE/api/admin/health" | jq -r '.data.sfu')" "Spring to SFU after restarts"
$COMPOSE stop sfu >/dev/null
until [ "$(docker inspect --format '{{.State.Status}}' "$($COMPOSE ps -a -q sfu)")" = exited ]; do sleep 1; done
sleep 3
expect_eq "exited" "$(docker inspect --format '{{.State.Status}}' "$($COMPOSE ps -a -q sfu)")" "SFU came back after a manual stop"
SECONDS=0
run_quiet ./flow up || fail "./flow up after a manual stop"
ok "all four services recover from a process exit through the restart policy and the stack is usable"
ok "a manual stop stays stopped; ./flow up starts it again (${SECONDS}s)"
expect_eq "ok" "$(tls "https://$SITE/sfu/health" | jq -r .status)" "SFU health after ./flow up"

step "backup and restore"
./flow backup | tee "$EVIDENCE/backup.txt" | sed 's/^/      | /' | tee -a "$LOG"
DUMP=$(ls -t backups/flow-*.sql.gz | head -1)
gzip -dc "$DUMP" | grep -q 'CREATE TABLE `user`' || fail "dump has no user table"
expect_eq "1" "$(sql "SELECT COUNT(*) FROM user WHERE username='$USER_A'")" "user A before backup"
tls -H 'Content-Type: application/json' -d "{\"username\":\"$USER_B\",\"password\":\"$PASS\",\"displayName\":\"B\"}" "https://$SITE/api/auth/register" > /dev/null
expect_eq "1" "$(sql "SELECT COUNT(*) FROM user WHERE username='$USER_B'")" "user B registered after backup"
run_quiet ./flow restore "$DUMP" --yes || fail "./flow restore"
expect_eq "0" "$(sql "SELECT COUNT(*) FROM user WHERE username='$USER_B'")" "user B removed by restore"
expect_eq "1" "$(sql "SELECT COUNT(*) FROM user WHERE username='$USER_A'")" "user A restored"
login "$USER_A" "$PASS"
ok "backup dumps the schema and data; restore brings the database back to the dump and restarts the services"

step "the backup keeps the certificate volume too: losing every volume, then restoring both"
mode() { stat -f%Lp "$1" 2>/dev/null || stat -c%a "$1"; }
./flow backup | tee "$EVIDENCE/backup-full.txt" | sed 's/^/      | /' | tee -a "$LOG"
FULL_STAMP=$(ls -t backups/flow-*.caddy-data.tar.gz | head -1 | sed -E 's/.*flow-(.*)\.caddy-data\.tar\.gz/\1/')
DUMP2="backups/flow-$FULL_STAMP.sql.gz"
CERTS="backups/flow-$FULL_STAMP.caddy-data.tar.gz"
[ -f "$DUMP2" ] && [ -f "$CERTS" ] || fail "a backup of one stamp has a dump and a certificate archive"
tar -tzf "$CERTS" > "$EVIDENCE/certs-archive.txt"
grep -q 'caddy/pki/authorities/local/root.crt' "$EVIDENCE/certs-archive.txt" || fail "the certificate archive holds no root certificate"
grep -q 'caddy/pki/authorities/local/root.key' "$EVIDENCE/certs-archive.txt" || fail "the certificate archive holds no CA key: it could not restore what the phones trust"
expect_eq "700" "$(mode backups)" "mode of backups/"
expect_eq "600" "$(mode "$CERTS")" "mode of the certificate archive"
expect_eq "600" "$(mode "$DUMP2")" "mode of the dump"
ENV_COPY="backups/flow-$FULL_STAMP.env"
[ -f "$ENV_COPY" ] || fail "a backup of one stamp has no copy of .env: without it the dump is of no use on another machine"
expect_eq "600" "$(mode "$ENV_COPY")" "mode of the copy of .env"
cmp -s "$ENV_FILE" "$ENV_COPY" || fail "the copy of .env in the backup differs from $ENV_FILE"
expect_eq "1" "$(sql "SELECT COUNT(*) FROM user WHERE username='$USER_A'")" "user A before the volumes go"
# Every volume of this acceptance project goes, as on a lost disk. flow-deploy
# is compared before and after. A name other than the acceptance project never
# reaches this command.
[ "$PROJECT" = "$ACCEPT_PROJECT" ] || fail "refusing down -v on project $PROJECT"
assert_live_untouched
run_quiet $COMPOSE down -v || fail "docker compose down -v"
assert_live_untouched
expect_eq "0" "$(docker volume ls -q | grep -c "^${PROJECT}_")" "volumes of the project left"
SECONDS=0
# Another root after the loss of the volume: the site answers, not with a
# certificate from flow-root.crt. ./flow up says so and exits 1.
flow_up_captured
expect_eq "1" "$UP_STATUS" "./flow up on empty volumes exits 1: the site serves another root than flow-root.crt"
flow_up_said "^  edge: https://$SITE answers, but its certificate is not signed by flow-root.crt"
healthy web || fail "web is not healthy after ./flow up on empty volumes"
ok "a first boot on empty volumes is healthy after ${SECONDS}s; ./flow up exits 1 and says that the root is another one"
./flow ca > "$EVIDENCE/ca-after-volumes-lost.txt"
[ "$(fingerprint "$Fingerprint1")" != "$(root_fp)" ] || fail "the root did not change after the loss of its volume"
say "      root with the volume lost: $(ca_fp "$EVIDENCE/ca-after-volumes-lost.txt")"
if tls -H 'Content-Type: application/json' -d "{\"username\":\"$USER_A\",\"password\":\"$PASS\"}" "https://$SITE/api/auth/login" | jq -e '.data.token' >/dev/null 2>&1; then fail "the user is still there after down -v"; fi
./flow restore "$CERTS" --yes | tee "$EVIDENCE/restore-certs.txt" | sed 's/^/      | /' | tee -a "$LOG"
expect_eq "$(fingerprint "$Fingerprint1")" "$(root_fp)" "root certificate after the restore of the volume"
expect_eq "200" "$(code "https://$SITE/api/health")" "the edge serves the restored certificate"
./flow restore "$DUMP2" --yes | tee "$EVIDENCE/restore-db.txt" | sed 's/^/      | /' | tee -a "$LOG"
login "$USER_A" "$PASS"
expect_eq "ADMIN" "$(api "https://$SITE/api/auth/me" | jq -r '.data.role')" "role after both restores"
ok "the backup holds the dump, the certificates and a copy of .env, for this user only; after down -v a new root is issued, ./flow restore of the archive brings the old root back and the phones keep trusting it; the dump brings the users back"

step "site address change and a non-default HTTPS port: the root certificate stays"
# The acceptance env is restored at the end of this step. 192.0.2.10 is a
# documentation address: this computer reaches it through curl --resolve only.
# Ports stay off 80/443 so this step cannot bind the live edge.
save_env
ALT=192.0.2.10
set_env FLOW_SITE_ADDRESS "$ALT:29443"
set_env SFU_NAT_IPS "$ALT"
set_env FLOW_HTTP_PORT 29080
set_env FLOW_HTTPS_PORT 29443
# The containers come up healthy, and no device can open the site at that
# address: ./flow up says both and exits 1.
flow_up_captured
expect_eq "1" "$UP_STATUS" "./flow up exits 1 with the site on an address that is not this computer's"
flow_up_said "^warning: FLOW_SITE_ADDRESS is $ALT:29443, and this computer has now: "
flow_up_said "^  edge: https://$ALT:29443 did not answer"
healthy web || fail "web is not healthy after ./flow up with the site on $ALT:29443"
ok "./flow up exits 1 at an address that is not this computer's, names it, and leaves the containers healthy"
alt() { curl -sS -o /dev/null -w '%{http_code}' --max-time 10 --resolve "$ALT:29443:127.0.0.1" --cacert flow-root.crt "$@"; }
expect_eq "200" "$(alt "https://$ALT:29443/api/health")" "the site on port 29443"
expect_eq "200" "$(alt "https://$ALT:29443/")" "the SPA on port 29443"
expect_eq "https://$ALT:29443/x?y=1" "$(curl -s -o /dev/null -w '%{redirect_url}' --resolve "$ALT:29080:127.0.0.1" "http://$ALT:29080/x?y=1")" "redirect to the non-default port"
expect_eq "$(cat flow-root.crt)" "$(curl -sS --resolve "$ALT:29080:127.0.0.1" "http://$ALT:29080/flow-root.crt")" "root download on the non-default HTTP port"
./flow ca > "$EVIDENCE/ca-other-address.txt"
expect_eq "$(fingerprint "$Fingerprint1")" "$(root_fp)" "root certificate after the address change"
restore_env
run_quiet ./flow up || fail "./flow up with the operator's address back"
./flow ca > "$EVIDENCE/ca-address-back.txt"
expect_eq "$(fingerprint "$Fingerprint1")" "$(root_fp)" "root certificate after the address change back"
login "$USER_A" "$PASS"
ok "the edge works on $ALT:29443 with ports 29080 and 29443, and back; with the certificate volume kept the root does not change, so phones install nothing again"

step "registration is open; a network list closes it at the edge"
# The operator's .env is restored at the end of this step.
save_env
USER_C="ft-c$(date +%s | cut -c6-10)"
register_c() { curl -sS -o /dev/null -w '%{http_code}' --cacert flow-root.crt -H 'Content-Type: application/json' -d "{\"username\":\"$USER_C\",\"password\":\"$PASS\",\"displayName\":\"Acceptance C\"}" "https://$SITE/api/auth/register"; }
set_env FLOW_REGISTER_CIDRS 203.0.113.0/24
run_quiet ./flow up || fail "./flow up with FLOW_REGISTER_CIDRS"
expect_eq "403" "$(register_c)" "registration from outside the listed networks"
login "$USER_A" "$PASS"
expect_eq "$USER_A" "$(api "https://$SITE/api/auth/me" | jq -r '.data.username')" "login and /api/auth/me are not restricted"
expect_eq "200" "$(code "https://$SITE/api/health")" "/api/health is not restricted"
# The address the edge gives this computer is read from the access log. It is
# the operator's own address, or Docker Desktop's internal one, so it is not
# written to the evidence.
sleep 1
line=$($COMPOSE logs --no-color --no-log-prefix --tail 200 web | grep '"uri":"/api/auth/register"' | tail -1)
seen=$(printf '%s' "$line" | sed -n 's/.*"client_ip":"\([^"]*\)".*/\1/p')
[ -n "$seen" ] || seen=$(printf '%s' "$line" | sed -n 's/.*"remote_ip":"\([^"]*\)".*/\1/p')
[ -n "$seen" ] || fail "the access log names no client address for the refused registration"
# One address is a network of the smallest size the address family has.
bits=32; case $seen in *:*) bits=128 ;; esac
set_env FLOW_REGISTER_CIDRS "$seen/$bits"
run_quiet ./flow up || fail "./flow up with this computer's address listed"
expect_eq "200" "$(register_c)" "registration from a listed address"
restore_env
run_quiet ./flow up || fail "./flow up with the operator's FLOW_REGISTER_CIDRS back"
ok "registration is refused (403) outside FLOW_REGISTER_CIDRS and allowed inside it; login and the other API paths are not affected"

step "server registration policy: closed refuses new accounts even inside the edge list"
save_env
set_env FLOW_REGISTRATION closed
set_env FLOW_REGISTER_CIDRS ""
run_quiet ./flow up || fail "./flow up with FLOW_REGISTRATION=closed"
USER_D="ft-d$(date +%s | cut -c6-10)"
curl -sS -o "$EVIDENCE/register-closed.json" -w '%{http_code}' --cacert flow-root.crt -H 'Content-Type: application/json' -d "{\"username\":\"$USER_D\",\"password\":\"$PASS\",\"displayName\":\"D\"}" "https://$SITE/api/auth/register" > "$EVIDENCE/register-closed.code"
expect_eq "403" "$(tr -d '[:space:]' < "$EVIDENCE/register-closed.code")" "registration while FLOW_REGISTRATION=closed"
grep -q '注册已关闭' "$EVIDENCE/register-closed.json" || fail "closed registration is not the server's 403"
grep -qF -- "$PASS" "$EVIDENCE/register-closed.json" && fail "the closed registration response contains the password"
login "$USER_A" "$PASS"
room=$(api -d '{"roomName":"ft-closed","maxParticipants":4}' "https://$SITE/api/meeting/create" | jq -r '.data.roomId')
[ -n "$room" ] && [ "$room" != null ] || fail "an existing account could not create a meeting while registration is closed"
expect_eq "200" "$(api -o /dev/null -w '%{http_code}' -d "{\"roomId\":\"$room\"}" "https://$SITE/api/meeting/join")" "an existing account could not join while registration is closed"
if [ -n "${seen:-}" ]; then
  set_env FLOW_REGISTER_CIDRS "$seen/$bits"
  run_quiet ./flow up || fail "./flow up with closed registration and the client network allowed at the edge"
  curl -sS -o "$EVIDENCE/register-closed-cidr.json" -w '%{http_code}' --cacert flow-root.crt -H 'Content-Type: application/json' -d "{\"username\":\"${USER_D}x\",\"password\":\"$PASS\",\"displayName\":\"D\"}" "https://$SITE/api/auth/register" > "$EVIDENCE/register-closed-cidr.code"
  expect_eq "403" "$(tr -d '[:space:]' < "$EVIDENCE/register-closed-cidr.code")" "a register CIDR does not reopen closed registration"
  grep -q '注册已关闭' "$EVIDENCE/register-closed-cidr.json" || fail "the edge allowed the client, but the refusal is not the server's"
fi
expect_eq "closed" "$(tls "https://$SITE/api/config/public" | jq -r '.data.registration')" "public config while closed"
login "$USER_A" "$PASS"
restore_env
run_quiet ./flow up || fail "./flow up with the acceptance registration settings back"
expect_eq "open" "$(tls "https://$SITE/api/config/public" | jq -r '.data.registration')" "public config after registration is open again"
ok "FLOW_REGISTRATION=closed is the server's 403, including when the edge would allow the client; an existing account can still log in, create and join"

step "configuration change: one other UDP port, then a range, then back to $UDP_HOST"
# The operator's .env is restored at the end of this step.
save_env
# Container queries need only the base file: the range file refuses an empty range.
BASE_COMPOSE="docker compose --env-file $ENV_FILE -f docker-compose.yml"
started() { docker inspect --format '{{.State.StartedAt}}' "$($BASE_COMPOSE ps -q "$1")"; }
sfu_started=$(started sfu); web_started=$(started web); spring_started=$(started spring); mysql_started=$(started mysql)
sfu_log() { docker logs "$($BASE_COMPOSE ps -q sfu)" 2>&1 | grep -m1 -o 'ICE UDP [a-z ]*: [0-9-]*'; }
sfu_ports() { $BASE_COMPOSE ps sfu --format '{{.Ports}}'; }
SFU_LOOPBACK=$(env_value FLOW_SFU_HOST_PORT); SFU_LOOPBACK=${SFU_LOOPBACK:-7300}

set_env SFU_UDP_MUX_PORT 50101
set_env SFU_UDP_PORT_MIN ""
set_env SFU_UDP_PORT_MAX ""
run_quiet ./flow up || fail "./flow up with SFU_UDP_MUX_PORT=50101"
sfu_ports | tee -a "$LOG" | grep -q '50101->50101/udp' || fail "SFU did not republish 50101/udp"
expect_eq "ICE UDP mux port: 50101" "$(sfu_log)" "SFU log after the port change"
expect_eq "ok" "$(tls "https://$SITE/sfu/health" | jq -r .status)" "SFU after port change"

set_env SFU_UDP_MUX_PORT ""
set_env SFU_UDP_PORT_MIN 50110
set_env SFU_UDP_PORT_MAX 50120
run_quiet ./flow up || fail "./flow up with SFU_UDP_PORT_MIN=50110 SFU_UDP_PORT_MAX=50120"
sfu_ports | tee -a "$LOG" | grep -q '50110-50120->50110-50120/udp' || fail "the UDP range is not published port for port"
# The SFU advertises the port it listens on: every host port must be the same one.
for p in 50110 50116 50120; do
  expect_eq "0.0.0.0:$p [::]:$p" "$(docker port "$($BASE_COMPOSE ps -q sfu)" "$p/udp" | sort | tr '\n' ' ' | sed 's/ $//')" "host port for $p/udp"
done
expect_eq "ICE UDP ports: 50110-50120" "$(sfu_log)" "SFU log in range mode"
expect_eq "ok" "$(tls "https://$SITE/sfu/health" | jq -r .status)" "SFU in range mode"
docker port "$($BASE_COMPOSE ps -q sfu)" 7100/tcp | grep -q ":$SFU_LOOPBACK\$" || fail "the SFU's loopback port is not published in range mode"

restore_env
run_quiet ./flow up || fail "./flow up with the operator's UDP ports back"
sfu_ports | tee -a "$LOG" | grep -q -- "$UDP_HOST" || fail "SFU did not publish $UDP_HOST/udp again"
[ "$sfu_started" != "$(started sfu)" ] || fail "SFU was not recreated by the port change"
expect_eq "$web_started" "$(started web)" "web was recreated by an SFU port change"
expect_eq "$spring_started" "$(started spring)" "spring was recreated by an SFU port change"
expect_eq "$mysql_started" "$(started mysql)" "mysql was recreated by an SFU port change"
ok "SFU recreated on 50101, on the range 50110-50120 (each port published as itself) and back on $UDP_HOST; web, spring and mysql kept their containers"

step "TURN relay: refused with a weak secret, on with a strong one, gone when turned off"
# The operator's TURN settings, if any, are restored at the end of this step.
COMPOSE_TURN="$COMPOSE --profile turn"
save_env
operator_secret=$(env_value FLOW_TURN_SECRET)
spring_started=$(started spring)
ice_turn() { jq -r '.data.iceServers | map(.urls // []) | flatten | map(select(startswith("turn:"))) | join(",")' "${1:--}"; }
if [ -z "$operator_secret" ]; then
  expect_eq "" "$(ice_turn "$EVIDENCE/ice.json")" "turn: entry handed out while TURN is not configured"
  ok "no turn: entry is handed out while TURN is not configured"
fi
set_env COMPOSE_PROFILES turn
set_env FLOW_TURN_URLS "turn:$HOST:3478?transport=udp,turn:$HOST:3478?transport=tcp"
set_env FLOW_TURN_SECRET short
if ./flow up > "$EVIDENCE/turn-weak-secret.txt" 2>&1; then fail "./flow up accepted FLOW_TURN_SECRET=short"; fi
grep -q 'FLOW_TURN_SECRET must be at least 32 characters' "$EVIDENCE/turn-weak-secret.txt" || fail "./flow up did not say why"
grep -q 'Nothing was started' "$EVIDENCE/turn-weak-secret.txt" || fail "./flow up did not stop at the check"
expect_eq "$spring_started" "$(started spring)" "spring was recreated by a refused ./flow up"
ok "COMPOSE_PROFILES=turn with FLOW_TURN_SECRET=short: ./flow up refuses before anything starts"

TURN_SECRET=$(openssl rand -hex 32)
set_env FLOW_TURN_SECRET "$TURN_SECRET"
run_quiet $COMPOSE_TURN build turn || fail "building the turn image"
./flow up > "$EVIDENCE/turn-up.txt" 2>&1 || { tail -40 "$EVIDENCE/turn-up.txt" | tee -a "$LOG"; fail "./flow up with the turn profile"; }
say "      $(grep -E '^warning' "$EVIDENCE/turn-up.txt" | head -n 3 | cut -c1-200 | tr '\n' ';')"
healthy turn || fail "turn is not healthy"
docker logs "$($COMPOSE_TURN ps -q turn)" > "$EVIDENCE/turn.log" 2>&1
grep -qF -- "$TURN_SECRET" "$EVIDENCE/turn.log" && fail "the TURN secret is in the Coturn log"
grep -q 'Bad configuration format' "$EVIDENCE/turn.log" && fail "Coturn does not understand an option it was given: $(grep -m1 'Bad configuration format' "$EVIDENCE/turn.log")"
grep -q 'Black listing: 169.254.0.0-169.254.255.255' "$EVIDENCE/turn.log" || fail "the link-local range is not denied"
login "$USER_A" "$PASS"
api "https://$SITE/api/meeting/ice" > "$EVIDENCE/ice-turn.json"
turn_user=$(jq -r '[.data.iceServers[] | select(has("username"))] | first | .username' "$EVIDENCE/ice-turn.json")
turn_credential=$(jq -r '[.data.iceServers[] | select(has("username"))] | first | .credential' "$EVIDENCE/ice-turn.json")
sed -i.bak -E 's/("credential":")[^"]*/\1REDACTED/' "$EVIDENCE/ice-turn.json" && rm -f "$EVIDENCE/ice-turn.json.bak"
expect_eq "true" "$(jq -r '.data.turnEnabled' "$EVIDENCE/ice-turn.json")" "turnEnabled"
expect_eq "turn:$HOST:3478?transport=udp,turn:$HOST:3478?transport=tcp" "$(ice_turn "$EVIDENCE/ice-turn.json")" "turn urls"
[[ $turn_user =~ ^[0-9]+:[0-9]+$ ]] || fail "the TURN username is not <expiry-unix>:<user-id>: $turn_user"
[ "${turn_user%%:*}" -gt "$(date +%s)" ] || fail "the TURN username's expiry is in the past: $turn_user"
[ -n "$turn_credential" ] && [ "$turn_credential" != "$TURN_SECRET" ] || fail "Spring hands out the TURN secret itself, or no credential"
ok "with a strong secret the turn container is healthy, understands every option it was given and refuses link-local peers; Spring hands out the turn: urls with a derived credential (${#turn_credential} characters), and the secret is not in the Coturn log"
say "      an allocation through $HOST is not checked here: node test/turn-check.js does that"

restore_env
run_quiet ./flow up || fail "./flow up with the operator's TURN settings back"
if [ -z "$operator_secret" ]; then
  expect_eq "" "$($COMPOSE_TURN ps -a -q turn | tr -d '[:space:]')" "turn container after the profile is off"
  login "$USER_A" "$PASS"
  expect_eq "" "$(api "https://$SITE/api/meeting/ice" | ice_turn)" "turn: entry after the profile is off"
  ok "the profile off again: the turn container is removed and the ICE servers are stun-only"
else
  healthy turn || fail "turn is not healthy with the operator's own settings"
  ok "the operator's own TURN settings are back"
fi

step "upgrade: ./flow upgrade --build dumps, rebuilds and rolls behind a health gate"
SECONDS=0
run_quiet ./flow upgrade --build || fail "./flow upgrade --build"
record=$(ls -t backups/upgrade-*.txt | head -1)
grep -q "^image prefix: $PREFIX, tag: $TAG\$" "$record" || fail "upgrade record does not name the images: $record"
grep -q '^git commit: ' "$record" || fail "upgrade record does not name the commit"
grep -q "^$PREFIX/spring:$TAG " "$record" || fail "upgrade record does not list the previous spring image"
[ -n "$(ls -t backups/flow-*.sql.gz | head -1)" ] || fail "no dump before the upgrade"
for svc in mysql spring sfu web; do healthy "$svc" || fail "$svc is not healthy after the upgrade"; done
expect_eq "$USER_A" "$(api "https://$SITE/api/auth/me" | jq -r '.data.username')" "API after the upgrade"
ok "./flow upgrade --build: dump and record of the previous images, all services healthy after ${SECONDS}s"
# The rebuild moved the tags to the new images. The old ones are kept under a
# tag of their own: without one, a rollback would have nothing to put back.
UPGRADE_STAMP=$(sed -n 's/^Flow upgrade record //p' "$record")
kept=$(docker images --format '{{.Repository}}:{{.Tag}}' | { grep -c ":prev-$TAG-$UPGRADE_STAMP\$" || true; })
[ "$kept" -ge 4 ] || fail "the upgrade kept $kept of the previous images under :prev-$TAG-$UPGRADE_STAMP"
ok "the previous images are kept under :prev-$TAG-$UPGRADE_STAMP ($kept), so they survive the rebuild"

# Another image under the same tag stands in for a version to leave: the same
# build with one more label. The rollback has to put the recorded image back.
run_quiet docker build --label flow.acceptance=rollback -f ../deploy/web/Dockerfile -t "$PREFIX/web:$TAG" .. || fail "building the image that stands in for a version to leave"
run_quiet ./flow up || fail "./flow up with the other web image"
recorded_web=$(awk -v k="$PREFIX/web:$TAG" '$1 == k { print $2 }' "$record")
[ -n "$recorded_web" ] || fail "the upgrade record names no web image: $record"
running_web() { docker inspect --format '{{.Image}}' "$($COMPOSE ps -q web)"; }
case "$(running_web)" in "$recorded_web" | sha256:"$recorded_web"*) fail "the other image has the recorded id, so the rollback would prove nothing" ;; esac
run_quiet ./flow rollback "$record" || fail "./flow rollback $record"
case "$(running_web)" in "$recorded_web" | sha256:"$recorded_web"*) ;; *) fail "web does not run the recorded image after the rollback: $(running_web), record $recorded_web" ;; esac
healthy web || fail "web is not healthy after the rollback"
for svc in mysql spring sfu; do healthy "$svc" || fail "$svc is not healthy after the rollback"; done
expect_eq "$USER_A" "$(api "https://$SITE/api/auth/me" | jq -r '.data.username')" "API after the rollback"
kept=$(docker images --format '{{.Repository}}:{{.Tag}}' | { grep -c ":prev-$TAG-$UPGRADE_STAMP\$" || true; })
expect_eq "0" "$kept" "the keep tags of the record are still there after the rollback"
ok "./flow rollback: web runs the image the upgrade recorded again, all services healthy, the keep tags are gone"

step "resource usage at rest"
ps_ids=$($COMPOSE ps -q) || fail "docker compose ps lists nothing"
# One container id per line; read alone would take the first line only.
ids=()
while IFS= read -r id; do [ -n "$id" ] && ids+=("$id"); done <<< "$ps_ids"
[ "${#ids[@]}" -eq 4 ] || fail "expected four running containers, found ${#ids[@]}"
docker stats --no-stream --format '{{.Name}}\t{{.CPUPerc}}\t{{.MemUsage}}' "${ids[@]}" | tee "$EVIDENCE/docker-stats.txt"
docker image ls --format '{{.Repository}}:{{.Tag}}\t{{.Size}}' | grep "^${PREFIX}/" | tee -a "$EVIDENCE/docker-stats.txt"
docker system df -v 2>/dev/null | grep -E "^${PROJECT}_[a-z-]+[[:space:]]" > "$EVIDENCE/volumes-size.txt" || true
sql "SHOW VARIABLES WHERE Variable_name IN ('performance_schema','innodb_buffer_pool_size','max_connections','binlog_expire_logs_seconds')" | tee "$EVIDENCE/mysql-variables.txt"
# The log driver decides how far container logs can grow on a long run.
for svc in mysql spring sfu web; do printf '%s %s\n' "$svc" "$(docker inspect --format '{{.HostConfig.LogConfig.Type}} {{.HostConfig.LogConfig.Config}}' "$($COMPOSE ps -q "$svc")")"; done | tee "$EVIDENCE/log-config.txt"
ok "resource numbers in docker-stats.txt, mysql-variables.txt, volumes-size.txt and log-config.txt"

step "result"
# Before a teardown: the database has to be running for this.
demote
# The evidence is committed with the branch. After every step wrote its files,
# no value of a secret in .env and no password of this run may be in them.
for key in $(grep -E '^[A-Z_]*(SECRET|PASSWORD|TOKEN)[A-Z_]*=' "$ENV_FILE" | cut -d= -f1) ACCEPTANCE_PASSWORD; do
  [ "$key" = ACCEPTANCE_PASSWORD ] && value=$PASS || value=$(env_value "$key")
  [ -n "$value" ] || continue
  grep -rqF -- "$value" "$EVIDENCE" && fail "the value of $key is in the evidence"
done
ok "no secret from .env and no password of this run is in the evidence"
assert_live_untouched
if [ "$CANDIDATE_WATCH" = 1 ]; then
  ok "flow-deploy and flow-accept containers and volumes are unchanged"
else
  ok "flow-deploy containers and volumes are unchanged"
fi
if [ "$TEARDOWN" = 1 ]; then
  ./flow down >/dev/null || fail "./flow down"
  ok "stack stopped (volumes kept)"
fi
printf '%s\n' "${RESULTS[@]}" > "$EVIDENCE/results.txt"
say ""
say "all ${#RESULTS[@]} checks passed. evidence in $EVIDENCE"
