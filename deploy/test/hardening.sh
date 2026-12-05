#!/usr/bin/env bash
# RC2 hardening regression, on an isolated compose project: flow-rc2.
#
# It runs deploy/flow from a copy of deploy/ (deploy-rc2-scratch, a directory
# this script makes and removes; it is never committed), with its own images,
# volumes, ports, database and internal CA. It checks what the RC2 changes to
# deploy/flow promise:
#   1. ./flow init on this computer, and the stack up with images built once
#   2. the address and network validators: as functions, at the command line,
#      and as the registration gate the edge makes of them
#   3. the UDP port range: a program inside it and at both ends, a connected
#      socket, containers of other projects, 10000 ports, a single port with a
#      program and with a container of another project. Every line is checked
#      against an independent reading of the ports taken
#   4. a backup with its manifest, and a restore that refuses a damaged dump
#      before the database is touched; two restores
#   5. the certificate archive: checked before anything is restored
#   6. upgrade --build, twice, and rollback
#   7. the registry path on a local registry: pull, a failed upgrade, rollback,
#      a tag that moved under the same name, a good upgrade, rollback
#   8. recovery after down -v of flow-rc2: database and certificates, in
#      either order
#   9. the statements the application sends to MySQL (for the question of a
#      separate application account; nothing is changed there)
#  10. the LAN address choice on Linux layouts: fixtures, and the real lsof and
#      ss of Ubuntu containers. Neither is a test on a Linux host
#  11. bash 3.2, and what a missing program says
#
# It does not read deploy/.env or deploy/backups. It does not start, stop,
# recreate or delete anything of flow-deploy or flow-accept: their containers,
# volumes and image tags are listed before the run and compared after it. It
# reads the ports other projects' containers publish (docker ps) for the UDP
# check. down -v, restore and the upgrades run against flow-rc2 only.
#
#   deploy/test/hardening.sh             # ends with flow-rc2 gone: containers, volumes, images, scratch
#   deploy/test/hardening.sh --keep      # leaves flow-rc2 running and the scratch in place
#   deploy/test/hardening.sh --from N    # after a --keep run: the steps from N on
#
# Needs: bash, docker, curl, jq, lsof, openssl, and node or python3 for UDP
# sockets. It pulls public.ecr.aws/docker/library/registry:2 and
# public.ecr.aws/docker/library/ubuntu:24.04 when they are not on this machine.
# Ports 41080, 41443, 41317, 41281, 41301 (tcp), 52210-52280 (udp), one UDP
# port of 5500-5599 and one of 6100-6199, and 127.0.0.1:5155 must be free.
# The evidence goes to docs/deployment-evidence/<stamp>-hardening/.
# It runs on macOS as it is: it reads this computer's address with
# `ipconfig getifaddr` and builds its sandboxes from this computer's own
# programs. On a Linux host it was not run.
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/../.." && pwd -P)
unset http_proxy https_proxy HTTP_PROXY HTTPS_PROXY ALL_PROXY all_proxy no_proxy NO_PROXY
export LC_ALL=C

TEARDOWN=1
FROM=1
while [ $# -gt 0 ]; do
  case $1 in
    --keep) TEARDOWN=0; shift ;;
    --from)
      if [ $# -lt 2 ] || ! [[ $2 =~ ^[0-9]+$ ]]; then echo "usage: $0 [--keep] [--from N]" >&2; exit 2; fi
      FROM=$2; shift 2 ;;
    *) echo "usage: $0 [--keep] [--from N]" >&2; exit 2 ;;
  esac
done

PROJECT=flow-rc2
DB=flow_rc2
BEFORE="${DB}_before_restore"
INCOMING="${DB}_restore_incoming"
SERVICES="mysql spring sfu web"
HTTP=41080 HTTPS=41443 MYSQLP=41317 SPRINGP=41281 SFUP=41301
UMIN=52210 UMAX=52220
# A second UDP range, under test while the stack publishes UMIN-UMAX.
RMIN=$((UMAX + 11)) RMAX=$((UMAX + 40)) SINGLE=$((UMAX + 60))
REGPORT=5155
REG="localhost:$REGPORT/$PROJECT"
REGISTRY_IMAGE=public.ecr.aws/docker/library/registry:2
LINUX_IMAGE=public.ecr.aws/docker/library/ubuntu:24.04
SCRATCH="$ROOT/deploy-rc2-scratch"
MARKER=".flow-rc2-scratch"
# The containers that hold UDP ports run from the project's web image, which
# carries the compose labels: their project label is set to another project, so
# that they are containers of another project to compose, deploy/flow and this
# script alike.
HOLDERS_PROJECT=rc2test
# holder_run NAME PORT-MAPPING: such a container, publishing the mapping, asleep
holder_run() {
  docker run -d --rm --label "com.docker.compose.project=$HOLDERS_PROJECT" --name "$1" --entrypoint sleep -p "$2" "$PROJECT/web:rc2" 900 >/dev/null
}
HOLDER1=rc2test-holder HOLDER2=rc2test-range REGISTRY=rc2test-registry

STAMP=$(date +%Y%m%d-%H%M%S)
EVIDENCE="$ROOT/docs/deployment-evidence/$STAMP-hardening"
LOG="$EVIDENCE/hardening.log"
mkdir -p "$EVIDENCE"

STEP=0 RESULTS=() OUT="" RC=0 UNTOUCHED=1
RUN_ENV=(env)
FLOW_CMD=(./flow)
LISTENER_PIDS=()
PW="" SITE="" LANIP="" ROOT_FP="" B1="" GOOD=""

say() { printf '%s\n' "$*" | tee -a "$LOG"; }
step() { local n=${FUNCNAME[1]#step_}; STEP=$((10#$n)); say ""; say "[$n] $*"; }
ok() { say "  ok: $*"; RESULTS+=("ok   $(printf '%02d' "$STEP") $*"); }
fail() {
  say "  FAIL: $*"
  RESULTS+=("FAIL $(printf '%02d' "$STEP") $*")
  exit 1
}

# The validators and the .env readers, as deploy/flow has them.
eval "$(awk '$0 ~ /^(env_value|set_env|is_ipv4|is_ipv6|is_cidr|is_port|cidr_reason)\(\) \{/ { on = 1 } on { print } on && /^}/ { on = 0 }' "$ROOT/deploy/flow")"
ENV_FILE="$SCRATCH/.env"
env_in() { (ENV_FILE="$1/.env"; export ENV_FILE; env_value "$2"); }
site_of() { local s=$1; printf '%s\n' "${s%%:*}"; }

# Runs ./flow in DIR. OUT holds what it printed, RC its status. With TRY_FILE
# set, the output goes to that file instead of the log.
try_in() {
  local dir=$1
  shift
  OUT=$(cd "$dir" && "${RUN_ENV[@]}" "${FLOW_CMD[@]}" "$@" 2>&1 </dev/null) && RC=0 || RC=$?
  if [ -n "${TRY_FILE:-}" ]; then
    printf '%s\n' "$OUT" > "$TRY_FILE"
    if [ "$RC" != 0 ]; then tail -40 "$TRY_FILE" | sed 's/^/      | /' | tee -a "$LOG" >&2; fi
    unset TRY_FILE
  else
    printf '%s\n' "$OUT" | sed 's/^/      | /' | tee -a "$LOG"
  fi
}
try() { try_in "$SCRATCH" "$@"; }
run() {
  local out status
  out=$("$@" 2>&1 </dev/null) && status=0 || status=$?
  OUT=$out RC=$status
  printf '%s\n' "$out" | sed 's/^/      | /' | tee -a "$LOG"
  return "$status"
}
expect_rc() { [ "$RC" = "$1" ] || fail "$2: exit $RC, want $1"; }
expect_eq() { [ "$2" = "$1" ] || fail "$3: got '$2', want '$1'"; }
expect_out() { grep -qF -- "$1" <<< "$OUT" || fail "$2: the output does not say '$1'"; }
expect_re() { grep -qE -- "$1" <<< "$OUT" || fail "$2: the output has no '$1'"; }
expect_no() { ! grep -qF -- "$1" <<< "$OUT" || fail "$2: the output says '$1'"; }
want() { [ "$1" -ge "$FROM" ]; }

# --- the state of everything this run must not touch, and of its own stack ---
others_state() {
  {
    docker ps -a --format '{{.Names}}' | grep -E '^flow-(deploy|accept)-' | sort | while read -r c; do
      docker inspect --format '{{.Name}} {{.Id}} {{.State.StartedAt}} {{.Image}}' "$c"
    done
    docker volume ls -q | grep -E '^flow-(deploy|accept)_' | sort || true
    docker image ls --format '{{.Repository}}:{{.Tag}} {{.ID}}' | grep -E '^flow(-accept)?/' | sort || true
  } || true
}
my_state() {
  docker ps -a --filter "label=com.docker.compose.project=$PROJECT" --format '{{.Names}}' | sort | while read -r c; do
    docker inspect --format '{{.Name}} {{.Id}} {{.State.StartedAt}} {{.Image}}' "$c"
  done
}
my_ids() {
  local cid
  for cid in $("${COMPOSE[@]}" ps -q); do docker inspect --format '{{.Config.Image}} {{.Image}}' "$cid"; done | sort -u
  return 0
}
assert_untouched() {
  local now tries=0
  now=$(others_state)
  # Read again if it differs: one incomplete answer of Docker is no change.
  while [ "$now" != "$OTHERS0" ] && [ "$tries" -lt 2 ]; do
    sleep 2
    tries=$((tries + 1))
    now=$(others_state)
  done
  if [ "$now" = "$OTHERS0" ]; then
    [ "$tries" = 0 ] || say "  ($tries more reading(s) were needed to see flow-deploy and flow-accept as they were)"
    say "  ok: flow-deploy and flow-accept are as they were: containers, started-at times, volumes, image tags"
  else
    say "  FAIL: flow-deploy or flow-accept changed during the run"
    printf '%s\n' "$now" > "$EVIDENCE/others-after.txt"
    diff <(printf '%s\n' "$OTHERS0") "$EVIDENCE/others-after.txt" | sed 's/^/      | /' | tee -a "$LOG" || true
    RESULTS+=("FAIL -- flow-deploy or flow-accept changed during the run")
    UNTOUCHED=0
  fi
}
same_state() { # FILE DESCRIPTION: no container of the project was made, recreated or restarted
  # Docker on a busy machine may answer one call incompletely: a difference is
  # read again before it counts. A container that was made again stays different.
  local tries=0
  [ -f "$1" ] || fail "$2: the state saved before it ($1) is missing"
  until my_state 2>/dev/null | cmp -s "$1" -; do
    tries=$((tries + 1))
    if [ "$tries" -lt 3 ]; then sleep 2; continue; fi
    my_state | diff "$1" - | head -20 | sed 's/^/      | /' | tee -a "$LOG" || true
    fail "$2: a container of $PROJECT was made, recreated or restarted"
  done
  [ "$tries" = 0 ] || say "      ($tries more reading(s) of the containers were needed before the state matched)"
  rm -f "$1"
}
save_state() { my_state > "$1"; }

# A copy of the good backup under another name in bad/, with a manifest of its
# own, for the files a restore must refuse.
bad_manifest() {
  local n=$1 f
  : > "$SCRATCH/bad/$n.sha256"
  for f in sql.gz caddy-data.tar.gz env; do
    [ -f "$SCRATCH/bad/$n.$f" ] || continue
    printf '%s  %s\n' "$(shasum -a 256 "$SCRATCH/bad/$n.$f" | cut -d' ' -f1)" "$n.$f" >> "$SCRATCH/bad/$n.sha256"
  done
}
bad_copy() {
  local n=$1
  cp "$GOOD.sql.gz" "$SCRATCH/bad/$n.sql.gz"
  cp "$GOOD.caddy-data.tar.gz" "$SCRATCH/bad/$n.caddy-data.tar.gz"
  cp "$GOOD.env" "$SCRATCH/bad/$n.env"
  bad_manifest "$n"
}
# refuse NAME EXPECTED-LINE DESCRIPTION [x: the tool does not say "Nothing was restored" in this message]
refuse() {
  local n=$1
  save_state "$EVIDENCE/state-refuse.txt"
  try restore "bad/$n.sql.gz" --yes
  expect_rc 1 "restore of $3"
  [ -n "${4:-}" ] || expect_out "Nothing was restored" "restore of $3"
  expect_out "$2" "restore of $3"
  expect_eq 8 "$(live_tables)" "tables of $DB after the restore of $3 was refused"
  same_state "$EVIDENCE/state-refuse.txt" "the restore of $3"
  say "  ok: refused, the database and the containers untouched: $3"
  RESULTS+=("ok   $(printf '%02d' "$STEP") refused: $3")
}

COMPOSE=(docker compose --env-file "$SCRATCH/.env" -f "$SCRATCH/docker-compose.yml" -f "$SCRATCH/compose.udp-range.yml")
load_pw() { PW=$(env_value DB_PASSWORD); }
sql() { MYSQL_PWD="$PW" "${COMPOSE[@]}" exec -T -e MYSQL_PWD mysql mysql -uroot -N -B "$DB" -e "$1"; }
sql_admin() { MYSQL_PWD="$PW" "${COMPOSE[@]}" exec -T -e MYSQL_PWD mysql mysql -uroot -N -B -e "$1"; }
# A dump of $DB under bad/, made the way sql_db_dump of the helper makes one.
db_dump() { MYSQL_PWD="$PW" "${COMPOSE[@]}" exec -T -e MYSQL_PWD mysql mysqldump -uroot --single-transaction --routines --triggers --no-tablespaces "$DB" | gzip > "$SCRATCH/bad/$1.sql.gz" || fail "mysqldump of $DB"; }
live_tables() { sql "SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA='$DB' AND TABLE_TYPE='BASE TABLE'"; }
schema_count() { sql_admin "SELECT COUNT(*) FROM information_schema.SCHEMATA WHERE SCHEMA_NAME='$1'"; }
user_rows() { sql "SELECT COUNT(*) FROM user WHERE username='$1'"; }
healthy() {
  local cid
  cid=$("${COMPOSE[@]}" ps -q "$1")
  [ -n "$cid" ] && [ "$(docker inspect --format '{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{end}}' "$cid")" = "running healthy" ]
}
wait_healthy() {
  local waited=0
  until healthy "$1"; do
    sleep 2; waited=$((waited + 2))
    [ "$waited" -lt 180 ] || fail "$1 did not become healthy in 180s"
  done
}
# CA_FILE: the root a request trusts; the deployment's flow-root.crt unless.
site_code() { curl -sS --max-time 10 -o /dev/null -w '%{http_code}' --cacert "${CA_FILE:-$SCRATCH/flow-root.crt}" "https://$SITE$1" 2>/dev/null || true; }
post_code() { curl -sS --max-time 10 -o /dev/null -w '%{http_code}' --cacert "${CA_FILE:-$SCRATCH/flow-root.crt}" -H 'Content-Type: application/json' -d "$2" "https://$SITE$1" 2>/dev/null || true; }
register_code() { post_code /api/auth/register "{\"username\":\"$1\",\"password\":\"$2\",\"displayName\":\"RC2\"}"; }
login_code() { post_code /api/auth/login "{\"username\":\"$1\",\"password\":\"$2\"}"; }
root_fp() { openssl x509 -in "$SCRATCH/flow-root.crt" -noout -fingerprint -sha256 | cut -d= -f2; }
volume_root_fp() { "${COMPOSE[@]}" exec -T web openssl x509 -in /data/caddy/pki/authorities/local/root.crt -noout -fingerprint -sha256 | cut -d= -f2; }
# The address a request from this computer has inside Docker, as the edge
# logged it. Never printed: it is only used to build a list that lets it pass.
seen_ip() {
  "${COMPOSE[@]}" logs --no-log-prefix --tail 300 web 2>/dev/null | grep -F '/api/auth/register' | tail -1 |
    sed -n 's/.*"remote_ip":"\([^"]*\)".*/\1/p' | sed 's/^::ffff://'
}

wait_udp() {
  local waited=0
  LISTENER_PIDS+=($!)
  until lsof -nP -iUDP:"$1" >/dev/null 2>&1; do sleep 0.2; waited=$((waited + 1)); [ "$waited" -lt 50 ] || fail "the UDP socket on $1 did not appear"; done
}
# UDP sockets on this computer, for the port checks. Nothing is ever sent.
#   udp_listen PORT      bound on PORT
#   udp_connected PORT   bound on PORT and connected to 192.0.2.1:9
#   udp_remote PORT      an ephemeral port, connected to 192.0.2.1:PORT: PORT is
#                        only a remote port here
udp_listen() {
  if command -v node >/dev/null 2>&1; then
    node -e "require('dgram').createSocket('udp4').bind($1)" &
  elif command -v python3 >/dev/null 2>&1; then
    python3 -c "import socket, time; s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); s.bind(('', $1)); time.sleep(600)" &
  else
    fail "neither node nor python3 is installed: the UDP sockets of the port checks"
  fi
  wait_udp "$1"
}
udp_connected() {
  if command -v node >/dev/null 2>&1; then
    node -e "const s = require('dgram').createSocket('udp4'); s.bind($1, () => s.connect(9, '192.0.2.1')); setInterval(() => {}, 60000);" &
  else
    python3 -c "import socket, time; s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); s.bind(('', $1)); s.connect(('192.0.2.1', 9)); time.sleep(600)" &
  fi
  wait_udp "$1"
}
udp_remote() {
  if command -v node >/dev/null 2>&1; then
    node -e "const s = require('dgram').createSocket('udp4'); s.bind(0, () => s.connect($1, '192.0.2.1')); setInterval(() => {}, 60000);" &
  else
    python3 -c "import socket, time; s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); s.connect(('192.0.2.1', $1)); time.sleep(600)" &
  fi
  wait_udp "$1"
}
listeners_stop() {
  local p
  for p in ${LISTENER_PIDS[@]+"${LISTENER_PIDS[@]}"}; do kill "$p" 2>/dev/null || true; done
  for p in ${LISTENER_PIDS[@]+"${LISTENER_PIDS[@]}"}; do wait "$p" 2>/dev/null || true; done
  LISTENER_PIDS=()
}

# The first port from FROM that nothing holds on this computer, by lsof.
free_udp() {
  local from=$1 to=$2 p
  for p in $(seq "$from" "$to"); do
    lsof -nP -iUDP:"$p" >/dev/null 2>&1 || { printf '%s\n' "$p"; return 0; }
  done
  return 1
}
# The UDP ports from MIN to MAX that are taken, read separately from
# deploy/flow: by lsof (the local port), and by what the running containers of
# other projects publish (docker inspect). With CONTAINERS: no lsof.
udp_taken() {
  local min=$1 max=$2 c
  {
    if [ "${3:-}" != containers ]; then
      lsof -nP -Fpcn -iUDP 2>/dev/null | awk -v min="$min" -v max="$max" '
        /^c/ { cmd = substr($0, 2) }
        /^n/ {
          p = substr($0, 2); sub(/->.*/, "", p); sub(/^.*:/, "", p)
          if (p ~ /^[0-9]+$/ && p + 0 >= min + 0 && p + 0 <= max + 0 && cmd !~ /[Dd]ocker/) print p
        }' || true
    fi
    for c in $(docker ps -q); do
      docker inspect --format '{{.Name}} {{range $k, $v := .NetworkSettings.Ports}}{{if $v}}{{range $v}}{{$k}} {{.HostPort}} {{end}}{{end}}{{end}}' "$c" 2>/dev/null
    done | awk -v p="/$PROJECT-" '
      { for (i = 2; i <= NF; i += 2) if ($i ~ /\/udp$/ && index($1, p) != 1) print $(i + 1) }' || true
  } | awk -v min="$min" -v max="$max" '$1 + 0 >= min + 0 && $1 + 0 <= max + 0 { print $1 + 0 }' | sort -n | uniq
}
# What ./flow check (in OUT) said of the range in .env, against the reading
# of the UDP ports taken in it: every one of them, five lines at most, then
# the count of the rest. The reading is taken before the command (range_read)
# and after it: a socket of this computer's own programs may come and go
# between the two.
RANGE_BEFORE=""
range_read() { RANGE_BEFORE=$(udp_taken "$(env_value SFU_UDP_PORT_MIN)" "$(env_value SFU_UDP_PORT_MAX)" ${1:+"$1"}); }
range_lines() {
  if [ "$2" -le 5 ]; then printf '%s\n' "$1"; else printf '%s\n' "$1" | head -5; fi
}
range_count() { printf '%s\n' "$1" | grep -c '^[0-9]' || true; }
expect_range() {
  local min max after before got n
  min=$(env_value SFU_UDP_PORT_MIN); max=$(env_value SFU_UDP_PORT_MAX)
  after=$(udp_taken "$min" "$max" ${1:+"$1"})
  before=${RANGE_BEFORE:-$after}
  RANGE_BEFORE=""
  got=$(printf '%s\n' "$OUT" | sed -nE "s/^(warning|error): port ([0-9]*)\/udp is inside the SFU UDP range $min-$max .*/\2/p" | sort -n)
  if [ "$(range_lines "$after" "$(range_count "$after")")" = "$(printf '%s\n' "$got")" ]; then
    n=$(range_count "$after")
  elif [ "$(range_lines "$before" "$(range_count "$before")")" = "$(printf '%s\n' "$got")" ]; then
    n=$(range_count "$before")
  else
    expect_eq "$(range_lines "$after" "$(range_count "$after")")" "$(printf '%s\n' "$got")" "the lines of the range $min-$max are the ports taken, all of them"
  fi
  if [ "$n" -le 5 ]; then
    expect_no "more UDP port(s)" "the range $min-$max: nothing is left unlisted"
  else
    expect_out "$((n - 5)) more UDP port(s) of the range $min-$max are in use." "the range $min-$max: the $((n - 5)) ports beyond five are counted"
  fi
  say "      the range $min-$max: $n UDP port(s) taken, read by lsof and docker inspect, separately from deploy/flow"
}
other_runs() { docker ps --format '{{.Names}}' | grep -qx "$1"; }

# A PATH directory with every program of this shell's PATH, except the names
# given: a machine without them, for one command.
sandbox() {
  local dir=$1 d f b
  shift
  if [ -f "$dir/.made" ]; then return 0; fi
  mkdir -p "$dir"
  for d in $(printf '%s' "$PATH" | tr ':' ' '); do
    [ -d "$d" ] || continue
    for f in "$d"/*; do
      [ -f "$f" ] && [ -x "$f" ] || continue
      b=${f##*/}
      case " $* " in *" $b "*) continue ;; esac
      [ -e "$dir/$b" ] || ln -s "$f" "$dir/$b"
    done
  done
  : > "$dir/.made"
}

