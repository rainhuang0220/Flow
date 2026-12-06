#!/bin/bash
# Remove deployment-test accounts and the rooms those accounts host.
#
# A row is marked only when its username matches ^ft-[0-9a-z]{4,16}$
# (case-sensitive). Rooms are marked only when that account is the host.
# A marked account that still sits in someone else's room is left in place,
# and that room is left in place. Room names, display names and old
# acceptance names (acc…, ea…, rc2…) are not markers.
#
# Dry-run is the default. Deleting also needs --apply and
# FLOW_CLEANUP_APPLY=yes. The script refuses flow_public, flow_capstone,
# txhy_meeting and the public site hostname before it connects.
# It does not contain a password. Pass MYSQL_HOST, MYSQL_PORT, MYSQL_USER,
# MYSQL_PWD and MYSQL_DATABASE yourself, aimed at the database you mean.
set -eu

MARK='^ft-[0-9a-z]{4,16}$'

refuse_reason() {
  db=$(printf '%s' "$1" | tr '[:upper:]' '[:lower:]')
  host=$(printf '%s' "${2:-}" | tr '[:upper:]' '[:lower:]')
  case "$db" in
    ''|*[!a-z0-9_]*) printf '%s\n' "database name is empty or not a plain identifier" ;;
    flow_public|flow_capstone|txhy_meeting|mysql|sys|information_schema|performance_schema)
      printf '%s\n' "refusing database $1" ;;
    *)
      case "$host" in
        flow.plainlist.space|*.plainlist.space) printf '%s\n' "refusing host $2" ;;
        *) printf '' ;;
      esac ;;
  esac
}

self_test() {
  reason=$(refuse_reason flow_public 127.0.0.1)
  [ "$reason" = "refusing database flow_public" ] || { echo "self-test: flow_public: $reason" >&2; exit 1; }
  reason=$(refuse_reason FLOW_PUBLIC 127.0.0.1)
  [ -n "$reason" ] || { echo "self-test: FLOW_PUBLIC was allowed" >&2; exit 1; }
  reason=$(refuse_reason flow_capstone 127.0.0.1)
  [ -n "$reason" ] || { echo "self-test: flow_capstone was allowed" >&2; exit 1; }
  reason=$(refuse_reason txhy_meeting 127.0.0.1)
  [ -n "$reason" ] || { echo "self-test: txhy_meeting was allowed" >&2; exit 1; }
  reason=$(refuse_reason mysql 127.0.0.1)
  [ -n "$reason" ] || { echo "self-test: mysql was allowed" >&2; exit 1; }
  reason=$(refuse_reason "flow_public;drop" 127.0.0.1)
  [ -n "$reason" ] || { echo "self-test: punctuation was allowed" >&2; exit 1; }
  reason=$(refuse_reason flow_cleanup_57 flow.plainlist.space)
  [ -n "$reason" ] || { echo "self-test: the public host was allowed" >&2; exit 1; }
  reason=$(refuse_reason flow_capstone_test 127.0.0.1)
  [ -z "$reason" ] || { echo "self-test: flow_capstone_test was refused ($reason)" >&2; exit 1; }
  reason=$(refuse_reason flow_cleanup_57 127.0.0.1)
  [ -z "$reason" ] || { echo "self-test: flow_cleanup_57 was refused ($reason)" >&2; exit 1; }
  reason=$(refuse_reason flow_rollback_57 127.0.0.1)
  [ -z "$reason" ] || { echo "self-test: flow_rollback_57 was refused ($reason)" >&2; exit 1; }
  echo "cleanup-marked: self-test ok (no database connection)"
}

if [ "${1:-}" = "--self-test" ]; then
  self_test
  exit 0
fi

apply=0
fixture=0
for arg in "$@"; do
  case "$arg" in
    --apply) apply=1 ;;
    --fixture) fixture=1 ;;
    *) echo "usage: deploy/test/cleanup-marked.sh [--self-test | --apply | --fixture]" >&2; exit 2 ;;
  esac
done

db=${MYSQL_DATABASE:-}
host=${MYSQL_HOST:-}
port=${MYSQL_PORT:-}
user=${MYSQL_USER:-}
reason=$(refuse_reason "$db" "$host")
if [ -n "$reason" ]; then
  echo "cleanup-marked: $reason" >&2
  exit 2
