#!/usr/bin/env bash
# Acceptance of a public Flow site, run from outside its host against its real
# domain: the certificate and the HTTP redirect, the security headers, the
# static app, REST, the signaling WebSocket through the web server, registration
# under the password policy of RC2.1 (one character is refused, two are
# accepted), login, and a private room that refuses a wrong password, admits
# one ticket once, and is left and ended by the right accounts only.
#
#   deploy/test/public-accept.sh https://flow.example.com
#
# Needs bash, curl, openssl and jq. It changes nothing on the host and reads
# nothing from it. It leaves two accounts and one ended meeting in the site's
# database, under names with a random suffix; one account has a password of
# the minimum length that nobody is told. It prints no password, token or
# ticket. It sends about fifty requests: registration is limited to eight a
# minute per source and a run makes five, so leave a minute between runs.
# A maintenance marker at the edge answers 503 to everything.
#
# It makes no WebRTC call: deploy/test/e2e-public.js does, with two browsers.
set -u
export LC_ALL=C
# A developer proxy would answer in place of the site.
unset http_proxy https_proxy HTTP_PROXY HTTPS_PROXY ALL_PROXY all_proxy

SITE="${1:-}"
case "$SITE" in
  https://*) ;;
  *) echo "usage: deploy/test/public-accept.sh https://flow.example.com" >&2; exit 2 ;;
esac
BASE="${SITE%/}"
HOST="${BASE#https://}"
for tool in curl openssl jq; do
  command -v "$tool" >/dev/null || { echo "$tool is needed" >&2; exit 2; }
done

PASSED=0
FAILED=0
ok() { PASSED=$((PASSED + 1)); echo "ok   $*"; }
fail() { FAILED=$((FAILED + 1)); echo "FAIL $*"; }
# expect WHAT WANTED GOT
expect() {
  if [ "$2" = "$3" ]; then ok "$1: $3"; else fail "$1: wanted $2, got ${3:-nothing}"; fi
}
code_of() { curl -s -o /dev/null --max-time 20 -w '%{http_code}' "$@"; }
# req METHOD URL [TOKEN] [JSON]: the body, then "status NNN" on the last line
req() {
  if [ -n "${3:-}" ]; then
    curl -s --max-time 20 -X "$1" -H 'Content-Type: application/json' -H "Authorization: Bearer $3" --data "${4:-}" -w '\nstatus %{http_code}\n' "$2"
  else
    curl -s --max-time 20 -X "$1" -H 'Content-Type: application/json' --data "${4:-}" -w '\nstatus %{http_code}\n' "$2"
  fi
}
status_in() { printf '%s\n' "$1" | tail -n 1 | awk '{print $2}'; }
field_in() { printf '%s\n' "$1" | sed '$d' | jq -r "$2 // empty" 2>/dev/null; }
# ws_status URL [ORIGIN]: the status of a WebSocket request, held open for
# three seconds when it is upgraded. Browsers send an Origin; the default is
# what a client without one gets.
ws_status() {
  if [ -n "${2:-}" ]; then
    curl -s -i -N --max-time 3 -H "Origin: $2" -H 'Connection: Upgrade' -H 'Upgrade: websocket' \
      -H 'Sec-WebSocket-Version: 13' -H 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==' "$1" 2>/dev/null \
      | head -n 1 | tr -d '\r' | awk '{print $2}'
  else
    curl -s -i -N --max-time 3 -H 'Connection: Upgrade' -H 'Upgrade: websocket' \
      -H 'Sec-WebSocket-Version: 13' -H 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==' "$1" 2>/dev/null \
      | head -n 1 | tr -d '\r' | awk '{print $2}'
  fi
}

echo "site: $BASE  at $(date -u +%Y-%m-%dT%H:%M:%SZ)"

HEALTH=$(code_of "$BASE/api/health")
if [ "$HEALTH" != "200" ]; then
  echo "GET /api/health answers $HEALTH: the site is not serving (a maintenance marker answers 503 to everything)" >&2
  exit 3
fi