# The scratch: a copy of deploy/ without .env, the certificates and the backups.
prepare_scratch() {
  local leftovers
  if [ -e "$SCRATCH" ]; then
    [ -f "$SCRATCH/$MARKER" ] || fail "$SCRATCH exists and was not made by this script: remove it by hand"
    if [ "$FROM" = 1 ]; then
      leftovers=$(docker ps -aq --filter "label=com.docker.compose.project=$PROJECT")
      if [ -n "$leftovers" ]; then
        say "  containers of $PROJECT from an earlier run are removed"
        docker rm -f -v $leftovers >/dev/null
      fi
      docker volume ls -q --filter "label=com.docker.compose.project=$PROJECT" | while read -r v; do docker volume rm "$v" >/dev/null; done
      docker network ls -q --filter "label=com.docker.compose.project=$PROJECT" | while read -r n; do docker network rm "$n" >/dev/null 2>&1 || true; done
      rm -rf "$SCRATCH"
    else
      cp "$ROOT/deploy/flow" "$SCRATCH/flow"
      return 0
    fi
  fi
  mkdir "$SCRATCH"
  (cd "$ROOT/deploy" && tar cf - --exclude=./backups --exclude=./.env --exclude='*.crt' .) | (cd "$SCRATCH" && tar xf -)
  find "$SCRATCH" -maxdepth 1 -name '.env.*' ! -name '.env.example' -delete
  [ -f "$SCRATCH/flow" ] && [ -f "$SCRATCH/.env.example" ] && [ -f "$SCRATCH/docker-compose.yml" ] || fail "the copy of deploy/ is incomplete"
  [ ! -e "$SCRATCH/.env" ] || fail "the copy of deploy/ has a .env"
  echo "Made by deploy/test/hardening.sh: the scratch of project $PROJECT. Safe to remove." > "$SCRATCH/$MARKER"
}

# What the run must refuse before it starts anything.
guard_env() {
  local name
  expect_eq "$PROJECT" "$(env_value FLOW_PROJECT_NAME)" "FLOW_PROJECT_NAME in the scratch .env"
  expect_eq "$DB" "$(env_value DB_NAME)" "DB_NAME in the scratch .env"
  expect_eq "$PROJECT" "$(env_value FLOW_IMAGE_PREFIX)" "FLOW_IMAGE_PREFIX in the scratch .env"
  for p in "$HTTP" "$HTTPS" "$MYSQLP" "$SPRINGP" "$SFUP"; do
    case $p in 80 | 443) fail "refusing: port $p is the live site's" ;; esac
  done
  [ "$(cd "$SCRATCH" && pwd -P)" != "$(cd "$ROOT/deploy" && pwd -P)" ] || fail "the scratch is deploy/ itself"
  name=$("${COMPOSE[@]}" config --format json | jq -r .name)
  expect_eq "$PROJECT" "$name" "the compose project of the scratch"
}

record_of() { printf '%s\n' "$OUT" | sed -n 's/.*recorded in \(backups\/upgrade-[^ ]*\.txt\).*/\1/p' | head -1; }
# TAGS of the form prefix/service:prev-TAG-STAMP that exist, one a line.
prev_tags() { docker image ls --format '{{.Repository}}:{{.Tag}}' | grep -E "^$1/[^:]+:prev-$2-[0-9]{8}-[0-9]{6}$" || true; }

on_exit() {
  local rc=$?
  trap - EXIT INT TERM
  set +e
  if [ "$rc" != 0 ]; then say ""; say "the run stopped in step $STEP (status $rc)"; fi
  if [ -f "$SCRATCH/$MARKER" ]; then
    cp "$SCRATCH"/backups/upgrade-*.txt "$SCRATCH"/backups/flow-*.sha256 "$EVIDENCE/" 2>/dev/null
  fi
  [ -z "${OTHERS0:-}" ] || assert_untouched
  listeners_stop
  docker rm -f "$HOLDER1" "$HOLDER2" >/dev/null 2>&1 || true
  if [ "$TEARDOWN" = 1 ]; then teardown; else say "--keep: project $PROJECT and $SCRATCH stay"; fi
  printf '%s\n' ${RESULTS[@]+"${RESULTS[@]}"} > "$EVIDENCE/results.txt"
  say ""; say "evidence: $EVIDENCE"
  if [ "$UNTOUCHED" = 0 ]; then exit 1; fi
  exit $rc
}
trap on_exit EXIT
trap 'exit 130' INT TERM

teardown() {
  local t v
  say ""
  say "teardown: project $PROJECT (containers, network, volumes), its images, the scratch"
  listeners_stop
  docker rm -f "$HOLDER1" "$HOLDER2" >/dev/null 2>&1 || true
  docker stop "$REGISTRY" >/dev/null 2>&1 || true
  if [ -f "$SCRATCH/.env" ] && [ -f "$SCRATCH/docker-compose.yml" ]; then
    (cd "$SCRATCH" && "${COMPOSE[@]}" down -v --remove-orphans) > "$EVIDENCE/teardown.log" 2>&1 || true
  fi
  docker ps -aq --filter "label=com.docker.compose.project=$PROJECT" | while read -r t; do docker rm -f -v "$t" >> "$EVIDENCE/teardown.log" 2>&1; done
  docker volume ls -q --filter "label=com.docker.compose.project=$PROJECT" | while read -r v; do docker volume rm "$v" >> "$EVIDENCE/teardown.log" 2>&1; done
  docker network ls -q --filter "label=com.docker.compose.project=$PROJECT" | while read -r n; do docker network rm "$n" >> "$EVIDENCE/teardown.log" 2>&1 || true; done
  docker image ls --format '{{.Repository}}:{{.Tag}}' | grep -E "^(flow-rc2|localhost:$REGPORT/flow-rc2)/" | while read -r t; do
    echo "docker rmi $t" >> "$EVIDENCE/teardown.log"
    docker rmi "$t" >> "$EVIDENCE/teardown.log" 2>&1 || true
  done
  if [ -f "$SCRATCH/$MARKER" ]; then rm -rf "$SCRATCH"; fi
  docker volume ls -q | sort > "$EVIDENCE/volumes-after.txt"
  if [ -f "$EVIDENCE/volumes-before.txt" ]; then
    comm -13 "$EVIDENCE/volumes-before.txt" "$EVIDENCE/volumes-after.txt" > "$EVIDENCE/volumes-new.txt" || true
    if [ -s "$EVIDENCE/volumes-new.txt" ]; then say "  volumes made during the run that are still there (see volumes-new.txt)"; fi
  fi
  if [ -z "$(my_state)" ] && [ ! -e "$SCRATCH" ]; then
    say "  ok: nothing of $PROJECT is left"
  else
    say "  FAIL: something of $PROJECT is left"
    RESULTS+=("FAIL -- something of $PROJECT is left after the teardown")
    UNTOUCHED=0
  fi
}

say "Flow RC2 hardening $STAMP"
say "project $PROJECT in $SCRATCH (live flow-deploy and candidate flow-accept are not this run)"
say "docker: $(docker version --format '{{.Server.Version}}') / $(docker compose version --short)"
say "git: $(git -C "$ROOT" rev-parse --short HEAD), bash $BASH_VERSION on $(uname -srm)"
command -v jq >/dev/null 2>&1 || { echo "jq is not installed" >&2; exit 2; }
command -v curl >/dev/null 2>&1 || { echo "curl is not installed" >&2; exit 2; }
command -v openssl >/dev/null 2>&1 || { echo "openssl is not installed" >&2; exit 2; }
docker info >/dev/null 2>&1 || { echo "docker is not reachable" >&2; exit 2; }
OTHERS0=$(others_state)
printf '%s\n' "$OTHERS0" > "$EVIDENCE/others-before.txt"
docker volume ls -q | sort > "$EVIDENCE/volumes-before.txt"
prepare_scratch
NOJQ="$SCRATCH/sandbox/no-jq"
NOLSOF="$SCRATCH/sandbox/no-lsof"
NOGZIP="$SCRATCH/sandbox/no-gzip"
NOOPENSSL="$SCRATCH/sandbox/no-openssl"
NOTAR="$SCRATCH/sandbox/no-tar"
LINUXBIN="$SCRATCH/sandbox/linux"

