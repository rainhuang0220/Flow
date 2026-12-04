#!/usr/bin/env bash
# Create only the database named flow_capstone. Does not drop or read other schemas.
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ -f .env.local ]]; then
  set -a
  # shellcheck disable=SC1091
  source .env.local
  set +a
fi
: "${DB_PASSWORD:?set DB_PASSWORD in .env.local}"
DB_PORT="${DB_PORT:-3306}"
mysql --protocol=TCP -h127.0.0.1 -P"${DB_PORT}" -u"${DB_USERNAME:-root}" -p"${DB_PASSWORD}" < sql/flow_capstone.sql
echo "flow_capstone ready"
