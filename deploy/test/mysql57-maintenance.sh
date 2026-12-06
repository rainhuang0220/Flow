#!/bin/bash
# Throwaway MySQL 5.7. Nothing here connects to 3306, flow_public, flow_capstone
# or txhy_meeting. The container is removed on the way out.
set -eu
cd "$(dirname "$0")/../.."
port=13316
name=flow-rc3-maint-$$
pass=flow-maint-temp
root=$(pwd)
evidence_rollback=docs/capstone/evidence/rc3-rollback-mysql57/result.txt
evidence_cleanup=docs/capstone/evidence/rc3-cleanup-mysql57/result.txt

if lsof -nP -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1; then
  echo "mysql57-maintenance: port $port is already in use; refusing to touch it" >&2
  exit 1
fi

cleanup() {
  status=$?
  if [ "$status" -ne 0 ]; then
    docker logs "$name" > /tmp/flow-rc3-maint.log 2>&1 || true
  fi
  docker rm -f "$name" >/dev/null 2>&1 || true
  exit "$status"
}
trap cleanup EXIT

docker run -d --name "$name" --platform linux/amd64 \
  -e MYSQL_ROOT_PASSWORD="$pass" \
  -p "127.0.0.1:${port}:3306" \
  mysql:5.7 \
  --character-set-server=utf8mb4 --collation-server=utf8mb4_general_ci >/dev/null

version=''
i=0
while [ "$i" -lt 90 ]; do
  got=$(docker exec -e MYSQL_PWD="$pass" "$name" mysql -uroot -N -e "SELECT VERSION()" 2>/dev/null || true)
  case "$got" in
    5.7.*)
      sleep 3
      again=$(docker exec -e MYSQL_PWD="$pass" "$name" mysql -uroot -N -e "SELECT VERSION()" 2>/dev/null || true)
      if [ "$again" = "$got" ]; then
        version=$again
        break
      fi
      ;;
  esac
  i=$((i + 1))
  sleep 2
done
[ -n "$version" ] || { echo "mysql57-maintenance: server did not accept the throwaway password" >&2; exit 1; }
case "$version" in
  5.7.*) ;;
  *) echo "mysql57-maintenance: want 5.7, got $version" >&2; exit 1 ;;
esac

sql_on() {
  docker exec -i -e MYSQL_PWD="$pass" "$name" mysql -uroot --batch --skip-column-names "$@"
}

# --- old release on the new schema ---
schema=$(mktemp)
git show bb529b8:sql/flow_capstone.sql \
  | sed -e 's/CREATE DATABASE IF NOT EXISTS flow_capstone/CREATE DATABASE IF NOT EXISTS flow_rollback_57/' \
       -e 's/USE flow_capstone;/USE flow_rollback_57;/' \
       -e 's/utf8mb4_unicode_ci/utf8mb4_general_ci/' > "$schema"
if grep -E '^(CREATE DATABASE|USE) ' "$schema" | grep -Ev 'flow_rollback_57' >/dev/null; then
  echo "mysql57-maintenance: generated schema is not confined to flow_rollback_57" >&2
  rm -f "$schema"
  exit 1
fi
sql_on < "$schema"
rm -f "$schema"

sql_on --database=flow_rollback_57 <<'SQL'
INSERT INTO `user`(username, password, display_name, status) VALUES ('ada', 'hash', 'Ada', 1);
INSERT INTO meeting_room(room_id, room_name, host_id, password, max_participants, status, start_time)
  VALUES ('100000001', 'before-patch', 1, NULL, 4, 1, NOW());
INSERT INTO meeting_participant(room_id, user_id, guest_name, join_token, join_time)
  VALUES (1, 1, 'Ada', 'jti-before', NOW());
