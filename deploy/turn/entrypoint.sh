#!/bin/sh
# Coturn for Flow. All settings come from the environment. Flow mints
# time-limited usernames "<expiry-unix>:<user-id>" and passwords
# base64(HMAC-SHA1(secret, username)); use-auth-secret verifies them.
set -eu

secret=${FLOW_TURN_SECRET:-}
if [ "${#secret}" -lt 32 ]; then
  echo "FLOW_TURN_SECRET must be at least 32 characters. Refusing to start a TURN relay without one." >&2
  exit 1
fi

umask 077
conf=$(mktemp /tmp/flow-turn.XXXXXX)
cat > "$conf" <<EOF
listening-port=${FLOW_TURN_PORT:-3478}
# Browsers do not use NAT behaviour discovery. Off, Coturn listens on one
# port; on, it also opens listening-port plus one.
no-rfc5780
min-port=${FLOW_TURN_MIN_PORT:-49152}
max-port=${FLOW_TURN_MAX_PORT:-49200}
fingerprint
use-auth-secret
static-auth-secret=$secret
realm=${FLOW_TURN_REALM:-flow}
total-quota=120
user-quota=12
no-multicast-peers
# Coturn 4.6 refuses peers on loopback addresses unless allow-loopback-peers
# is set: keep that off. The link-local range covers cloud metadata addresses.
denied-peer-ip=169.254.0.0-169.254.255.255
no-cli
no-tls
no-dtls
EOF
if [ -n "${FLOW_TURN_EXTERNAL_IP:-}" ]; then
  echo "external-ip=$FLOW_TURN_EXTERNAL_IP" >> "$conf"
fi

# The secret lives in a file only this container's user can read, so it is
# not on any command line. log_file=stdout keeps logs in docker logs.
exec turnserver -c "$conf" --log-file=stdout
