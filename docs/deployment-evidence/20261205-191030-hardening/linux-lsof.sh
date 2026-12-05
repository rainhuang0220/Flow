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