# --- the edge ---
expect "http:// redirects to https://" "301 https://$HOST/" \
  "$(curl -s -o /dev/null --max-time 20 -w '%{http_code} %{redirect_url}' "http://$HOST/")"
expect "a deep path keeps its path in the redirect" "301 https://$HOST/meeting/123456789" \
  "$(curl -s -o /dev/null --max-time 20 -w '%{http_code} %{redirect_url}' "http://$HOST/meeting/123456789")"
expect "the certificate verifies against the system roots" "0" \
  "$(curl -s -o /dev/null --max-time 20 -w '%{ssl_verify_result}' "$BASE/")"
CERT=$(echo | openssl s_client -connect "$HOST:443" -servername "$HOST" 2>/dev/null | openssl x509 -noout -subject -issuer -enddate 2>/dev/null | tr '\n' ' ')
echo "     certificate: $CERT"
case "$CERT" in *"CN = $HOST"*|*"CN=$HOST"*) ok "the certificate is for $HOST" ;; *) fail "the certificate is not for $HOST" ;; esac

HEAD=$(curl -s -I --max-time 20 "$BASE/" | tr -d '\r')
for header in strict-transport-security x-content-type-options x-frame-options referrer-policy permissions-policy; do
  VALUE=$(printf '%s\n' "$HEAD" | grep -i "^$header:" | head -n 1 | cut -d ' ' -f 2-)
  if [ -n "$VALUE" ]; then ok "$header: $VALUE"; else fail "$header is missing"; fi
done

# --- the static app ---
INDEX=$(curl -s --max-time 20 "$BASE/")
case "$INDEX" in *'id="app"'*) ok "/ serves the app's index" ;; *) fail "/ does not serve the app's index" ;; esac
SCRIPT=$(printf '%s' "$INDEX" | grep -o -E '/assets/[A-Za-z0-9._-]+\.js' | head -n 1)
if [ -n "$SCRIPT" ]; then
  expect "the app's script" "200" "$(code_of "$BASE$SCRIPT")"
  CACHE=$(curl -s -I --max-time 20 "$BASE$SCRIPT" | tr -d '\r' | grep -i '^cache-control:' | cut -d ' ' -f 2-)
  case "$CACHE" in *31536000*) ok "assets are cached for a year: $CACHE" ;; *) fail "assets are not cached for a year: ${CACHE:-no Cache-Control}" ;; esac
else
  fail "the index names no script"
fi
SW=$(curl -s -I --max-time 20 "$BASE/sw.js" | tr -d '\r')
expect "the service worker" "200" "$(printf '%s\n' "$SW" | head -n 1 | awk '{print $2}')"
printf '%s\n' "$SW" | grep -qi '^cache-control: *no-cache' && ok "the service worker is not cached" || fail "the service worker is cached"
expect "a client route falls back to the index" "200" "$(code_of "$BASE/history")"

# --- what the web server routes ---
expect "/api/health" "200" "$HEALTH"
expect "/sfu/health" "200" "$(code_of "$BASE/sfu/health")"
expect "/sfu/ is not routed" "404" "$(code_of "$BASE/sfu/")"
expect "/sfu/api/rooms is not routed" "404" "$(code_of "$BASE/sfu/api/rooms")"
expect "/internal/ is not routed" "404" "$(code_of -X POST "$BASE/internal/sfu/admissions/verify")"
expect "an API call without a token" "401" "$(code_of "$BASE/api/meeting/mine")"

# --- the policy the client is told ---
R=$(req GET "$BASE/api/config/public")
expect "GET /api/config/public" "200" "$(status_in "$R")"
expect "  the public base URL is the site" "$BASE" "$(field_in "$R" '.data.publicBaseUrl')"
expect "  registration is open" "open" "$(field_in "$R" '.data.registration')"
MIN=$(field_in "$R" '.data.minimumPasswordLength')
case "$MIN" in ''|*[!0-9]*) MIN=0 ;; esac
if [ "$MIN" -lt 2 ] || [ "$MIN" -gt 64 ]; then
  fail "  the minimum password length is not a number from 2 to 64: ${MIN:-nothing}"
  exit 1
