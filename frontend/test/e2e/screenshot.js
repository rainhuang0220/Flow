/**
 * 截图基线脚本（设计文档 §9）：登录前置链路。
 * backend(8080) 必须在跑；真实注册用户 + 真实建房，HomePage 输入房号进会。
 * 产物：shots/*.png（基线清单见 shots/README.md）
 * 用法: node screenshot.js
 */
const { spawn } = require("child_process");
const path = require("path");
const fs = require("fs");
const puppeteer = require("puppeteer-core");
const { ensureBackend, makeUser, makeRoom, seedAuth } = require("./helpers");

const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SFU_DIR = path.resolve(__dirname, "../../../sfu");
const FRONTEND_DIR = path.resolve(__dirname, "../..");
const SFU_BIN = path.join(__dirname, ".sfu-bin");
const SHOTS = path.join(__dirname, "shots");

const log = (m) => console.log(`[shots] ${m}`);
const exec = (cmd, args, opts) => new Promise((resolve, reject) => {
  const p = spawn(cmd, args, opts);
  let out = "";
  p.stdout?.on("data", (d) => (out += d));
  p.stderr?.on("data", (d) => (out += d));
  p.on("close", (c) => (c === 0 ? resolve(out) : reject(new Error(out || `exit ${c}`))));
  p.on("error", reject);
});
async function assertPortFree(port) {
  try {
    const out = await exec("lsof", ["-tnP", `-iTCP:${port}`, "-sTCP:LISTEN"]);
    const pids = out.trim().split("\n").filter(Boolean);
    if (pids.length) throw new Error(`:${port} is already used by pid ${pids.join(",")}. This test does not kill processes it did not start.`);
  } catch (err) {
    if (String(err && err.message || err).includes("already used")) throw err;
  }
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
async function join(browser, user, roomId, viewport) {
  const page = await browser.newPage();
  const vp = viewport || { width: 1440, height: 900 };
  await page.setViewport(vp);
  await seedAuth(page, user);
  await page.goto("http://localhost:3000/", { waitUntil: "domcontentloaded" });
  await page.waitForSelector('[data-testid="room-id-input"]', { timeout: 15000 });
  // 原生 setter + input 事件确定性赋值（page.type 是追加语义，不可用）
  await page.evaluate((room) => {
    const el = document.querySelector('[data-testid="room-id-input"]')
    const s = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
    s.call(el, room)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  }, roomId);
  await clickButton(page, "加入会议", ".actions");
  await page.waitForFunction(
    () => window.__sfu?.pc?.connectionState === "connected",
    { timeout: 25000, polling: 500 }
  );
  return page;
}
// 画布上有墨点数（批注同步的功能性断言）
function inkPoints(page) {
  return page.evaluate(() => {
    const cv = document.querySelector(".tile.screen canvas");
    if (!cv || !cv.width) return 0;
    const d = cv.getContext("2d").getImageData(0, 0, cv.width, cv.height).data;
    let n = 0;
    for (let i = 3; i < d.length; i += 16) if (d[i] > 0) n++;
    return n;
  });
}

async function main() {
  fs.mkdirSync(SHOTS, { recursive: true });
  await assertPortFree(7100); await assertPortFree(3000);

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
    await ensureBackend();
    const host = await makeUser("shot-host");
    const peer = await makeUser("shot-peer");
    const third = await makeUser("shot-m");
    const roomId = await makeRoom(host.token, "截图基线房");
    log(`backend ready, room=${roomId}`);

    await waitHttp("http://localhost:7100/health", 20000);
    await waitHttp("http://localhost:3000/", 40000);

    browser = await puppeteer.launch({
      executablePath: CHROME,
      headless: "new",
      args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream",
             "--auto-select-desktop-capture-source=Entire Screen",
             "--no-sandbox", "--autoplay-policy=no-user-gesture-required", "--force-device-scale-factor=1"],
    });

    // 1. 首页（未登录态：登录 CTA）
    const home = await browser.newPage();
    await home.setViewport({ width: 1440, height: 900 });
    await home.goto("http://localhost:3000/", { waitUntil: "networkidle0" });
    await new Promise((r) => setTimeout(r, 900)); // 入场动画落定
    await home.screenshot({ path: path.join(SHOTS, "home.png") });
    log("home.png");
    // 登录页（次要通路视觉基线；覆盖 el-card/el-form 按需注册后的样式）
    await home.goto("http://localhost:3000/login", { waitUntil: "networkidle0" });
    await new Promise((r) => setTimeout(r, 500));
    await home.screenshot({ path: path.join(SHOTS, "login.png") });
    log("login.png");
    await home.close();

    // 2. 会议页（单人空房引导卡）
    const a = await join(browser, host, roomId);
    await new Promise((r) => setTimeout(r, 600));
    await a.screenshot({ path: path.join(SHOTS, "meeting-solo.png") });
    log("meeting-solo.png");
    // 离开确认弹窗（自研反馈层 .fb-dialog，设计文档 §5.4）
    await a.evaluate(() => [...document.querySelectorAll(".leave-btn")].find((x) => x.textContent.trim() === "离开")?.click());
    await a.waitForSelector(".fb-dialog", { timeout: 5000 });
    await new Promise((r) => setTimeout(r, 400));
    await a.screenshot({ path: path.join(SHOTS, "leave-dialog.png") });
    log("leave-dialog.png");
    await a.evaluate(() => [...document.querySelectorAll(".fb-dialog button")].find((x) => x.textContent.trim() === "取消")?.click());
    await new Promise((r) => setTimeout(r, 400));

    // 3. 双人（含远端磁贴网格）
    const b = await join(browser, peer, roomId);
    await a.waitForFunction(() => window.__sfu.remoteStreams.size >= 1, { timeout: 15000, polling: 500 });
    await b.waitForFunction(() => window.__sfu.remoteStreams.size >= 1, { timeout: 15000, polling: 500 });
    await new Promise((r) => setTimeout(r, 1500));
    await a.bringToFront(); // 后台标签页 rAF 被节流，CSS 过渡采样会定格在中间帧
    await a.screenshot({ path: path.join(SHOTS, "meeting-duo.png") });
    log("meeting-duo.png");
    // 参与者抽屉
    await a.evaluate(() => {
      [...document.querySelectorAll(".text-btn")].find((x) => x.textContent.includes("参与者"))?.click();
    });
    await new Promise((r) => setTimeout(r, 700));
    await a.screenshot({ path: path.join(SHOTS, "meeting-drawer.png") });
    log("meeting-drawer.png");
    // 再点一次收起抽屉，避免挡主讲视图
    await a.evaluate(() => {
      [...document.querySelectorAll(".text-btn")].find((x) => x.textContent.includes("参与者"))?.click();
    });
    await new Promise((r) => setTimeout(r, 400));

    // 4. 主讲视图 + 互动批注（headless 下拿不到共享源则记 WARN 跳过，不判死）
    try {
      await a.evaluate(() => document.querySelector('button[aria-label="屏幕共享"]')?.click());
      await a.waitForFunction(
        () => document.querySelector(".tile.screen .share-badge"),
        { timeout: 6000, polling: 300 }
      );
      await new Promise((r) => setTimeout(r, 1200));
      await a.bringToFront();
      await a.screenshot({ path: path.join(SHOTS, "meeting-presenter.png") });
      log("meeting-presenter.png");
      // 远端视角：peer 应看到 host 磁贴切主讲 + 共享中角标
      await b.waitForFunction(
        () => document.querySelector(".tile.screen .share-badge"),
        { timeout: 6000, polling: 300 }
      );
      await new Promise((r) => setTimeout(r, 800));
      await b.bringToFront();
      await b.screenshot({ path: path.join(SHOTS, "meeting-presenter-remote.png") });
      log("meeting-presenter-remote.png");

      // 批注：peer 端开批注模式画一道，断言 host 端画布有墨（同步通路）
      await b.evaluate(() => document.querySelector('button[aria-label="互动批注"]')?.click());
      await b.waitForFunction(
        () => document.querySelector(".anno-tools"),
        { timeout: 5000, polling: 300 }
      );
      const box = await (await b.$(".tile.screen canvas")).boundingBox();
      await b.mouse.move(box.x + box.width * 0.25, box.y + box.height * 0.3);
      await b.mouse.down();
      for (let i = 1; i <= 12; i++) {
        await b.mouse.move(
          box.x + box.width * (0.25 + i * 0.04),
          box.y + box.height * (0.3 + Math.sin(i / 2) * 0.15)
        );
        await new Promise((r) => setTimeout(r, 30));
      }
      await b.mouse.up();
      await new Promise((r) => setTimeout(r, 700)); // 等流式同步到达对端
      await b.screenshot({ path: path.join(SHOTS, "meeting-anno.png") });
      log("meeting-anno.png");
      const inkB = await inkPoints(b);
      const inkA = await inkPoints(a);
      log(`anno ink: drawer=${inkB} owner=${inkA}`);
      if (inkB < 50 || inkA < 50) {
        log("FAIL 批注未同步到对端画布");
        process.exitCode = 1;
      }
    } catch (e) {
      log("WARN presenter/anno shot skipped: " + e.message);
    }
    await b.close();

    // 5. 移动端 375px（设计文档 §6：<768 无横向滚动）
    const mHome = await browser.newPage();
    await mHome.setViewport({ width: 375, height: 812 });
    await mHome.goto("http://localhost:3000/", { waitUntil: "networkidle0" });
    await new Promise((r) => setTimeout(r, 900));
    await mHome.screenshot({ path: path.join(SHOTS, "home-mobile.png") });
    log("home-mobile.png");
    const homeHScroll = await mHome.evaluate(() => document.scrollingElement.scrollWidth > window.innerWidth);
    log("home 375px horizontal-scroll: " + (homeHScroll ? "FAIL" : "none"));
    await mHome.close();

    const m = await join(browser, third, roomId, { width: 375, height: 812 });
    await new Promise((r) => setTimeout(r, 1200));
    await m.screenshot({ path: path.join(SHOTS, "meeting-mobile.png") });
    log("meeting-mobile.png");
    const meetHScroll = await m.evaluate(() => document.scrollingElement.scrollWidth > window.innerWidth);
    log("meeting 375px horizontal-scroll: " + (meetHScroll ? "FAIL" : "none"));
    if (homeHScroll || meetHScroll) process.exitCode = 1;
    await m.close();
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
