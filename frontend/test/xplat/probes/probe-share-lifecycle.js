/* RC2 F6 regression: screen-share lifecycle (isolated stack, db flow_cross_platform).
 * Single stop-policy owner = the page; sfu-client must never open a camera.
 * Scenarios (synthetic 'ended' dispatch simulates the browser-native stop bar;
 * real native-bar behavior on physical Chrome/Safari stays a manual acceptance item):
 *  - native ended: video sender released, NO getUserMedia({video}) call, audio continues
 *  - local preview actually has srcObject while sharing (v-if ref timing)
 *  - repeated stop: idempotent, single screen-share-stop broadcast
 *  - rapid start/stop cycles: every acquired display track released, one audio sender
 *  - two clicks in one tick (true concurrency): toggle semantics hold, no leak
 *  - ended fired DURING start negotiation (async window): no stuck sharing state
 *  - start failure releases the acquired capture track
 * Evidence: evidence/share-lifecycle.json (+ rc2-baseline/ before the fix). */
const path = require("path");
const fs = require("fs");
const X = path.resolve(__dirname, "..");
const { ensureBackend, startStack, BASE, SFU_PORT, log } = require(path.join(X, "lib/stack"));
const { launchChromium, newPage, joinViaUI, openMic, sampleInbound } = require(path.join(X, "lib/page"));
const { makeUser, makeRoom } = require(path.join(X, "../e2e/helpers"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const EVIDENCE = path.join(X, "evidence");

// Canvas display shim + instrumentation. Installed AFTER lib/page AUDIO_SHIM so the
// getUserMedia wrapper chains on top of it (video calls = camera requests, counted).
const DISPLAY_SHIM = () => {
  const md = navigator.mediaDevices; if (!md) return;
  window.__displayStreams = [];
  window.__gumVideoCalls = 0;
  window.__earlyEnded = false;
  window.__failShareStart = false;
  const proto = Object.getPrototypeOf(md);
  const target = proto && Object.getOwnPropertyDescriptor(proto, "getUserMedia") ? proto : md;
  const orig = Object.getOwnPropertyDescriptor(target, "getUserMedia").value;
  Object.defineProperty(target, "getUserMedia", {
    value: async function (c) { if (c && c.video) window.__gumVideoCalls++; return orig.call(this, c); },
    writable: true, configurable: true
  });
  md.getDisplayMedia = async () => {
    const c = document.createElement("canvas"); c.width = 640; c.height = 360;
    const g = c.getContext("2d"); let t = 0;
    const paint = () => { g.fillStyle = "#1e3a8a"; g.fillRect(0, 0, 640, 360); g.fillStyle = "#fff"; g.font = "28px sans-serif"; g.fillText("FLOW SCREEN " + t, 40, 180); };
    paint(); const iv = setInterval(() => { t++; paint(); }, 200);
    const s = c.captureStream(15);
    s.getVideoTracks()[0].addEventListener("ended", () => clearInterval(iv));
    window.__displayStreams.push(s);
    // Native stop bar can fire ended while the start negotiation is still in flight.
    if (window.__earlyEnded) setTimeout(() => s.getVideoTracks()[0].dispatchEvent(new Event("ended")), 0);
    return s;
  };
};

const results = {};
function check(name, ok, detail) { results[name] = ok; console.error(`${ok ? "PASS" : "FAIL"} ${name}${detail ? " :: " + detail : ""}`); }

const shareState = (p) => p.evaluate(() => {
  const s = window.__sfu;
  const localVid = document.querySelector(".tile.screen video");
  return {
    sharing: document.querySelector('[aria-label="屏幕共享"]')?.getAttribute("aria-pressed") === "true",
    videoSenderTrack: s?.videoSender?.track ? s.videoSender.track.readyState : null,
    audioSenders: s?.pc ? s.pc.getSenders().filter((x) => x.track?.kind === "audio").length : -1,
    videoSenders: s?.pc ? s.pc.getSenders().filter((x) => x.track?.kind === "video").length : -1,
    gumVideoCalls: window.__gumVideoCalls,
    displayTracks: (window.__displayStreams || []).flatMap((st) => st.getTracks().map((t) => t.readyState)),
    localPreview: localVid ? { hasSrc: !!localVid.srcObject, live: localVid.srcObject?.getVideoTracks?.()[0]?.readyState === "live" } : null,
    stopBroadcasts: window.__stopBroadcasts || 0
  };
});
const remoteState = (p) => p.evaluate(() => ({
  videos: [...document.querySelectorAll("video")].filter((v) => v.srcObject).length,
  badge: !!document.querySelector(".share-badge"),
  path: location.pathname
}));
const clickShare = (p) => p.evaluate(() => document.querySelector('[aria-label="屏幕共享"]').click());
const isSharing = (p) => p.evaluate(() => document.querySelector('[aria-label="屏幕共享"]')?.getAttribute("aria-pressed") === "true");
// Recover a (possibly stuck) sharing state so the next scenario starts clean.
async function ensureNotSharing(p) {
  if (await isSharing(p)) {
    await clickShare(p);
    await p.waitForFunction(() => document.querySelector('[aria-label="屏幕共享"]')?.getAttribute("aria-pressed") !== "true", null, { timeout: 10000 });
    await sleep(500);
  }
}
const fireEnded = (p) => p.evaluate(() => {
  const t = window.__sfu.localStream?.getVideoTracks?.()[0];
  if (t) t.dispatchEvent(new Event("ended"));
  return !!t;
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
  const host = await makeUser("sl-host"); const peer = await makeUser("sl-peer");
  const roomId = await makeRoom(host.token, "share lifecycle");
  const browser = await launchChromium();
  const report = { room: roomId };
  try {
    const a = await newPage(browser, { user: host });
    await a.addInitScript(DISPLAY_SHIM);
    const b = await newPage(browser, { user: peer });
    a.on("pageerror", (e) => console.error("[pageerror A]", e.message));
    b.on("pageerror", (e) => console.error("[pageerror B]", e.message));
    await joinViaUI(a, roomId);
    await joinViaUI(b, roomId);
    await openMic(a); await openMic(b);
    await a.waitForFunction(() => window.__sfu.remoteStreams.size >= 1, null, { timeout: 15000 });
    await b.waitForFunction(() => window.__sfu.remoteStreams.size >= 1, null, { timeout: 15000 });
    // count screen-share-stop broadcasts actually sent by A
    await a.evaluate(() => {
      window.__stopBroadcasts = 0;
      const s = window.__sfu; const orig = s.send.bind(s);
      s.send = (m) => { if (m.type === "broadcast" && m.data?.type === "screen-share-stop") window.__stopBroadcasts++; return orig(m); };
    });

    // --- 1. start share: remote sees video, local preview must actually show it ---
    await clickShare(a);
    await b.waitForFunction(() => [...document.querySelectorAll("video")].some((v) => v.srcObject), null, { timeout: 15000 });
    await a.waitForFunction(() => document.querySelector('[aria-label="屏幕共享"]')?.getAttribute("aria-pressed") === "true", null, { timeout: 10000 });
    await sleep(800);
    const during = await shareState(a);
    report.during = during;
    check("local-preview-live", !!during.localPreview?.hasSrc && during.localPreview.live, JSON.stringify(during.localPreview));
    check("share-no-camera", during.gumVideoCalls === 0, `gumVideoCalls=${during.gumVideoCalls}`);
    const bDuring = await remoteState(b);
    check("remote-sees-share", bDuring.videos >= 1 && bDuring.badge, JSON.stringify(bDuring));

    // --- 2. native stop bar (synthetic ended): release video, never camera, audio continues ---
    const audioBefore = await sampleInbound(b);
    await fireEnded(a);
    await a.waitForFunction(() => document.querySelector('[aria-label="屏幕共享"]')?.getAttribute("aria-pressed") !== "true", null, { timeout: 10000 });
    await sleep(1200);
    const afterNative = await shareState(a);
    const bAfter = await remoteState(b);
    const audioAfter = await sampleInbound(b);
    report.native = { afterNative, bAfter, audioIn: [audioBefore.audioIn, audioAfter.audioIn] };
    check("native-ended-releases-video", afterNative.videoSenderTrack === null && afterNative.videoSenders === 0 && !afterNative.sharing, JSON.stringify({ track: afterNative.videoSenderTrack, senders: afterNative.videoSenders }));
    check("native-ended-no-camera", afterNative.gumVideoCalls === 0, `gumVideoCalls=${afterNative.gumVideoCalls}`);
    check("native-ended-track-stopped", afterNative.displayTracks.every((s) => s === "ended"), JSON.stringify(afterNative.displayTracks));
    check("native-ended-remote-clean", bAfter.videos === 0 && !bAfter.badge, JSON.stringify(bAfter));
    check("native-ended-audio-continues", audioAfter.audioIn > audioBefore.audioIn && audioAfter.state === "connected", `${audioBefore.audioIn}->${audioAfter.audioIn}`);

    // --- 3. repeated stop: two ended dispatches -> idempotent, one broadcast ---
    await clickShare(a);
    await a.waitForFunction(() => document.querySelector('[aria-label="屏幕共享"]')?.getAttribute("aria-pressed") === "true", null, { timeout: 10000 });
    const stopsBefore = (await shareState(a)).stopBroadcasts;
    await a.evaluate(() => {
      const t = window.__sfu.localStream.getVideoTracks()[0];
      t.dispatchEvent(new Event("ended"));
      t.dispatchEvent(new Event("ended"));
    });
    await a.waitForFunction(() => document.querySelector('[aria-label="屏幕共享"]')?.getAttribute("aria-pressed") !== "true", null, { timeout: 10000 });
    await sleep(800);
    const afterRepeat = await shareState(a);
    report.repeat = { stopsBefore, stopsAfter: afterRepeat.stopBroadcasts };
    check("repeat-stop-idempotent", afterRepeat.videoSenderTrack === null && !afterRepeat.sharing && afterRepeat.stopBroadcasts - stopsBefore === 1, `broadcasts=${afterRepeat.stopBroadcasts - stopsBefore}`);

    // --- 4. rapid start/stop cycles: no leaked capture, single audio sender ---
    for (let i = 0; i < 3; i++) {
      await clickShare(a);
      await a.waitForFunction(() => document.querySelector('[aria-label="屏幕共享"]')?.getAttribute("aria-pressed") === "true", null, { timeout: 10000 });
      await clickShare(a);
      await a.waitForFunction(() => document.querySelector('[aria-label="屏幕共享"]')?.getAttribute("aria-pressed") !== "true", null, { timeout: 10000 });
    }
    await sleep(1000);
    const afterCycles = await shareState(a);
    const bCycles = await remoteState(b);
    const audioCycles = await sampleInbound(b);
    report.cycles = { afterCycles, bCycles };
    check("cycles-no-leak", afterCycles.displayTracks.every((s) => s === "ended") && afterCycles.videoSenderTrack === null && !afterCycles.sharing, JSON.stringify(afterCycles.displayTracks));
    check("cycles-single-audio", afterCycles.audioSenders === 1 && afterCycles.gumVideoCalls === 0, `audioSenders=${afterCycles.audioSenders} gum=${afterCycles.gumVideoCalls}`);
    check("cycles-remote-clean-audio-live", bCycles.videos === 0 && !bCycles.badge && audioCycles.state === "connected", JSON.stringify(bCycles));

    // --- 4b. true concurrency: two clicks in the same tick (no state wait between).
    // Toggle semantics must hold: start then stop => off, every capture released.
    await a.evaluate(() => {
      const btn = document.querySelector('[aria-label="屏幕共享"]');
      btn.click(); btn.click();
    });
    await sleep(2500);
    const afterRapid = await shareState(a);
    report.rapidToggle = afterRapid;
    check("rapid-toggle-deterministic", !afterRapid.sharing && afterRapid.videoSenderTrack === null && afterRapid.displayTracks.every((s) => s === "ended"), JSON.stringify({ sharing: afterRapid.sharing, track: afterRapid.videoSenderTrack, tracks: afterRapid.displayTracks }));
    await ensureNotSharing(a);

    // --- 5. ended DURING start negotiation (the async window): no stuck state ---
    await a.evaluate(() => { window.__earlyEnded = true; });
    await clickShare(a);
    await sleep(2500); // let start + queued stop settle
    const afterEarly = await shareState(a);
    const bEarly = await remoteState(b);
    report.earlyEnded = { afterEarly, bEarly };
    check("early-ended-no-stuck-share", !afterEarly.sharing && afterEarly.videoSenderTrack === null && afterEarly.displayTracks.every((s) => s === "ended"), JSON.stringify({ sharing: afterEarly.sharing, track: afterEarly.videoSenderTrack, tracks: afterEarly.displayTracks }));
    check("early-ended-no-camera", afterEarly.gumVideoCalls === 0, `gumVideoCalls=${afterEarly.gumVideoCalls}`);
    await a.evaluate(() => { window.__earlyEnded = false; });
    // The early-ended scenario may leave a stuck sharing state on unfixed code;
    // recover so the start-failure scenario actually exercises a START.
    await ensureNotSharing(a);

    // --- 6. start failure (renegotiation path broken) must release the capture ---
    await a.evaluate(() => {
      window.__failShareStart = true;
      const s = window.__sfu;
      s.__origReplace = s.replaceVideoTrack.bind(s);
      s.replaceVideoTrack = async () => { throw new Error("injected renegotiation failure"); };
    });
    await clickShare(a);
    await sleep(1200);
    const afterFail = await shareState(a);
    report.startFailure = afterFail;
    check("start-failure-releases-track", !afterFail.sharing && afterFail.displayTracks.every((s) => s === "ended") && afterFail.videoSenderTrack === null, JSON.stringify({ sharing: afterFail.sharing, tracks: afterFail.displayTracks }));
    await a.evaluate(() => { const s = window.__sfu; s.replaceVideoTrack = s.__origReplace; window.__failShareStart = false; });

    // --- 7. final: audio still full-duplex, share can start again normally ---
    await clickShare(a);
    await b.waitForFunction(() => [...document.querySelectorAll("video")].some((v) => v.srcObject), null, { timeout: 15000 });
    await clickShare(a);
    await a.waitForFunction(() => document.querySelector('[aria-label="屏幕共享"]')?.getAttribute("aria-pressed") !== "true", null, { timeout: 10000 });
    const finA = await sampleInbound(a); const finB = await sampleInbound(b);
    report.final = { a: finA, b: finB };
    check("final-audio-healthy", finA.state === "connected" && finB.state === "connected" && finA.audioIn > 0 && finB.audioIn > 0, JSON.stringify({ a: finA.state, b: finB.state }));

    const allOk = Object.values(results).every(Boolean);
    report.ok = allOk;
    const out = path.join(EVIDENCE, process.env.RC2_BASELINE ? "rc2-baseline/share-lifecycle.json" : "share-lifecycle.json");
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, JSON.stringify({ at: new Date().toISOString(), results, report }, null, 2));
    console.log(JSON.stringify(results, null, 2));
    console.log(allOk ? "SHARE_LIFECYCLE_PASS" : "SHARE_LIFECYCLE_FAIL");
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