/* RC2 F10 regression: mic retry must keep ONE sending audio track (isolated stack).
 * Two retry entries, both real UI paths:
 *  - mic denied at join (no audio sender yet) -> retry must publish exactly one audio m-line
 *  - device loss mid-call (live old track on an existing sender) -> retry must replaceTrack,
 *    stop the old capture, and send NO new offer (no duplicate negotiation)
 *  - repeated retries keep the invariant
 * Evidence: evidence/mic-retry.json (+ rc2-baseline/ before the fix). */
const path = require("path");
const fs = require("fs");
const X = path.resolve(__dirname, "..");
const { ensureBackend, startStack, BASE, SFU_PORT, log } = require(path.join(X, "lib/stack"));
const { launchChromium, newPage, joinViaUI, openMic, clickButton, sampleInbound } = require(path.join(X, "lib/page"));
const { makeUser, makeRoom } = require(path.join(X, "../e2e/helpers"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const EVIDENCE = path.join(X, "evidence");

// Chains on top of lib/page AUDIO_SHIM: denies audio capture while __denyMic is set.
const MIC_GATE = () => {
  const md = navigator.mediaDevices; if (!md) return;
  window.__denyMic = false;
  const proto = Object.getPrototypeOf(md);
  const target = proto && Object.getOwnPropertyDescriptor(proto, "getUserMedia") ? proto : md;
  const orig = Object.getOwnPropertyDescriptor(target, "getUserMedia").value;
  Object.defineProperty(target, "getUserMedia", {
    value: async function (c) {
      if (window.__denyMic && c && c.audio && !c.video) throw new DOMException("Permission denied", "NotAllowedError");
      return orig.call(this, c);
    },
    writable: true, configurable: true
  });
};

const results = {};
function check(name, ok, detail) { results[name] = ok; console.error(`${ok ? "PASS" : "FAIL"} ${name}${detail ? " :: " + detail : ""}`); }

const micState = (p) => p.evaluate(() => {
  const s = window.__sfu;
  return {
    audioSenders: s?.pc ? s.pc.getSenders().filter((x) => x.track?.kind === "audio").length : -1,
    audioTransceivers: s?.pc ? s.pc.getTransceivers().filter((t) => t.sender.track?.kind === "audio").length : -1,
    localTrack: s?.localStream?.getAudioTracks?.()[0]?.readyState || null,
    offers: window.__offers || 0,
    pc: s?.pc?.connectionState || null,
    banner: [...document.querySelectorAll(".banner")].map((b) => b.innerText).find((t) => t.includes("麦克风")) || null
  };
});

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
  if (await stackUp()) log("reusing"); else ({ cleanup } = await startStack());
  const wd = setTimeout(() => { console.error("WATCHDOG 140s"); console.log(JSON.stringify(results)); cleanup(); process.exit(2); }, 140000); wd.unref?.();
  const host = await makeUser("mr-host"); const peer = await makeUser("mr-peer");
  const roomId = await makeRoom(host.token, "mic retry");
  const browser = await launchChromium();
  const report = { room: roomId };
  try {
    const a = await newPage(browser, { user: host });
    await a.addInitScript(MIC_GATE);
    a.on("pageerror", (e) => console.error("[pageerror A]", e.message));

    // --- join with mic denied: banner + 重试, no PC yet ---
    // __denyMic must be set AFTER goto: addInitScript re-runs on navigation and resets it.
    await a.goto(BASE + "/", { waitUntil: "domcontentloaded" });
    await a.waitForSelector('[data-testid="room-id-input"]', { timeout: 15000 });
    await a.evaluate((room) => {
      const el = document.querySelector('[data-testid="room-id-input"]');
      Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set.call(el, room);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    }, roomId);
    await a.evaluate(() => { window.__denyMic = true; });
    await clickButton(a, "加入会议", ".actions");
    await a.waitForFunction(() => location.pathname.startsWith("/meeting/") && !!window.__sfu?.localPeerId, null, { timeout: 20000 });
    const joinedMuted = await a.evaluate(() => ({
      tracks: window.__sfu?.localStream?.getAudioTracks?.().length || 0,
      banner: [...document.querySelectorAll(".banner")].some((b) => b.innerText.includes("重试")),
    }));
    if (joinedMuted.tracks !== 0 || joinedMuted.banner) {
      throw new Error("join asked for the microphone: " + JSON.stringify(joinedMuted));
    }
    await a.evaluate(() => document.querySelector('[aria-label="麦克风"]').click());
    await a.waitForFunction(() => [...document.querySelectorAll(".banner")].some((b) => b.innerText.includes("重试")), null, { timeout: 20000 });
    await a.evaluate(() => {
      window.__offers = 0;
      const s = window.__sfu; const orig = s.send.bind(s);
      s.send = (m) => { if (m.type === "offer") window.__offers++; return orig(m); };
      window.__denyMic = false;
    });

    // --- retry #1 (publish path): exactly one audio m-line ---
    await clickButton(a, "重试", ".banner");
    await a.waitForFunction(() => window.__sfu?.pc?.connectionState === "connected" && window.__sfu?.localStream?.getAudioTracks?.()[0]?.readyState === "live", null, { timeout: 20000 });
    await sleep(500);
    const afterFirst = await micState(a);
    report.afterFirst = afterFirst;
    check("denied-retry-single-audio", afterFirst.audioSenders === 1 && afterFirst.audioTransceivers === 1, JSON.stringify({ senders: afterFirst.audioSenders, transceivers: afterFirst.audioTransceivers }));
    check("denied-retry-published", afterFirst.offers >= 1 && afterFirst.pc === "connected", `offers=${afterFirst.offers}`);

    // --- peer joins; full-duplex audio baseline ---
    const b = await newPage(browser, { user: peer });
    b.on("pageerror", (e) => console.error("[pageerror B]", e.message));
    await joinViaUI(b, roomId);
    await openMic(b);
    await a.waitForFunction(() => window.__sfu.remoteStreams.size >= 1, null, { timeout: 15000 });
    await b.waitForFunction(() => window.__sfu.remoteStreams.size >= 1, null, { timeout: 15000 });
    await sleep(800);

    // --- device loss mid-call: retry must replaceTrack, stop old, no new offer ---
    for (let round = 1; round <= 2; round++) {
      const before = await micState(a);
      const audioBefore = await sampleInbound(b);
      await a.evaluate(() => {
        window.__oldTrack = window.__sfu.localStream.getAudioTracks()[0];
        window.__oldTrack.dispatchEvent(new Event("ended"));
      });
      await a.waitForFunction(() => [...document.querySelectorAll(".banner")].some((b) => b.innerText.includes("麦克风已断开")), null, { timeout: 10000 });
      await clickButton(a, "重试", ".banner");
      await a.waitForFunction(() => window.__sfu?.localStream?.getAudioTracks?.()[0]?.readyState === "live" && ![...document.querySelectorAll(".banner")].some((b) => b.innerText.includes("麦克风已断开")), null, { timeout: 15000 });
      await sleep(1000);
      const after = await micState(a);
      const oldState = await a.evaluate(() => window.__oldTrack.readyState);
      const audioAfter = await sampleInbound(b);
      report["round" + round] = { before, after, oldState, audioIn: [audioBefore.audioIn, audioAfter.audioIn] };
      check(`loss-retry${round}-single-audio`, after.audioSenders === 1 && after.audioTransceivers === 1, JSON.stringify({ senders: after.audioSenders, transceivers: after.audioTransceivers }));
      check(`loss-retry${round}-old-stopped`, oldState === "ended", `oldTrack=${oldState}`);
      check(`loss-retry${round}-no-renegotiation`, after.offers === before.offers, `offers ${before.offers}->${after.offers}`);
      check(`loss-retry${round}-audio-continues`, audioAfter.audioIn > audioBefore.audioIn && after.pc === "connected", `${audioBefore.audioIn}->${audioAfter.audioIn}`);
    }

    const allOk = Object.values(results).every(Boolean);
    report.ok = allOk;
    const out = path.join(EVIDENCE, process.env.RC2_BASELINE ? "rc2-baseline/mic-retry.json" : "mic-retry.json");
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, JSON.stringify({ at: new Date().toISOString(), results, report }, null, 2));
    console.log(JSON.stringify(results, null, 2));
    console.log(allOk ? "MIC_RETRY_PASS" : "MIC_RETRY_FAIL");
    if (!allOk) process.exitCode = 1;
  } catch (e) {
    console.error("ERR", e.stack || e.message);
    process.exitCode = 1;
  } finally {
    clearTimeout(wd);
    await Promise.race([browser.close(), sleep(5000)]);
    cleanup();
  }
}
main().catch((e) => { console.error("ERR", e.message); process.exit(1); });