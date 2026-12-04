#!/usr/bin/env bash
# Spring 127.0.0.1:8080 + SFU 127.0.0.1:7100 + Vite :3000
# Stop with Ctrl+C. Does not start MySQL and does not start Flask.
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ -f .env.local ]]; then
  set -a
  # shellcheck disable=SC1091
  source .env.local
  set +a
fi
: "${DB_PASSWORD:?set DB_PASSWORD in .env.local}"
: "${JWT_SECRET:?set JWT_SECRET in .env.local}"
: "${FLOW_ADMISSION_SECRET:?set FLOW_ADMISSION_SECRET in .env.local}"
: "${FLOW_INTERNAL_TOKEN:?set FLOW_INTERNAL_TOKEN in .env.local}"
export SFU_ADMISSION_SECRET="${SFU_ADMISSION_SECRET:-$FLOW_ADMISSION_SECRET}"
export SFU_INTERNAL_TOKEN="${SFU_INTERNAL_TOKEN:-$FLOW_INTERNAL_TOKEN}"
export SFU_CONTROL_URL="${SFU_CONTROL_URL:-http://127.0.0.1:8080}"
export SFU_BIND="${SFU_BIND:-127.0.0.1}"

echo "▶ Spring  http://127.0.0.1:8080"
(cd backend && mvn -q spring-boot:run) &
SPRING_PID=$!

echo "▶ SFU     http://127.0.0.1:7100"
(cd sfu && GOTOOLCHAIN=local go run ./cmd/server) &
SFU_PID=$!

echo "▶ Vite    http://localhost:3000"
(cd frontend && node node_modules/vite/bin/vite.js) &
VITE_PID=$!

trap 'kill $SPRING_PID $SFU_PID $VITE_PID 2>/dev/null || true' EXIT INT TERM
wait
