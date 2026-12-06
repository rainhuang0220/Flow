/**
 * xplat 测试栈 —— cross-platform 会话隔离端口（见 docs/collab/README）：
 *   复用已启动的 Spring(:8180，库 flow_cross_platform)，自起 SFU(:7200) + vite(:3100)。
 *
 * 协作铁律：绝不杀死任意监听者。端口被占时退出并报告——占用者可能是 MySQL、
 * 其他会话的进程或别的项目（如 FireGuard:18080）。cleanup 只回收本函数 spawn 的子进程。
 * 端口/地址可用环境变量覆盖（XPLAT_SPRING_PORT / XPLAT_SFU_PORT / XPLAT_WEB_PORT / XPLAT_BACKEND_URL）。
 */
const { spawn } = require("child_process");
const path = require("path");
const fs = require("fs");

const ROOT = path.resolve(__dirname, "../../..");        // frontend/
const REPO = path.resolve(ROOT, "..");                   // 仓库根
const SFU_DIR = path.resolve(ROOT, "../sfu");
const SFU_BIN = path.join(__dirname, ".sfu-bin");
const SPRING_PORT = Number(process.env.XPLAT_SPRING_PORT || 8180);
const SFU_PORT = Number(process.env.XPLAT_SFU_PORT || 7200);
const WEB_PORT = Number(process.env.XPLAT_WEB_PORT || 3100);
const PREVIEW_PORT = Number(process.env.XPLAT_PREVIEW_PORT || 4173);
const BACKEND = process.env.XPLAT_BACKEND_URL || `http://localhost:${SPRING_PORT}`;
const BASE = `http://localhost:${WEB_PORT}`;
const PREVIEW = `http://localhost:${PREVIEW_PORT}`;

// 把本会话隔离后端地址注入共享 e2e helpers（helpers 默认 8080，主工程 e2e 不设此变量、不受影响）。
// xplat probe 都先 require 本模块（直接或经 lib/page），helpers 随后读到的即此值；矩阵子进程继承该 env。
process.env.XPLAT_BACKEND_URL = process.env.XPLAT_BACKEND_URL || BACKEND;

const log = (m) => console.log(`[xplat] ${new Date().toISOString().slice(11, 19)} ${m}`);

const exec = (cmd, args, opts) => new Promise((resolve, reject) => {
  const p = spawn(cmd, args, opts);
  let out = "";
  p.stdout?.on("data", (d) => (out += d));
  p.stderr?.on("data", (d) => (out += d));
  p.on("close", (code) => (code === 0 ? resolve(out) : reject(new Error(out || `exit ${code}`))));
  p.on("error", reject);
});

// 读取仓库根 .env.local（gitignored），取 Spring/SFU 共享密钥。不打印其值。
function readEnvLocal() {
  const out = {};
  try {
    for (const line of fs.readFileSync(path.join(REPO, ".env.local"), "utf8").split("\n")) {
      const m = line.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*?)\s*$/);
      if (m) out[m[1]] = m[2].replace(/^["']|["']$/g, "");
    }
  } catch (_) {}
  return out;
}

// 端口被占 → 抛错退出（绝不 SIGKILL 他人进程）。调用方据此报告并停止。
async function assertPortFree(port, what) {
  let out = "";
  try { out = await exec("lsof", ["-tnP", `-iTCP:${port}`, "-sTCP:LISTEN"]); } catch (_) { return; }
  const pids = out.trim().split("\n").filter(Boolean);
  if (pids.length) {
    throw new Error(
      `:${port} (${what}) 已被占用 (pid ${pids.join(", ")})。` +
      `本会话不杀死任意监听者——请自行确认归属并释放该端口，或用 XPLAT_*_PORT 改用其他端口后重试。`
    );
  }
}

async function waitHttp(url, timeoutMs, what) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try { const r = await fetch(url); if (r.ok || r.status === 404) return; } catch (_) {}
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`${what} 未在 ${timeoutMs}ms 内就绪: ${url}`);
}

async function ensureBackend() {
  try {
    const r = await fetch(BACKEND + "/api/health", { signal: AbortSignal.timeout(3000) });
    if (r.ok) return;
  } catch (_) {}
  throw new Error(
    `Spring 未就绪 (${BACKEND})。请先启动隔离后端：frontend/test/xplat/start-backend.sh` +
    `（SERVER_PORT=${SPRING_PORT}，库 flow_cross_platform，JDK17 + MySQL:3306）。`
  );
}

