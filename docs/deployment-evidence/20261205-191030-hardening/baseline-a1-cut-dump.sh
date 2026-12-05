#!/bin/bash
# Baseline for A1: the helper of a6e8389 (RC1) restoring a cut-off dump.
# Project flow-rc2 on the ports of deploy/test/hardening.sh, in the scratch the
# harness uses (made here the same way, removed at the end). Nothing of
# flow-deploy or flow-accept is read or touched: their containers, volumes and
# image tags are listed before and compared after.
set -uo pipefail
export LC_ALL=C
unset http_proxy https_proxy HTTP_PROXY HTTPS_PROXY ALL_PROXY all_proxy no_proxy NO_PROXY
ROOT=/Users/rainhuang/Desktop/Flow-worktrees/deployment-ci
S="$ROOT/deploy-rc2-scratch"
OUT=/tmp/flow-rc2-dev/a1
DB=flow_rc2
LAN=172.26.57.232
SITE=$LAN:41443
STAMP=$(date +%Y%m%d-%H%M%S)
mkdir -p "$OUT"
exec > >(tee "$OUT/a1-$STAMP.log") 2>&1

say() { printf '%s\n' "$*"; }
abort() { say "ABORT: $*"; exit 1; }
others_state() {
  {
    docker ps -a --format '{{.Names}}' | grep -E '^flow-(deploy|accept)-' | sort | while read -r c; do
      docker inspect --format '{{.Name}} {{.Id}} {{.State.StartedAt}} {{.Image}}' "$c"
    done
    docker volume ls -q | grep -E '^flow-(deploy|accept)_' | sort || true
    docker image ls --format '{{.Repository}}:{{.Tag}} {{.ID}}' | grep -E '^flow(-accept)?/' | sort || true
  } || true
}

[ ! -e "$S" ] || abort "$S is there: another run owns it"
[ -z "$(docker ps -aq --filter label=com.docker.compose.project=flow-rc2)" ] || abort "containers of flow-rc2 are there"
OTHERS0=$(others_state)
printf '%s\n' "$OTHERS0" > "$OUT/others-before.txt"

# The scratch, as deploy/test/hardening.sh makes it, and the helper of a6e8389.
mkdir "$S"
(cd "$ROOT/deploy" && tar cf - --exclude=./backups --exclude=./.env --exclude='*.crt' .) | (cd "$S" && tar xf -)
find "$S" -maxdepth 1 -name '.env.*' ! -name '.env.example' -delete
echo "Made by deploy/test/hardening.sh: the scratch of project flow-rc2. Safe to remove." > "$S/.flow-rc2-scratch"
[ ! -e "$S/.env" ] || abort "the copy of deploy/ has a .env"
git -C "$ROOT" show a6e8389:deploy/flow > "$S/flow-old"
chmod +x "$S/flow-old"
say "the helper under test for the baseline: deploy/flow of $(git -C "$ROOT" rev-parse --short a6e8389), copied to flow-old ($(wc -l < "$S/flow-old" | tr -d ' ') lines); the helper as it is now: deploy/flow ($(wc -l < "$S/flow" | tr -d ' ') lines)"