fi
case "$port" in
  ''|*[!0-9]*) echo "cleanup-marked: MYSQL_PORT is required" >&2; exit 2 ;;
esac
if [ -z "${user}" ] || [ -z "${MYSQL_PWD:-}" ]; then
  echo "cleanup-marked: MYSQL_USER and MYSQL_PWD are required" >&2
  exit 2
fi
if [ "$fixture" -eq 1 ]; then
  if [ "$db" != flow_cleanup_57 ] || [ "$host" != 127.0.0.1 ] || [ "$port" = 3306 ]; then
    echo "cleanup-marked: --fixture only runs on 127.0.0.1, not port 3306, database flow_cleanup_57" >&2
    exit 2
  fi
fi
if [ "$apply" -eq 1 ] && [ "${FLOW_CLEANUP_APPLY:-}" != yes ]; then
  echo "cleanup-marked: --apply also needs FLOW_CLEANUP_APPLY=yes" >&2
  exit 2
fi

defaults=$(mktemp)
trap 'rm -f "$defaults"' EXIT
chmod 600 "$defaults"
cat > "$defaults" <<EOF
[client]
protocol=tcp
host=$host
port=$port
user=$user
password=${MYSQL_PWD}
EOF

if [ -n "${FLOW_CLEANUP_DOCKER:-}" ]; then
  case "$FLOW_CLEANUP_DOCKER" in
    flow-rc3-maint-[0-9]*) ;;
    *) echo "cleanup-marked: refusing FLOW_CLEANUP_DOCKER=$FLOW_CLEANUP_DOCKER" >&2; exit 2 ;;
  esac
fi

mysqlq() {
  if [ -n "${FLOW_CLEANUP_DOCKER:-}" ]; then
    docker exec -i -e MYSQL_PWD="$MYSQL_PWD" "$FLOW_CLEANUP_DOCKER" mysql -uroot --batch --skip-column-names --database="$db" "$@"
  else
    mysql --defaults-extra-file="$defaults" --batch --skip-column-names --database="$db" "$@"
  fi
}

if [ "$fixture" -eq 1 ]; then
  mysqlq <<'SQL'
DELETE FROM admission_ticket;
DELETE FROM transcription;
DELETE FROM meeting_participant;
DELETE FROM meeting_room;
DELETE FROM audit_event;
DELETE FROM media_revoke;
DELETE FROM media_grant;
DELETE FROM `user`;
INSERT INTO `user`(username, password, display_name, status) VALUES
  ('owner', 'x', 'Owner', 1),
  ('acc1234abcd', 'x', 'public acceptance', 1),
  ('ft-abcd', 'x', 'ft-abcd', 1),
  ('ft-host01', 'x', 'ft-host01', 1),
  ('ft-keep01', 'x', 'ft-keep01', 1),
  ('ft-ab', 'x', 'too short to be a marker', 1),
  ('FT-zzzz', 'x', 'uppercase is not the marker', 1);
INSERT INTO meeting_room(room_id, room_name, host_id, max_participants, status, meeting_mode, start_time)
  SELECT '100000001', 'owner room', id, 4, 1, 'open', NOW() FROM `user` WHERE username='owner';
INSERT INTO meeting_room(room_id, room_name, host_id, max_participants, status, meeting_mode, start_time)
  SELECT '100000002', 'ft-room-1', id, 4, 1, 'open', NOW() FROM `user` WHERE username='ft-host01';
INSERT INTO meeting_room(room_id, room_name, host_id, max_participants, status, meeting_mode, start_time)
  SELECT '100000003', '周五例会', id, 4, 1, 'hosted', NOW() FROM `user` WHERE username='ft-host01';
INSERT INTO meeting_room(room_id, room_name, host_id, max_participants, status, meeting_mode, start_time)
  SELECT '100000004', 'ft-room-looks-marked', id, 4, 1, 'open', NOW() FROM `user` WHERE username='owner';
INSERT INTO meeting_participant(room_id, user_id, guest_name, join_token, join_time)
  SELECT r.id, u.id, 'guest', 'jti-keep', NOW()
  FROM meeting_room r, `user` u
  WHERE r.room_id='100000001' AND u.username='ft-keep01';
