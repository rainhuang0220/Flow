/**
 * Flow 前端应用级端到端验证（登录前置全链路判定）
 *
 * 真实链路：backend(8080, 需已启动) + SFU 二进制 + vite dev server + 系统
 * Chrome（fake 媒体）双页面。两个真实注册用户，host 建房，双方从 HomePage
 * 输入会议号 → MeetingPage → 断言双端 window.__sfu.pc connected 且
 * inbound-rtp 字节数增长。
 *
 * 用法: node verify-app.js   （exit 0 = 通过；证据写 result.json）
 */
const { spawn } = require("child_process");
const fs = require("fs");
const path = require("path");
const puppeteer = require("puppeteer-core");
const { ensureBackend, makeUser, makeRoom, seedAuth } = require("./helpers");

const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SFU_DIR = path.resolve(__dirname, "../../../sfu");
const FRONTEND_DIR = path.resolve(__dirname, "../..");
const SFU_BIN = path.join(__dirname, ".sfu-bin");
const SFU_PORT = 7100;   // 与 vite.config.js 的 /sfu 代理目标一致
const WEB_PORT = 3000;   // vite dev 默认端口
const BASE = `http://localhost:${WEB_PORT}`;
const RESULT_FILE = path.join(__dirname, "result.json");

const log = (m) => console.log(`[verify-app] ${new Date().toISOString().slice(11, 19)} ${m}`);
const fail = (m) => { console.error(`[verify-app] FAIL: ${m}`); process.exitCode = 1; throw new Error(m); };

const watchdog = setTimeout(() => {
  console.error("[verify-app] WATCHDOG: 180s 超时强退");
  process.exit(2);
}, 180000);
watchdog.unref?.();

const exec = (cmd, args, opts) => new Promise((resolve, reject) => {
  const p = spawn(cmd, args, opts);
  let out = "";
  p.stdout?.on("data", (d) => (out += d));
  p.stderr?.on("data", (d) => (out += d));
  p.on("close", (code) => (code === 0 ? resolve(out) : reject(new Error(out || `exit ${code}`))));
  p.on("error", reject);
});

async function assertPortFree(port) {
  try {
    const out = await exec("lsof", ["-tnP", `-iTCP:${port}`, "-sTCP:LISTEN"]);
    const pids = out.trim().split("\n").filter(Boolean);
    if (pids.length) {
      fail(`:${port} is already used by pid ${pids.join(",")}. This test does not kill processes it did not start.`);
    }
  } catch (err) {
    if (err && String(err.message || err).includes("already used")) throw err;
  }
}

async function waitHttp(url, timeoutMs, what) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try { const r = await fetch(url); if (r.ok || r.status === 404) return; } catch (_) {}
    await new Promise((r) => setTimeout(r, 400));
  }
  fail(`${what} 未在 ${timeoutMs}ms 内就绪: ${url}`);
}

// 在页面上按文本点按钮（Element Plus 渲染无稳定 id）；scope 用于区分同文本按钮
// （el-dialog 会 teleport 到 body 尾部，全局搜「加入」会先命中卡片按钮）
async function clickButton(page, text, scope) {
  const ok = await page.evaluate((t, sc) => {
    const root = sc ? document.querySelector(sc) : document;
    if (!root) return false;
    const btns = [...root.querySelectorAll("button")];
    const b = btns.find((x) => x.textContent.trim() === t && !x.disabled);
    if (b) { b.click(); return true; }
    return false;
  }, text, scope || null);
  if (!ok) fail(`按钮「${text}」(${scope || "全局"}) 不可点`);
}

async function joinViaUI(browser, user, roomId) {
  const page = await browser.newPage();
  page.on("pageerror", (e) => log(`[${user.username}] pageerror: ${e.message}`));
  await seedAuth(page, user);
  await page.goto(BASE + "/", { waitUntil: "domcontentloaded" });

  // HomePage：输入会议号 → 加入会议（登录前置，称呼取账号 displayName）
  await page.waitForSelector('[data-testid="room-id-input"]', { timeout: 15000 });
  await page.evaluate((room) => {
    const el = document.querySelector('[data-testid="room-id-input"]')
    const s = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
    s.call(el, room)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  }, roomId);
  await clickButton(page, "加入会议", ".actions");

  // 等路由跳到 MeetingPage 且 SFUClient 连上
  await page.waitForFunction(() => location.pathname.startsWith("/meeting/"), { timeout: 20000, polling: 500 });
  await page.waitForFunction(
    () => window.__sfu && window.__sfu.pc && window.__sfu.pc.connectionState === "connected",
    { timeout: 25000, polling: 500 }
  ).catch(() => fail(`${user.username} 未 connected（登录链路未走通）`));
  return page;
}