# ---------------------------------------------------------------- 1 --------
step_01() {
  step "boot: ./flow init on this computer, its own ports and project, ./flow up --build"
  try init
  expect_rc 0 "./flow init"
  expect_out "wrote .env (mode 600) with generated secrets." "./flow init"
  LANIP=$(env_value FLOW_SITE_ADDRESS)
  is_ipv4 "$LANIP" || fail "init wrote FLOW_SITE_ADDRESS='$LANIP': not an IPv4 address"
  expect_re "are (set to this computer's address|set to) $LANIP" "./flow init names the address it wrote"
  ok "init chose $LANIP: $(printf '%s\n' "$OUT" | grep 'SFU_NAT_IPS are' | head -1)"
  set_env FLOW_PROJECT_NAME "$PROJECT"
  set_env FLOW_IMAGE_PREFIX "$PROJECT"
  set_env FLOW_IMAGE_TAG rc2
  set_env DB_NAME "$DB"
  set_env FLOW_HTTP_PORT "$HTTP"
  set_env FLOW_HTTPS_PORT "$HTTPS"
  set_env FLOW_MYSQL_HOST_PORT "$MYSQLP"
  set_env FLOW_SPRING_HOST_PORT "$SPRINGP"
  set_env FLOW_SFU_HOST_PORT "$SFUP"
  set_env SFU_UDP_PORT_MIN "$UMIN"
  set_env SFU_UDP_PORT_MAX "$UMAX"
  set_env FLOW_SITE_ADDRESS "$LANIP:$HTTPS"
  set_env SFU_NAT_IPS "$LANIP"
  guard_env
  load_pw
  SITE=$(env_value FLOW_SITE_ADDRESS)
  grep -E '^[A-Z_]+=' "$SCRATCH/.env" | grep -v -E '^(DB_PASSWORD|JWT_SECRET|FLOW_ADMISSION_SECRET|FLOW_INTERNAL_TOKEN|FLOW_TURN_SECRET|FLOW_BOOTSTRAP_PASSWORD|FLOW_TURN_URLS)=' > "$EVIDENCE/env.txt"
  ok "the scratch .env names project $PROJECT, database $DB, ports $HTTP/$HTTPS/$MYSQLP/$SPRINGP/$SFUP, UDP $UMIN-$UMAX (env.txt has it without the secrets)"

  try check
  expect_rc 0 "./flow check before the first start"
  expect_out "check ok (LAN certificate, $LANIP https://$SITE, UDP to $LANIP," "./flow check before the first start"
  save_state "$EVIDENCE/state-empty.txt"

  SECONDS=0
  TRY_FILE="$EVIDENCE/boot-build.log"
  try up --build
  expect_rc 0 "./flow up --build"
  for svc in $SERVICES; do healthy "$svc" || fail "$svc is not healthy after the first start"; done
  ok "mysql, spring, sfu and web are healthy after ${SECONDS}s of ./flow up --build (boot-build.log)"
  docker image ls --format '{{.Repository}}:{{.Tag}} {{.ID}} {{.Size}}' | grep "^$PROJECT/" | tee "$EVIDENCE/images.txt" | sed 's/^/      | /' | tee -a "$LOG"
  "${COMPOSE[@]}" ps > "$EVIDENCE/compose-ps.txt"

  try ca
  expect_rc 0 "./flow ca"
  ROOT_FP=$(root_fp)
  printf '%s\n' "$OUT" > "$EVIDENCE/ca.txt"
  expect_eq 200 "$(site_code /api/health)" "the site answers with a certificate of its own root"
  ok "root SHA-256 $ROOT_FP; https://$SITE/api/health is 200 for a client that trusts flow-root.crt"

  try lan
  expect_rc 0 "./flow lan on this computer"
  expect_re "devices on the network reach this computer at [0-9.]+: " "./flow lan"
  expect_out "at $LANIP: " "./flow lan names the address the site is on"
  expect_out "the site answers from this computer" "./flow lan"
  printf '%s\n' "$OUT" > "$EVIDENCE/lan-macos.txt"
  ok "./flow lan: devices reach this computer at $LANIP, and the site answers from this computer"
}

# ---------------------------------------------------------------- 2 --------
step_02() {
  local valid=0 refused=0 key value expect code seen
  step "validators: the function table, the command line, and the registration gate"
  takes() {
    if is_cidr "$1"; then valid=$((valid + 1)); printf 'valid   %s\n' "$1"; else fail "'$1' is refused, and is a valid address or network"; fi
  }
  refuses() {
    if is_cidr "$1"; then fail "'$1' is taken as valid"; fi
    reason=$(cidr_reason "$1")
    case $reason in
      *"$2"*) refused=$((refused + 1)); printf 'refused %-22s %s\n' "'$1'" "$reason" ;;
      *) fail "'$1' says: $reason (want: $2)" ;;
    esac
  }
  {
    echo "is_cidr, is_ipv4, is_ipv6 and cidr_reason as deploy/flow has them, under bash $BASH_VERSION"
    for e in 0.0.0.0 192.168.1.50 10.0.0.1 255.255.255.255 192.168.1.0/24 10.0.0.0/8 0.0.0.0/0 192.168.1.5/32 2001:db8::/32 ::/0 2001:db8::/128 ::1 2001:db8::1 ::ffff:10.0.0.1 fe80::1 1:2:3:4:5:6:7:8 1:2:3:4:5:6:1.2.3.4; do takes "$e"; done
    while IFS='|' read -r e want; do
      [ -n "$e" ] || { refuses "" "an empty entry"; continue; }
      refuses "$e" "$want"
    done <<'CASES'
192.168.1|has 3 numbers: an IPv4 address has four
192.168.001.001|has a leading zero: write it as 1
256.1.1.1|has a number above 255
192.168.1.0/33|a prefix length of 33 is above 32, the longest there is for IPv4
2001:db8::/129|a prefix length of 129 is above 128, the longest there is for IPv6
10.0.0.0/024|the prefix length has a leading zero
10.0.0.0/|nothing after the /
192.168.1.0/ 24|it has a space in it: the list has no spaces
1.2.3.4:443|has a port, or is not an address: write the address alone, without a port
1.2.3.4.5|has 5 numbers: an IPv4 address has four
1..2.3|has an empty number
.1.2.3|starts or ends with a dot
2001:db8:::1|is not an IPv6 address
::ffff:10.0.0.1.2|has a port, or is not an address
fe80::1%eth0|is not an IPv6 address
1:2:3:4:5:6:7|is not an IPv6 address
abcdabcd1::|is not an IPv6 address
010.1.1.1|has a leading zero: write it as 10
0x0a.1.1.1|is neither an address nor a network
192.168.1.0/-1|is not a prefix length
192.168.1.0/8x|is not a prefix length
0.0.0.0/00|the prefix length has a leading zero
192.168.1.5/08|the prefix length has a leading zero
1:2:3:4:5:6:7:8:9|is not an IPv6 address
1:2:3:4:5:6:7:8::|is not an IPv6 address
192.168.1.0/1x|is not a prefix length
CASES
  } | tee "$EVIDENCE/validators.txt" | sed 's/^/      | /' | tee -a "$LOG"
  valid=$(grep -c '^valid ' "$EVIDENCE/validators.txt" || true)
  refused=$(grep -c '^refused ' "$EVIDENCE/validators.txt" || true)
  expect_eq 17 "$valid" "valid entries taken"
  expect_eq 26 "$refused" "invalid entries refused"
  ok "the validators: $valid valid entries taken, $refused invalid entries refused with their reason (validators.txt)"

  save_state "$EVIDENCE/state-validators.txt"
  n=0
  while IFS='|' read -r key value expect; do
    [ -n "$key" ] || continue
    # A value of the key before is put back, so that each check has the one problem under test.
    case $key in
      FLOW_REGISTER_CIDRS) set_env SFU_NAT_IPS "$LANIP"; set_env FLOW_SITE_ADDRESS "$SITE" ;;
      SFU_NAT_IPS) set_env FLOW_REGISTER_CIDRS ""; set_env FLOW_SITE_ADDRESS "$SITE" ;;
      FLOW_SITE_ADDRESS) set_env FLOW_REGISTER_CIDRS ""; set_env SFU_NAT_IPS "$LANIP" ;;
    esac
    set_env "$key" "$value"
    try check
    n=$((n + 1))
    expect_rc 1 "./flow check with $key=$value"
    expect_out "$expect" "./flow check with $key=$value"
    expect_out "problem(s) in .env (see above). Nothing was started." "./flow check with $key=$value"
  done <<'CASES'
FLOW_REGISTER_CIDRS|192.168.1.0/24,10.0.0.5,300.1.1.1|FLOW_REGISTER_CIDRS has '300.1.1.1': "300.1.1.1" has a number above 255
FLOW_REGISTER_CIDRS|192.168.001.0/24|FLOW_REGISTER_CIDRS has '192.168.001.0/24': "192.168.001.0" has a leading zero: write it as 1
FLOW_REGISTER_CIDRS|10.0.0.0/33|a prefix length of 33 is above 32, the longest there is for IPv4
FLOW_REGISTER_CIDRS|2001:db8::/129|a prefix length of 129 is above 128, the longest there is for IPv6
FLOW_REGISTER_CIDRS|10.0.0.0/|FLOW_REGISTER_CIDRS has '10.0.0.0/': nothing after the /
FLOW_REGISTER_CIDRS|10.0.0.0/024|the prefix length has a leading zero
FLOW_REGISTER_CIDRS|1.2.3.4:443|"1.2.3.4:443" has a port, or is not an address: write the address alone, without a port
FLOW_REGISTER_CIDRS|2001:db8:::1|"2001:db8:::1" is not an IPv6 address
FLOW_REGISTER_CIDRS|10.0.0.1, 10.0.0.2|FLOW_REGISTER_CIDRS has ' 10.0.0.2': it has a space in it: the list has no spaces
FLOW_REGISTER_CIDRS|10.0.0.1,,10.0.0.2|FLOW_REGISTER_CIDRS has '': an empty entry: a doubled comma, or one at the start or the end
FLOW_REGISTER_CIDRS|10.0.0.1,|FLOW_REGISTER_CIDRS ends with a comma: 10.0.0.1,
FLOW_REGISTER_CIDRS|010.1.1.1|"010.1.1.1" has a leading zero: write it as 10
FLOW_REGISTER_CIDRS|fe80::1%eth0|"fe80::1%eth0" is not an IPv6 address
FLOW_REGISTER_CIDRS|192.168.1|FLOW_REGISTER_CIDRS has '192.168.1': "192.168.1" has 3 numbers: an IPv4 address has four
SFU_NAT_IPS|2001:db8::1|SFU_NAT_IPS must be an IPv4 address: 2001:db8::1 is IPv6, which this version does not announce to browsers
SFU_NAT_IPS|192.168.300.1|SFU_NAT_IPS must be one IPv4 address, got '192.168.300.1': "192.168.300.1" has a number above 255
SFU_NAT_IPS|192.168.1.1/24|SFU_NAT_IPS must be one IPv4 address, got '192.168.1.1/24': it has a prefix length
FLOW_SITE_ADDRESS|192.168.1|FLOW_SITE_ADDRESS looks like an address but is not one: 192.168.1. ("192.168.1" has 3 numbers: an IPv4 address has four)
FLOW_SITE_ADDRESS|192.168.001.5:41443|FLOW_SITE_ADDRESS looks like an address but is not one: 192.168.001.5:41443. ("192.168.001.5" has a leading zero: write it as 1
FLOW_SITE_ADDRESS|[::1]:41443|FLOW_SITE_ADDRESS cannot be an IPv6 address in this version: use an IPv4 address or a DNS name, with its HTTPS port after a colon (got [::1]:41443)
CASES
  expect_eq 20 "$n" "values at the command line"
  try up
  expect_rc 1 "./flow up with the last of those values"
  same_state "$EVIDENCE/state-validators.txt" "the refused checks and ./flow up"
  ok "$n values are refused at the command line with the reason of what is wrong with them; ./flow up with the last one starts nothing and recreates nothing"
  set_env FLOW_REGISTER_CIDRS ""
  set_env SFU_NAT_IPS "$LANIP"
  set_env FLOW_SITE_ADDRESS "$SITE"

  PASS_ALLOW="Rc2-$(openssl rand -hex 10)"
  USER_ALLOW="rc2allow$RANDOM"
  USER_DENIED="rc2deny$RANDOM"
  PASS_DENIED="Rc2-$(openssl rand -hex 10)"
  set_env FLOW_REGISTER_CIDRS "192.0.2.0/24,2001:db8::/32"
  try up
  expect_rc 0 "./flow up with FLOW_REGISTER_CIDRS=192.0.2.0/24,2001:db8::/32"
  expect_out "check ok (LAN certificate, $LANIP https://$SITE, UDP to $LANIP, 0 warning(s))" "an IPv4 network and an IPv6 network are both accepted"
  expect_eq 403 "$(register_code "$USER_DENIED" "$PASS_DENIED")" "registration from a client outside FLOW_REGISTER_CIDRS"
  expect_eq 0 "$(user_rows "$USER_DENIED")" "the refused registration left no account"
  seen=$(seen_ip)
  is_ipv4 "$seen" || fail "the edge log names no address for the registration just refused (got '${seen:-nothing}')"
  set_env FLOW_REGISTER_CIDRS "$seen/32,2001:db8::/32"
  try up
  expect_rc 0 "./flow up with FLOW_REGISTER_CIDRS=<the address a request from this computer has inside Docker>/32,2001:db8::/32"
  code=$(register_code "$USER_ALLOW" "$PASS_ALLOW")
  [ "$code" != 403 ] || fail "registration from the listed address was refused with 403"
  expect_eq 200 "$code" "registration from the listed address"
  set_env FLOW_REGISTER_CIDRS ""
  try up
  expect_rc 0 "./flow up with FLOW_REGISTER_CIDRS empty again"
  ok "the gate the edge makes of the list: a listed client registers (200), one outside gets 403 and no account; an IPv6 network is accepted by Caddy"
  ok "account $USER_ALLOW stays in $DB for the restore checks"
  # The .env every later step starts from: a run that stopped in one of them
  # puts it back first.
  cp "$SCRATCH/.env" "$SCRATCH/.env.baseline"
}