eval "$(awk '$0 ~ /^(env_value|set_env)\(\) \{/ { on = 1 } on { print } on && /^}/ { on = 0 }' "$ROOT/deploy/flow")"
ENV_FILE="$S/.env"
fail() { printf "FAIL: %s\n" "$*"; exit 1; }
cd "$S" || exit 1
./flow init || abort "./flow init"
set_env FLOW_PROJECT_NAME flow-rc2
set_env FLOW_IMAGE_PREFIX flow-rc2
set_env FLOW_IMAGE_TAG rc2
set_env DB_NAME "$DB"
set_env FLOW_HTTP_PORT 41080
set_env FLOW_HTTPS_PORT 41443
set_env FLOW_MYSQL_HOST_PORT 41317
set_env FLOW_SPRING_HOST_PORT 41281
set_env FLOW_SFU_HOST_PORT 41301
set_env SFU_UDP_PORT_MIN 52210
set_env SFU_UDP_PORT_MAX 52220
set_env FLOW_SITE_ADDRESS "$SITE"
set_env SFU_NAT_IPS "$LAN"
C=(docker compose --env-file "$S/.env" -f "$S/docker-compose.yml" -f "$S/compose.udp-range.yml")
[ "$("${C[@]}" config --format json | jq -r .name)" = flow-rc2 ] || abort "the compose project of the scratch is not flow-rc2"
./flow check || abort "./flow check"
./flow up --build || abort "./flow up --build"
./flow ca || abort "./flow ca"
PW=$(env_value DB_PASSWORD)
sql() { MYSQL_PWD="$PW" "${C[@]}" exec -T -e MYSQL_PWD mysql mysql -uroot -N -B "$DB" -e "$1"; }
rows() { local t; for t in $(sql "SHOW TABLES"); do printf '%-22s %s\n' "$t" "$(sql "SELECT COUNT(*) FROM \`$t\`")"; done; }
reg() { curl -sS --max-time 10 -o /dev/null -w '%{http_code}' --cacert flow-root.crt -H 'Content-Type: application/json' -d "{\"username\":\"$1\",\"password\":\"$2\",\"displayName\":\"RC2\"}" "https://$SITE/api/auth/register"; }
ps() { "${C[@]}" ps --format '{{.Service}} {{.State}} {{.Health}}'; }

say ""
say "=== A1 baseline $STAMP: project flow-rc2, database $DB"
# A dump of a size a deployment has after some use: rows that decompress in
# more than one gzip block, so that a cut-off file still yields the part
# before the cut.
sql "INSERT INTO audit_event (actor_id, action, room_code, detail) SELECT NULL, 'RC2_TEST', 'rc2', CONCAT('baseline row ', n) FROM (SELECT (a.n + b.n * 10 + c.n * 100 + d.n * 1000 + e.n * 10000) + 1 AS n FROM (SELECT 0 n UNION ALL SELECT 1 UNION ALL SELECT 2 UNION ALL SELECT 3 UNION ALL SELECT 4 UNION ALL SELECT 5 UNION ALL SELECT 6 UNION ALL SELECT 7 UNION ALL SELECT 8 UNION ALL SELECT 9) a, (SELECT 0 n UNION ALL SELECT 1 UNION ALL SELECT 2 UNION ALL SELECT 3 UNION ALL SELECT 4 UNION ALL SELECT 5 UNION ALL SELECT 6 UNION ALL SELECT 7 UNION ALL SELECT 8 UNION ALL SELECT 9) b, (SELECT 0 n UNION ALL SELECT 1 UNION ALL SELECT 2 UNION ALL SELECT 3 UNION ALL SELECT 4 UNION ALL SELECT 5 UNION ALL SELECT 6 UNION ALL SELECT 7 UNION ALL SELECT 8 UNION ALL SELECT 9) c, (SELECT 0 n UNION ALL SELECT 1 UNION ALL SELECT 2 UNION ALL SELECT 3 UNION ALL SELECT 4 UNION ALL SELECT 5 UNION ALL SELECT 6 UNION ALL SELECT 7 UNION ALL SELECT 8 UNION ALL SELECT 9) d, (SELECT 0 n UNION ALL SELECT 1 UNION ALL SELECT 2 UNION ALL SELECT 3 UNION ALL SELECT 4 UNION ALL SELECT 5 UNION ALL SELECT 6 UNION ALL SELECT 7 UNION ALL SELECT 8 UNION ALL SELECT 9) e) t" || abort "the test rows"
PA="Rc2-$(openssl rand -hex 10)"
for u in a1one a1two a1three; do say "register $u: $(reg "$u" "$PA")"; done

B=$STAMP
./flow backup "$B" || abort "./flow backup"
DUMP="backups/flow-$B.sql.gz"
say ""
say "--- rows right after the backup flow-$B (what the dump holds):"
rows | tee "$OUT/rows-at-backup.txt"
say "dump: $(stat -f '%z bytes compressed' "$DUMP"), $(gzip -dc "$DUMP" | wc -c | tr -d ' ') bytes decompressed"

# Written after the backup: what a restore of the dump must not keep.
PB="Rc2-$(openssl rand -hex 10)"
for u in a1four a1five; do say "register after the backup, $u: $(reg "$u" "$PB")"; done
say ""
say "--- rows before the restore (two accounts were registered after the backup):"
rows | tee "$OUT/rows-before.txt"

# The cut-off file: the first half of the dump's bytes, as a backup that was
# interrupted, or a copy that did not finish.
CUT=backups/flow-cut.sql.gz
head -c $(( $(stat -f '%z' "$DUMP") / 2 )) "$DUMP" > "$CUT"
say ""
say "--- the cut-off file $CUT: the first $(( $(stat -f '%z' "$DUMP") / 2 )) of $(stat -f '%z' "$DUMP") bytes of the dump"
say "gzip says: $(gzip -dc "$CUT" 2>&1 >/dev/null | head -1)"
say "what it still yields: $(gzip -dc "$CUT" 2>/dev/null | wc -c | tr -d ' ') bytes, ending with:"
gzip -dc "$CUT" 2>/dev/null | tail -c 160 | tail -1 | cut -c1-150 | sed 's/^/    /'
say "  (the dump's tables in their order: $(gzip -dc "$DUMP" 2>/dev/null | sed -n 's/^-- Table structure for table `\(.*\)`/\1/p' | tr '\n' ' '))"

say ""
say "=== BEFORE THE FIX: flow-old (deploy/flow of a6e8389): ./flow-old restore $CUT --yes"
./flow-old restore "$CUT" --yes
say "exit code: $?"
say "--- the services afterwards:"
ps
say "--- rows after the restore with the helper of a6e8389:"
rows | tee "$OUT/rows-after-old.txt"
say "--- the two accounts registered after the backup are still there: $(sql "SELECT COUNT(*) FROM user WHERE username IN ('a1four','a1five')") of 2"

say ""
say "=== AFTER THE FIX (deploy/flow as it is now), the same file on the same database"
./flow restore "$CUT" --yes
say "exit code: $?"
say "--- rows after the refused restore:"
rows | tee "$OUT/rows-after-new.txt"
if diff -q "$OUT/rows-after-old.txt" "$OUT/rows-after-new.txt" >/dev/null; then say "the rows are as they were before this command: nothing was loaded"; else say "THE ROWS DIFFER: something was loaded"; fi

say ""
say "=== the good backup, with the helper as it is now: ./flow restore $DUMP --yes"
./flow restore "$DUMP" --yes
say "exit code: $?"
rows | tee "$OUT/rows-after-good.txt"
say "the two accounts registered after the backup: $(sql "SELECT COUNT(*) FROM user WHERE username IN ('a1four','a1five')") of 2 (0 is the dump)"

say ""
say "=== teardown of flow-rc2 (containers, network, volumes), its images, the scratch"
"${C[@]}" down -v --remove-orphans
docker ps -aq --filter "label=com.docker.compose.project=flow-rc2" | while read -r t; do docker rm -f -v "$t"; done
docker volume ls -q --filter "label=com.docker.compose.project=flow-rc2" | while read -r v; do docker volume rm "$v"; done
docker network ls -q --filter "label=com.docker.compose.project=flow-rc2" | while read -r n; do docker network rm "$n" 2>/dev/null; done
docker image ls --format '{{.Repository}}:{{.Tag}}' | grep -E '^flow-rc2/' | while read -r t; do echo "docker rmi $t"; docker rmi "$t" >/dev/null; done
[ -f "$S/.flow-rc2-scratch" ] && rm -rf "$S"
[ -z "$(docker ps -aq --filter label=com.docker.compose.project=flow-rc2)" ] && [ ! -e "$S" ] && say "  ok: nothing of flow-rc2 is left" || say "  FAIL: something of flow-rc2 is left"
if [ "$(others_state)" = "$OTHERS0" ]; then say "  ok: flow-deploy and flow-accept are as they were"; else say "  FAIL: flow-deploy or flow-accept changed"; fi
