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
port_holders() {
  local port=$1 proto=$2 project users containers
  project=$(env_value FLOW_PROJECT_NAME); project=${project:-flow-deploy}
  users=""
  if command -v lsof >/dev/null 2>&1; then
    if [ "$proto" = tcp ]; then
      users=$(lsof -nP -Fpcn -iTCP:"$port" -sTCP:LISTEN 2>/dev/null | awk -v port="$port" '
        /^p/ { pid = substr($0, 2) }
        /^c/ { cmd = substr($0, 2) }
        /^n/ { addr = substr($0, 2); sub(/->.*/, "", addr); sub(/^.*:/, "", addr); if (addr == port) print cmd, pid }' || true)
    else
      # lsof matches a REMOTE port too: the local port alone says who holds it.
      users=$(lsof -nP -Fpcn -iUDP:"$port" 2>/dev/null | awk -v port="$port" '
        /^p/ { pid = substr($0, 2) }
        /^c/ { cmd = substr($0, 2) }
        /^n/ { addr = substr($0, 2); sub(/->.*/, "", addr); sub(/^.*:/, "", addr); if (addr == port) print cmd, pid }' || true)
    fi
    users=$(printf '%s\n' "$users" | { grep -v -i docker || true; } | sort -u | head -3 | tr '\n' ';')
  fi
  containers=$(docker ps --filter "publish=$port/$proto" --format '{{.Names}}' 2>/dev/null | { grep -v "^$project-" || true; } | head -3 | tr '\n' ' ')
  [ -z "$containers" ] || users="${users:+$users }container(s): $containers"
  printf '%s\n' "$users" | sed 's/; *$//; s/^ *$//'
}
ss_ports() {
  local flag=t opt=-l
  [ "$1" = udp ] && flag=u && opt=-a
  [ "$(uname -s 2>/dev/null)" = Linux ] && command -v ss >/dev/null 2>&1 || return 1
  ss -n"$flag" "$opt" 2>/dev/null | awk '{ port = $4; sub(/^.*:/, "", port); if (port ~ /^[0-9]+$/) print port }'
  return 0
}
port_who() {
  local port=$1 proto=$2 flag=t tip who
  [ "$proto" = udp ] && flag=u && tip="sudo ss -anup names it"
  tip=${tip:-"sudo ss -l${flag}p names it"}
  who=$(port_holders "$port" "$proto")
  if [ -z "$who" ] && ss_ports "$proto" 2>/dev/null | grep -qx "$port"; then
    who="a program of another user or a system service, which lsof does not name for this user ($tip)"
  fi
  printf '%s\n' "$who"
}
port_in_use() {
  local port=$1 proto=$2 label=$3 who
  who=$(port_who "$port" "$proto")
  [ -n "$who" ] || return 0
  if [ "$STRICT_PORTS" = 1 ]; then
    bad "port $port/$proto ($label) is in use by: $who. Nothing was started. Stop that program or container yourself, or change the port in $ENV_FILE. Nothing was stopped."
  else
    warn "port $port/$proto ($label) is in use by: $who. Stop it yourself, or change the port in $ENV_FILE. Nothing was stopped."
  fi
}
range_holders() {
  local min=$1 max=$2 project tab
  project=$(env_value FLOW_PROJECT_NAME); project=${project:-flow-deploy}
  tab=$(printf '\t')
  {
    if command -v lsof >/dev/null 2>&1; then
      lsof -nP -Fpcn -iUDP 2>/dev/null | awk -v min="$min" -v max="$max" '
        /^p/ { pid = substr($0, 2) }
        /^c/ { cmd = substr($0, 2) }
        /^n/ {
          addr = substr($0, 2); sub(/->.*/, "", addr)
          port = addr; sub(/^.*:/, "", port)
          if (port !~ /^[0-9]+$/) next
          port += 0
          if (port < min || port > max) next
          if (cmd ~ /[Dd]ocker/) next
          print port "\t" cmd " " pid
        }' || true
    fi
    ss_ports udp 2>/dev/null | awk -v min="$min" -v max="$max" '$1 + 0 >= min + 0 && $1 + 0 <= max + 0 { print $1 "\t" "" }' || true
    docker ps --format '{{.Names}}\t{{.Ports}}' 2>/dev/null | awk -F'\t' -v min="$min" -v max="$max" -v project="$project" '
      index($1, project "-") == 1 { next }
      {
        n = split($2, items, ", ")
        for (i = 1; i <= n; i++) {
          if (items[i] !~ /\/udp$/) continue
          host = items[i]; sub(/->.*/, "", host)
          ports = host; sub(/^.*:/, "", ports)
          if (ports !~ /^[0-9]+(-[0-9]+)?$/) continue
          lo = ports; sub(/-.*/, "", lo)
          hi = ports; sub(/^.*-/, "", hi)
          for (p = lo + 0; p <= hi + 0 && p <= max; p++) if (p >= min) print p "\t" "container " $1
        }
      }' || true
  } | sort -u | sort -t "$tab" -k1,1n -s | awk -F'\t' '
    function emit(port, list,    n, part, named, i) {
      n = split(list, part, ";")
      named = ""
      for (i = 1; i <= n; i++) if (part[i] != "") named = named (named == "" ? "" : "; ") part[i]
      print port "\t" (named == "" ? "a program lsof does not name for this user (sudo ss -anup names it)" : named)
    }
    $1 == prev { w = w ";" $2; next }
    { if (prev != "") emit(prev, w); prev = $1; w = $2 }
    END { if (prev != "") emit(prev, w) }'
}
range_in_use() {
  local min=$1 max=$2 count=0 port who
  while IFS=$'\t' read -r port who; do
    [ -n "$port" ] || continue
    count=$((count + 1))
    [ "$count" -le 5 ] || continue
    if [ "$STRICT_PORTS" = 1 ]; then
      bad "port $port/udp is inside the SFU UDP range $min-$max and is in use by: $who. Nothing was started. Stop that program or container yourself, or move SFU_UDP_PORT_MIN and SFU_UDP_PORT_MAX in $ENV_FILE. Nothing was stopped."
    else
      warn "port $port/udp is inside the SFU UDP range $min-$max and is in use by: $who. Stop it yourself, or move SFU_UDP_PORT_MIN and SFU_UDP_PORT_MAX in $ENV_FILE. Nothing was stopped."
    fi
  done <<< "$(range_holders "$min" "$max")"
  if [ "$count" -gt 5 ]; then
    if [ "$STRICT_PORTS" = 1 ]; then
      bad "$((count - 5)) more UDP port(s) of the range $min-$max are in use. Nothing was started. Move SFU_UDP_PORT_MIN and SFU_UDP_PORT_MAX in $ENV_FILE. Nothing was stopped."
    else
      warn "$((count - 5)) more UDP port(s) of the range $min-$max are in use. Stop it yourself, or move SFU_UDP_PORT_MIN and SFU_UDP_PORT_MAX in $ENV_FILE. Nothing was stopped."
    fi
  fi
  return 0
}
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
