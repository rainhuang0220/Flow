#!/bin/bash
# A4 baseline (2026-12-05): the LAN address choice on Linux layouts.
# ./flow init of RC1 (a6e8389) and of RC2 on three layouts, by fixtures on this
# Mac: a hostname -I and a fake ip answer as the layout does. Not a Linux host.
# Nothing here starts a container, opens a port or writes into the worktree.
set -u
W=/Users/rainhuang/Desktop/Flow-worktrees/deployment-ci
D=/tmp/flow-rc2-dev/a4
rm -rf "$D"
mkdir -p "$D/old/bin" "$D/new/bin"
cp /tmp/flow-rc2-dev/flow-a6e8389 "$D/old/flow"
cp "$W/deploy/flow" "$D/new/flow"
cp "$W/deploy/.env.example" "$D/old/.env.example"
cp "$W/deploy/.env.example" "$D/new/.env.example"
chmod +x "$D/old/flow" "$D/new/flow"
B="$D/before-fix-a4-linux-lan-address.txt"
A="$D/after-fix-a4-linux-lan-address.txt"

cat > "$D/new/bin/ip" <<'EOS'
#!/bin/sh
case "$*" in
  "-4 route show") [ -z "${FAKE_ROUTE:-}" ] || printf '%s\n' "$FAKE_ROUTE" ;;
  "-4 -o addr show") printf '%s\n' "$FAKE_ADDR" ;;
  *) echo "fake ip: not prepared for: $*" >&2; exit 2 ;;
esac
EOS
chmod +x "$D/new/bin/ip"

# A hostname for the old helper that answers as the layout does: the addresses
# of its interfaces in the order the fixture lists them, as hostname -I does.
hostname_answers() {
  cat > "$D/old/bin/hostname" <<EOS
#!/bin/sh
[ "\$1" = "-I" ] || exec /bin/hostname "\$@"
echo "$1"
EOS
  chmod +x "$D/old/bin/hostname"
}

values() { grep -E '^(FLOW_SITE_ADDRESS|SFU_NAT_IPS)=' "$1/.env" | sed 's/^/    /'; }

run_old() {
  ( cd "$D/old" && rm -f .env && PATH="$D/old/bin:/usr/bin:/bin" ./flow init 2>&1; echo "exit code: $?" )
}
run_new() {
  ( cd "$D/new" && rm -f .env && PATH="$D/new/bin:/usr/bin:/bin" FAKE_ROUTE="$1" FAKE_ADDR="$2" ./flow init 2>&1; echo "exit code: $?" )
}

LO='1: lo	inet 127.0.0.1/8 scope global lo\       valid_lft forever preferred_lft forever'
DOCKER0='3: docker0	inet 172.17.0.1/16 brd 172.17.255.255 scope global docker0\       valid_lft forever preferred_lft forever'
ETH0='2: eth0	inet 192.168.1.50/24 brd 192.168.1.255 scope global dynamic eth0\       valid_lft 85000sec preferred_lft 85000sec'
ETH1='2: eth1	inet 10.1.2.3/24 brd 10.1.2.255 scope global eth1\       valid_lft forever preferred_lft forever'
BRIDGE='3: br-1a2b3c4d5e6f	inet 172.18.0.1/16 brd 172.18.255.255 scope global br-1a2b3c4d5e6f\       valid_lft forever preferred_lft forever'

{
  echo "before the fix: ./flow init of a6e8389 (RC1), its Linux branch, on three layouts of a Linux machine."
  echo "Run on this Mac on 2026-12-05 with ipconfig out of the PATH and a hostname -I that answers as the layout does. A fixture, not a Linux host."
  echo "That version takes the first address of hostname -I, whatever interface it is on, and warns of nothing."
  echo
} > "$B"
{
  echo "after the fix: ./flow init of RC2, the same three layouts, with a fake ip that answers as the layout does."
  echo "Run on this Mac on 2026-12-05. A fixture, not a Linux host; the harness's step 10 has six layouts (lan-fixtures.txt)."
  echo
} > "$A"

layout() {
  local name=$1 what=$2 hi=$3 route=$4 addr=$5 out
  {
    echo "layout $name: $what"
    echo "  hostname -I answers: $hi"
  } >> "$B"
  {
    echo "layout $name: $what"
    echo "  ip -4 route show answers: ${route:-nothing}"
    printf '%s\n' "$addr" | sed 's/\\.*$//' | sed 's/^/  ip -4 -o addr show answers: /'
  } >> "$A"
  hostname_answers "$hi"
  out=$(run_old)
  printf '%s\n' "$out" | sed 's/^/    /' >> "$B"
  values "$D/old" >> "$B"
  out=$(run_new "$route" "$addr")
  printf '%s\n' "$out" | sed 's/^/    /' >> "$A"
  values "$D/new" >> "$A"
  echo >> "$B"
  echo >> "$A"
  echo "== $name"
  echo "  old: $(values "$D/old" | tr '\n' ' ')"
  echo "  new: $(values "$D/new" | tr '\n' ' ')"
}

layout docker-first "docker0 (172.17.0.1) has an address before the network card eth0 (192.168.1.50); the default route is on eth0" \
  "172.17.0.1 192.168.1.50" "default via 192.168.1.1 dev eth0 proto dhcp" "$LO
$DOCKER0
$ETH0"
layout bridge-default "the default route is on docker0 (172.17.0.1); another network card eth1 has an address (10.1.2.3)" \
  "172.17.0.1 10.1.2.3" "default via 172.17.0.1 dev docker0" "$LO
$DOCKER0
$ETH1"
layout only-virtual "only bridges have an address: docker0 (172.17.0.1) and br-1a2b3c4d5e6f (172.18.0.1); the default route is on docker0" \
  "172.17.0.1 172.18.0.1" "default via 172.17.0.1 dev docker0" "$LO
$DOCKER0
$BRIDGE"

rm -rf "$D/old" "$D/new"
echo "--- $B"
cat "$B"
echo "--- $A"
cat "$A"