# ---------------------------------------------------------------- 3 --------
step_03() {
  local t0 mux0 p4 p5
  step "the UDP port range: a program inside it and at both ends, a connected socket, a container of another project, four and five digits, 10000 ports, a single port"
  try check
  expect_rc 0 "./flow check with the stack up in range mode"
  expect_no "inside the SFU UDP range" "./flow check: the ports the project publishes itself are not a conflict"
  save_state "$EVIDENCE/state-ports.txt"
  mux0=$(env_value SFU_UDP_MUX_PORT)
  p4=$(free_udp 6100 6199) || fail "no free UDP port from 6100 to 6199 for a holder with four digits"
  p5=$(free_udp 5500 5599) || fail "no free UDP port from 5500 to 5599 for a holder with four digits"
  lsof -nP -iUDP:"$SINGLE" >/dev/null 2>&1 && fail "UDP port $SINGLE is in use: the single-port check needs it free"

  # The stack publishes UMIN-UMAX, so on this computer every port of it is
  # Docker's. The range under test is another one: the case of an operator who
  # changes the range with the stack up.
  set_env SFU_UDP_PORT_MIN "$RMIN"
  set_env SFU_UDP_PORT_MAX "$RMAX"
  udp_listen $((RMIN + 5))
  range_read
  try check
  expect_rc 0 "./flow check with a listener inside the range"
  expect_re "^warning: port $((RMIN + 5))/udp is inside the SFU UDP range $RMIN-$RMAX and is in use by: [^ ]+ [0-9]+\. Stop it yourself" "./flow check names the port inside the range, and the program with its process"
  expect_range
  try up
  expect_rc 1 "./flow up with a listener inside the range"
  expect_re "^error: port $((RMIN + 5))/udp is inside the SFU UDP range $RMIN-$RMAX and is in use by: [^ ]+ [0-9]+\. Nothing was started\." "./flow up names the port inside the range, and the program with its process"
  expect_out "1 port conflict(s) (see above). Nothing was started." "./flow up with a listener inside the range"
  same_state "$EVIDENCE/state-ports.txt" "./flow up refused for the range"
  save_state "$EVIDENCE/state-ports.txt"
  listeners_stop
  ok "a program on port $((RMIN + 5))/udp: check warns, up refuses before any container is made, and names the program"

  udp_connected $((RMIN + 6))
  range_read
  try check
  expect_re "^warning: port $((RMIN + 6))/udp is inside the SFU UDP range $RMIN-$RMAX and is in use by: [^ ]+ [0-9]+\. Stop it yourself" "./flow check names a connected UDP socket by the port it holds"
  expect_range
  listeners_stop
  ok "a socket that is bound and connected holds its local port: it is named like a bound one"

  udp_listen "$RMIN"
  udp_listen "$RMAX"
  udp_listen $((RMIN - 1))
  udp_listen $((RMAX + 1))
  range_read
  try check
  expect_rc 0 "./flow check with listeners at and around both ends"
  expect_out "port $RMIN/udp is inside the SFU UDP range $RMIN-$RMAX" "the first port of the range"
  expect_out "port $RMAX/udp is inside the SFU UDP range $RMIN-$RMAX" "the last port of the range"
  expect_no "port $((RMIN - 1))/udp" "the port below the range is not a conflict"
  expect_no "port $((RMAX + 1))/udp" "the port above the range is not a conflict"
  expect_range
  listeners_stop
  ok "both ends of the range are inside it, the ports next to them are not"

  docker rm -f "$HOLDER1" "$HOLDER2" >/dev/null 2>&1 || true
  holder_run "$HOLDER1" "$((RMIN + 2)):9/udp"
  range_read
  try check
  expect_rc 0 "./flow check with a container of another project publishing inside the range"
  expect_out "port $((RMIN + 2))/udp is inside the SFU UDP range $RMIN-$RMAX and is in use by: container $HOLDER1." "a container of another project"
  expect_range

  set_env SFU_UDP_PORT_MIN 6000
  set_env SFU_UDP_PORT_MAX $((UMAX + 5))
  udp_listen "$p4"
  range_read
  try check
  expect_re "^warning: port $p4/udp is inside the SFU UDP range 6000-$((UMAX + 5)) and is in use by: [^ ]+ [0-9]+\." "a range from four digits to five: a port with four digits inside it is named"
  if other_runs flow-deploy-sfu-1; then
    # The five named lines are the lowest ports. Another program below 50000
    # fills a line, and the live project is then only in the count. The range
    # that starts at 50000 names that container.
    live_line="port 50000/udp is inside the SFU UDP range 6000-$((UMAX + 5)) and is in use by: container flow-deploy-sfu-1."
    if grep -qF -- "$live_line" <<< "$OUT"; then
      say "      50000/udp is named: container flow-deploy-sfu-1, read only"
    else
      printf '%s\n' "$RANGE_BEFORE" | grep -qx 50000 || fail "50000/udp is not among the ports taken in 6000-$((UMAX + 5))"
      say "      50000/udp is taken, and ports below it already fill the five named lines"
    fi
  else
    say "      flow-deploy-sfu-1 does not run here: its port is not part of this check"
  fi
  expect_no "container $PROJECT-" "the ports the project publishes itself are not a conflict in a wider range"
  expect_range
  listeners_stop
  ok "a range from four digits to five covers both kinds of port; every line is a port an independent reading finds taken"

  holder_run "$HOLDER2" "50001-50006:9-14/udp"
  set_env SFU_UDP_PORT_MIN 50000
  set_env SFU_UDP_PORT_MAX 59999
  sandbox "$NOLSOF" lsof ss
  RUN_ENV=(env PATH="$NOLSOF")
  t0=$(date +%s)
  range_read containers
  try check
  say "      one check of the 10000 ports took $(( $(date +%s) - t0 ))s (without lsof and ss: containers only)"
  RUN_ENV=(env)
  expect_rc 0 "./flow check with the range 50000-59999: it warns and starts nothing"
  if other_runs flow-deploy-sfu-1; then
    expect_out "port 50000/udp is inside the SFU UDP range 50000-59999 and is in use by: container flow-deploy-sfu-1." "the UDP port the live project publishes is found, read only"
  else
    say "      flow-deploy-sfu-1 does not run here: its port is not part of this check"
  fi
  expect_out "port 50001/udp is inside the SFU UDP range 50000-59999 and is in use by: container $HOLDER2." "a container that publishes a range itself"
  expect_re "^warning: [0-9]+ more UDP port\(s\) of the range 50000-59999 are in use\. Stop it yourself, or move SFU_UDP_PORT_MIN and SFU_UDP_PORT_MAX in [^ ]*\.env\. Nothing was stopped\.$" "the ports beyond five are counted"
  expect_out "check ok (LAN certificate, $LANIP https://$SITE, UDP to $LANIP, 7 warning(s))" "five lines, the count, and the one about lsof: seven warnings"
  expect_range containers
  expect_no "flow-accept-sfu-1" "the sixth holder is not printed, only counted"
  expect_no "container $HOLDER1" "nor is the seventh"
  printf '%s\n' "$OUT" > "$EVIDENCE/wide-range-containers.txt"
  docker rm -f "$HOLDER2" >/dev/null
  holder_run "$HOLDER2" "50003:9/udp"
  RUN_ENV=(env PATH="$NOLSOF")
  range_read containers
  try check
  RUN_ENV=(env)
  expect_rc 0 "./flow check with the range 50000-59999 and four holders"
  if other_runs flow-deploy-sfu-1; then
    expect_out "port 50000/udp is inside the SFU UDP range 50000-59999 and is in use by: container flow-deploy-sfu-1." "the live project's port"
  fi
  expect_out "port 50003/udp is inside the SFU UDP range 50000-59999 and is in use by: container $HOLDER2." "the holder with one port"
  if other_runs flow-accept-sfu-1; then
    expect_out "port 50100/udp is inside the SFU UDP range 50000-59999 and is in use by: container flow-accept-sfu-1." "the candidate project's port, read only"
  fi
  expect_out "port $((RMIN + 2))/udp is inside the SFU UDP range 50000-59999 and is in use by: container $HOLDER1." "the holder of the narrow range, inside the wide one"
  expect_no "more UDP port(s)" "four holders: four lines, no count"
  expect_out "check ok (LAN certificate, $LANIP https://$SITE, UDP to $LANIP, 5 warning(s))" "four holders and the one about lsof: five warnings"
  expect_range containers
  RUN_ENV=(env PATH="$NOLSOF")
  try up
  RUN_ENV=(env)
  expect_rc 1 "./flow up with the range 50000-59999 and four holders"
  expect_re "^error: port 50000/udp is inside the SFU UDP range 50000-59999 and is in use by: container flow-deploy-sfu-1\. Nothing was started\." "up names the holder of the live project's port"
  expect_re "^error: port $((RMIN + 2))/udp is inside the SFU UDP range 50000-59999 and is in use by: container $HOLDER1\. Nothing was started\." "and the holder of the narrow range"
  expect_out "4 port conflict(s) (see above). Nothing was started." "every holder has its line, then the count"
  same_state "$EVIDENCE/state-ports.txt" "./flow up refused for the wide range"
  save_state "$EVIDENCE/state-ports.txt"

  udp_listen "$p5"
  range_read
  try check
  expect_no "port $p5/udp is inside the SFU UDP range 50000-59999" "a port with four digits is not inside a range of five-digit ports"
  expect_range
  listeners_stop
  printf '%s\n' "$OUT" > "$EVIDENCE/wide-range.txt"
  docker rm -f "$HOLDER1" "$HOLDER2" >/dev/null
  ok "a container of another project is named; a range of 10000 ports is checked whole, five lines at most, then the count of the rest"

  set_env SFU_UDP_MUX_PORT "$SINGLE"
  set_env SFU_UDP_PORT_MIN ""
  set_env SFU_UDP_PORT_MAX ""
  udp_remote "$SINGLE"
  try check
  expect_rc 0 "./flow check in single-port mode with a socket whose remote port is the SFU port"
  expect_no "port $SINGLE/udp" "a socket whose REMOTE port is the SFU port does not take the port"
  expect_out "check ok (LAN certificate, $LANIP https://$SITE, UDP to $LANIP, 0 warning(s))" "the single port is free: no warning"
  listeners_stop
  udp_listen "$SINGLE"
  try check
  expect_re "^warning: port $SINGLE/udp \(SFU_UDP_MUX_PORT\) is in use by: [^ ]+ [0-9]+\. Stop it yourself" "a socket bound on the SFU port is named"
  listeners_stop
  holder_run "$HOLDER1" "$SINGLE:9/udp"
  try check
  expect_rc 0 "./flow check in single-port mode with a container of another project on the SFU port"
  expect_out "port $SINGLE/udp (SFU_UDP_MUX_PORT) is in use by: container(s): $HOLDER1 . Stop it yourself" "a container of another project that publishes the SFU port as UDP is named"
  docker rm -f "$HOLDER1" >/dev/null
  ok "a single port: a bound socket is named, a container of another project that publishes the port is named, and a socket that has it only as its remote port is nothing"
  set_env SFU_UDP_MUX_PORT "$mux0"

  set_env SFU_UDP_PORT_MIN "$UMIN"
  set_env SFU_UDP_PORT_MAX "$UMAX"
  sandbox "$NOLSOF" lsof ss
  RUN_ENV=(env PATH="$NOLSOF")
  try check
  RUN_ENV=(env)
  expect_rc 0 "./flow check without lsof and ss on the PATH"
  expect_out "warning: neither lsof nor ss is installed: ports held by this computer's own programs were not checked, only those other projects' containers publish" "./flow check without lsof and ss"
  ok "without lsof and ss the check says what it could not check"
  try check
  expect_rc 0 "./flow check with the range and the single port as they were"
  expect_out "check ok (LAN certificate, $LANIP https://$SITE, UDP to $LANIP, 0 warning(s))" "the range and the single port are as they were"
  same_state "$EVIDENCE/state-ports.txt" "step 3: no container of $PROJECT was made, recreated or restarted"
}

# ---------------------------------------------------------------- 4 --------
step_04() {
  local int n size pos code user_late pass_late incoming_before
  step "backup with its manifest, and restore: a damaged dump never touches the database"
  # A run that stopped inside this step leaves its marker table behind.
  sql "DROP TABLE IF EXISTS rc2_marker" || fail "the marker table of an earlier attempt could not be removed"
  B1=$(date +%Y%m%d-%H%M%S)
  try backup "$B1"
  expect_rc 0 "./flow backup"
  expect_out "wrote backups/flow-$B1.sql.gz" "./flow backup"
  expect_out "database $DB, 7 table(s), 6 foreign key(s)" "the dump of the backup"
  expect_out "wrote backups/flow-$B1.sha256, the SHA-256 of the three files, written last: it says the backup is complete" "./flow backup"
  for f in "flow-$B1.sql.gz" "flow-$B1.caddy-data.tar.gz" "flow-$B1.env" "flow-$B1.sha256"; do
    [ -f "$SCRATCH/backups/$f" ] || fail "$f was not written"
    expect_eq 600 "$(stat -f%Lp "$SCRATCH/backups/$f" 2>/dev/null || stat -c%a "$SCRATCH/backups/$f")" "the mode of $f"
  done
  [ -z "$(ls "$SCRATCH"/backups/*.part 2>/dev/null)" ] || fail "a .part file is left by the backup"
  expect_eq 3 "$(wc -l < "$SCRATCH/backups/flow-$B1.sha256" | tr -d ' ')" "lines of the manifest"
  (cd "$SCRATCH/backups" && shasum -a 256 -c "flow-$B1.sha256") | tee "$EVIDENCE/backup-manifest-check.txt" | sed 's/^/      | /' | tee -a "$LOG"
  GOOD="$SCRATCH/backups/flow-$B1"
  ok "the backup is four files for this user only, and the manifest verifies with shasum (backup-manifest-check.txt)"

  sql "CREATE TABLE rc2_marker (id INT PRIMARY KEY, note VARCHAR(64)) ENGINE=InnoDB" || fail "the marker table"
  sql "INSERT INTO rc2_marker VALUES (1, 'made after the backup')" || fail "the marker row"
  user_late="rc2late$RANDOM"
  pass_late="Rc2-$(openssl rand -hex 10)"
  expect_eq 200 "$(register_code "$user_late" "$pass_late")" "an account made after the backup"
  expect_eq 8 "$(live_tables)" "tables of $DB with the marker table"
  ok "the database moved on since the backup: a table it does not hold, and an account it does not hold"

  mkdir -p "$SCRATCH/bad"

  bad_copy flipped
  size=$(stat -f%z "$SCRATCH/bad/flipped.sql.gz")
  pos=$((size / 2))
  printf '\200' | dd of="$SCRATCH/bad/flipped.sql.gz" bs=1 seek="$pos" conv=notrunc 2>/dev/null
  refuse flipped "is not what the backup wrote: its SHA-256 is not the one in bad/flipped.sha256" "a dump with one byte flipped, under the manifest of its backup"

  bad_copy cutoff
  rm "$SCRATCH/bad/cutoff.sha256"
  size=$(stat -f%z "$GOOD.sql.gz")
  keep=$((size / 2))
  [ "$keep" -gt 0 ] || fail "the dump of the backup is empty"
  head -c "$keep" "$GOOD.sql.gz" > "$SCRATCH/bad/cutoff.sql.gz"
  refuse cutoff "is not a gzip file that ends well: it is corrupt or cut off" "a dump cut off, with no manifest"

  bad_copy notrailer
  rm "$SCRATCH/bad/notrailer.sha256"
  gzip -dc "$GOOD.sql.gz" | sed '$d' | sed '$d' | sed '$d' | gzip > "$SCRATCH/bad/notrailer.sql.gz"
  refuse notrailer "the last line of the dump is not the one mysqldump writes when it is done" "a complete gzip file whose dump has no last line"

  bad_copy use
  rm "$SCRATCH/bad/use.sha256"
  { echo "USE flow_rc2;"; gzip -dc "$GOOD.sql.gz"; } | gzip > "$SCRATCH/bad/use.sql.gz"
  refuse use "the dump has 1 line(s) that name or change a database (USE, CREATE DATABASE, ...)" "a dump with a USE statement, with no manifest"

  bad_copy broken
  gzip -dc "$GOOD.sql.gz" | awk '!done && /^CREATE TABLE `user`/ { sub(/^CREATE TABLE/, "CREATE TABLX"); done = 1 } { print }' | gzip > "$SCRATCH/bad/broken.sql.gz"
  bad_manifest broken
  refuse broken "the dump does not load into a fresh database (the error is above): it is damaged, or holds what this server does not take. Database $DB was not touched" "a dump with broken SQL, under a manifest that matches it" x
  expect_eq 1 "$(schema_count "$INCOMING")" "the temporary database stays for a look after a load that failed"
  expect_eq 0 "$(sql_admin "SELECT COUNT(*) FROM mysql.user WHERE user='flow_restore_tmp'")" "the account that loads a dump is dropped after the load"

  bad_copy procedure
  rm "$SCRATCH/bad/procedure.sha256"
  { printf '%s\n' 'DELIMITER //' 'CREATE DEFINER=`root`@`localhost` PROCEDURE `rc2_p1`() BEGIN SELECT 1; END' 'DELIMITER ;'; gzip -dc "$GOOD.sql.gz"; } | gzip > "$SCRATCH/bad/procedure.sql.gz"
  refuse procedure "the dump holds objects that are not tables (procedure(s), function(s) or event(s)): this version restores tables only, and they would be lost. Restore such a dump by hand." "a dump with a stored procedure, with no manifest"

  # A view and a trigger in a dump of this database, made by mysqldump. They
  # are refused before anything is loaded. MySQL would refuse them at the load
  # (the loading account may not set a DEFINER), after part of the dump is in
  # the temporary database, which then stays. The temporary database of the
  # failed load above is still there: a refusal leaves everything as it is.
  incoming_before=$(schema_count "$INCOMING")
  sql "CREATE VIEW rc2_v1 AS SELECT 1 AS x" || fail "the view in $DB"
  db_dump view
  sql "DROP VIEW rc2_v1" || fail "dropping the view"
  refuse view "the dump holds objects that are not tables (view(s)): this version restores tables only, and they would be lost. Restore such a dump by hand." "a dump of $DB with a view, with no manifest"
  expect_eq "$incoming_before" "$(schema_count "$INCOMING")" "the temporary database is as it was after the dump with the view was refused"
  sql "CREATE TRIGGER rc2_t1 BEFORE INSERT ON audit_event FOR EACH ROW SET NEW.detail = NEW.detail" || fail "the trigger in $DB"
  db_dump trigger
  sql "DROP TRIGGER rc2_t1" || fail "dropping the trigger"
  refuse trigger "the dump holds objects that are not tables (trigger(s)): this version restores tables only, and they would be lost. Restore such a dump by hand." "a dump of $DB with a trigger, with no manifest"
  expect_eq "$incoming_before" "$(schema_count "$INCOMING")" "the temporary database is as it was after the dump with the trigger was refused"

  cp "$SCRATCH/.env.example" "$SCRATCH/bad/plain.sql.gz"
  refuse plain "is not a gzip file that ends well: it is corrupt or cut off, or not a dump" "a file that is not a dump"

  cp "$GOOD.sql.gz" "$SCRATCH/bad/part.sql.gz.part"
  try restore bad/part.sql.gz.part
  expect_rc 1 "restore of a .part file"
  expect_out "bad/part.sql.gz.part was still being written when a backup was interrupted (.part): it is not a backup. ./flow backup makes a new one" "restore of a .part file"
  ok "a .part file is refused as not a backup"

  sql_admin "DROP DATABASE IF EXISTS flow_rc2_other"
  sql_admin "CREATE DATABASE flow_rc2_other" || fail "the other database"
  sql_admin "CREATE TABLE flow_rc2_other.t (id INT)" || fail "the table of the other database"
  MYSQL_PWD="$PW" "${COMPOSE[@]}" exec -T -e MYSQL_PWD mysql mysqldump -uroot flow_rc2_other | gzip > "$SCRATCH/bad/other.sql.gz" || fail "mysqldump of the other database"
  try restore bad/other.sql.gz --check
  expect_rc 0 "./flow restore --check of the dump of another database"
  expect_out "warning: the dump was made from database flow_rc2_other and goes into $DB: make sure it is the backup of this deployment" "the warning for a dump of another database"
  expect_out "checked only: the dump loads into a temporary database, which is removed again. Nothing was restored" "--check removes the temporary database"
  expect_eq 0 "$(schema_count "$INCOMING")" "no temporary database after --check"
  sql_admin "DROP DATABASE flow_rc2_other"
  ok "the dump of another database loads under --check, with a warning that names both databases"

  save_state "$EVIDENCE/state-check.txt"
  try restore "backups/flow-$B1.sql.gz" --check
  expect_rc 0 "./flow restore --check of the good backup"
  expect_out "the file is what the backup wrote: its SHA-256 matches backups/flow-$B1.sha256" "--check verifies the manifest"
  expect_out "the dump: 7 table(s), 6 foreign key(s), from database $DB, made on" "--check reads the dump"
  expect_out "loading the dump into $INCOMING, with an account that may write nowhere else" "--check loads into the temporary database"
  expect_out "checked only: the dump loads into a temporary database, which is removed again. Nothing was restored" "--check restores nothing"
  same_state "$EVIDENCE/state-check.txt" "./flow restore --check"
  ok "--check: manifest, structure, and a load into a temporary database that is removed; no container touched"

  "${COMPOSE[@]}" stop web >/dev/null
  int=$(date +%Y%m%d-%H%M%S)
  try backup "$int"
  expect_rc 1 "./flow backup while web is stopped"
  expect_out "the dump is there, the certificate volume could not be archived (is web running?). Nothing else was written." "./flow backup interrupted after the dump"
  [ -f "$SCRATCH/backups/flow-$int.sql.gz" ] || fail "the dump of the interrupted backup is not there"
  [ ! -e "$SCRATCH/backups/flow-$int.sha256" ] || fail "the interrupted backup has a manifest"
  [ ! -e "$SCRATCH/backups/flow-$int.caddy-data.tar.gz" ] || fail "the interrupted backup has a certificate archive"
  [ -z "$(ls "$SCRATCH"/backups/*.part 2>/dev/null)" ] || fail "the interrupted backup left a .part file"
  try up
  expect_rc 0 "./flow up with web started again"
  ok "a backup interrupted after its dump has no manifest: it is a backup of an earlier version, as far as restore is concerned"

  save_state "$EVIDENCE/state-restore.txt"
  try restore "backups/flow-$B1.sql.gz" --yes
  expect_rc 0 "./flow restore --yes of the good backup"
  expect_no "held the" "nothing was kept in $BEFORE before the first restore"
  expect_out "restored backups/flow-$B1.sql.gz into $DB: 7 table(s)" "the restore"
  expect_eq 7 "$(live_tables)" "tables of $DB after the restore"
  expect_eq 0 "$(sql "SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA='$DB' AND TABLE_NAME='rc2_marker'")" "the table made after the backup is gone from $DB"
  expect_eq 1 "$(sql_admin "SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA='$BEFORE' AND TABLE_NAME='rc2_marker'")" "and is kept in $BEFORE"
  expect_eq 1 "$(sql_admin "SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA='$BEFORE' AND TABLE_NAME='user'")" "$BEFORE has the tables as they were"
  expect_eq 1 "$(sql_admin "SELECT COUNT(*) FROM $BEFORE.rc2_marker WHERE id=1")" "the row of the marker table is kept in $BEFORE"
  expect_eq 0 "$(user_rows "$user_late")" "the account made after the backup is gone from $DB"
  expect_eq 1 "$(sql_admin "SELECT COUNT(*) FROM $BEFORE.user WHERE username='$user_late'")" "and is kept in $BEFORE"
  [ "$(login_code "$user_late" "$pass_late")" != 200 ] || fail "the account made after the backup logs in after the restore"
  expect_eq 6 "$(sql "SELECT COUNT(*) FROM information_schema.REFERENTIAL_CONSTRAINTS WHERE CONSTRAINT_SCHEMA='$DB'")" "foreign keys after the restore"
  expect_eq 0 "$(sql "SELECT COUNT(*) FROM information_schema.REFERENTIAL_CONSTRAINTS WHERE CONSTRAINT_SCHEMA='$DB' AND UNIQUE_CONSTRAINT_SCHEMA<>'$DB'")" "no foreign key points into another database after the swap"
  if OUT=$(sql "INSERT INTO meeting_room (room_id, room_name, host_id) VALUES ('rc2-fk-test', 'fk test', 999999999)" 2>&1); then
    fail "a row that violates a foreign key was inserted after the restore"
  else
    expect_out "ERROR 1452" "a foreign key violation is refused after the restore"
    say "      | $(printf '%s\n' "$OUT" | grep ERROR | cut -c1-140)"
  fi
  expect_eq 0 "$(schema_count "$INCOMING")" "no temporary database after the restore"
  for svc in spring sfu web; do wait_healthy "$svc"; done
  expect_eq 200 "$(site_code /api/health)" "the site answers after the restore"
  ok "restored: 7 tables, 6 enforced foreign keys, the account made after the backup is gone, and the tables as they were are kept in $BEFORE"

  try restore "backups/flow-$int.sql.gz" --yes
  expect_rc 0 "./flow restore of the backup without a manifest"
  expect_out "no manifest next to it (backups/flow-$int.sha256): the backup was made by an earlier version of this tool, or was interrupted after this file was made" "a backup of an earlier version has no manifest"
  expect_out "Nothing proves its bytes: the checks that follow are all there are" "it says so"
  expect_out "database $BEFORE held the 8 table(s) of the restore before: they give way to the tables as they are now" "the second restore says what it drops in $BEFORE"
  expect_out "restored backups/flow-$int.sql.gz into $DB: 8 table(s)" "the restore of a backup without a manifest"
  expect_eq 1 "$(sql "SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA='$DB' AND TABLE_NAME='rc2_marker'")" "the interrupted backup was made after the marker table: the table is back in $DB"
  expect_eq 7 "$(sql_admin "SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA='$BEFORE' AND TABLE_TYPE='BASE TABLE'")" "$BEFORE holds the 7 tables of the first restore now"
  sql "DROP TABLE rc2_marker" || fail "the marker table could not be dropped"
  expect_eq 7 "$(live_tables)" "tables of $DB without the marker table again"
  ok "a backup without a manifest (an earlier version, or interrupted) restores through the same structure and load checks"
}

