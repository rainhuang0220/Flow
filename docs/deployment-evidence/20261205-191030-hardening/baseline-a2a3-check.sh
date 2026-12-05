#!/bin/bash
# Baselines on the helper of a6e8389 (RC1) for A2 and A3: ./flow check only,
# nothing is started or changed outside this directory. The RC2 ports and
# project name are used so that no line is about flow-deploy or flow-accept.
set -u
export LC_ALL=C
ROOT=/Users/rainhuang/Desktop/Flow-worktrees/deployment-ci
OLD=/tmp/flow-rc2-dev/flow-a6e8389
S=/tmp/flow-rc2-dev/scratch-rc1
OUT=/tmp/flow-rc2-dev/rc1
mkdir -p "$OUT"
rm -rf "$S"
mkdir "$S"
(cd "$ROOT/deploy" && tar cf - --exclude=./backups --exclude=./.env --exclude='*.crt' .) | (cd "$S" && tar xf -) || exit 1
find "$S" -maxdepth 1 -name '.env.*' ! -name '.env.example' -delete
[ ! -e "$S/.env" ] || { echo "the copy of deploy/ has a .env"; exit 1; }
cp "$OLD" "$S/flow-old" && chmod +x "$S/flow-old" || exit 1
cp "$ROOT/deploy/flow" "$S/flow" || exit 1
eval "$(awk '$0 ~ /^(env_value|set_env)\(\) \{/ { on = 1 } on { print } on && /^}/ { on = 0 }' "$ROOT/deploy/flow")"
fail() { printf 'FAIL: %s\n' "$*"; exit 1; }
ENV_FILE="$S/.env"
cd "$S" || exit 1
./flow-old init >/dev/null 2>&1 || { echo "the old init failed"; exit 1; }
set_env FLOW_PROJECT_NAME flow-rc2
set_env FLOW_IMAGE_PREFIX flow-rc2
set_env FLOW_IMAGE_TAG rc2
set_env DB_NAME flow_rc2
set_env FLOW_HTTP_PORT 41080
set_env FLOW_HTTPS_PORT 41443
set_env FLOW_MYSQL_HOST_PORT 41317
set_env FLOW_SPRING_HOST_PORT 41281
set_env FLOW_SFU_HOST_PORT 41301
set_env SFU_UDP_PORT_MIN 52210
set_env SFU_UDP_PORT_MAX 52220
[ "$(env_value FLOW_SITE_ADDRESS | cut -d: -f1)" = "$(ipconfig getifaddr en0)" ] || { echo "site address is not this computer's"; exit 1; }

PIDS=()
stop_all() { local p; for p in ${PIDS[@]+"${PIDS[@]}"}; do kill "$p" 2>/dev/null || true; done; for p in ${PIDS[@]+"${PIDS[@]}"}; do wait "$p" 2>/dev/null || true; done; PIDS=(); }
trap 'stop_all; rm -rf "$S"' EXIT
range() {
  sed -i '' -e "s/^SFU_UDP_PORT_MIN=.*/SFU_UDP_PORT_MIN=$1/" -e "s/^SFU_UDP_PORT_MAX=.*/SFU_UDP_PORT_MAX=$2/" "$S/.env"
}
bound() { node -e "require('dgram').createSocket('udp4').bind($1)" & PIDS+=($!); }
connected() { node -e "const s = require('dgram').createSocket('udp4'); s.bind(0, () => { s.connect($1, '192.0.2.1'); setInterval(() => {}, 1000); });" & PIDS+=($!); }
wait_port() { local i=0; until lsof -nP -iUDP:"$1" >/dev/null 2>&1; do sleep 0.2; i=$((i + 1)); [ $i -lt 50 ] || { echo "the socket on $1 did not bind"; exit 1; }; done; sleep 0.5; }
B="$OUT/before-fix-a2a3-rc1-check.txt"
A="$OUT/after-fix-a2a3-check.txt"
both() { printf '\n%s\n' "$*" >> "$B"; printf '\n%s\n' "$*" >> "$A"; printf '\n%s\n' "$*"; }
old() { { echo "--- deploy/flow of a6e8389: $*"; "./flow-old" "$@" 2>&1; echo "rc=$?"; } >> "$B"; }
new() { { echo "--- deploy/flow as it is now: $*"; "./flow" "$@" 2>&1; echo "rc=$?"; } >> "$A"; }