async function sampleInbound(page) {
  return page.evaluate(async () => {
    const stats = await window.__sfu.pc.getStats();
    let audioIn = 0, out = 0;
    stats.forEach((r) => {
      if (r.type === "inbound-rtp" && r.kind === "audio") audioIn += r.bytesReceived || 0;
      if (r.type === "outbound-rtp") out += r.bytesSent || 0;
    });
    return { state: window.__sfu.pc.connectionState, audioIn, out };
  });
}

async function main() {
  await assertPortFree(SFU_PORT);
  await assertPortFree(WEB_PORT);

  log("building SFU");
  await exec("go", ["build", "-o", SFU_BIN, "./cmd/server"], {
    cwd: SFU_DIR, env: { ...process.env, GOPROXY: "https://goproxy.cn,direct" },
  });

  log("starting SFU :" + SFU_PORT);
  const sfu = spawn(SFU_BIN, ["-port", String(SFU_PORT)], {
    cwd: SFU_DIR, env: { ...process.env, SFU_LOG_LEVEL: "debug" }, stdio: ["ignore", "pipe", "pipe"],
  });
  sfu.stdout.on("data", (d) => process.stdout.write(`[sfu] ${d}`));
  sfu.stderr.on("data", (d) => process.stderr.write(`[sfu] ${d}`));

  log("starting vite dev :" + WEB_PORT);
  // 直接 spawn vite 的 JS 入口（经 npm 会留下杀不掉的孙进程）
  const vite = spawn(process.execPath, [path.join(FRONTEND_DIR, "node_modules/vite/bin/vite.js")], {
    cwd: FRONTEND_DIR, stdio: ["ignore", "pipe", "pipe"],
  });
  vite.stdout.on("data", (d) => process.stdout.write(`[vite] ${d}`));
  vite.stderr.on("data", (d) => process.stderr.write(`[vite] ${d}`));

  const cleanup = () => {
    for (const p of [sfu, vite]) { try { p.kill("SIGKILL"); } catch (_) {} }
  };
  process.on("exit", cleanup);

  let browser;
  try {
    await ensureBackend();
    const host = await makeUser("e2e-host");
    const peer = await makeUser("e2e-peer");
    const roomId = await makeRoom(host.token, "verify-app 冒烟房");
    log(`backend ready, room=${roomId} host=${host.username}`);

    await waitHttp(`http://localhost:${SFU_PORT}/health`, 20000, "SFU");
    await waitHttp(BASE + "/", 40000, "vite dev");

    browser = await puppeteer.launch({
      executablePath: CHROME,
      headless: "new",
      timeout: 45000,
      args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream",
             "--no-sandbox", "--autoplay-policy=no-user-gesture-required"],
    });

    const a = await joinViaUI(browser, host, roomId);
    log("A in meeting & connected");
    const b = await joinViaUI(browser, peer, roomId);
    log("B in meeting & connected");

    // 双端互见远端流（remoteStreams 以发布者 peerID 为键）
    for (const [page, name] of [[a, "A"], [b, "B"]]) {
      await page.waitForFunction(() => window.__sfu.remoteStreams.size >= 1, { timeout: 15000, polling: 500 })
        .catch(() => fail(`${name} 未收到远端流`));
    }
    log("both sides see remote stream");

    const a0 = await sampleInbound(a);
    const b0 = await sampleInbound(b);
    await new Promise((r) => setTimeout(r, 3000));
    const a1 = await sampleInbound(a);
    const b1 = await sampleInbound(b);

    const evidence = { room: roomId, a0, a1, b0, b1, at: new Date().toISOString() };
    fs.writeFileSync(RESULT_FILE, JSON.stringify(evidence, null, 2));

    if (a1.state !== "connected" || b1.state !== "connected") fail(`状态异常 A=${a1.state} B=${b1.state}`);
    if (!(a1.audioIn > a0.audioIn && a1.audioIn > 0)) fail(`A 音频入未增长 ${a0.audioIn}→${a1.audioIn}`);
    if (!(b1.audioIn > b0.audioIn && b1.audioIn > 0)) fail(`B 音频入未增长 ${b0.audioIn}→${b1.audioIn}`);
    if (!(a1.out > 0 && b1.out > 0)) fail("存在未发送的一端");

    log(`PASS: A audioIn ${a0.audioIn}→${a1.audioIn}, B audioIn ${b0.audioIn}→${b1.audioIn}（登录前置全链路）`);
  } finally {
    if (browser) {
      // browser.close 偶发挂死（headless 已知问题），限时后由 cleanup 强杀子进程
      await Promise.race([browser.close(), new Promise((r) => setTimeout(r, 5000))]);
    }
    cleanup();
  }
  // 子进程句柄可能拖住事件循环：明确退出，退出码即判定
  process.exit(process.exitCode || 0);
}

main().catch((e) => { if (!process.exitCode) process.exitCode = 1; console.error(e.message); process.exit(process.exitCode); });
