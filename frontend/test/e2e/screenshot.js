/**
 * M2 判定辅助：对各页面截图，供人工/模型查看设计质量。
 * 产物：shots/home.png、meeting-solo.png、meeting-duo.png（本目录下）
 * 用法: node screenshot.js
 */
const { spawn } = require("child_process");
const path = require("path");
const fs = require("fs");
const puppeteer = require("puppeteer-core");

const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SFU_DIR = path.resolve(__dirname, "../../../sfu");
const FRONTEND_DIR = path.resolve(__dirname, "../..");
const SFU_BIN = path.join(__dirname, ".sfu-bin");
const SHOTS = path.join(__dirname, "shots");
const ROOM = "shot-" + Math.random().toString(36).slice(2, 8);

const log = (m) => console.log(`[shots] ${m}`);
const exec = (cmd, args, opts) => new Promise((resolve, reject) => {
  const p = spawn(cmd, args, opts);
  let out = "";
  p.stdout?.on("data", (d) => (out += d));
  p.stderr?.on("data", (d) => (out += d));
  p.on("close", (c) => (c === 0 ? resolve(out) : reject(new Error(out || `exit ${c}`))));
  p.on("error", reject);
});
async function killPort(port) {
  try {
    const out = await exec("lsof", ["-tnP", `-iTCP:${port}`, "-sTCP:LISTEN"]);
    for (const pid of out.trim().split("\n").filter(Boolean)) { try { process.kill(Number(pid), "SIGKILL"); } catch (_) {} }
  } catch (_) {}
}
async function waitHttp(url, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try { const r = await fetch(url); if (r.ok || r.status === 404) return; } catch (_) {}
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error("timeout waiting " + url);
}
async function clickButton(page, text, scope) {
  const ok = await page.evaluate((t, sc) => {
    const root = sc ? document.querySelector(sc) : document;
    if (!root) return false;
    const b = [...root.querySelectorAll("button")].find((x) => x.textContent.trim() === t && !x.disabled);
    if (b) { b.click(); return true; }
    return false;
  }, text, scope || null);
  if (!ok) throw new Error(`button ${text} not found`);
}
async function join(browser, name) {
  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 900 });
  await page.goto("http://localhost:3000/", { waitUntil: "domcontentloaded" });
  await page.waitForSelector('input[placeholder="请输入会议号"]', { timeout: 15000 });
  // 名称输入框可能被 localStorage 预填（guestName 记忆功能），
  // page.type 是追加不是覆盖——用原生 setter + input 事件确定性赋值
  await page.evaluate((room, n) => {
    const setVal = (ph, v) => {
      const el = document.querySelector(`input[placeholder="${ph}"]`)
      const s = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
      s.call(el, v)
      el.dispatchEvent(new Event('input', { bubbles: true }))
    }
    setVal('请输入会议号', room)
    setVal('请输入您的名称', n)
  }, ROOM, name);
  await clickButton(page, "加入会议", ".actions");
  await page.waitForFunction(
    () => window.__sfu?.pc?.connectionState === "connected",
    { timeout: 25000, polling: 500 }
  );
  return page;
}

async function main() {
  fs.mkdirSync(SHOTS, { recursive: true });
  await killPort(7100); await killPort(3000);

  await exec("go", ["build", "-o", SFU_BIN, "./cmd/server"], {
    cwd: SFU_DIR, env: { ...process.env, GOPROXY: "https://goproxy.cn,direct" },
  });
  const sfu = spawn(SFU_BIN, ["-port", "7100"], { cwd: SFU_DIR, stdio: ["ignore", "pipe", "pipe"] });
  // 直接 spawn vite 的 JS 入口（经 npm 会留下杀不掉的孙进程）
  const vite = spawn(process.execPath, [path.join(FRONTEND_DIR, "node_modules/vite/bin/vite.js")], { cwd: FRONTEND_DIR, stdio: ["ignore", "pipe", "pipe"] });
  const cleanup = () => { for (const p of [sfu, vite]) { try { p.kill("SIGKILL"); } catch (_) {} } };
  process.on("exit", cleanup);

  let browser;
  try {
    await waitHttp("http://localhost:7100/health", 20000);
    await waitHttp("http://localhost:3000/", 40000);

    browser = await puppeteer.launch({
      executablePath: CHROME,
      headless: "new",
      args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream",
             "--no-sandbox", "--autoplay-policy=no-user-gesture-required", "--force-device-scale-factor=1"],
    });

    // 1. 首页
    const home = await browser.newPage();
    await home.setViewport({ width: 1440, height: 900 });
    await home.goto("http://localhost:3000/", { waitUntil: "networkidle0" });
    await new Promise((r) => setTimeout(r, 900)); // 入场动画落定
    await home.screenshot({ path: path.join(SHOTS, "home.png") });
    log("home.png");
    await home.close();

    // 2. 会议页（单人，开摄像头）
    const a = await join(browser, "alice");
    await new Promise((r) => setTimeout(r, 600));
    await a.screenshot({ path: path.join(SHOTS, "meeting-solo.png") });
    log("meeting-solo.png");
    // 开摄像头（dock 第二个按钮）
    await a.evaluate(() => document.querySelectorAll(".dock .dock-btn")[1]?.click());
    await new Promise((r) => setTimeout(r, 1200));
    await a.screenshot({ path: path.join(SHOTS, "meeting-camera.png") });
    log("meeting-camera.png");

    // 3. 双人（含远端磁贴网格）
    const b = await join(browser, "bob");
    await a.waitForFunction(() => window.__sfu.remoteStreams.size >= 1, { timeout: 15000, polling: 500 });
    await b.waitForFunction(() => window.__sfu.remoteStreams.size >= 1, { timeout: 15000, polling: 500 });
    await new Promise((r) => setTimeout(r, 1500));
    await a.screenshot({ path: path.join(SHOTS, "meeting-duo.png") });
    log("meeting-duo.png");
    // 参与者抽屉
    await a.evaluate(() => {
      [...document.querySelectorAll(".text-btn")].find((x) => x.textContent.includes("参与者"))?.click();
    });
    await new Promise((r) => setTimeout(r, 700));
    await a.screenshot({ path: path.join(SHOTS, "meeting-drawer.png") });
    log("meeting-drawer.png");
    await b.close();
  } finally {
    if (browser) {
      await Promise.race([browser.close(), new Promise((r) => setTimeout(r, 5000))]);
    }
    cleanup();
  }
  log("done -> " + SHOTS);
  process.exit(process.exitCode || 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
