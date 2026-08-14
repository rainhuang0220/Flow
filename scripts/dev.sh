#!/usr/bin/env bash
# Flow 一键开发环境：SFU(7100) + 前端 vite(3000)
# 用法: ./scripts/dev.sh    停止: Ctrl+C（两个进程一起收）
set -e
cd "$(dirname "$0")/.."

echo "▶ 启动 SFU  (http://localhost:7100)"
(cd sfu && GOPROXY=https://goproxy.cn,direct go run ./cmd/server) &
SFU_PID=$!

echo "▶ 启动前端 (http://localhost:3000)"
(cd frontend && node node_modules/vite/bin/vite.js) &
VITE_PID=$!

trap 'kill $SFU_PID $VITE_PID 2>/dev/null || true' EXIT INT TERM
wait