ALTER TABLE meeting_room ADD COLUMN meeting_mode VARCHAR(16) NOT NULL DEFAULT 'open';
ALTER TABLE meeting_room ADD COLUMN mode_gen BIGINT NOT NULL DEFAULT 0;
ALTER TABLE meeting_room ADD COLUMN floor_pid BIGINT DEFAULT NULL;
ALTER TABLE meeting_room ADD COLUMN floor_gen BIGINT NOT NULL DEFAULT 0;
ALTER TABLE meeting_room ADD COLUMN screen_pid BIGINT DEFAULT NULL;
ALTER TABLE meeting_room ADD COLUMN screen_gen BIGINT NOT NULL DEFAULT 0;
ALTER TABLE meeting_participant ADD COLUMN hand_raised_at DATETIME DEFAULT NULL;
ALTER TABLE meeting_participant ADD COLUMN screen_requested_at DATETIME DEFAULT NULL;
CREATE TABLE IF NOT EXISTS media_grant (
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  room_code VARCHAR(32) NOT NULL,
  meeting_mode VARCHAR(16) NOT NULL,
  floor_pid BIGINT DEFAULT NULL,
  floor_gen BIGINT NOT NULL,
  screen_pid BIGINT DEFAULT NULL,
  screen_gen BIGINT NOT NULL,
  attempts INT NOT NULL DEFAULT 0,
  done_at DATETIME DEFAULT NULL,
  failed_at DATETIME DEFAULT NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
UPDATE meeting_room SET meeting_mode='hosted', mode_gen=3, floor_pid=1, floor_gen=4, screen_gen=2 WHERE room_id='100000001';
INSERT INTO meeting_room(room_id, room_name, host_id, password, max_participants, status, start_time)
  VALUES ('100000002', 'old-insert-after-patch', 1, NULL, 4, 1, NOW());
INSERT INTO meeting_participant(room_id, user_id, guest_name, join_token, join_time)
  SELECT id, 1, 'Bo', 'jti-after', NOW() FROM meeting_room WHERE room_id='100000002';
UPDATE meeting_room SET admit_seq = admit_seq + 1 WHERE room_id='100000001';
UPDATE meeting_room SET status = 0, end_time = NOW() WHERE room_id='100000002' AND status = 1;
UPDATE meeting_room SET host_id = 1 WHERE room_id='100000001';
UPDATE meeting_room SET password = 'hash' WHERE room_id='100000001';
UPDATE meeting_room SET is_recording = 0 WHERE room_id='100000001';
INSERT INTO media_revoke(room_code, participant_id, conn_gen) VALUES ('100000001', NULL, NULL);
INSERT INTO `user`(username, password, display_name, email, status) VALUES ('second', 'hash', 'Second', NULL, 1);
INSERT INTO admission_ticket(jti, room_db_id, user_id, participant_id, expires_at)
  SELECT 'cccccccccccccccccccccccccccccccc', id, 1, 1, NOW() FROM meeting_room WHERE room_id='100000001';
SELECT * FROM meeting_room;
SELECT * FROM meeting_participant;
SQL

check() {
  got=$(sql_on --database=flow_rollback_57 -e "$2")
  if [ "$got" != "$1" ]; then
    echo "rollback: $3: want [$1] got [$got]" >&2
    exit 1
  fi
}
check open "SELECT meeting_mode FROM meeting_room WHERE room_id='100000002'" "old insert defaults to open"
check 0 "SELECT mode_gen + floor_gen + screen_gen FROM meeting_room WHERE room_id='100000002'" "old insert leaves generations at 0"
check hosted "SELECT meeting_mode FROM meeting_room WHERE room_id='100000001'" "old updates keep hosted"
check 4 "SELECT floor_gen FROM meeting_room WHERE room_id='100000001'" "old updates keep floor_gen"
check 1 "SELECT admit_seq FROM meeting_room WHERE room_id='100000001'" "old admit_seq update still runs"
check 0 "SELECT status FROM meeting_room WHERE room_id='100000002'" "old end update still runs"
check 1 "SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA='flow_rollback_57' AND TABLE_NAME='media_grant'" "media_grant exists"
check 0 "SELECT COUNT(*) FROM media_grant" "old statements do not write media_grant"
check 'YES' "SELECT IS_NULLABLE FROM information_schema.COLUMNS WHERE TABLE_SCHEMA='flow_rollback_57' AND TABLE_NAME='meeting_room' AND COLUMN_NAME='floor_pid'" "floor_pid stays nullable"
check open "SELECT COLUMN_DEFAULT FROM information_schema.COLUMNS WHERE TABLE_SCHEMA='flow_rollback_57' AND TABLE_NAME='meeting_room' AND COLUMN_NAME='meeting_mode'" "meeting_mode defaults to open"
check 0 "SELECT COLUMN_DEFAULT FROM information_schema.COLUMNS WHERE TABLE_SCHEMA='flow_rollback_57' AND TABLE_NAME='meeting_room' AND COLUMN_NAME='mode_gen'" "mode_gen defaults to 0"

mkdir -p "$(dirname "$evidence_rollback")"
cat > "$evidence_rollback" <<EOF
MySQL $version in a throwaway container, collation utf8mb4_general_ci, database flow_rollback_57.
The container listened on 127.0.0.1:$port and was removed after this run.
It did not use port 3306, flow_capstone, flow_public, or txhy_meeting.

Loaded sql/flow_capstone.sql from bb529b8, inserted one user, one room and one participant with the column lists that release inserts, then applied the columns and the media_grant table that SchemaPatch adds for 90f224a. One existing room was then set to hosted, which is what a rollback would find.

The bb529b8 INSERT into meeting_room (room_id, room_name, host_id, password, max_participants, status, start_time) succeeded. The new row read back as meeting_mode=open and every generation 0.
The bb529b8 INSERT into meeting_participant succeeded. admit_seq, end, host, password, is_recording, media_revoke, user and admission_ticket statements from that release succeeded.
The hosted row stayed hosted with floor_gen=4 after those updates. SELECT * on both tables succeeded.
meeting_mode and mode_gen have defaults, and floor_pid is nullable, so a strict-mode INSERT that omits them is accepted.
Old code does not read meeting_mode. A room left hosted is an ordinary open meeting for bb529b8.
EOF
echo "rollback: ok ($version)"

# --- marked cleanup, same server, other database ---
schema=$(mktemp)
sed -e 's/CREATE DATABASE IF NOT EXISTS flow_capstone/CREATE DATABASE IF NOT EXISTS flow_cleanup_57/' \
    -e 's/USE flow_capstone;/USE flow_cleanup_57;/' \
    sql/flow_capstone.sql > "$schema"
if grep -E '^(CREATE DATABASE|USE) ' "$schema" | grep -Ev 'flow_cleanup_57' >/dev/null; then
  echo "mysql57-maintenance: cleanup schema is not confined to flow_cleanup_57" >&2
  rm -f "$schema"
  exit 1
fi
sql_on < "$schema"
rm -f "$schema"

export MYSQL_HOST=127.0.0.1 MYSQL_PORT=$port MYSQL_USER=root MYSQL_PWD=$pass MYSQL_DATABASE=flow_cleanup_57
export FLOW_CLEANUP_DOCKER=$name
bash deploy/test/cleanup-marked.sh --self-test
set +e
bash deploy/test/cleanup-marked.sh --apply >/tmp/flow-cleanup-refuse.txt
refuse=$?
set -e
if [ "$refuse" -eq 0 ]; then
  echo "mysql57-maintenance: --apply without FLOW_CLEANUP_APPLY=yes was accepted" >&2
  exit 1
fi
FLOW_CLEANUP_APPLY=yes bash deploy/test/cleanup-marked.sh --fixture > /tmp/flow-cleanup-dry.txt
grep -q "dry-run fixture ok" /tmp/flow-cleanup-dry.txt
FLOW_CLEANUP_APPLY=yes bash deploy/test/cleanup-marked.sh --fixture --apply > /tmp/flow-cleanup-apply.txt
grep -q "fixture ok" /tmp/flow-cleanup-apply.txt
# The refuse attempt must not have been pointed at a production name. Confirm
# the throwaway database still has the owner row the fixture keeps.
check_owner=$(sql_on --database=flow_cleanup_57 -e "SELECT COUNT(*) FROM \`user\` WHERE username='owner'")
[ "$check_owner" = 1 ]

mkdir -p "$(dirname "$evidence_cleanup")"
cat > "$evidence_cleanup" <<EOF
MySQL $version in the same throwaway container, database flow_cleanup_57.
The container was removed after this run. It did not use port 3306, flow_capstone, flow_public, or txhy_meeting.
deploy/test/cleanup-marked.sh was not pointed at any other database.

--self-test refused flow_public, flow_capstone and txhy_meeting without connecting.
--apply without FLOW_CLEANUP_APPLY=yes exited $refuse and deleted nothing.
A dry-run against the fixture left the marked user in place.
--apply with FLOW_CLEANUP_APPLY=yes removed users whose names match ^ft-[0-9a-z]{4,16}$ and the rooms those users host.
It left owner, acc1234abcd, ft-ab, FT-zzzz, the room hosted by owner (including one whose name starts with ft-), and the marked guest who had joined that room.
The username unique index is case-insensitive, so the uppercase row is a different name, not a second spelling of ft-abcd. The delete predicate itself is case-sensitive.
EOF
echo "cleanup: ok"
echo "mysql57-maintenance: container $name removed by the exit trap"
