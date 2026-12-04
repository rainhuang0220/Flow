/**
 * xplat 测试栈：复用基线 backend(:8080，需已启动)，自起 SFU(:7100) + vite(:3000)。
 * 与 e2e/verify-app.js 同端口约定，避免与现有脚本冲突（先杀 stale listener）。
 */
const { spawn } = require("child_process");
const path = require("path");

const ROOT = path.resolve(__dirname, "../../..");        // frontend/
const SFU_DIR = path.resolve(ROOT, "../sfu");
const SFU_BIN = path.join(__dirname, ".sfu-bin");
const SFU_PORT = 7100;
const WEB_PORT = 3000;
const BACKEND = "http://localhost:8080";
const BASE = `http://localhost:${WEB_PORT}`;

const log = (m) => console.log(`[xplat] ${new Date().toISOString().slice(11, 19)} ${m}`);

const exec = (cmd, args, opts) => new Promise((resolve, reject) => {
  const p = spawn(cmd, args, opts);
  let out = "";
  p.stdout?.on("data", (d) => (out += d));
  p.stderr?.on("data", (d) => (out += d));
  p.on("close", (code) => (code === 0 ? resolve(out) : reject(new Error(out || `exit ${code}`))));
  p.on("error", reject);
});

async function killPort(port) {
  try {
    const out = await exec("lsof", ["-tnP", `-iTCP:${port}`, "-sTCP:LISTEN"]);
    for (const pid of out.trim().split("\n").filter(Boolean)) {
      log(`killing stale listener :${port} (pid ${pid})`);
      try { process.kill(Number(pid), "SIGKILL"); } catch (_) {}
    }
  } catch (_) {}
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
  throw new Error("backend 未就绪：请先启动（JDK17 + 隔离库 flow_client_baseline，见 docs/client/acceptance）");
}

/** 起 SFU + vite，返回 { cleanup, sfu, vite }。调用方负责 finally cleanup。 */
async function startStack({ buildSfu = true } = {}) {
  await killPort(SFU_PORT);
  await killPort(WEB_PORT);
  if (buildSfu) {
    log("building SFU");
    await exec("go", ["build", "-o", SFU_BIN, "./cmd/server"], {
      cwd: SFU_DIR, env: { ...process.env, GOPROXY: "https://goproxy.cn,direct" },
    });
  }
  log("starting SFU :" + SFU_PORT);
  const sfu = spawn(SFU_BIN, ["-port", String(SFU_PORT)], {
    cwd: SFU_DIR, env: { ...process.env, SFU_LOG_LEVEL: "warn" }, stdio: ["ignore", "pipe", "pipe"],
  });
  sfu.stdout.on("data", (d) => process.stdout.write(`[sfu] ${d}`));
  sfu.stderr.on("data", (d) => process.stderr.write(`[sfu] ${d}`));

  log("starting vite :" + WEB_PORT);
  const vite = spawn(process.execPath, [path.join(ROOT, "node_modules/vite/bin/vite.js")], {
    cwd: ROOT, stdio: ["ignore", "pipe", "pipe"],
  });
  vite.stdout.on("data", (d) => process.stdout.write(`[vite] ${d}`));
  vite.stderr.on("data", (d) => process.stderr.write(`[vite] ${d}`));

  const cleanup = () => { for (const p of [sfu, vite]) { try { p.kill("SIGKILL"); } catch (_) {} } };
  await waitHttp(`http://localhost:${SFU_PORT}/health`, 20000, "SFU");
  await waitHttp(BASE + "/", 40000, "vite");
  return { cleanup, sfu, vite };
}

module.exports = { ROOT, SFU_DIR, SFU_BIN, SFU_PORT, WEB_PORT, BACKEND, BASE, log, exec, killPort, waitHttp, ensureBackend, startStack };