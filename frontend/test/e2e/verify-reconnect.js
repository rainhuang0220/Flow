/**
 * M3c 判定：断线重连验证
 * 流程：A/B 入会 → 媒体互通 → 掐断 A 的 WebSocket →
 * 断言：A 以新 peer 身份自动重连成功、双方远端流恢复、音频字节恢复增长。
 * 用法: node verify-reconnect.js （exit 0 = 通过；证据 result-reconnect.json）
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
const RESULT = path.join(__dirname, "result.json");

const log = (m) => console.log(`[reconnect] ${new Date().toISOString().slice(11, 19)} ${m}`);
const fail = (m) => { console.error(`[reconnect] FAIL: ${m}`); process.exitCode = 1; throw new Error(m); };
const watchdog = setTimeout(() => { console.error("[reconnect] WATCHDOG 240s 强退"); process.exit(2); }, 240000);
watchdog.unref?.();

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
async function waitHttp(url, timeoutMs, what) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try { const r = await fetch(url); if (r.ok || r.status === 404) return; } catch (_) {}
    await new Promise((r) => setTimeout(r, 400));
  }
  fail(`${what} 未就绪`);
}
async function clickButton(page, text, scope) {
  const ok = await page.evaluate((t, sc) => {
    const root = sc ? document.querySelector(sc) : document;
    const b = [...(root || document).querySelectorAll("button")].find((x) => x.textContent.trim() === t && !x.disabled);
    if (b) { b.click(); return true; }
    return false;
  }, text, scope || null);
  if (!ok) fail(`按钮「${text}」不可点`);
}
async function join(browser, user, roomId) {
  const page = await browser.newPage();
  page.on("pageerror", (e) => log(`[${user.username}] pageerror: ${e.message}`));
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
  await page.waitForFunction(() => window.__sfu?.pc?.connectionState === "connected", { timeout: 25000, polling: 500 });
  return page;
}
const sample = (page) => page.evaluate(async () => {
  const s = await window.__sfu.pc.getStats();
  let audioIn = 0;
  s.forEach((r) => { if (r.type === "inbound-rtp" && r.kind === "audio") audioIn += r.bytesReceived || 0; });
  return { id: window.__sfu.localPeerId, state: window.__sfu.pc.connectionState, audioIn, remotes: window.__sfu.remoteStreams.size };
});

async function main() {
  await assertPortFree(7100); await assertPortFree(3000);
  await exec("go", ["build", "-o", SFU_BIN, "./cmd/server"], { cwd: SFU_DIR, env: { ...process.env, GOPROXY: "https://goproxy.cn,direct" } });
  const sfu = spawn(SFU_BIN, ["-port", "7100"], { cwd: SFU_DIR, stdio: ["ignore", "pipe", "pipe"] });
  // 直接 spawn vite 的 JS 入口（经 npm 会留下杀不掉的孙进程）
  const vite = spawn(process.execPath, [path.join(FRONTEND_DIR, "node_modules/vite/bin/vite.js")], { cwd: FRONTEND_DIR, stdio: ["ignore", "pipe", "pipe"] });
  const cleanup = () => { for (const p of [sfu, vite]) { try { p.kill("SIGKILL"); } catch (_) {} } };
  process.on("exit", cleanup);

  let browser;
  try {
    await ensureBackend();
    const host = await makeUser("rc-host");
    const peer = await makeUser("rc-peer");
    const roomId = await makeRoom(host.token, "reconnect 冒烟房");
    log(`backend ready, room=${roomId}`);

    await waitHttp("http://localhost:7100/health", 20000, "SFU");
    await waitHttp("http://localhost:3000/", 40000, "vite");
    browser = await puppeteer.launch({
      executablePath: CHROME, headless: "new", timeout: 45000,
      args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", "--no-sandbox", "--autoplay-policy=no-user-gesture-required"],
    });

    const a = await join(browser, host, roomId);
    const b = await join(browser, peer, roomId);
    for (const [p, n] of [[a, "A"], [b, "B"]]) {
      await p.waitForFunction(() => window.__sfu.remoteStreams.size >= 1, { timeout: 15000, polling: 500 })
        .catch(() => fail(`${n} 初始无远端流`));
    }
    const aBefore = await sample(a);
    log(`初始互通 OK，A.peerId=${aBefore.id}`);

    // 掐断 A 的 WebSocket（模拟断线）
    await a.evaluate(() => window.__sfu.ws.close());
    log("A 的 WS 已掐断，等待自动重连…");

    // A 重连：新 pc connected 且 peerId 变更（重进房 = 新 peer）
    await a.waitForFunction(
      (oldId) => window.__sfu?.pc?.connectionState === "connected" && window.__sfu.localPeerId !== oldId,
      { timeout: 40000, polling: 500 }, aBefore.id
    ).catch(() => fail("A 未在 40s 内以新身份重连"));
    const aAfter = await sample(a);
    log(`A 重连成功：${aBefore.id} -> ${aAfter.id}`);

    // B 端应恢复看到（新）A 的流
    await b.waitForFunction(() => window.__sfu.remoteStreams.size >= 1, { timeout: 20000, polling: 500 })
      .catch(() => fail("B 未恢复看到 A 的流"));
    await a.waitForFunction(() => window.__sfu.remoteStreams.size >= 1, { timeout: 20000, polling: 500 })
      .catch(() => fail("A 未恢复看到 B 的流"));

    // 媒体恢复：双端音频入字节在重连后继续增长
    const a1 = await sample(a);
    const b1 = await sample(b);
    await new Promise((r) => setTimeout(r, 3000));
    const a2 = await sample(a);
    const b2 = await sample(b);

    const evidence = { room: roomId, before: aBefore, reconnected: aAfter, after: { a1, a2, b1, b2 }, at: new Date().toISOString() };
    fs.writeFileSync(RESULT, JSON.stringify(evidence, null, 2));

    if (!(a2.audioIn > a1.audioIn)) fail(`A 重连后音频入未恢复增长 ${a1.audioIn}→${a2.audioIn}`);
    if (!(b2.audioIn > b1.audioIn)) fail(`B 在 A 重连后音频入未恢复增长 ${b1.audioIn}→${b2.audioIn}`);

    log(`PASS: 重连后 A audioIn ${a1.audioIn}→${a2.audioIn}, B audioIn ${b1.audioIn}→${b2.audioIn}`);
  } finally {
    if (browser) await browser.close();
    cleanup();
  }
}
main().catch((e) => { if (!process.exitCode) process.exitCode = 1; console.error(e.message); });