# ---------------------------------------------------------------- 5 --------
step_05() {
  local stamp size
  step "the certificate archive: checked before anything is restored"
  mkdir -p "$SCRATCH/bad"
  save_state "$EVIDENCE/state-certs.txt"
  try restore "backups/flow-$B1.caddy-data.tar.gz" --check
  expect_rc 0 "./flow restore --check of the certificate archive"
  expect_out "the file is what the backup wrote: its SHA-256 matches backups/flow-$B1.sha256" "--check verifies the manifest"
  expect_out "the archive: the LAN root certificate and its key, SHA-256 fingerprint $ROOT_FP" "--check reads the root of the archive"
  expect_out "it is the root this deployment has now (flow-root.crt): phones need nothing" "--check compares with flow-root.crt"
  expect_out "checked only: nothing was restored" "--check restores nothing"
  same_state "$EVIDENCE/state-certs.txt" "./flow restore --check of the archive"
  save_state "$EVIDENCE/state-certs.txt"
  ok "--check of the archive: root and key are a pair, and the root is the one this deployment has; web never stopped"

  cp "$SCRATCH/.env.example" "$SCRATCH/bad/plain-certs.caddy-data.tar.gz"
  try restore bad/plain-certs.caddy-data.tar.gz --check
  expect_rc 1 "restore of a file that is not an archive"
  expect_out "bad/plain-certs.caddy-data.tar.gz is not a readable tar.gz archive. Nothing was restored" "a file that is not an archive"

  bad_copy no-root
  rm "$SCRATCH/bad/no-root.sql.gz" "$SCRATCH/bad/no-root.env"
  mkdir -p "$SCRATCH/badtar/noroot/caddy/certificates"
  echo "not a certificate" > "$SCRATCH/badtar/noroot/caddy/certificates/x.crt"
  tar -czf "$SCRATCH/bad/no-root.caddy-data.tar.gz" -C "$SCRATCH/badtar/noroot" .
  bad_manifest no-root
  try restore bad/no-root.caddy-data.tar.gz --check
  expect_rc 1 "restore of an archive without the LAN root"
  expect_out "LAN mode, and the archive holds no LAN root certificate and key (caddy/pki/authorities/local/root.crt and root.key): phones would not trust the site after it. Nothing was restored" "an archive without the LAN root"

  bad_copy other-key
  mkdir -p "$SCRATCH/badtar/otherkey"
  tar -xzf "$GOOD.caddy-data.tar.gz" -C "$SCRATCH/badtar/otherkey"
  openssl ecparam -name prime256v1 -genkey -noout -out "$SCRATCH/badtar/otherkey/caddy/pki/authorities/local/root.key" 2>/dev/null
  tar -czf "$SCRATCH/bad/other-key.caddy-data.tar.gz" -C "$SCRATCH/badtar/otherkey" .
  bad_manifest other-key
  try restore bad/other-key.caddy-data.tar.gz --check
  expect_rc 1 "restore of an archive whose key is not the one of its root"
  expect_out "the root key in bad/other-key.caddy-data.tar.gz is not the one of its root certificate. Nothing was restored" "an archive with another key"

  bad_copy flipped-cert
  size=$(stat -f%z "$SCRATCH/bad/flipped-cert.caddy-data.tar.gz")
  printf '\200' | dd of="$SCRATCH/bad/flipped-cert.caddy-data.tar.gz" bs=1 seek=$((size / 2)) conv=notrunc 2>/dev/null
  try restore bad/flipped-cert.caddy-data.tar.gz --check
  expect_rc 1 "restore of an archive that is not what its manifest says"
  expect_out "is not what the backup wrote" "an archive that differs from its manifest"
  same_state "$EVIDENCE/state-certs.txt" "the refused certificate archives"
  rm -rf "$SCRATCH/badtar"
  ok "four archives are refused before the volume is touched: not an archive, no LAN root, a key that is not the root's, and one that is not what its manifest says"

  try restore "backups/flow-$B1.caddy-data.tar.gz" --yes
  expect_rc 0 "./flow restore of the certificate archive"
  expect_out "restored the certificate volume from backups/flow-$B1.caddy-data.tar.gz" "the certificate restore"
  stamp=$(printf '%s\n' "$OUT" | sed -n 's/.*were there certificates before, they are kept in the volume as caddy\.before-\([0-9-]*\)\..*/\1/p' | head -1)
  [ -n "$stamp" ] || fail "the restore did not say which caddy.before directory it kept"
  run "${COMPOSE[@]}" exec -T web ls /data
  expect_out "caddy.before-$stamp" "the certificates as they were are kept in the volume"
  expect_eq "$ROOT_FP" "$(volume_root_fp)" "the root in the volume after the restore"
  expect_eq "$ROOT_FP" "$(root_fp)" "flow-root.crt after the restore"
  expect_eq 200 "$(site_code /api/health)" "the site answers after the certificate restore"
  ok "restored the archive: the root is the same, the certificates as they were are kept as caddy.before-$stamp"
}

# ---------------------------------------------------------------- 6 --------
step_06() {
  local before rec1 rec2 s1 s2 fake
  step "upgrade --build: the images before are recorded and kept; twice; and rollback"
  try upgrade --build --pull
  expect_rc 1 "./flow upgrade --build --pull"
  expect_out "--build and --pull are alternatives" "./flow upgrade --build --pull"
  before=$(my_ids)
  TRY_FILE="$EVIDENCE/upgrade-build-1.log"
  try upgrade --build
  expect_rc 0 "./flow upgrade --build (1)"
  rec1=$(record_of)
  [ -n "$rec1" ] || fail "the upgrade did not say where its record is"
  expect_out "the images before are recorded in $rec1" "the upgrade names its record"
  expect_out "4 image(s) before the upgrade are kept under :prev-rc2-" "the images before are kept"
  expect_out "not healthy, or a problem with this version: ./flow rollback $rec1" "the upgrade says how to roll back"
  expect_eq "$before" "$(grep "^$PROJECT/" "$SCRATCH/$rec1" | sort -u)" "the record holds the images that ran, with their IDs"
  s1=$(grep '^Flow upgrade record ' "$SCRATCH/$rec1" | awk '{ print $4 }')
  [ -n "$s1" ] || fail "the record has no stamp line"
  grep -qx "image prefix: $PROJECT, tag: rc2" "$SCRATCH/$rec1" || fail "the record does not name the prefix and tag"
  grep -qx "git commit: $(git -C "$ROOT" rev-parse --short HEAD)" "$SCRATCH/$rec1" || fail "the record does not name the commit"
  [ -f "$SCRATCH/backups/flow-$s1.sql.gz" ] && [ -f "$SCRATCH/backups/flow-$s1.sha256" ] || fail "the upgrade made no backup with a manifest"
  expect_eq 4 "$(prev_tags "$PROJECT" rc2 | grep -c ":prev-rc2-$s1$")" "tags kept for the images before"
  for svc in $SERVICES; do healthy "$svc" || fail "$svc is not healthy after the upgrade"; done
  ok "upgrade --build: record $rec1 (images, IDs, commit), backup flow-$s1 with manifest, 4 prev tags; containers on: $(my_ids | cut -d' ' -f2 | sort | tr '\n' ' ')"

  TRY_FILE="$EVIDENCE/upgrade-build-2.log"
  try upgrade --build
  expect_rc 0 "./flow upgrade --build (2)"
  rec2=$(record_of)
  s2=$(grep '^Flow upgrade record ' "$SCRATCH/$rec2" | awk '{ print $4 }')
  expect_eq 0 "$(prev_tags "$PROJECT" rc2 | grep -c ":prev-rc2-$s1$")" "the prev tags of the first upgrade are gone after the second"
  expect_eq 4 "$(prev_tags "$PROJECT" rc2 | grep -c ":prev-rc2-$s2$")" "the prev tags of the second upgrade"
  ok "a second healthy upgrade forgets the kept images of the first (one version back is kept)"

  try rollback "$rec2"
  expect_rc 0 "./flow rollback of the build upgrade"
  expect_out "the database is as the new version left it." "the rollback says the database stays"
  expect_eq "$(grep "^$PROJECT/" "$SCRATCH/$rec2" | sort -u)" "$(my_ids)" "the containers run exactly the recorded images"
  expect_eq 0 "$(prev_tags "$PROJECT" rc2 | grep -c ":prev-rc2-$s2$")" "the prev tags are gone after the rollback"
  expect_no "in .env is" "rollback leaves .env when the tag did not move"
  for svc in $SERVICES; do healthy "$svc" || fail "$svc is not healthy after the rollback"; done
  ok "rollback: every service runs the recorded image ID again, and is healthy"

  try rollback backups/upgrade-none.txt
  expect_rc 1 "./flow rollback without a record"
  expect_out "usage: ./flow rollback backups/upgrade-<stamp>.txt" "rollback without a record"
  fake="backups/upgrade-20000101000000.txt"
  printf 'Flow upgrade record 20000101000000\nimage prefix: %s, tag: rc2\n%s/web:rc2 sha256:0000000000000000000000000000000000000000000000000000000000000000\n' "$PROJECT" "$PROJECT" > "$SCRATCH/$fake"
  save_state "$EVIDENCE/state-fake.txt"
  try rollback "$fake"
  expect_rc 1 "./flow rollback of a record whose image is gone"
  expect_out "is no longer on this machine" "the missing image is named"
  expect_out "Check out the earlier commit and run ./flow up --build instead." "what to do for a local prefix"
  same_state "$EVIDENCE/state-fake.txt" "the rollback of a record with a missing image"
  rm "$SCRATCH/$fake"
  ok "a record whose image is gone is refused before anything is tagged, and says what to do"
}

