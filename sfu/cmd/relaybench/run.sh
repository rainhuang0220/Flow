#!/bin/sh
# Build a disposable lab. No host ports, live credentials or physical devices.
set -eu
cd "$(dirname "$0")"
work=$(mktemp -d "${TMPDIR:-/tmp}/flow-relay.XXXXXXXX")
image="flow-relaybench:$(basename "$work" | tr '[:upper:]' '[:lower:]')"
echo "Benchmark directory: $work" >&2
[ "$(docker info --format '{{.Architecture}}')" = aarch64 ] || {
 echo 'This image uses Ubuntu ports for Linux ARM64.' >&2
 exit 1
}
mkdir "$work/env"
docker build -f Dockerfile -t "$image" "$work/env"
curl --fail --location --retry 3 --continue-at - --output "$work/jvb.deb" \
  https://download.jitsi.org/stable/jitsi-videobridge2_2.3-358-gf8efaa72c-1_all.deb
(cd "$work" && echo 'cb69e8a1f582284f9d57951cc0f336e0e2ab1a0b4f396b6ed8b3576bea41c38c  jvb.deb' | shasum -a 256 -c -)
docker run --rm --cap-drop=ALL --user "$(id -u):$(id -g)" \
  -v "$work:/work" -w /work "$image" dpkg-deb -x jvb.deb unpack
export CGO_ENABLED=0 GOOS=linux GOARCH=arm64
go build -o "$work/probe" .
go build -o "$work/flow" ../capacity
ffmpeg -v error -f lavfi -i 'anoisesrc=color=pink:amplitude=0.1:seed=2026:sample_rate=48000' \
  -ac 2 -ar 48000 -t 35 -c:a libopus -b:a 64k -vbr off -frame_duration 20 -page_duration 20000 "$work/voice.ogg"
ffmpeg -v error -f lavfi -i 'testsrc2=size=1280x720:rate=30' -t 35 \
  -c:v libvpx -deadline realtime -cpu-used 8 -b:v 1200k -g 30 -f ivf "$work/scene.ivf"
cp inside.sh jvb.conf "$work/"
for test in audio screen; do
 sh trials.sh "$work" "$image" "$test" >"$work/$test.jsonl"
done
python3 summarize.py "$work/audio.jsonl" "$work/screen.jsonl"
