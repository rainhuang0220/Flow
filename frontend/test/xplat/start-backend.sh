#!/usr/bin/env bash
# 启动 cross-platform 会话的隔离 Spring：127.0.0.1:8180，库 flow_cross_platform。
# 只起 Spring（自己的进程）。不启动/停止 MySQL，不触碰其他会话或别的项目（如 FireGuard:18080）。
# 端口被占时退出并报告，绝不杀死占用者。SFU(:7200)+vite(:3100) 由 lib/stack.js 负责。
set -euo pipefail
cd "$(dirname "$0")/../../.."   # 仓库根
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

# 项目目标 Java 17。Lombok 在过新 JDK（本机默认 25）上不生成 getter/构造器 → 编译失败。
# 固定 JDK17：JAVA_HOME 已是 17 则沿用，否则用 Homebrew openjdk@17（本机 java_home -v 17 不可靠）。
java_is_17() { [[ -n "${1:-}" && -x "$1/bin/java" ]] && "$1/bin/java" -version 2>&1 | grep -q 'version "17'; }
if ! java_is_17 "${JAVA_HOME:-}"; then
  for cand in \
    /opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home \
    /opt/homebrew/opt/openjdk@17 \
    /usr/local/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home; do
    if java_is_17 "$cand"; then export JAVA_HOME="$cand"; break; fi
  done
fi
if ! java_is_17 "${JAVA_HOME:-}"; then
  echo "✗ 需要 JDK17（java.version=17；Lombok 不支持本机默认 JDK25）。请 brew install openjdk@17 或设 JAVA_HOME 指向 17。" >&2
  exit 1
fi
export PATH="$JAVA_HOME/bin:$PATH"

export SERVER_PORT="${SERVER_PORT:-8180}"
export SFU_BASE_URL="${SFU_BASE_URL:-http://127.0.0.1:7200}"
# dev(:3100) 与生产预览(:4173，PWA 门禁用) 都是本会话的测试源。
# .env.local often already sets FLOW_CORS_ORIGINS for the principal Vite :3000.
# A plain ${VAR:-default} then drops :3100 and :4173, and POST /api/meeting/join
# from those pages is 403 Invalid CORS request. GET can still succeed because a
# same-origin GET may omit Origin. Always keep the isolated origins on the list.
cors="${FLOW_CORS_ORIGINS:-http://localhost:3000,http://127.0.0.1:3000}"
for origin in http://localhost:3100 http://127.0.0.1:3100 http://localhost:4173 http://127.0.0.1:4173; do
  case ",$cors," in
    *",$origin,"*) ;;
    *) cors="$cors,$origin" ;;
  esac
done
export FLOW_CORS_ORIGINS="$cors"
# 强制隔离库，避免误连主工程的 flow_capstone（application.yml 默认值）
export SPRING_DATASOURCE_URL="${SPRING_DATASOURCE_URL:-jdbc:mysql://127.0.0.1:${DB_PORT:-3306}/flow_cross_platform?useUnicode=true&characterEncoding=utf8&useSSL=false&allowPublicKeyRetrieval=true&serverTimezone=Asia/Shanghai}"
# 显式声明本进程允许 SchemaPatch 操作的库（9ba8da7 起白名单来自 flow.schema.catalogs / FLOW_SCHEMA_CATALOGS）。
# 不是删除安全白名单：未列出的库仍被拒绝。默认仅两个 capstone 库，故本会话隔离库必须显式声明。
export FLOW_SCHEMA_CATALOGS="${FLOW_SCHEMA_CATALOGS:-flow_cross_platform}"
# The product limits are 8 registrations per source per minute and 30 on the
# node. This process is the only client, and one matrix registers more than
# that. The raised numbers apply only to this isolated Spring.
export FLOW_REGISTER_PER_SOURCE_PER_MINUTE="${FLOW_REGISTER_PER_SOURCE_PER_MINUTE:-1000}"
export FLOW_REGISTER_GLOBAL_PER_MINUTE="${FLOW_REGISTER_GLOBAL_PER_MINUTE:-1000}"
export FLOW_LOGIN_PER_SOURCE_PER_MINUTE="${FLOW_LOGIN_PER_SOURCE_PER_MINUTE:-1000}"
export FLOW_LOGIN_PER_ACCOUNT_PER_MINUTE="${FLOW_LOGIN_PER_ACCOUNT_PER_MINUTE:-1000}"

if lsof -tnP -iTCP:"${SERVER_PORT}" -sTCP:LISTEN >/dev/null 2>&1; then
  echo "✗ :${SERVER_PORT} 已被占用。本会话不杀死任意监听者——请确认归属并释放后重试。" >&2
  exit 1
fi

echo "▶ Spring http://127.0.0.1:${SERVER_PORT}  (db flow_cross_platform, catalogs=${FLOW_SCHEMA_CATALOGS}, JAVA_HOME=${JAVA_HOME})"
cd backend
exec mvn -q spring-boot:run