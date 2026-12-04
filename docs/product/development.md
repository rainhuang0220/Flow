# 本地开发

产品库是 `flow_capstone`。测试只删 `flow_capstone_test` 里的行。`txhy_meeting` 不导入、不迁移、不作为默认库。密钥在 gitignore 的 `.env.local`，样例是 `.env.example`。

```bash
cp .env.example .env.local
# 填 DB_PASSWORD、JWT_SECRET、FLOW_ADMISSION_SECRET、FLOW_INTERNAL_TOKEN
./scripts/init-db.sh
./scripts/dev.sh
```

`dev.sh` 起 Spring `127.0.0.1:8080`、SFU `127.0.0.1:7100`、Vite `3000`。MySQL 要已经在 `DB_PORT`（默认 3306）上，脚本不重启它。

跑 Java 前只从 `.env.local` 取数据库口令，并取消这三个变量，否则它们盖过测试自己的密钥：

```bash
set -a && source .env.local && set +a
unset JWT_SECRET FLOW_ADMISSION_SECRET FLOW_INTERNAL_TOKEN
cd backend && mvn test
```

Go：

```bash
cd sfu && GOTOOLCHAIN=local go test ./... -count=1 -timeout 420s
```

跨浏览器矩阵在隔离栈上，不占用 8080/7100/3000。说明在 `frontend/test/xplat/README.md`。自建部署不从这里起，用 `deploy/README.md`。

JDK 17。本机默认 JDK 若更高，Maven 会编不过 Lombok。`frontend/test/xplat/start-backend.sh` 固定 Homebrew 的 `openjdk@17`。
