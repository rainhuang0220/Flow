#!/bin/bash
# A dump of the deployment's own database with a view in it, then one with a
# trigger: does ./flow restore refuse it before loading? README and the docs
# say such a dump is refused. Project flow-rc2 on the ports of
# deploy/test/hardening.sh, in the scratch the harness uses (made here the
# same way, removed at the end). Nothing of flow-deploy or flow-accept is read
# or touched: their containers, volumes and image tags are listed before and
# compared after. $1 is a word for the log's name (before or after).
set -uo pipefail
export LC_ALL=C
unset http_proxy https_proxy HTTP_PROXY HTTPS_PROXY ALL_PROXY all_proxy no_proxy NO_PROXY
ROOT=/Users/rainhuang/Desktop/Flow-worktrees/deployment-ci
S="$ROOT/deploy-rc2-scratch"
OUT=/tmp/flow-rc2-dev/vt
DB=flow_rc2
LAN=172.26.57.232
SITE=$LAN:41443
STAMP=$(date +%Y%m%d-%H%M%S)
MODE=${1:-run}
mkdir -p "$OUT"
exec > >(tee "$OUT/$MODE-$STAMP.log") 2>&1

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
printf '%s\n' "$OTHERS0" > "$OUT/others-before-$MODE.txt"

mkdir "$S"
(cd "$ROOT/deploy" && tar cf - --exclude=./backups --exclude=./.env --exclude='*.crt' .) | (cd "$S" && tar xf -)
find "$S" -maxdepth 1 -name '.env.*' ! -name '.env.example' -delete
echo "Made for the view and trigger baseline: the scratch of project flow-rc2. Safe to remove." > "$S/.flow-rc2-scratch"
[ ! -e "$S/.env" ] || abort "the copy of deploy/ has a .env"
say "the helper under test: deploy/flow of the worktree as it is ($(wc -l < "$S/flow" | tr -d ' ') lines), $(shasum -a 256 "$S/flow" | cut -c1-16) SHA-256 of the file"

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
sql_admin() { MYSQL_PWD="$PW" "${C[@]}" exec -T -e MYSQL_PWD mysql mysql -uroot -N -B -e "$1"; }
rows() { local t; for t in $(sql "SHOW TABLES"); do printf '%-22s %s\n' "$t" "$(sql "SELECT COUNT(*) FROM \`$t\`")"; done; }
views() { sql_admin "SELECT COUNT(*) FROM information_schema.VIEWS WHERE TABLE_SCHEMA='$DB'"; }
triggers() { sql_admin "SELECT COUNT(*) FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA='$DB'"; }
incoming() { sql_admin "SELECT COUNT(*) FROM information_schema.SCHEMATA WHERE SCHEMA_NAME='${DB}_restore_incoming'"; }
# The dump the way sql_db_dump of the helper makes it, without the manifest.
dump() { mkdir -p "$S/bad"; MYSQL_PWD="$PW" "${C[@]}" exec -T -e MYSQL_PWD mysql mysqldump -uroot --single-transaction --routines --triggers --no-tablespaces "$DB" | gzip > "$S/bad/$1"; }
ps() { "${C[@]}" ps --format '{{.Service}} {{.State}} {{.Health}}'; }

say ""
say "=== view and trigger baseline $STAMP ($MODE the fix): project flow-rc2, database $DB"
say "--- views and triggers in $DB as the schema patch leaves it: $(views) view(s), $(triggers) trigger(s)"
rows > "$OUT/rows-at-start-$MODE.txt"
say "rows at the start: $(awk '{ s += $2 } END { print s }' "$OUT/rows-at-start-$MODE.txt") in $(wc -l < "$OUT/rows-at-start-$MODE.txt" | tr -d ' ') tables"

sql "CREATE VIEW rc2_v1 AS SELECT 1 AS x" || abort "the view"
dump view.sql.gz
say ""
say "--- a dump of $DB with a view (rc2_v1), made the way the helper makes a dump: bad/view.sql.gz, $(stat -f '%z' view.sql.gz 2>/dev/null || stat -f '%z' bad/view.sql.gz) bytes; its lines with a view:"
gzip -dc bad/view.sql.gz | grep -n -E ' VIEW `' | cut -c1-110 | sed 's/^/    /'
save0=$(rows)
say "--- ./flow restore bad/view.sql.gz --yes"
./flow restore bad/view.sql.gz --yes
say "exit code: $?"
say "--- views in $DB after the command: $(views); the temporary database ${DB}_restore_incoming: $(incoming)"
say "--- the services afterwards:"
ps
if [ "$(rows)" = "$save0" ]; then say "the rows are as they were before the command"; else say "THE ROWS DIFFER from before the command"; fi

sql "CREATE TRIGGER rc2_t1 BEFORE INSERT ON audit_event FOR EACH ROW SET NEW.detail = NEW.detail" || abort "the trigger"
dump trigger.sql.gz
say ""
say "--- a dump of $DB with a trigger (rc2_t1) and the view, made the same way: bad/trigger.sql.gz; its lines with a trigger:"
gzip -dc bad/trigger.sql.gz | grep -n -E ' TRIGGER `' | cut -c1-110 | sed 's/^/    /'
say "views and triggers in $DB before the command: $(views) view(s), $(triggers) trigger(s)"
save1=$(rows)
say "--- ./flow restore bad/trigger.sql.gz --yes"
./flow restore bad/trigger.sql.gz --yes
say "exit code: $?"
say "--- views in $DB after the command: $(views); triggers: $(triggers); the temporary database ${DB}_restore_incoming: $(incoming)"
say "--- the services afterwards:"
ps
if [ "$(rows)" = "$save1" ]; then say "the rows are as they were before the command"; else say "THE ROWS DIFFER from before the command"; fi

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
