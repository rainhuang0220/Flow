/**
 * 页面级助手（playwright-core）。
 *
 * 音频采集 shim：本机 macOS 26 上 Chrome 的 fake-audio 采集挂死（video fake 正常，
 * enumerateDevices 正常，--use-file-for-fake-audio-capture 亦挂死；CfT153/Chrome158 同症）。
 * 详见 docs/client/known-limitations。shim 仅替换「音频采集设备」这一层：用
 * OscillatorNode→MediaStreamAudioDestinationNode 合成真实 MediaStreamTrack，
 * WebRTC/ICE/DTLS/SFU 转发全部保持真实。等价于 fake 设备意图，且不进应用代码。
 */
const fs = require("fs");
const path = require("path");
const { chromium, webkit } = require("playwright-core");
const { BASE } = require("./stack");

const PW_CACHE = path.join(process.env.HOME, "Library/Caches/ms-playwright");

function chromiumExecutable() {
  // 优先已验证可用的 CfT 构建，回退系统 Chrome
  const dirs = fs.existsSync(PW_CACHE) ? fs.readdirSync(PW_CACHE).filter((d) => /^chromium-\d+$/.test(d)).sort() : [];
  for (const d of dirs.reverse()) {
    const p = path.join(PW_CACHE, d, "chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing");
    if (fs.existsSync(p)) return p;
    const p2 = path.join(PW_CACHE, d, "chrome-mac/Chromium.app/Contents/MacOS/Chromium");
    if (fs.existsSync(p2)) return p2;
  }
  const sys = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  return fs.existsSync(sys) ? sys : undefined;
}

const CHROMIUM_ARGS = [
  "--use-fake-device-for-media-stream",
  "--use-fake-ui-for-media-stream",
  "--autoplay-policy=no-user-gesture-required",
];

async function launchChromium(opts = {}) {
  return chromium.launch({ executablePath: chromiumExecutable(), headless: true, args: CHROMIUM_ARGS, ...opts });
}
async function launchWebkit(opts = {}) {
  return webkit.launch({ headless: true, ...opts });
}

/** 仅替换音频采集；video/getDisplayMedia 走引擎真实路径。
 *  装在 MediaDevices.prototype 上：WebKit(playwright) 会在 init 之后替换
 *  navigator.mediaDevices 实例（mock 媒体），实例级覆盖会被绕过；原型级覆盖
 *  对替换后的实例仍生效（其 getUserMedia 继承自原型，无 own 属性）。
 *  共享 AudioContext 在 init 时创建、首个可信手势（加入会议点击）时 resume：
 *  WebKit 要求手势内启动 AudioContext，而应用在导航后 mount 时才 getUserMedia，
 *  此时手势已失效；预先 resume 才能让合成音轨真正出声（非 muted）。 */
const AUDIO_SHIM = () => {
  const md = navigator.mediaDevices;
  if (!md) return;
  const proto = Object.getPrototypeOf(md);
  const target = proto && Object.getOwnPropertyDescriptor(proto, "getUserMedia") ? proto : md;
  if (target.__shimmed) return;
  const desc = Object.getOwnPropertyDescriptor(target, "getUserMedia");
  const orig = (desc && desc.value) || md.getUserMedia;
  const AC = window.AudioContext || window.webkitAudioContext;
  let sharedCtx = null;
  const ensureCtx = () => { if (!sharedCtx && AC) { try { sharedCtx = new AC(); } catch (_) {} } return sharedCtx; };
  const resume = () => { const c = ensureCtx(); if (c && c.state !== "running") { try { c.resume(); } catch (_) {} } };
  for (const ev of ["pointerdown", "click", "keydown", "touchstart"]) window.addEventListener(ev, resume, true);
  const shim = async function (c) {
    if (c && c.audio && !c.video) {
      const ctx = ensureCtx();
      if (ctx) {
        if (ctx.state !== "running") { try { await Promise.race([ctx.resume(), new Promise((r) => setTimeout(r, 500))]); } catch (_) {} }
        const osc = ctx.createOscillator(); osc.type = "sine"; osc.frequency.value = 440;
        const g = ctx.createGain(); g.gain.value = 0.25;
        const dest = ctx.createMediaStreamDestination();
        osc.connect(g); g.connect(dest); osc.start();
        (window.__shimCtxs = window.__shimCtxs || []).push(ctx);
        return dest.stream;
      }
    }
    return orig.call(this, c);
  };
  try {
    Object.defineProperty(target, "getUserMedia", { value: shim, writable: true, configurable: true });
    target.__shimmed = true;
  } catch (_) {
    md.getUserMedia = shim; md.__shimmed = true;
  }
};

