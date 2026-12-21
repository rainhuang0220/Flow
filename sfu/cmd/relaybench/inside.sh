#!/bin/sh
set -eu
[ "$(getconf CLK_TCK)" = 100 ] || exit 2
engine=$1
shift
log=/tmp/relay.log
case $engine in
 flow)
  mkfifo /tmp/input
  exec 3<>/tmp/input
  ./flow -server <&3 >"$log" 2>&1 &
  pid=$!
  sleep 0.2
  FLOW_URL=$(sed -n 's/^url=//p' "$log")
  export FLOW_URL
  ;;
 janus)
  janus -d 2 -o >"$log" 2>&1 &
  pid=$!
  sleep 1
  ;;
 jvb)
  lib=/work/unpack/usr/share/jitsi-videobridge
  java -Dconfig.file=/work/jvb.conf -Dnet.java.sip.communicator.SC_HOME_DIR_LOCATION=/tmp -Dnet.java.sip.communicator.SC_HOME_DIR_NAME=bench -cp "$lib/jitsi-videobridge.jar:$lib/lib/*" org.jitsi.videobridge.MainKt >"$log" 2>&1 &
  pid=$!
  sleep 4
  ;;
 *) exit 2 ;;
esac
./probe -engine "$engine" -pid "$pid" "$@" || { tail -45 "$log" >&2; exit 1; }