/** 起 SFU + vite，返回 { cleanup, sfu, vite }。调用方负责 finally cleanup。只回收自己 spawn 的子进程。 */
async function startStack({ buildSfu = true } = {}) {
  await assertPortFree(SFU_PORT, "SFU");
  await assertPortFree(WEB_PORT, "vite");

  const envLocal = readEnvLocal();
  const admissionSecret = process.env.SFU_ADMISSION_SECRET || envLocal.SFU_ADMISSION_SECRET || envLocal.FLOW_ADMISSION_SECRET || "";
  const internalToken = process.env.SFU_INTERNAL_TOKEN || envLocal.SFU_INTERNAL_TOKEN || envLocal.FLOW_INTERNAL_TOKEN || "";
  if (!admissionSecret || !internalToken) {
    throw new Error(
      "缺少 SFU_ADMISSION_SECRET / SFU_INTERNAL_TOKEN（须与 Spring 的 FLOW_ADMISSION_SECRET / FLOW_INTERNAL_TOKEN 一致）。" +
      "请在仓库根 .env.local 配置后重试。"
    );
  }

  if (buildSfu) {
    log("building SFU");
    await exec("go", ["build", "-o", SFU_BIN, "./cmd/server"], {
      cwd: SFU_DIR, env: { ...process.env, GOPROXY: "https://goproxy.cn,direct" },
    });
  }
  log("starting SFU :" + SFU_PORT);
  const sfu = spawn(SFU_BIN, ["-port", String(SFU_PORT)], {
    cwd: SFU_DIR,
    env: {
      ...process.env,
      SFU_LOG_LEVEL: process.env.XPLAT_SFU_LOG || "warn",
      SFU_PORT: String(SFU_PORT),
      SFU_BIND: "127.0.0.1",
      SFU_CONTROL_URL: `http://127.0.0.1:${SPRING_PORT}`,
      SFU_ADMISSION_SECRET: admissionSecret,
      SFU_INTERNAL_TOKEN: internalToken,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  sfu.stdout.on("data", (d) => process.stdout.write(`[sfu] ${d}`));
  sfu.stderr.on("data", (d) => process.stderr.write(`[sfu] ${d}`));

  log("starting vite :" + WEB_PORT);
  const vite = spawn(process.execPath, [path.join(ROOT, "node_modules/vite/bin/vite.js"), "--port", String(WEB_PORT), "--strictPort"], {
    cwd: ROOT,
    env: {
      ...process.env,
      VITE_API_PROXY: `http://127.0.0.1:${SPRING_PORT}`,
      VITE_SFU_PROXY: `http://127.0.0.1:${SFU_PORT}`,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  vite.stdout.on("data", (d) => process.stdout.write(`[vite] ${d}`));
  vite.stderr.on("data", (d) => process.stderr.write(`[vite] ${d}`));

  // 只回收自己 spawn 的子进程；SIGTERM 优雅退出，2s 后仍存活才 SIGKILL（仍是自己的进程）。
  const cleanup = () => {
    for (const p of [sfu, vite]) {
      try { p.kill("SIGTERM"); } catch (_) {}
      const t = setTimeout(() => { try { p.kill("SIGKILL"); } catch (_) {} }, 2000);
      t.unref?.();
    }
  };
  await waitHttp(`http://localhost:${SFU_PORT}/health`, 20000, "SFU");
  await waitHttp(BASE + "/", 40000, "vite");
  return { cleanup, sfu, vite };
}

/** 起生产预览（PWA 门禁用）：先 vite build 出 dist，再起 vite preview :4173（类生产代理）。
 *  自管生命周期，端口被占则退出报告（不杀他人）。返回 { cleanup, preview }。 */
async function startPreview({ build = true } = {}) {
  await assertPortFree(PREVIEW_PORT, "vite preview");
  const viteBin = path.join(ROOT, "node_modules/vite/bin/vite.js");
  const proxyEnv = {
    ...process.env,
    VITE_API_PROXY: `http://127.0.0.1:${SPRING_PORT}`,
    VITE_SFU_PROXY: `http://127.0.0.1:${SFU_PORT}`,
  };
  if (build) {
    log("building frontend (vite build) for preview");
    await exec(process.execPath, [viteBin, "build"], { cwd: ROOT, env: proxyEnv });
  }
  log("starting vite preview :" + PREVIEW_PORT);
  const preview = spawn(process.execPath, [viteBin, "preview", "--port", String(PREVIEW_PORT), "--strictPort"], {
    cwd: ROOT,
    env: proxyEnv,
    stdio: ["ignore", "pipe", "pipe"],
  });
  preview.stdout.on("data", (d) => process.stdout.write(`[preview] ${d}`));
  preview.stderr.on("data", (d) => process.stderr.write(`[preview] ${d}`));
  const cleanup = () => {
    try { preview.kill("SIGTERM"); } catch (_) {}
    const t = setTimeout(() => { try { preview.kill("SIGKILL"); } catch (_) {} }, 2000);
    t.unref?.();
  };
  await waitHttp(PREVIEW + "/", 40000, "vite preview");
  return { cleanup, preview };
}

module.exports = { ROOT, REPO, SFU_DIR, SFU_BIN, SPRING_PORT, SFU_PORT, WEB_PORT, PREVIEW_PORT, BACKEND, BASE, PREVIEW, log, exec, readEnvLocal, assertPortFree, waitHttp, ensureBackend, startStack, startPreview };