{
  echo "# Baselines on the helper of a6e8389 (RC1), 2026-12-05 $(date +%H:%M), with ./flow check only: nothing was started."
  echo "# The same .env (project flow-rc2, the ports of deploy/test/hardening.sh, site address $(env_value FLOW_SITE_ADDRESS)) was read by deploy/flow of a6e8389 (left: this file) and by deploy/flow as it is now (right: after-fix-a2a3-check.txt), one after the other, with the same sockets held."
  echo "# The UDP sockets are node processes of the script, stopped by their process ids. Other lines name containers of other projects and programs of this computer as they were at this hour. rc2test-holder is a container of the script, removed after its scenario."
} > "$B"
{
  echo "# After the fix: deploy/flow as it is now, same .env, same sockets, run right after the RC1 helper (before-fix-a2a3-rc1-check.txt). ./flow check only: nothing was started."
} > "$A"

both "== A2, first part: SFU_UDP range 50000-59999, as this computer was at this hour"
range 50000 59999
{
  echo "--- the UDP ports of the range that are taken, by lsof by hand (local port), and by docker ps:"
  lsof -nP +c 0 -iUDP 2>/dev/null | awk 'NR>1 { n = $NF; sub(/->.*/, "", n); sub(/^.*:/, "", n); if (n != "" && n >= 50000 && n <= 59999) print "  " $1, $2, n }' | sort -k3,3 -u
  docker ps --format '{{.Names}} {{.Ports}}' | awk '/udp/ { print "  " $0 }' | cut -c1-200
} | tee -a "$B" | cut -c1-200
old check
new check

both "== A2, second part: range 52231-52260, a socket bound on 52236 (the first port of the range, 52231, is free)"
range 52231 52260
bound 52236
wait_port 52236
old check
new check
stop_all

both "== A3, first part: one UDP port (SFU_UDP_MUX_PORT 52299, no range): a socket that only has 52299 as its REMOTE port; nothing is bound on 52299"
sed -i '' -e "s/^SFU_UDP_MUX_PORT=.*/SFU_UDP_MUX_PORT=52299/" -e "s/^SFU_UDP_PORT_MIN=.*/SFU_UDP_PORT_MIN=/" -e "s/^SFU_UDP_PORT_MAX=.*/SFU_UDP_PORT_MAX=/" "$S/.env"
connected 52299
sleep 1
{ echo "--- lsof of the socket: $(lsof -nP +c 0 -iUDP 2>/dev/null | awk '/->192.0.2.1:52299/ { print $1, $2, $NF; exit }')"; } | tee -a "$B" | tee -a "$A"
old check
new check
stop_all

both "== A3, control: the same port, a socket bound on 52299 (a real conflict: both helpers must warn)"
bound 52299
wait_port 52299
old check
new check
stop_all

both "== A3, second part: one UDP port (SFU_UDP_MUX_PORT 52280), published by a container of another project (rc2test-holder, 52280:9/udp); both helpers must warn"
sed -i '' -e "s/^SFU_UDP_MUX_PORT=.*/SFU_UDP_MUX_PORT=52280/" "$S/.env"
docker run -d --rm --name rc2test-holder --entrypoint sleep -p 52280:9/udp public.ecr.aws/docker/library/ubuntu:24.04 300 >/dev/null
sleep 1
old check
new check
docker rm -f rc2test-holder >/dev/null

both "== A3, networks: FLOW_REGISTER_CIDRS with four broken entries: 999.999.999.999/24, 192.168.001.5/24, 10.0.0.0/33, 192.168.1.300"
sed -i '' -e "s/^SFU_UDP_MUX_PORT=.*/SFU_UDP_MUX_PORT=50000/" -e "s/^SFU_UDP_PORT_MIN=.*/SFU_UDP_PORT_MIN=52210/" -e "s/^SFU_UDP_PORT_MAX=.*/SFU_UDP_PORT_MAX=52220/" -e "s/^FLOW_REGISTER_CIDRS=.*/FLOW_REGISTER_CIDRS=999.999.999.999\/24,192.168.001.5\/24,10.0.0.0\/33,192.168.1.300/" "$S/.env"
old check
new check

echo "the last lines of both files:"; tail -4 "$B" | cut -c1-200; echo ...; tail -6 "$A" | cut -c1-200
