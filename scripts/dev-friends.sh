#!/usr/bin/env bash
# Isolated friends/invitations stack.
# Spring 8084, Vite 5177, MySQL database flow_dev_d.
# Does not stop other listeners and does not open flow_capstone, flow_capstone_test, or txhy_meeting.
set -euo pipefail
cd "$(dirname "$0")/.."

if [[ -f .env.local ]]; then
  set -a
  # shellcheck disable=SC1091
  source .env.local
  set +a
elif [[ -f /Users/rainhuang/Desktop/Flow/.env.local ]]; then
  set -a
  # shellcheck disable=SC1091
  source /Users/rainhuang/Desktop/Flow/.env.local
  set +a
fi
: "${DB_PASSWORD:?set DB_PASSWORD in .env.local}"
: "${JWT_SECRET:?set JWT_SECRET in .env.local}"
: "${FLOW_ADMISSION_SECRET:?set FLOW_ADMISSION_SECRET in .env.local}"
: "${FLOW_INTERNAL_TOKEN:?set FLOW_INTERNAL_TOKEN in .env.local}"

export DB_PORT="${DB_PORT:-3306}"
export SERVER_PORT=8084
export FLOW_SCHEMA_CATALOGS=flow_dev_d
export SPRING_DATASOURCE_URL="jdbc:mysql://127.0.0.1:${DB_PORT}/flow_dev_d?createDatabaseIfNotExist=true&useUnicode=true&characterEncoding=utf8&useSSL=false&allowPublicKeyRetrieval=true&serverTimezone=Asia/Shanghai"
export FLOW_CORS_ORIGINS="http://127.0.0.1:5177,http://localhost:5177"
export VITE_API_PROXY="http://127.0.0.1:8084"

require_free() {
  local port="$1"
  if lsof -nP -iTCP:"${port}" -sTCP:LISTEN >/dev/null 2>&1; then
    echo "port ${port} is already in use; not stopping it" >&2
    exit 1
  fi
}

side="${1:-}"
case "${side}" in
  spring)
    require_free 8084
    cd backend
    exec mvn -DskipTests spring-boot:run
    ;;
  web)
    require_free 5177
    cd frontend
    exec npx vite --port 5177 --strictPort --host 127.0.0.1
    ;;
  *)
    echo "usage: scripts/dev-friends.sh spring|web" >&2
    exit 2
    ;;
esac
