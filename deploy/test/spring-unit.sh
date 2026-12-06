#!/bin/bash
# The Spring unit template must treat a graceful SIGTERM (exit 143) as success.
# This reads the file in the repository. It does not talk to systemd and it
# does not reload or restart a unit on any host.
set -eu
cd "$(dirname "$0")/../.."
unit=deploy/native/flow-public-spring.service
fail() { echo "spring-unit: $1" >&2; exit 1; }

[ -f "$unit" ] || fail "missing $unit"
section=$(awk '
  /^\[/ { name=$0 }
  name == "[Service]" { print }
' "$unit")
printf '%s\n' "$section" | grep -Eq '^SuccessExitStatus=143$' \
  || fail " [Service] has no SuccessExitStatus=143"
printf '%s\n' "$section" | grep -Eq '^Restart=on-failure$' \
  || fail "Restart=on-failure is gone; a real crash must still restart"

# systemd: exit 0 is success. A listed SuccessExitStatus is also success.
# Any other exit code is a failure, so Restart=on-failure still applies.
success() {
  case "$1" in
    0|143) return 0 ;;
    *) return 1 ;;
  esac
}
success 0 || fail "exit 0 must stay success"
success 143 || fail "exit 143 must be success once it is listed"
if success 1; then fail "exit 1 must stay a failure"; fi

echo "spring-unit: SuccessExitStatus=143, exit 1 still fails, no systemctl"
