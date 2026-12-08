#!/bin/sh
# Short listening checklist for one pair of devices.
# This script does not open a microphone, change the volume, start a server,
# or kill a process. Stop at the first squeal. Do not turn the volume up.

set -eu
role="${1:-host}"
base="${FLOW_AUDIO_BASE:-http://127.0.0.1:5176}"
repo=$(CDPATH= cd -- "$(dirname "$0")/../.." && pwd)
sha=$(git -C "$repo" rev-parse HEAD)
case "$role" in
  host|guest) ;;
  *) echo "usage: $0 host|guest" >&2; exit 2 ;;
esac

echo "role=$role"
echo "sha=$sha"
echo "page=$base/risk-harness.html?sha=$sha"
echo "meeting diagnostic flag, off unless typed: audioDiag=1"
echo "raw meeting recording stays off"
echo "do not use ports 8080, 7100, 3000, or 18080"

if [ "${2:-}" = "--check-sha" ]; then
  tmp=$(mktemp)
  if ! curl -fsS --max-time 3 "$base/src/utils/feedback-risk.js" -o "$tmp"; then
    echo "sha check: server not reached at $base. Nothing was started."
    rm -f "$tmp"
    exit 2
  fi
  if ! cmp -s "$tmp" "$repo/frontend/src/utils/feedback-risk.js"; then
    if ! grep -q "protection-first" "$tmp"; then
      echo "sha check: served feedback-risk.js is not this worktree"
      rm -f "$tmp"
      exit 2
    fi
    echo "sha check: served module is transformed and still contains this worktree token"
  else
    echo "sha check: served feedback-risk.js matches $sha"
  fi
  rm -f "$tmp"
fi

cat <<'EOF'

Before any tone:
- Both ends read the SHA on the page. Stop if the two SHAs differ.
- Leave the system volume where it already is. Do not raise it.
- Headphones first. Then different rooms. Then the same room with one
  speaker. Then the same room with both speakers. Change only one of those.
- Optional last step: the same pair, same volume, on the native sample
  https://webrtc.github.io/samples/src/content/peerconnection/pc1/
- At the first squeal, mute or hang up. Do not keep the tone going to
  collect a longer sample.

For each route, write one line:
route, who spoke (one / both), who heard a squeal (host / guest / neither),
banner on that end (yes / no), protection text (yes / no), output device,
echoCancellation / noiseSuppression / autoGainControl from getSettings().

Empty room, both ends silent for 10 seconds:
- No banner.
- No "已自动抑制疑似尖声" unless a tone was actually present.
- audioDiag is absent, so the meeting page keeps no diagnostic frames.
- No wav, webm, or meeting recording was started.

If no squeal happens, write "本场未复现". Do not lower a threshold.
EOF
