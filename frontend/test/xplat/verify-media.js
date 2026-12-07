/**
 * 媒体门禁：两真实用户 host 建房 → 双方 HomePage 加入 → 断言双端 PC connected
 * 且 inbound-rtp 音频字节增长、outbound>0。真实 WebRTC/SFU；音频采集用 shim（见 lib/page.js）。
 *
 * 用法: node verify-media.js [--reuse]   (--reuse 复用已在跑的 :7200/:3100)
 * 证据: evidence/media.json   exit 0 = 通过
 */
const fs = require("fs");
const path = require("path");
const { ensureBackend, startStack, BASE, SFU_PORT, log } = require("./lib/stack");
const { launchChromium, newPage, joinViaUI, openMic, sampleInbound } = require("./lib/page");
const { makeUser, makeRoom } = require("../e2e/helpers");

const EVIDENCE = path.join(__dirname, "evidence");
const reuse = process.argv.includes("--reuse");

async function stackUp() {
  try {
    const a = await fetch(`http://localhost:${SFU_PORT}/health`, { signal: AbortSignal.timeout(2000) });
    const b = await fetch(BASE + "/", { signal: AbortSignal.timeout(2000) });
    return a.ok && (b.ok || b.status === 404);
  } catch (_) { return false; }
}

async function main() {
  fs.mkdirSync(EVIDENCE, { recursive: true });
  await ensureBackend();
  let cleanup = () => {};
  if (reuse && await stackUp()) log("reusing running SFU+vite");
  else ({ cleanup } = await startStack());

  const watchdog = setTimeout(() => { console.error("[verify-media] WATCHDOG 150s"); cleanup(); process.exit(2); }, 150000);
  watchdog.unref?.();

  let browser;
  try {
    const host = await makeUser("xm-host");
    const peer = await makeUser("xm-peer");
    const roomId = await makeRoom(host.token, "xplat media gate");
    log(`room=${roomId} host=${host.username}`);

    browser = await launchChromium();
    const a = await newPage(browser, { user: host });
    await joinViaUI(a, roomId);
    log("A connected");
    const b = await newPage(browser, { user: peer });
    await joinViaUI(b, roomId);
    log("B connected");
    await openMic(a);
    await openMic(b);

    for (const [p, n] of [[a, "A"], [b, "B"]]) {
      await p.waitForFunction(() => window.__sfu.remoteStreams.size >= 1, { timeout: 15000, polling: 300 })
        .catch(() => { throw new Error(`${n} 未收到远端流`); });
    }
    const a0 = await sampleInbound(a), b0 = await sampleInbound(b);
    await new Promise((r) => setTimeout(r, 3000));
    const a1 = await sampleInbound(a), b1 = await sampleInbound(b);

    // 可听输出断言：inbound 字节增长只证明"收到了"，不证明"听得到"。必须存在绑定
    // 远端流、未静音、正在播放的音频输出元素——语音优先静默缺陷（远端纯音频无输出
    // 元件）的回归门禁。AnalyserNode 只测量不发声，故单靠 RTP 字节会漏掉该缺陷。
    const audible = (p) => p.evaluate(() =>
      [...document.querySelectorAll("audio,video")].some((e) =>
        e.srcObject && !e.paused && !e.muted &&
        e.srcObject.getAudioTracks().some((t) => t.readyState === "live"))
    );
    const audibleA = await audible(a), audibleB = await audible(b);

    const evidence = { kind: "media-gate", engine: "chromium", audioCapture: "webaudio-shim (macOS26 fake-audio hang)", room: roomId, a0, a1, b0, b1, audibleA, audibleB, at: new Date().toISOString() };
    fs.writeFileSync(path.join(EVIDENCE, "media.json"), JSON.stringify(evidence, null, 2));

    const ok = a1.state === "connected" && b1.state === "connected"
      && a1.audioIn > a0.audioIn && a1.audioIn > 0
      && b1.audioIn > b0.audioIn && b1.audioIn > 0
      && a1.out > 0 && b1.out > 0
      && audibleA && audibleB;
    if (!ok) throw new Error(`媒体断言失败 A ${a0.audioIn}->${a1.audioIn} B ${b0.audioIn}->${b1.audioIn} audibleA=${audibleA} audibleB=${audibleB}`);
    log(`PASS A audioIn ${a0.audioIn}->${a1.audioIn}, B ${b0.audioIn}->${b1.audioIn}, audible A=${audibleA} B=${audibleB}`);
  } finally {
    if (browser) await Promise.race([browser.close(), new Promise((r) => setTimeout(r, 5000))]);
    if (!reuse) cleanup();
    clearTimeout(watchdog);
  }
  process.exit(0);
}

main().catch((e) => { console.error("[verify-media] FAIL:", e.message); process.exit(1); });