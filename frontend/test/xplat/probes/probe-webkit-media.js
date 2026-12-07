/* WebKit media gate: two real users, host creates room, both join via HomePage UI.
 * Asserts both peers reach PC connected, inbound audio bytes grow, outbound > 0,
 * and an unmuted playing audio output element exists (voice-first audible path).
 * Real WebRTC/SFU; audio capture via the prototype-level WebAudio shim (lib/page.js),
 * which is required in WebKit because playwright's mock audio yields a muted track.
 * Evidence: evidence/webkit-media.json. exit 0 = pass. */
const fs = require("fs");
const path = require("path");
const X = path.resolve(__dirname, "..");
const { ensureBackend, startStack, BASE, SFU_PORT, log } = require(path.join(X, "lib/stack"));
const { launchWebkit, newPage, joinViaUI, openMic, sampleInbound } = require(path.join(X, "lib/page"));
const { makeUser, makeRoom } = require(path.join(X, "../e2e/helpers"));
const EVIDENCE = path.join(X, "evidence");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function stackUp() {
  try {
    const a = await fetch(`http://localhost:${SFU_PORT}/health`, { signal: AbortSignal.timeout(2000) });
    const b = await fetch(BASE + "/", { signal: AbortSignal.timeout(2000) });
    return a.ok && (b.ok || b.status === 404);
  } catch (_) { return false; }
}

const audible = (p) => p.evaluate(() =>
  [...document.querySelectorAll("audio,video")].some((e) =>
    e.srcObject && !e.paused && !e.muted &&
    e.srcObject.getAudioTracks().some((t) => t.readyState === "live")));

async function main() {
  fs.mkdirSync(EVIDENCE, { recursive: true });
  await ensureBackend();
  let cleanup = () => {};
  if (await stackUp()) log("reusing"); else ({ cleanup } = await startStack());
  const watchdog = setTimeout(() => { console.error("[webkit-media] WATCHDOG 120s"); cleanup(); process.exit(2); }, 120000); watchdog.unref?.();
  let browser;
  try {
    const host = await makeUser("wkm-host");
    const peer = await makeUser("wkm-peer");
    const roomId = await makeRoom(host.token, "webkit media gate");
    log(`room=${roomId}`);
    browser = await launchWebkit();
    const a = await newPage(browser, { user: host });
    await joinViaUI(a, roomId); log("A connected");
    const b = await newPage(browser, { user: peer });
    await joinViaUI(b, roomId); log("B connected");
    await openMic(a); await openMic(b);
    for (const [p, n] of [[a, "A"], [b, "B"]]) {
      await p.waitForFunction(() => window.__sfu.remoteStreams.size >= 1, { timeout: 15000, polling: 300 })
        .catch(() => { throw new Error(`${n} 未收到远端流`); });
    }
    const a0 = await sampleInbound(a), b0 = await sampleInbound(b);
    await sleep(3000);
    const a1 = await sampleInbound(a), b1 = await sampleInbound(b);
    const audibleA = await audible(a), audibleB = await audible(b);
    const evidence = { kind: "webkit-media-gate", engine: "webkit", audioCapture: "webaudio-shim (prototype-level, gesture-resumed)", room: roomId, a0, a1, b0, b1, audibleA, audibleB, at: new Date().toISOString() };
    fs.writeFileSync(path.join(EVIDENCE, "webkit-media.json"), JSON.stringify(evidence, null, 2));
    const ok = a1.state === "connected" && b1.state === "connected"
      && a1.audioIn > a0.audioIn && a1.audioIn > 0
      && b1.audioIn > b0.audioIn && b1.audioIn > 0
      && a1.out > 0 && b1.out > 0
      && audibleA && audibleB;
    if (!ok) throw new Error(`媒体断言失败 A ${a0.audioIn}->${a1.audioIn} B ${b0.audioIn}->${b1.audioIn} outA=${a1.out} outB=${b1.out} audibleA=${audibleA} audibleB=${audibleB}`);
    log(`PASS A audioIn ${a0.audioIn}->${a1.audioIn} out=${a1.out}, B ${b0.audioIn}->${b1.audioIn} out=${b1.out}, audible A=${audibleA} B=${audibleB}`);
  } finally {
    if (browser) await Promise.race([browser.close(), sleep(5000)]);
    cleanup();
    clearTimeout(watchdog);
  }
  process.exit(0);
}
main().catch((e) => { console.error("[webkit-media] FAIL:", e.message); process.exit(1); });