INSERT INTO meeting_participant(room_id, user_id, guest_name, join_token, join_time)
  SELECT r.id, u.id, 'host', 'jti-host', NOW()
  FROM meeting_room r, `user` u
  WHERE r.room_id='100000002' AND u.username='ft-host01';
INSERT INTO admission_ticket(jti, room_db_id, user_id, participant_id, expires_at)
  SELECT 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', r.id, u.id, p.id, NOW()
  FROM meeting_room r
  JOIN meeting_participant p ON p.room_id=r.id
  JOIN `user` u ON u.id=p.user_id
  WHERE r.room_id='100000002';
INSERT INTO admission_ticket(jti, room_db_id, user_id, participant_id, expires_at)
  SELECT 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', r.id, u.id, p.id, NOW()
  FROM meeting_room r
  JOIN meeting_participant p ON p.room_id=r.id
  JOIN `user` u ON u.id=p.user_id
  WHERE r.room_id='100000001';
INSERT INTO audit_event(actor_id, action, room_code, detail)
  SELECT id, 'ROOM_CREATE', '100000002', 'open' FROM `user` WHERE username='ft-host01';
INSERT INTO audit_event(actor_id, action, room_code, detail)
  SELECT id, 'LOGIN_OK', NULL, NULL FROM `user` WHERE username='owner';
INSERT INTO media_grant(room_code, meeting_mode, floor_gen, screen_gen)
  VALUES ('100000002', 'hosted', 1, 1), ('100000001', 'open', 0, 0);
SQL
fi

marked_users=$(mysqlq -e "SELECT COUNT(*) FROM \`user\` WHERE username COLLATE utf8mb4_bin REGEXP '$MARK'")
marked_rooms=$(mysqlq -e "SELECT COUNT(*) FROM meeting_room r JOIN \`user\` u ON u.id=r.host_id WHERE u.username COLLATE utf8mb4_bin REGEXP '$MARK'")
kept_users=$(mysqlq -e "SELECT COUNT(*) FROM \`user\` u WHERE u.username COLLATE utf8mb4_bin REGEXP '$MARK' AND EXISTS (SELECT 1 FROM meeting_participant p JOIN meeting_room r ON r.id=p.room_id JOIN \`user\` host ON host.id=r.host_id WHERE p.user_id=u.id AND p.leave_time IS NULL AND host.username COLLATE utf8mb4_bin NOT REGEXP '$MARK')")
echo "cleanup-marked: database=$db host=$host port=$port marked_users=$marked_users marked_rooms=$marked_rooms kept_because_they_joined_an_unmarked_room=$kept_users"
mysqlq -e "SELECT username FROM \`user\` WHERE username COLLATE utf8mb4_bin REGEXP '$MARK' ORDER BY username"