# ---------------------------------------------------------------- 7 --------
step_07() {
  local svc rec s tag_before waited=0
  step "the registry path on a local registry ($REG): pull, a failed upgrade, rollback, a tag that moved, a good release"
  docker image inspect "$REGISTRY_IMAGE" >/dev/null 2>&1 || docker pull "$REGISTRY_IMAGE" >/dev/null
  docker rm -f "$REGISTRY" >/dev/null 2>&1 || true
  docker run -d --rm --name "$REGISTRY" -p "127.0.0.1:$REGPORT:5000" "$REGISTRY_IMAGE" >/dev/null
  until [ "$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$REGPORT/v2/")" = 200 ]; do
    sleep 1; waited=$((waited + 1)); [ "$waited" -lt 30 ] || fail "the local registry did not answer on 127.0.0.1:$REGPORT"
  done
  say "  a plain HTTP registry runs as container $REGISTRY on 127.0.0.1:$REGPORT (it is removed at the end)"

  try down
  expect_rc 0 "./flow down before the registry path"
  # A run that stopped inside this step leaves images under the registry's
  # prefix here: the pull below has to be a real one.
  for svc in $SERVICES; do
    docker image ls --format '{{.Repository}}:{{.Tag}}' | grep -E "^$REG/$svc:" | while read -r t; do docker rmi "$t" >/dev/null; done || true
  done
  for svc in $SERVICES; do
    docker tag "$PROJECT/$svc:rc2" "$REG/$svc:rc1"
    docker push "$REG/$svc:rc1" >> "$EVIDENCE/registry-push.log" 2>&1 || fail "push of $svc:rc1"
    docker rmi "$REG/$svc:rc1" >/dev/null
  done
  curl -sS "http://127.0.0.1:$REGPORT/v2/_catalog" | tee "$EVIDENCE/registry-catalog.txt" | sed 's/^/      | /' | tee -a "$LOG"
  for svc in $SERVICES; do echo "$svc: $(curl -sS "http://127.0.0.1:$REGPORT/v2/$PROJECT/$svc/tags/list")" >> "$EVIDENCE/registry-catalog.txt"; done
  set_env FLOW_IMAGE_PREFIX "$REG"
  set_env FLOW_IMAGE_TAG rc1
  for svc in $SERVICES; do docker image inspect "$REG/$svc:rc1" >/dev/null 2>&1 && fail "$REG/$svc:rc1 is still on this machine: the pull would not be real"; done
  TRY_FILE="$EVIDENCE/registry-first-up.log"
  try up
  expect_rc 0 "./flow up with images that are only in the registry"
  for svc in $SERVICES; do docker image inspect "$REG/$svc:rc1" >/dev/null 2>&1 || fail "$REG/$svc:rc1 was not pulled"; done
  for svc in $SERVICES; do healthy "$svc" || fail "$svc is not healthy after the pull"; done
  ok "four images were pulled from the local registry by ./flow up, and the stack is healthy"

  for svc in $SERVICES; do
    case $svc in
      web) printf 'FROM %s\nENTRYPOINT ["sh", "-c", "sleep 600"]\n' "$PROJECT/web:rc2" > "$SCRATCH/Dockerfile.$svc" ;;
      *) printf 'FROM %s\nLABEL flow.test.version="rc2"\n' "$PROJECT/$svc:rc2" > "$SCRATCH/Dockerfile.$svc" ;;
    esac
    docker build -q -t "$REG/$svc:rc2" - < "$SCRATCH/Dockerfile.$svc" >/dev/null || fail "the rc2 test image of $svc"
    docker push "$REG/$svc:rc2" >> "$EVIDENCE/registry-push.log" 2>&1 || fail "push of $svc:rc2"
  done
  say "  pushed $REG/<service>:rc2: three images with another label, and a web that sleeps instead of serving (healthy never)"
  set_env FLOW_IMAGE_TAG rc2
  sandbox "$NOJQ" jq
  RUN_ENV=(env PATH="$NOJQ")
  TRY_FILE="$EVIDENCE/upgrade-pull-fail.log"
  try upgrade --pull
  RUN_ENV=(env)
  expect_rc 1 "./flow upgrade --pull to a release whose web never gets healthy"
  expect_out "the images before are recorded in backups/upgrade-" "the failed upgrade wrote its record"
  expect_out "4 image(s) before the upgrade are kept under :prev-rc1-" "the images before are kept"
  expect_out "some services did not become healthy:" "the diagnosis names the problem"
  expect_out "--- web is running, health unhealthy (last 40 log lines) ---" "web is listed as running and unhealthy, with its log"
  expect_no "--- mysql is" "no healthy service is listed"
  rec=$(record_of)
  expect_out "what now: back to the version before the upgrade: ./flow rollback $rec" "the failed upgrade says where the record is"
  expect_out "The images of that version are kept under :prev-rc1-" "and where the old images are"
  [ -f "$SCRATCH/$rec" ] || fail "the record the failed upgrade names is not there"
  grep -qx "image prefix: $REG, tag: rc1" "$SCRATCH/$rec" || fail "the record does not name the tag that ran (rc1), from the containers"
  grep -qx "FLOW_IMAGE_TAG in .env when the upgrade started: rc2" "$SCRATCH/$rec" || fail "the record does not say that .env named rc2"
  expect_eq rc2 "$(env_value FLOW_IMAGE_TAG)" "the failed upgrade leaves .env as it is"
  expect_eq 4 "$(prev_tags "$REG" rc1 | wc -l | tr -d ' ')" "prev tags of rc1"
  try rollback "$rec"
  expect_rc 0 "./flow rollback after the failed upgrade (other tag)"
  expect_out "FLOW_IMAGE_TAG in .env is rc1 again" "rollback puts the tag of the record back into .env"
  expect_eq rc1 "$(env_value FLOW_IMAGE_TAG)" ".env names rc1 again"
  expect_eq "$(grep "^$REG/" "$SCRATCH/$rec" | sort -u)" "$(my_ids)" "the containers run the recorded rc1 images"
  expect_eq 0 "$(prev_tags "$REG" rc1 | wc -l | tr -d ' ')" "no prev tag is left after the rollback"
  for svc in $SERVICES; do healthy "$svc" || fail "$svc is not healthy after the rollback"; done
  ok "a failed upgrade: the record is written, its path printed, the unhealthy service shown with its log, all without jq; rollback restores tag and images"

  docker tag "$REG/web:rc2" "$REG/web:rc1"
  docker push "$REG/web:rc1" >> "$EVIDENCE/registry-push.log" 2>&1 || fail "push of the moved web:rc1"
  say "  the registry's web:rc1 now holds the sleeping web: the same tag, moved (docker push over it)"
  tag_before=$(env_value FLOW_IMAGE_TAG)
  TRY_FILE="$EVIDENCE/upgrade-pull-moved.log"
  try upgrade --pull
  expect_rc 1 "./flow upgrade --pull when the same tag moved"
  expect_out "some services did not become healthy:" "the moved tag fails the health gate"
  rec=$(record_of)
  grep -qx "image prefix: $REG, tag: rc1" "$SCRATCH/$rec" || fail "the record of the moved tag does not name rc1"
  docker image inspect "$REG/web:rc1" >/dev/null 2>&1 || fail "web:rc1 is gone from this machine"
  try rollback "$rec"
  expect_rc 0 "./flow rollback after a tag that moved"
  expect_no "in .env is" "the tag did not move, so .env is not rewritten"
  expect_eq "$tag_before" "$(env_value FLOW_IMAGE_TAG)" ".env is as it was"
  expect_eq "$(grep "^$REG/" "$SCRATCH/$rec" | sort -u)" "$(my_ids)" "the containers run the recorded rc1 images, not the moved tag"
  ok "a tag that moved under the same name: the old image was kept under a prev tag, and rollback runs it again"

  for svc in $SERVICES; do
    printf 'FROM %s\nLABEL flow.test.version="rc3"\n' "$PROJECT/$svc:rc2" > "$SCRATCH/Dockerfile.$svc"
    docker build -q -t "$REG/$svc:rc3" - < "$SCRATCH/Dockerfile.$svc" >/dev/null || fail "the rc3 test image of $svc"
    docker push "$REG/$svc:rc3" >> "$EVIDENCE/registry-push.log" 2>&1 || fail "push of $svc:rc3"
  done
  set_env FLOW_IMAGE_TAG rc3
  TRY_FILE="$EVIDENCE/upgrade-pull-good.log"
  try upgrade --pull
  expect_rc 0 "./flow upgrade --pull to a good release"
  rec=$(record_of)
  expect_out "4 image(s) before the upgrade are kept under :prev-rc1-" "the rc1 images are kept"
  expect_eq 1 "$(prev_tags "$REG" rc1 | sed 's/.*:prev-rc1-//' | sort -u | wc -l | tr -d ' ')" "one kept version: the prev tags of the earlier upgrades are forgotten"
  grep "^$REG/" "$SCRATCH/$rec" | grep -q ":rc1 " || fail "the record does not name the rc1 images"
  for svc in $SERVICES; do
    grep -q "^$REG/$svc:rc3 " <<< "$(my_ids)" || fail "$svc does not run the rc3 image"
  done
  docker stop "$REGISTRY" >/dev/null 2>&1
  ok "a good release: pulled, healthy, the rc1 images kept under one prev tag; the registry is stopped for the rollback"
  try rollback "$rec"
  expect_rc 0 "./flow rollback of the good release, with the registry gone"
  expect_out "FLOW_IMAGE_TAG in .env is rc1 again" "rollback puts rc1 back"
  expect_eq "$(grep "^$REG/" "$SCRATCH/$rec" | sort -u)" "$(my_ids)" "the containers run the recorded rc1 images"
  for svc in $SERVICES; do healthy "$svc" || fail "$svc is not healthy after the rollback"; done
  ok "rollback needs no registry: the kept images are on this machine"

  set_env FLOW_IMAGE_PREFIX "$PROJECT"
  TRY_FILE="$EVIDENCE/upgrade-pull-local.log"
  try upgrade --pull
  expect_rc 1 "./flow upgrade --pull with a local prefix"
  expect_out "FLOW_IMAGE_PREFIX is a local name ($PROJECT). Set it to ghcr.io/<owner>/flow and FLOW_IMAGE_TAG to pull release images." "--pull with a local prefix"
  set_env FLOW_IMAGE_TAG rc2
  TRY_FILE="$EVIDENCE/back-to-local-images.log"
  try up
  expect_rc 0 "./flow up with the local images again"
  for svc in $SERVICES; do grep -q "^$PROJECT/$svc:rc2 " <<< "$(my_ids)" || fail "$svc does not run $PROJECT/$svc:rc2"; done
  ok "back on the local images for the steps that follow"
}

# ---------------------------------------------------------------- 8 --------
step_08() {
  local b3 user_keep pass_keep fp0 vols last
  step "recovery after down -v of $PROJECT: database then certificates, then the other way round"
  # A run that stopped inside this step may leave the stack down, or on the
  # root a new volume made: back to the root of flow-root.crt before it begins.
  if ! healthy web; then
    try up
    expect_rc 0 "./flow up at the start of the step (a run that stopped here left the stack down)"
  fi
  if [ "$(volume_root_fp)" != "$ROOT_FP" ]; then
    last=$(ls "$SCRATCH"/backups/flow-*.caddy-data.tar.gz | tail -1)
    try restore "backups/$(basename "$last")" --yes
    expect_rc 0 "./flow restore of the certificates a stopped run left behind"
  fi
  user_keep="rc2keep$RANDOM"
  pass_keep="Rc2-$(openssl rand -hex 10)"
  expect_eq 200 "$(register_code "$user_keep" "$pass_keep")" "an account for the recovery"
  b3=$(date +%Y%m%d-%H%M%S)
  try backup "$b3"
  expect_rc 0 "./flow backup before the loss"
  fp0=$ROOT_FP
  expect_eq "$PROJECT" "$(env_value FLOW_PROJECT_NAME)" "project before down -v"
  expect_eq "$PROJECT" "$("${COMPOSE[@]}" config --format json | jq -r .name)" "compose project name before down -v"
  docker volume ls -q | grep "^${PROJECT}_" | sort > "$EVIDENCE/volumes-before-loss.txt" || true
  "${COMPOSE[@]}" down -v --remove-orphans > "$EVIDENCE/down-v-1.log" 2>&1 || { cat "$EVIDENCE/down-v-1.log"; fail "down -v of $PROJECT"; }
  [ -z "$(docker volume ls -q | grep "^${PROJECT}_")" ] || fail "volumes of $PROJECT are still there after down -v"
  [ -z "$(my_state)" ] || fail "containers of $PROJECT are still there after down -v"
  ok "down -v on flow-rc2: $(wc -l < "$EVIDENCE/volumes-before-loss.txt" | tr -d ' ') volumes and every container are gone (down-v-1.log)"

  try restore "backups/flow-$b3.sql.gz" --yes
  expect_rc 0 "./flow restore of the database with the stack gone"
  expect_out "mysql is not running: starting it" "the restore starts mysql on the new volume"
  expect_out "restored backups/flow-$b3.sql.gz into $DB: 7 table(s)" "the restore"
  for svc in spring sfu web; do wait_healthy "$svc"; done
  expect_eq 1 "$(user_rows "$user_keep")" "the account made before the backup is back"
  "${COMPOSE[@]}" exec -T web cat /data/caddy/pki/authorities/local/root.crt > "$EVIDENCE/root-of-the-new-volume.crt"
  expect_eq 200 "$(CA_FILE="$EVIDENCE/root-of-the-new-volume.crt"; login_code "$user_keep" "$pass_keep")" "and logs in, with the root the new volume made"
  expect_eq 0 "$(sql_admin "SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA='$BEFORE' AND TABLE_NAME='rc2_marker'")" "$BEFORE holds the empty tables of the fresh install, nothing of the old database"
  vols=$(volume_root_fp)
  [ "$vols" != "$fp0" ] && say "      the new volume made another root: a client with the old flow-root.crt is refused until the certificates are restored"
  expect_eq 000 "$(site_code /api/health)" "a client with the old flow-root.crt is refused: the certificate is not the old root's"
  expect_eq 200 "$(CA_FILE="$EVIDENCE/root-of-the-new-volume.crt"; site_code /api/health)" "the site itself answers, with the root the new volume made"
  try restore "backups/flow-$b3.caddy-data.tar.gz" --yes
  expect_rc 0 "./flow restore of the certificates after the database"
  expect_out "restored the certificate volume from backups/flow-$b3.caddy-data.tar.gz" "the certificate restore"
  expect_eq "$fp0" "$(root_fp)" "the root is the one from before the loss"
  expect_eq "$fp0" "$(volume_root_fp)" "the root in the volume is the one from before the loss"
  expect_eq 200 "$(site_code /api/health)" "the site answers with the root from before the loss"
  ok "database, then certificates: the account is back, and a client that trusted the old root trusts the site again"

  "${COMPOSE[@]}" down -v --remove-orphans > "$EVIDENCE/down-v-2.log" 2>&1 || { cat "$EVIDENCE/down-v-2.log"; fail "the second down -v"; }
  [ -z "$(docker volume ls -q | grep "^${PROJECT}_")" ] || fail "volumes of $PROJECT are still there after the second down -v"
  try restore "backups/flow-$b3.caddy-data.tar.gz" --yes
  expect_rc 0 "./flow restore of the certificates first, on an empty volume"
  expect_out "restored the certificate volume from backups/flow-$b3.caddy-data.tar.gz" "the certificate restore on an empty volume"
  expect_no "caddy.before-" "there were no certificates to keep, and the restore does not speak of any"
  expect_eq "$fp0" "$(root_fp)" "the root is the one from before the loss"
  for svc in mysql spring web; do healthy "$svc" || fail "$svc is not healthy after the certificate restore on an empty volume"; done
  expect_eq "$fp0" "$(volume_root_fp)" "the root in the volume is the one from before the loss"
  [ -z "$("${COMPOSE[@]}" exec -T web ls /data | grep caddy.before)" ] || fail "a caddy.before directory is kept on a volume that was empty"
  expect_eq 200 "$(site_code /api/health)" "the site answers, with an empty database"
  try restore "backups/flow-$b3.sql.gz" --yes
  expect_rc 0 "./flow restore of the database after the certificates"
  expect_out "restored backups/flow-$b3.sql.gz into $DB: 7 table(s)" "the database restore with the stack up"
  expect_eq 200 "$(login_code "$user_keep" "$pass_keep")" "the account logs in after the second recovery"
  ok "certificates first, on a volume that lost everything: the stack came up around the restored root, then the database; the account logs in"
}