fi
ok "  the minimum password length is $MIN"

# --- accounts ---
SUFFIX=$(openssl rand -hex 4)
USER_A="acc$SUFFIX"
USER_B="two$SUFFIX"
PASS_A="P-$(openssl rand -hex 12)"
ROOM_PW=$(openssl rand -hex 8)
SHORT=$(openssl rand -hex 32 | cut -c1-$((MIN - 1)))
# Exactly the minimum length, the policy of RC2.1: two characters.
PASS_B=$(openssl rand -hex 32 | cut -c1-$MIN)

R=$(req POST "$BASE/api/auth/register" "" "{\"username\":\"$USER_A\",\"password\":\"$SHORT\",\"displayName\":\"too short\"}")
expect "a password of $((MIN - 1)) character(s) is refused" "400" "$(status_in "$R")"
echo "     message: $(field_in "$R" '.message')"
R=$(req POST "$BASE/api/auth/register" "" "{\"username\":\"a\",\"password\":\"$PASS_A\",\"displayName\":\"short name\"}")
expect "a username of one character is refused" "400" "$(status_in "$R")"
R=$(req POST "$BASE/api/auth/register" "" "{\"username\":\"$USER_A\",\"password\":\"$PASS_A\",\"displayName\":\"public acceptance\"}")
expect "register" "200" "$(status_in "$R")"
expect "  the new account is a USER" "USER" "$(field_in "$R" '.data.role')"
# A request stays on a line of its own: nested inside another substitution,
# a JSON argument with escaped quotes is cut apart by bash 3.2 (macOS).
R=$(req POST "$BASE/api/auth/register" "" "{\"username\":\"$USER_A\",\"password\":\"$PASS_A\",\"displayName\":\"again\"}")
expect "registering the same name again" "400" "$(status_in "$R")"
R=$(req POST "$BASE/api/auth/register" "" "{\"username\":\"$USER_B\",\"password\":\"$PASS_B\",\"displayName\":\"minimum password\"}")
expect "a password of $MIN characters is accepted" "200" "$(status_in "$R")"

R=$(req POST "$BASE/api/auth/login" "" "{\"username\":\"$USER_A\",\"password\":\"$PASS_A-wrong\"}")
expect "login with a wrong password" "401" "$(status_in "$R")"
R=$(req POST "$BASE/api/auth/login" "" "{\"username\":\"$USER_A\",\"password\":\"$PASS_A\"}")
expect "login" "200" "$(status_in "$R")"
TOKEN_A=$(field_in "$R" '.data.token')
R=$(req POST "$BASE/api/auth/login" "" "{\"username\":\"$USER_B\",\"password\":\"$PASS_B\"}")
expect "login with the minimum-length password" "200" "$(status_in "$R")"
TOKEN_B=$(field_in "$R" '.data.token')
if [ -n "$TOKEN_A" ] && [ -n "$TOKEN_B" ]; then ok "both logins return a token (not printed)"; else fail "a login returned no token"; exit 1; fi
expect "GET /api/auth/me names the account" "$USER_A" "$(field_in "$(req GET "$BASE/api/auth/me" "$TOKEN_A")" '.data.username')"
expect "the admin API refuses a USER account" "403" "$(status_in "$(req GET "$BASE/api/admin/health" "$TOKEN_A")")"
R=$(req GET "$BASE/api/meeting/ice" "$TOKEN_A")
expect "GET /api/meeting/ice" "200" "$(status_in "$R")"
echo "     ICE servers: $(field_in "$R" '[.data.iceServers[].urls[]] | join(" ")')  turnEnabled=$(field_in "$R" '.data.turnEnabled | tostring')"
CREDENTIALS=$(field_in "$R" '[.data.iceServers[] | select(((.username // "") + (.credential // "")) != "")] | length')
expect "  the ICE answer carries no credentials (no TURN is configured)" "0" "$CREDENTIALS"