if [ "$fixture" -eq 1 ] && [ "$apply" -ne 1 ]; then
  [ "$marked_users" = 3 ] || { echo "cleanup-marked fixture: dry-run marked_users want 3 got $marked_users" >&2; exit 1; }
  [ "$marked_rooms" = 2 ] || { echo "cleanup-marked fixture: dry-run marked_rooms want 2 got $marked_rooms" >&2; exit 1; }
  [ "$kept_users" = 1 ] || { echo "cleanup-marked fixture: dry-run kept_users want 1 got $kept_users" >&2; exit 1; }
  [ "$(mysqlq -e "SELECT COUNT(*) FROM \`user\` WHERE username='ft-abcd'")" = 1 ] || { echo "cleanup-marked fixture: dry-run removed a marked user" >&2; exit 1; }
  echo "cleanup-marked: dry-run fixture ok, nothing deleted"
  exit 0
fi

if [ "$apply" -ne 1 ]; then
  echo "cleanup-marked: dry-run, nothing deleted"
  exit 0
fi

before_owner=$(mysqlq -e "SELECT COUNT(*) FROM \`user\` WHERE username='owner'")
grant_sql=''
if mysqlq -e "SHOW TABLES LIKE 'media_grant'" | grep -qx media_grant; then
  grant_sql='DELETE FROM media_grant WHERE room_code COLLATE utf8mb4_bin IN (SELECT room_id FROM flow_marked_room);'
fi
mysqlq <<SQL
CREATE TEMPORARY TABLE flow_marked_user (id BIGINT PRIMARY KEY) AS
  SELECT id FROM \`user\` WHERE username COLLATE utf8mb4_bin REGEXP '$MARK';
CREATE TEMPORARY TABLE flow_marked_room (
  id BIGINT PRIMARY KEY,
  room_id VARCHAR(32) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin
);
INSERT INTO flow_marked_room (id, room_id)
  SELECT r.id, r.room_id FROM meeting_room r JOIN flow_marked_user u ON u.id = r.host_id;
DELETE FROM admission_ticket WHERE room_db_id IN (SELECT id FROM flow_marked_room);
DELETE FROM transcription WHERE room_id IN (SELECT id FROM flow_marked_room);
DELETE FROM meeting_participant WHERE room_id IN (SELECT id FROM flow_marked_room);
DELETE FROM media_revoke WHERE room_code COLLATE utf8mb4_bin IN (SELECT room_id FROM flow_marked_room);
$grant_sql
DELETE FROM audit_event WHERE room_code COLLATE utf8mb4_bin IN (SELECT room_id FROM flow_marked_room);
DELETE FROM meeting_room WHERE id IN (SELECT id FROM flow_marked_room);
DELETE FROM \`user\`
 WHERE id IN (SELECT id FROM flow_marked_user)
   AND id NOT IN (SELECT host_id FROM meeting_room)
   AND id NOT IN (SELECT user_id FROM meeting_participant WHERE user_id IS NOT NULL);
SQL

if [ "$fixture" -eq 1 ]; then
  assert_eq() {
    got=$(mysqlq -e "$2")
    if [ "$got" != "$1" ]; then
      echo "cleanup-marked fixture: $3: want $1 got $got" >&2
      exit 1
    fi
  }
  assert_eq 1 "SELECT COUNT(*) FROM \`user\` WHERE username='owner'" "owner stays"
  assert_eq 1 "SELECT COUNT(*) FROM \`user\` WHERE username='acc1234abcd'" "old acceptance name stays"
  assert_eq 0 "SELECT COUNT(*) FROM \`user\` WHERE username='ft-abcd'" "marked account with no room is removed"
  assert_eq 0 "SELECT COUNT(*) FROM \`user\` WHERE username='ft-host01'" "marked host is removed"
  assert_eq 1 "SELECT COUNT(*) FROM \`user\` WHERE username='ft-keep01'" "marked guest of an unmarked room stays"
  assert_eq 1 "SELECT COUNT(*) FROM \`user\` WHERE username='ft-ab'" "short prefix stays"
  assert_eq 1 "SELECT COUNT(*) FROM \`user\` WHERE username='FT-zzzz'" "uppercase stays"
  assert_eq 1 "SELECT COUNT(*) FROM meeting_room WHERE room_id='100000001'" "unmarked room stays"
  assert_eq 1 "SELECT COUNT(*) FROM meeting_room WHERE room_id='100000004'" "a ft- name hosted by an unmarked user stays"
  assert_eq 0 "SELECT COUNT(*) FROM meeting_room WHERE room_id IN ('100000002','100000003')" "both rooms of a marked host go"
  assert_eq 1 "SELECT COUNT(*) FROM meeting_participant" "the guest row in the unmarked room stays"
  assert_eq 1 "SELECT COUNT(*) FROM admission_ticket" "the ticket in the unmarked room stays"
  assert_eq 0 "SELECT COUNT(*) FROM media_grant WHERE room_code='100000002'" "grant for the marked room goes"
  assert_eq 1 "SELECT COUNT(*) FROM media_grant WHERE room_code='100000001'" "grant for the unmarked room stays"
  assert_eq 1 "SELECT COUNT(*) FROM audit_event WHERE room_code IS NULL" "login audit with no room stays"
  assert_eq 0 "SELECT COUNT(*) FROM audit_event WHERE room_code='100000002'" "audit of the marked room goes"
  assert_eq "$before_owner" "SELECT COUNT(*) FROM \`user\` WHERE username='owner'" "owner count did not change during apply"
  echo "cleanup-marked: fixture ok"
else
  echo "cleanup-marked: apply finished"
fi
