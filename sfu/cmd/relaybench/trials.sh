#!/bin/sh
# Usage: sh trials.sh WORKDIR IMAGE audio|screen
set -eu
work=$1
image=$2
trial() {
 docker run --rm --cap-drop=ALL --security-opt=no-new-privileges --user 1000:1000 \
  -v "$work:/work:ro" -w /work "$image" sh inside.sh "$@" -n 20 -warm 8 -seconds 10
}
case "$3" in
 screen)
  for pair in 'one two' 'two one' 'one two' 'two one' 'one two'; do
   for mode in $pair; do
    if [ "$mode" = one ]; then trial flow -screen; else trial flow -screen -split; fi
   done
  done ;;
 audio)
  for trio in 'flow janus jvb' 'janus jvb flow' 'jvb flow janus' 'jvb janus flow' 'janus flow jvb' 'flow jvb janus'; do
   for engine in $trio; do trial "$engine"; done
  done ;;
 *) exit 2 ;;
esac