# --- a private room ---
R=$(req POST "$BASE/api/meeting/create" "$TOKEN_A" "{\"roomName\":\"public acceptance $SUFFIX\",\"password\":\"$ROOM_PW\",\"maxParticipants\":4}")
expect "the host creates a private room" "200" "$(status_in "$R")"
ROOM=$(field_in "$R" '.data.roomId')
case "$ROOM" in ''|null) fail "no room number"; exit 1 ;; esac
ok "room $ROOM"
expect "  the room is listed with a password" "true" \
  "$(field_in "$(req GET "$BASE/api/meeting/room/$ROOM" "$TOKEN_B")" '.data.hasPassword')"
expect "  ending the room as a guest" "403" "$(status_in "$(req POST "$BASE/api/meeting/end/$ROOM" "$TOKEN_B")")"
R=$(req POST "$BASE/api/meeting/join" "$TOKEN_B" "{\"roomId\":\"$ROOM\",\"password\":\"wrong-room-password\"}")
expect "joining with a wrong room password" "403" "$(status_in "$R")"
echo "     message: $(field_in "$R" '.message')"
R=$(req POST "$BASE/api/meeting/join" "$TOKEN_B" "{\"roomId\":\"$ROOM\",\"password\":\"$ROOM_PW\"}")
expect "joining with the room password" "200" "$(status_in "$R")"
PART_B=$(field_in "$R" '.data.participantId')
TICKET_B=$(field_in "$R" '.data.ticket')
R=$(req POST "$BASE/api/meeting/join" "$TOKEN_A" "{\"roomId\":\"$ROOM\"}")
expect "the host joins without the password" "200" "$(status_in "$R")"
TICKET_A=$(field_in "$R" '.data.ticket')
expect "two participants are listed" "2" "$(field_in "$(req GET "$BASE/api/meeting/participants/$ROOM" "$TOKEN_A")" '.data | length')"

# --- signaling, through the web server ---
expect "the signaling socket without a ticket" "401" "$(ws_status "$BASE/sfu/ws")"
expect "the signaling socket with a made-up ticket" "401" "$(ws_status "$BASE/sfu/ws?ticket=00000000000000000000000000000000")"
if [ -z "$TICKET_B" ] || [ -z "$TICKET_A" ]; then fail "a join returned no ticket"; exit 1; fi
expect "the signaling socket from another origin" "403" "$(ws_status "$BASE/sfu/ws?ticket=$TICKET_B" "https://another.example")"
R=$(req POST "$BASE/api/meeting/ticket" "$TOKEN_B" "{\"roomId\":\"$ROOM\"}")
TICKET_B=$(field_in "$R" '.data.ticket')
expect "a ticket is reissued after the refused socket" "200" "$([ -n "$TICKET_B" ] && echo 200 || echo nothing)"
expect "the guest's signaling socket is upgraded" "101" "$(ws_status "$BASE/sfu/ws?ticket=$TICKET_B" "$BASE")"
expect "the same ticket again" "403" "$(ws_status "$BASE/sfu/ws?ticket=$TICKET_B" "$BASE")"
expect "the host's signaling socket is upgraded" "101" "$(ws_status "$BASE/sfu/ws?ticket=$TICKET_A" "$BASE")"

# --- leaving and ending ---
R=$(req POST "$BASE/api/meeting/leave" "$TOKEN_B" "{\"participantId\":$PART_B}")
expect "the guest leaves" "200" "$(status_in "$R")"
expect "the host ends the meeting" "200" "$(status_in "$(req POST "$BASE/api/meeting/end/$ROOM" "$TOKEN_A")")"
R=$(req POST "$BASE/api/meeting/join" "$TOKEN_B" "{\"roomId\":\"$ROOM\",\"password\":\"$ROOM_PW\"}")
expect "joining an ended meeting" "403" "$(status_in "$R")"
echo "     message: $(field_in "$R" '.message')"

echo "passed $PASSED, failed $FAILED"
[ "$FAILED" -eq 0 ]
