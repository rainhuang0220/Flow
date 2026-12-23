#!/bin/bash
# After android/build.sh has verified and cached OkHttp and Okio.
set -euo pipefail
cd "$(dirname "$0")/../.."
cache="${FLOW_ANDROID_CACHE:-$HOME/.cache/flow-android}"
out=$(mktemp -d "${TMPDIR:-/tmp}/flow-unit.XXXXXXXX")
trap 'rm -r -- "$out"' EXIT
name=android-json-0.0.20131108.vaadin1.jar
path="com/vaadin/external/google/android-json/0.0.20131108.vaadin1/$name"
if [[ -f "$HOME/.m2/repository/$path" ]]; then
  cp "$HOME/.m2/repository/$path" "$out/$name"
else
  curl -fsSL --retry 3 "https://repo.maven.apache.org/maven2/$path" -o "$out/$name"
fi
echo "dfb7bae2f404cfe0b72b4d23944698cb716b7665171812a0a4d0f5926c0fac79  $out/$name" | shasum -a 256 -c -
deps="$cache/okhttp-3.14.9.jar:$cache/okio-1.17.2.jar:$out/$name:$ANDROID_HOME/platforms/android-35/android.jar"
javac --release 8 -encoding UTF-8 -classpath "$deps" -d "$out/classes" android/tests/jvm/*.java \
  android/{RoomNumber,FlowApi,UI,Contacts,MeetingTools,CaptionAudio}.java android/tests/CaptionGate.java
for test in RoomNumberTest Contract ChatContract CaptionGate; do
  java -ea -classpath "$out/classes:$deps" "space.plainlist.flow.$test"
done