async function seedAuth(page, user) {
  await page.addInitScript((u) => {
    localStorage.setItem("token", u.token);
    localStorage.setItem("userId", String(u.userId));
    localStorage.setItem("username", u.username);
    localStorage.setItem("displayName", u.displayName);
  }, user);
}

async function newPage(browser, { user, viewport = { width: 1280, height: 900 }, shim = true, permissions = ["microphone", "camera"], ...ctxOpts } = {}) {
  const ctx = await browser.newContext({ viewport, permissions, ...ctxOpts });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => console.log(`[pageerror] ${e.message}`));
  if (shim) await page.addInitScript(AUDIO_SHIM);
  if (user) await seedAuth(page, user);
  return page;
}

async function clickButton(page, text, scope) {
  const ok = await page.evaluate(({ t, sc }) => {
    const root = sc ? document.querySelector(sc) : document;
    if (!root) return false;
    const b = [...root.querySelectorAll("button")].find((x) => x.textContent.trim() === t && !x.disabled);
    if (b) { b.click(); return true; }
    return false;
  }, { t: text, sc: scope || null });
  if (!ok) throw new Error(`按钮「${text}」(${scope || "全局"}) 不可点`);
}

/** HomePage 输入会议号 → 加入 → 等 SFUClient connected。
 *  waitPc=false：主持式默认收听，PC 在有发布者前不连接，改以信令 joined（localPeerId）为准。 */
async function joinViaUI(page, roomId, { connectedTimeout = 25000, waitPc = true } = {}) {
  await page.goto(BASE + "/", { waitUntil: "domcontentloaded" });
  await page.waitForSelector('[data-testid="room-id-input"]', { timeout: 15000 });
  await page.evaluate((room) => {
    const el = document.querySelector('[data-testid="room-id-input"]');
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set.call(el, room);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }, roomId);
  await clickButton(page, "加入会议", ".actions");
  await page.waitForFunction(() => location.pathname.startsWith("/meeting/"), null, { timeout: 20000, polling: 300 });
  if (waitPc) {
    await page.waitForFunction(() => window.__sfu?.pc?.connectionState === "connected", null, { timeout: connectedTimeout, polling: 300 });
  } else {
    await page.waitForFunction(() => !!window.__sfu?.localPeerId, null, { timeout: connectedTimeout, polling: 300 });
  }
}

/** 自由讨论默认闭麦。需要对方听得到时，由用户显式点开麦克风。 */
async function openMic(page) {
  const live = await page.evaluate(() => {
    const track = window.__sfu?.localStream?.getAudioTracks?.().find((t) => t.readyState === "live" && t.enabled);
    return !!track && !!window.__sfu?.audioSender?.track;
  });
  if (!live) {
    await page.evaluate(() => document.querySelector('[aria-label="麦克风"]').click());
  }
  await page.waitForFunction(
    () => window.__sfu?.localStream?.getAudioTracks?.().some((t) => t.readyState === "live" && t.enabled) && !!window.__sfu?.audioSender?.track,
    null,
    { timeout: 15000 }
  );
}

async function sampleInbound(page) {
  return page.evaluate(async () => {
    const s = await window.__sfu.pc.getStats();
    let audioIn = 0, out = 0;
    s.forEach((r) => {
      if (r.type === "inbound-rtp" && r.kind === "audio") audioIn += r.bytesReceived || 0;
      if (r.type === "outbound-rtp") out += r.bytesSent || 0;
    });
    return { state: window.__sfu.pc.connectionState, audioIn, out };
  });
}

module.exports = { launchChromium, launchWebkit, chromiumExecutable, CHROMIUM_ARGS, AUDIO_SHIM, seedAuth, newPage, clickButton, joinViaUI, openMic, sampleInbound, BASE };