# ---------------------------------------------------------------- 9 --------
step_09() {
  step "what the application sends to MySQL (for the question of its own account; nothing is changed here)"
  sql_admin "SELECT user, host, plugin, account_locked FROM mysql.user ORDER BY user, host" > "$EVIDENCE/mysql-users.txt"
  sed 's/^/      | /' "$EVIDENCE/mysql-users.txt" | tee -a "$LOG"
  {
    echo "# The general log of MySQL while the application started and served five requests,"
    echo "# for the project $PROJECT of deploy/test/hardening.sh. Only connections that are not"
    echo "@localhost (root, the statements of this script) are listed. Statement heads are the"
    echo "# first three words: no row of any table is in this file."
    echo
    echo "## connections (the user of the application, and from where it connects)"
    sql_admin "SELECT DISTINCT REGEXP_REPLACE(user_host, ' +id:.*', '') FROM mysql.general_log WHERE command_type = 'Connect' AND user_host NOT LIKE '%localhost%'"
    echo
    echo "## command types"
    sql_admin "SELECT command_type, COUNT(*) AS n FROM mysql.general_log WHERE user_host NOT LIKE '%localhost%' GROUP BY command_type ORDER BY n DESC"
    echo
    echo "## statements that are not SELECT or SET: count and first three words"
    sql_admin "SELECT COUNT(*) AS n, SUBSTRING_INDEX(REGEXP_REPLACE(CONVERT(argument USING utf8), '^/[*].*?[*]/ ?', ''), ' ', 3) AS statement_head FROM mysql.general_log WHERE command_type = 'Query' AND user_host NOT LIKE '%localhost%' AND UPPER(CONVERT(argument USING utf8)) NOT LIKE 'SELECT %' AND UPPER(CONVERT(argument USING utf8)) NOT LIKE 'SET %' GROUP BY statement_head ORDER BY n DESC"
    echo
    echo "## SET statements: count and first four words"
    sql_admin "SELECT COUNT(*) AS n, SUBSTRING_INDEX(REGEXP_REPLACE(CONVERT(argument USING utf8), '^/[*].*?[*]/ ?', ''), ' ', 4) AS statement_head FROM mysql.general_log WHERE command_type = 'Query' AND user_host NOT LIKE '%localhost%' AND UPPER(CONVERT(argument USING utf8)) LIKE 'SET %' GROUP BY statement_head ORDER BY n DESC"
    echo
    echo "## tables named after FROM, JOIN, INTO, UPDATE or TABLE"
    sql_admin "SELECT DISTINCT REGEXP_SUBSTR(LOWER(CONVERT(argument USING utf8)), CONCAT('(from|join|into|update|table) +', CHAR(96), '?[a-z_0-9]+', CHAR(96), '?')) AS table_reference FROM mysql.general_log WHERE command_type = 'Query' AND user_host NOT LIKE '%localhost%' ORDER BY 1"
    echo
    echo "## DDL and grant statements, whole (a password is not printed)"
    sql_admin "SELECT DISTINCT REGEXP_REPLACE(CONVERT(argument USING utf8), \"IDENTIFIED BY '[^']*'\", \"IDENTIFIED BY '<redacted>'\") AS statement FROM mysql.general_log WHERE command_type = 'Query' AND user_host NOT LIKE '%localhost%' AND (UPPER(CONVERT(argument USING utf8)) LIKE 'ALTER %' OR UPPER(CONVERT(argument USING utf8)) LIKE 'CREATE %' OR UPPER(CONVERT(argument USING utf8)) LIKE 'DROP %' OR UPPER(CONVERT(argument USING utf8)) LIKE 'GRANT %' OR UPPER(CONVERT(argument USING utf8)) LIKE 'RENAME %')"
  } > "$EVIDENCE/app-statements.txt"
  sed 's/^/      | /' "$EVIDENCE/app-statements.txt" | tee -a "$LOG"
  ok "the statements of a start and of five requests are in app-statements.txt; the accounts of the server are in mysql-users.txt"
}

record_app_statements() {
  local u p token
  u="rc2log$RANDOM"
  p="Rc2-$(openssl rand -hex 10)"
  sql_admin "SET GLOBAL log_output = 'TABLE'; TRUNCATE mysql.general_log; SET GLOBAL general_log = 'ON';"
  "${COMPOSE[@]}" restart spring >/dev/null
  wait_healthy spring
  site_code /api/health >/dev/null
  expect_eq 200 "$(register_code "$u" "$p")" "a registration while the general log runs"
  expect_eq 200 "$(login_code "$u" "$p")" "a login while the general log runs"
  token=$(curl -sS --max-time 10 --cacert "$SCRATCH/flow-root.crt" -H 'Content-Type: application/json' -d "{\"username\":\"$u\",\"password\":\"$p\"}" "https://$SITE/api/auth/login" | jq -r .data.token)
  [ -n "$token" ] && [ "$token" != null ] || fail "no token for $u"
  curl -sS --max-time 10 -o /dev/null --cacert "$SCRATCH/flow-root.crt" -H "Authorization: Bearer $token" "https://$SITE/api/auth/me" || true
  curl -sS --max-time 10 -o /dev/null --cacert "$SCRATCH/flow-root.crt" -H "Authorization: Bearer $token" -H 'Content-Type: application/json' -d '{"roomName":"log","maxParticipants":4}' "https://$SITE/api/meeting/create" || true
  curl -sS --max-time 10 -o /dev/null --cacert "$SCRATCH/flow-root.crt" -H "Authorization: Bearer $token" "https://$SITE/api/meeting/list" || true
  curl -sS --max-time 10 -o /dev/null --cacert "$SCRATCH/flow-root.crt" -H "Authorization: Bearer not-a-token" "https://$SITE/api/auth/me" || true
  sql_admin "SET GLOBAL general_log = 'OFF'; SET GLOBAL log_output = 'FILE';"
  say "      the application made $(sql_admin "SELECT COUNT(*) FROM mysql.general_log WHERE command_type = 'Query' AND user_host NOT LIKE '%localhost%'") statements while it was logged"
}

# --------------------------------------------------------------- 10 --------
step_10() {
  local addr_docker addr_bridge addr_only_virtual addr_none addr_tunnel addr_linklocal dir
  step "the LAN address choice on Linux layouts: fixtures with a fake ip (not a Linux host), and the real ss of an Ubuntu container"
  # ip is hidden as well: this Mac has a Homebrew ip in its PATH, and the
  # sandbox would link it under the name of the fake.
  sandbox "$LINUXBIN" ipconfig networksetup route lsof ss ip
  # The fake is written beside its place and moved in: a redirect into the
  # name would follow a link, were there one.
  cat > "$LINUXBIN/.ip" <<'EOS'
#!/bin/sh
# A fake Linux `ip`, for the address fixtures of deploy/test/hardening.sh.
case "$*" in
  "-4 route show") [ -z "${FAKE_ROUTE:-}" ] || printf '%s\n' "$FAKE_ROUTE" ;;
  "-4 -o addr show") printf '%s\n' "$FAKE_ADDR" ;;
  *) echo "fake ip: not prepared for: $*" >&2; exit 2 ;;
esac
EOS
  chmod +x "$LINUXBIN/.ip"
  mv -f "$LINUXBIN/.ip" "$LINUXBIN/ip"
  addr_docker=$(cat <<'EOS'
1: lo	inet 127.0.0.1/8 scope global lo\       valid_lft forever preferred_lft forever
3: docker0	inet 172.17.0.1/16 brd 172.17.255.255 scope global docker0\       valid_lft forever preferred_lft forever
2: eth0	inet 192.168.1.50/24 brd 192.168.1.255 scope global dynamic eth0\       valid_lft 85000sec preferred_lft 85000sec
EOS
)
  addr_bridge=$(cat <<'EOS'
1: lo	inet 127.0.0.1/8 scope global lo\       valid_lft forever preferred_lft forever
2: docker0	inet 172.17.0.1/16 brd 172.17.255.255 scope global docker0\       valid_lft forever preferred_lft forever
3: eth1	inet 10.1.2.3/24 brd 10.1.2.255 scope global eth1\       valid_lft forever preferred_lft forever
EOS
)
  addr_only_virtual=$(cat <<'EOS'
1: lo	inet 127.0.0.1/8 scope global lo\       valid_lft forever preferred_lft forever
2: docker0	inet 172.17.0.1/16 brd 172.17.255.255 scope global docker0\       valid_lft forever preferred_lft forever
3: br-1a2b3c4d5e6f	inet 172.18.0.1/16 brd 172.18.255.255 scope global br-1a2b3c4d5e6f\       valid_lft forever preferred_lft forever
EOS
)
  addr_none=$(cat <<'EOS'
1: lo	inet 127.0.0.1/8 scope global lo\       valid_lft forever preferred_lft forever
2: docker0	inet 172.17.0.1/16 brd 172.17.255.255 scope global docker0\       valid_lft forever preferred_lft forever
EOS
)
  addr_tunnel=$(cat <<'EOS'
1: lo	inet 127.0.0.1/8 scope global lo\       valid_lft forever preferred_lft forever
2: eth0	inet 192.168.1.50/24 brd 192.168.1.255 scope global eth0\       valid_lft forever preferred_lft forever
3: tun0	inet 10.8.0.2/24 brd 10.8.0.255 scope global tun0\       valid_lft forever preferred_lft forever
EOS
)
  addr_linklocal=$(cat <<'EOS'
1: lo	inet 127.0.0.1/8 scope global lo\       valid_lft forever preferred_lft forever
2: eth0	inet 169.254.10.10/16 brd 169.254.255.255 scope global eth0\       valid_lft forever preferred_lft forever
EOS
)
  fixture() {
    local name=$1
    dir="$SCRATCH/fixtures/$name"
    # A run that stopped inside this step leaves its fixtures behind.
    [ ! -e "$dir" ] || rm -rf "$dir"
    mkdir -p "$dir"
    cp "$ROOT/deploy/flow" "$dir/flow"
    cp "$ROOT/deploy/.env.example" "$dir/.env.example"
    RUN_ENV=(env PATH="$LINUXBIN" FAKE_ROUTE="$2" FAKE_ADDR="$3")
    try_in "$dir" init
    RUN_ENV=(env)
    expect_rc 0 "./flow init on fixture $name"
    expect_out "$4" "./flow init on fixture $name"
    {
      echo "$name: $5"
      printf '%s\n' "$OUT" | grep 'FLOW_SITE_ADDRESS and SFU_NAT_IPS' | sed 's/^/    /'
      echo "    written: FLOW_SITE_ADDRESS=$(env_in "$dir" FLOW_SITE_ADDRESS) SFU_NAT_IPS=$(env_in "$dir" SFU_NAT_IPS)"
    } | tee -a "$EVIDENCE/lan-fixtures.txt" | sed 's/^/      | /' | tee -a "$LOG"
  }
  echo "# ./flow init on layouts of a Linux machine, with a fake ip. Not a test on a Linux host." > "$EVIDENCE/lan-fixtures.txt"
  fixture docker-first "default via 192.168.1.1 dev eth0 proto dhcp" "$addr_docker" \
    "FLOW_SITE_ADDRESS and SFU_NAT_IPS are set to this computer's address 192.168.1.50 (the interface of the default route, eth0)." \
    "docker0 is listed first; the default route is on the network card"
  fixture bridge-default "default via 172.17.0.1 dev docker0" "$addr_bridge" \
    "FLOW_SITE_ADDRESS and SFU_NAT_IPS are set to this computer's address 10.1.2.3 (the first interface that is not a bridge or a tunnel, eth1 (the default route is on docker0))." \
    "the default route is on docker0; another network card has an address"
  fixture only-virtual "default via 172.17.0.1 dev docker0" "$addr_only_virtual" \
    "FLOW_SITE_ADDRESS and SFU_NAT_IPS are set to 172.17.0.1, because the default route is on docker0, a virtual interface: devices on the network do not reach this computer there." \
    "only bridges have an address: a warning"
  fixture no-route "" "$addr_none" \
    "FLOW_SITE_ADDRESS and SFU_NAT_IPS are set to 172.17.0.1, because only virtual interfaces have an address here (docker0)." \
    "no default route, and docker0 only: a warning, not a silent choice"
  fixture vpn-route "default via 10.8.0.1 dev tun0" "$addr_tunnel" \
    "FLOW_SITE_ADDRESS and SFU_NAT_IPS are set to this computer's address 192.168.1.50 (the first interface that is not a bridge or a tunnel, eth0 (the default route is on tun0))." \
    "the default route is on a VPN tunnel: the network card is chosen, with a reason"
  fixture link-local "" "$addr_linklocal" \
    "Set FLOW_SITE_ADDRESS and SFU_NAT_IPS to the IPv4 address phones reach this computer on" \
    "only a link-local address: nothing is chosen"

  dir="$SCRATCH/fixtures/explicit"
  [ ! -e "$dir" ] || rm -rf "$dir"
  mkdir -p "$dir"
  cp "$ROOT/deploy/flow" "$dir/flow"
  cp "$ROOT/deploy/.env.example" "$dir/.env.example"
  try_in "$dir" init 192.0.2.10
  expect_rc 0 "./flow init 192.0.2.10"
  expect_out "FLOW_SITE_ADDRESS and SFU_NAT_IPS are 192.0.2.10, as given." "./flow init ADDRESS"
  expect_eq 192.0.2.10 "$(env_in "$dir" FLOW_SITE_ADDRESS)" "the address as given"
  try_in "$dir" init
  expect_rc 1 "./flow init when .env exists"
  expect_out ".env already exists. Edit it by hand; nothing was changed." "./flow init twice"
  rm "$dir/.env"
  try_in "$dir" init 192.168.001.001
  expect_rc 1 "./flow init 192.168.001.001"
  expect_out "'192.168.001.001' is not an IPv4 address: \"192.168.001.001\" has a leading zero: write it as 1." "./flow init with a leading zero"
  try_in "$dir" init 300.1.1.1
  expect_rc 1 "./flow init 300.1.1.1"
  expect_out "'300.1.1.1' is not an IPv4 address: \"300.1.1.1\" has a number above 255." "./flow init with a number above 255"
  try_in "$dir" init 192.168.1.1:443
  expect_rc 1 "./flow init 192.168.1.1:443"
  expect_out "has a port, or is not an address: write the address alone, without a port" "./flow init with a port"
  echo "explicit: ./flow init ADDRESS takes a valid address as given; one with a leading zero, one above 255 and one with a port are refused with the reason; a second init refuses" | tee -a "$EVIDENCE/lan-fixtures.txt" | sed 's/^/      | /' | tee -a "$LOG"
  ok "six Linux layouts choose as intended (lan-fixtures.txt), and an explicit address is taken as given or refused with its reason"

  docker image inspect "$LINUX_IMAGE" >/dev/null 2>&1 || docker pull "$LINUX_IMAGE" >/dev/null
  awk '$0 ~ /^(ss_ports|port_holders|port_who|port_in_use|range_holders|range_in_use)\(\) \{/ { on = 1 } on { print } on && /^}/ { on = 0 }' "$ROOT/deploy/flow" > "$EVIDENCE/linux-port-functions.sh"
  {
    cat <<'EOS'
#!/bin/bash
# Real ss on a real Linux kernel, in an Ubuntu 24.04 container on this
# computer's Docker: the port functions of deploy/flow as they are, with
# neither lsof nor docker in it, so ss alone is what there is.
export DEBIAN_FRONTEND=noninteractive
apt_ready() {
  local i
  for i in 1 2 3 4 5 6 7 8; do
    if apt-get update -qq >/tmp/apt-update.log 2>&1 && apt-get install -y -qq --no-install-recommends "$@" >/tmp/apt-install.log 2>&1; then return 0; fi
    sleep 20
  done
  tail -6 /tmp/apt-update.log /tmp/apt-install.log | sed 's/^/apt: /'
  echo "apt could not install $* in eight tries: the Ubuntu mirror did not answer. Nothing of Flow was tested here"
  exit 1
}
apt_ready iproute2 python3
echo "uname: $(uname -sr)   $(ss -V 2>&1 | head -1)   lsof: $(command -v lsof || echo not installed)   docker: $(command -v docker || echo not installed)"
python3 -c "import socket, time; s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); s.bind(('0.0.0.0', 52215)); time.sleep(600)" &
python3 -c "import socket, time; s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); s.bind(('127.0.0.1', 52212)); time.sleep(600)" &
python3 -c "import socket, time; s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); s.bind(('0.0.0.0', 52217)); s.connect(('192.0.2.1', 9)); time.sleep(600)" &
python3 -c "import socket, time; s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); s.bind(('0.0.0.0', 52230)); time.sleep(600)" &
sleep 2
echo "--- ss -nu -l (listening only): $(ss -nu -l | awk 'NR > 1 { print $4 }' | sort | tr '\n' ' ')"
echo "--- ss -nu -a (all): $(ss -nu -a | awk 'NR > 1 { print $4 }' | sort | tr '\n' ' ')"
ENV_FILE=.env
STRICT_PORTS=0; FAILURES=0; WARNINGS=0
bad() { echo "error: $*"; FAILURES=$((FAILURES + 1)); }
warn() { echo "warning: $*"; WARNINGS=$((WARNINGS + 1)); }
env_value() { :; }
EOS
    cat "$EVIDENCE/linux-port-functions.sh"
    cat <<'EOS'
echo "--- ss_ports udp: $(ss_ports udp | sort -n | tr '\n' ' ')"
echo "--- port_who 52215 udp: $(port_who 52215 udp)"
echo "--- port_who 52217 udp: $(port_who 52217 udp)"
echo "--- port_who 52214 udp: [$(port_who 52214 udp)]"
echo "--- range_holders 52210 52220: $(range_holders 52210 52220 | tr '\n' ';')"
STRICT_PORTS=1
echo "--- port_in_use 52215 udp TEST (strict):"
port_in_use 52215 udp TEST
echo "--- range_in_use 52210 52220:"; range_in_use 52210 52220
echo "FAILURES=$FAILURES WARNINGS=$WARNINGS"
EOS
  } > "$EVIDENCE/linux-ss.sh"
  docker run --rm -v "$EVIDENCE/linux-ss.sh:/t.sh:ro" "$LINUX_IMAGE" bash /t.sh > "$EVIDENCE/linux-ss.txt" 2>&1 || {
    sed 's/^/      | /' "$EVIDENCE/linux-ss.txt" | tee -a "$LOG"
    fail "the Ubuntu container with the real ss"
  }
  OUT=$(cat "$EVIDENCE/linux-ss.txt")
  expect_out "ss utility, iproute2" "the container has the real ss"
  expect_out "lsof: not installed   docker: not installed" "no lsof and no docker there: ss alone"
  expect_out "--- ss -nu -l (listening only): 0.0.0.0:52215 0.0.0.0:52230 127.0.0.1:52212 " "listening-only ss does not list the connected socket"
  expect_re "^--- ss -nu -a \(all\): 0\.0\.0\.0:52215 (0\.0\.0\.0:52217 )?0\.0\.0\.0:52230 127\.0\.0\.1:52212 [0-9.]+:52217 $" "with -a it does, by the address it is connected from"
  expect_out "--- ss_ports udp: 52212 52215 52217 52230 " "ss_ports reads every UDP port, that of the connected socket too"
  expect_out "--- port_who 52215 udp: a program of another user or a system service, which lsof does not name for this user (sudo ss -anup names it)" "port_who falls back to ss"
  expect_out "--- port_who 52217 udp: a program of another user or a system service, which lsof does not name for this user (sudo ss -anup names it)" "a connected UDP socket is a holder of its port"
  expect_out "--- port_who 52214 udp: []" "a free port names nobody"
  expect_re "^--- range_holders 52210 52220: 52212.*52215.*52217.*;$" "range_holders finds the ports of the range by ss, the connected one too"
  expect_out "--- port_in_use 52215 udp TEST (strict):" "port_in_use strict by ss, run in the main shell of the script"
  expect_out "error: port 52215/udp (TEST) is in use by: a program of another user or a system service, which lsof does not name for this user (sudo ss -anup names it). Nothing was started." "port_in_use strict by ss: the error is printed"
  expect_out "port 52217/udp is inside the SFU UDP range 52210-52220 and is in use by: a program lsof does not name for this user (sudo ss -anup names it)" "range_in_use by ss, the port of the connected socket"
  expect_out "FAILURES=4 WARNINGS=0" "three ports of the range and one strict check: four errors, as counted"
  sed 's/^/      | /' "$EVIDENCE/linux-ss.txt" | tee -a "$LOG"
  ok "in an Ubuntu 24.04 container (a real Linux kernel and the ss of iproute2, on this computer's Docker): the port functions read ss and name the ports, the port of a connected socket included. Not a test on a Linux host"

  {
    cat <<'EOS'
#!/bin/bash
# Real lsof and ss on a real Linux kernel, in an Ubuntu 24.04 container: as
# root, then as a user who owns one of the sockets. That is what Docker gives
# a user who is not root: lsof names the sockets of that user alone.
export DEBIAN_FRONTEND=noninteractive
apt_ready() {
  local i
  for i in 1 2 3 4 5 6 7 8; do
    if apt-get update -qq >/tmp/apt-update.log 2>&1 && apt-get install -y -qq --no-install-recommends "$@" >/tmp/apt-install.log 2>&1; then return 0; fi
    sleep 20
  done
  tail -6 /tmp/apt-update.log /tmp/apt-install.log | sed 's/^/apt: /'
  echo "apt could not install $* in eight tries: the Ubuntu mirror did not answer. Nothing of Flow was tested here"
  exit 1
}
apt_ready iproute2 lsof python3
useradd -m tester
echo "uname: $(uname -sr)   $(ss -V 2>&1 | head -1)   $(lsof -v 2>&1 | grep -i revision | head -1 | tr -s ' ')"
python3 -c "import socket, time; s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); s.bind(('0.0.0.0', 52215)); time.sleep(600)" &
python3 -c "import socket, time; s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); s.bind(('0.0.0.0', 52217)); s.connect(('192.0.2.1', 9)); time.sleep(600)" &
su tester -c "python3 -c \"import socket, time; s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); s.bind(('0.0.0.0', 52212)); time.sleep(600)\"" &
sleep 2
ENV_FILE=.env
STRICT_PORTS=0; FAILURES=0; WARNINGS=0
bad() { echo "error: $*"; FAILURES=$((FAILURES + 1)); }
warn() { echo "warning: $*"; WARNINGS=$((WARNINGS + 1)); }
env_value() { :; }
. /evidence/linux-port-functions.sh
# The root of a container has no CAP_SYS_PTRACE: it may list the directory of
# another user's descriptors, but cannot read where they point, which is what
# lsof needs. The root of a host has the capability.
echo "=== root: lsof names the sockets of root"
tp=$(pgrep -u tester python3 | head -1)
cap=$(awk '/^CapEff/ { print $2 }' /proc/self/status)
echo "--- root's capabilities here: CapEff $cap; CAP_SYS_PTRACE (bit 19): $(( (0x$cap >> 19) & 1 ))"
echo "--- descriptors of the tester's process that root can read: $(ls -l "/proc/$tp/fd" 2>&1 | grep -c 'socket:\[') of $(ls "/proc/$tp/fd" | wc -l); refused with Permission denied: $(ls -l "/proc/$tp/fd" 2>&1 | grep -c 'Permission denied')"
echo "--- the refusals, one: $(ls -l "/proc/$tp/fd" 2>&1 | grep 'Permission denied' | head -1 | sed "s|/proc/$tp/|/proc/PID/|")"
echo "--- lsof -nP -Fpcn -iUDP: $(lsof -nP -Fpcn -iUDP | tr '\n' ' ')"
echo "--- port_who 52215 udp: $(port_who 52215 udp)"
echo "--- range_holders 52210 52220: $(range_holders 52210 52220 | tr '\n' ';')"
cat > /tmp/as-tester.sh <<'EOT'
ENV_FILE=.env
FAILURES=0; WARNINGS=0
bad() { echo "error: $*"; FAILURES=$((FAILURES + 1)); }
warn() { echo "warning: $*"; WARNINGS=$((WARNINGS + 1)); }
env_value() { :; }
. /evidence/linux-port-functions.sh
echo "=== tester: lsof names the sockets of tester alone"
echo "--- port_who 52212 udp: $(port_who 52212 udp)"
echo "--- port_who 52215 udp: $(port_who 52215 udp)"
echo "--- port_who 52217 udp: $(port_who 52217 udp)"
echo "--- range_holders 52210 52220: $(range_holders 52210 52220 | tr '\n' ';')"
EOT
chmod 644 /tmp/as-tester.sh
su tester -c "bash /tmp/as-tester.sh"
EOS
  } > "$EVIDENCE/linux-lsof.sh"
  docker run --rm -v "$EVIDENCE:/evidence:ro" "$LINUX_IMAGE" bash /evidence/linux-lsof.sh > "$EVIDENCE/linux-lsof.txt" 2>&1 || {
    sed 's/^/      | /' "$EVIDENCE/linux-lsof.txt" | tee -a "$LOG"
    fail "the Ubuntu container with the real lsof and ss"
  }
  OUT=$(cat "$EVIDENCE/linux-lsof.txt")
  expect_out "=== root: lsof names the sockets of root" "the container ran as root"
  expect_out "; CAP_SYS_PTRACE (bit 19): 0" "root here has no CAP_SYS_PTRACE: the capability set Docker gives a container"
  expect_re "^--- descriptors of the tester's process that root can read: 0 of [0-9]+; refused with Permission denied: [0-9]+$" "so it cannot read where the descriptors of another user's process point"
  expect_out "--- the refusals, one: ls: cannot read symbolic link '/proc/PID/fd/" "the kernel refuses each one (Permission denied)"
  expect_no "n*:52212 " "lsof as root here does not list the socket of another user"
  expect_re "^--- port_who 52215 udp: python3 [0-9]+$" "as root, lsof names its own socket with the program and its process"
  expect_re "^--- range_holders 52210 52220: 52212.a program lsof does not name for this user \(sudo ss -anup names it\);52215.python3 [0-9]+;52217.python3 [0-9]+;$" "as root here: its two sockets are named; the other user's is found by ss, and no port has a second name"
  expect_out "=== tester: lsof names the sockets of tester alone" "and as a user who is not root"
  expect_re "^--- port_who 52212 udp: python3 [0-9]+$" "the socket of that user is named"
  expect_out "--- port_who 52215 udp: a program of another user or a system service, which lsof does not name for this user (sudo ss -anup names it)" "another user's socket: ss says the port is taken, and the message says what names it"
  expect_out "--- port_who 52217 udp: a program of another user or a system service, which lsof does not name for this user (sudo ss -anup names it)" "the connected socket of another user too"
  expect_re "^--- range_holders 52210 52220: 52212.python3 [0-9]+;52215.a program lsof does not name for this user \(sudo ss -anup names it\);52217.a program lsof does not name for this user \(sudo ss -anup names it\);$" "the range has both kinds: one named, two that ss alone sees"
  sed 's/^/      | /' "$EVIDENCE/linux-lsof.txt" | tee -a "$LOG"
  ok "in an Ubuntu 24.04 container with lsof and ss: as root, its own sockets are named with their process, and a socket of another user is found by ss, because this container's root has no CAP_SYS_PTRACE and cannot read where the descriptors of another user's process point (the root of a host has it, which was not run); as a user who is not root, the sockets of others are found by ss and the line says so. Not a test on a Linux host"
}

# --------------------------------------------------------------- 11 --------
step_11() {
  local stamp
  step "bash 3.2, and what a missing program says"
  FLOW_CMD=(/bin/bash ./flow)
  try status
  expect_rc 0 "/bin/bash $(/bin/bash --version | head -1 | awk '{ print $3 }') ./flow status"
  expect_out "running healthy" "/bin/bash ./flow status"
  FLOW_CMD=(./flow)
  ok "deploy/flow runs under /bin/bash 3.2"

  sandbox "$NOGZIP" gzip
  RUN_ENV=(env PATH="$NOGZIP")
  stamp=$(date +%Y%m%d-%H%M%S)
  try backup "$stamp"
  RUN_ENV=(env)
  expect_rc 1 "./flow backup without gzip"
  expect_out "gzip is not installed (it is in every base system; on Debian and Ubuntu: apt install gzip). Nothing was changed." "./flow backup without gzip"
  [ ! -e "$SCRATCH/backups/flow-$stamp.sql.gz" ] && [ ! -e "$SCRATCH/backups/flow-$stamp.sql.gz.part" ] || fail "a backup without gzip wrote a file"
  sandbox "$NOTAR" tar
  RUN_ENV=(env PATH="$NOTAR")
  try restore "backups/flow-$B1.caddy-data.tar.gz" --check
  RUN_ENV=(env)
  expect_rc 1 "./flow restore without tar"
  expect_out "tar is not installed (it is in every base system; on Debian and Ubuntu: apt install tar). Nothing was changed." "./flow restore without tar"
  sandbox "$NOOPENSSL" openssl
  RUN_ENV=(env PATH="$NOOPENSSL")
  try_in "$SCRATCH/fixtures/explicit" init
  RUN_ENV=(env)
  expect_rc 1 "./flow init without openssl"
  expect_out "openssl is not installed (it ships with macOS; on Linux it is in the openssl package). Nothing was changed." "./flow init without openssl"
  [ ! -e "$SCRATCH/fixtures/explicit/.env" ] || fail "./flow init without openssl wrote a .env"
  [ "$(grep -c 'jq' "$ROOT/deploy/flow" || true)" = 0 ] || fail "deploy/flow mentions jq"
  ok "a missing gzip, tar or openssl is named with its package before anything changes; deploy/flow does not use jq"

  try up
  expect_rc 0 "./flow up at the end of the steps"
  ok "project $PROJECT is up with images of its own prefix"
}

if [ "$FROM" != 1 ]; then
  # The address comes from this computer, not from .env: a run that stopped
  # in step 2 leaves values there that were under test.
  LANIP=$(ipconfig getifaddr "$(route -n get default 2>/dev/null | awk '$1 == "interface:" { print $2 }')" 2>/dev/null || true)
  [ -n "$LANIP" ] || LANIP=$(ipconfig getifaddr en0 2>/dev/null || true)
  is_ipv4 "$LANIP" || fail "the address of this computer was not found for the resume"
  SITE=$LANIP:$HTTPS
  # The .env as step 2 left it, unless the run stopped inside step 2.
  [ ! -f "$SCRATCH/.env.baseline" ] || cp "$SCRATCH/.env.baseline" "$SCRATCH/.env"
  set_env FLOW_REGISTER_CIDRS ""
  set_env SFU_NAT_IPS "$LANIP"
  set_env FLOW_SITE_ADDRESS "$SITE"
  load_pw
  ROOT_FP=$(root_fp)
  B1=$(ls "$SCRATCH"/backups/flow-*.sha256 2>/dev/null | head -1 | sed 's/.*flow-\([0-9-]*\)\.sha256$/\1/' || true)
  GOOD="$SCRATCH/backups/flow-$B1"
fi
want 1 && step_01
want 2 && step_02
want 3 && step_03
want 4 && step_04
want 5 && step_05
want 6 && step_06
want 7 && step_07
want 8 && step_08
want 9 && record_app_statements && step_09
want 10 && step_10
want 11 && step_11
[ "$STEP" -gt 0 ] || fail "--from $FROM names a step that does not exist"
say ""
say "all $STEP step(s) of the run are through"
exit 0
