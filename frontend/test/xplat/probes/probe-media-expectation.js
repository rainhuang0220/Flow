/* RC3 P0 regression: media diagnostics must track EXPECTED audio, not receiver objects.
 * A receiver exists for the local sendonly transceiver too, so counting receivers
 * cries "no audio" in a solo room. Scenarios (isolated stack, db flow_cross_platform):
 *  1. solo room: no media_silent banner, guide card stays the only empty-state UI
 *  2. peer joined signaling but never published (mic denied): no media_silent on the other side
 *  3. all other members muted (broadcast + true send-stop via replaceTrack(null)): no banner
 *  4. normal speech: no banner on either side
 *  5. real no-media (sender stalled, business state unmuted): banner MUST appear
 *  6. recovery (sender restored): banner MUST clear without reload
 * Evidence: evidence/media-expectation.json (+ rc3-baseline/ before the fix). */
const path = require("path");
const fs = require("fs");
const X = path.resolve(__dirname, "..");
const { ensureBackend, startStack, BASE, SFU_PORT, log } = require(path.join(X, "lib/stack"));
const { launchChromium, newPage, joinViaUI, openMic, clickButton } = require(path.join(X, "lib/page"));
const { makeUser, makeRoom } = require(path.join(X, "../e2e/helpers"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const EVIDENCE = path.join(X, "evidence");

const results = {};
function check(name, ok, detail) { results[name] = ok; console.error(`${ok ? "PASS" : "FAIL"} ${name}${detail ? " :: " + detail : ""}`); }

// media_silent banner detector: old UI has no data-code, match its text; new UI carries data-code.
const silentBanner = (p) => p.evaluate(() => {
  const byCode = document.querySelector('[data-testid="passive-hint"][data-code="media_silent"]');
  if (byCode) return byCode.textContent.trim();
  const old = [...document.querySelectorAll(".banner")].find((b) => /入站音频包|没有收到对方的声音|听不到对方/.test(b.textContent) && !/拦截/.test(b.textContent));
  return old ? old.textContent.trim() : null;
});
const receiverSnapshot = (p) => p.evaluate(() => {
  const s = window.__sfu;
  if (!s?.pc) return null;
  return {
    receivers: s.pc.getReceivers().map((r) => ({ kind: r.track?.kind, muted: r.track?.muted, readyState: r.track?.readyState })),
    transceivers: s.pc.getTransceivers().map((t) => ({ mid: t.mid, direction: t.direction, currentDirection: t.currentDirection, kind: t.receiver?.track?.kind })),
    remoteStreams: [...s.remoteStreams.keys()],
    ice: s.pc.iceConnectionState
  };
});
const inboundAudio = (p) => p.evaluate(async () => {
  const st = await window.__sfu.pc.getStats();
  let n = 0;
  st.forEach((r) => { if (r.type === "inbound-rtp" && r.kind === "audio") n += r.packetsReceived || 0; });
  return n;
});
// True send-stop: keep the m-line, send nothing. Simulates a browser/SFU that really
// stops media while the business mute state is whatever the scenario dictates.
const stallAudio = (p) => p.evaluate(async () => {
  const s = window.__sfu;
  const sender = s.pc.getSenders().find((x) => x.track?.kind === "audio");
  if (!sender) return false;
  window.__stalledTrack = sender.track;
  window.__audioSender = sender;
  await sender.replaceTrack(null);
  return true;
});
const restoreAudio = (p) => p.evaluate(async () => {
  if (!window.__audioSender || !window.__stalledTrack) return false;
  await window.__audioSender.replaceTrack(window.__stalledTrack);
  return true;
});
const clickMute = (p) => p.evaluate(() => document.querySelector('[aria-label="麦克风"]').click());
const isMutedUi = (p) => p.evaluate(() => document.querySelector('[aria-label="麦克风"]')?.getAttribute("aria-pressed") === "false");

// Join for a peer whose mic is denied: no PC is ever created, wait for the roster id instead.
const MIC_DENY_SHIM = () => {
  const md = navigator.mediaDevices; if (!md) return;
  const proto = Object.getPrototypeOf(md);
  const target = proto && Object.getOwnPropertyDescriptor(proto, "getUserMedia") ? proto : md;
  const orig = Object.getOwnPropertyDescriptor(target, "getUserMedia").value;
  Object.defineProperty(target, "getUserMedia", {
    value: async function (c) {
      if (c && c.audio) { const e = new Error("denied by probe"); e.name = "NotAllowedError"; throw e; }
      return orig.call(this, c);
    },
    writable: true, configurable: true
  });
};
async function joinViaUIExpectMicDenied(page, roomId) {
  await page.goto(BASE + "/", { waitUntil: "domcontentloaded" });
  await page.waitForSelector('[data-testid="room-id-input"]', { timeout: 15000 });
  await page.evaluate((room) => {
    const el = document.querySelector('[data-testid="room-id-input"]');
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set.call(el, room);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }, roomId);
  await clickButton(page, "加入会议", ".actions");
  await page.waitForFunction(() => location.pathname.startsWith("/meeting/"), null, { timeout: 20000, polling: 300 });
  await page.waitForFunction(() => !!window.__sfu?.localPeerId, null, { timeout: 20000, polling: 300 });
}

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
  const wd = setTimeout(() => { console.error("WATCHDOG 200s"); console.log(JSON.stringify(results)); cleanup(); process.exit(2); }, 200000); wd.unref?.();
  const browser = await launchChromium();
  const report = {};
  try {
    const host = await makeUser("mx-host");
    const peer = await makeUser("mx-peer");
    const solo = await makeUser("mx-solo");

    // --- 1. solo room: 12s past the old 8s window, no banner allowed ---
    const room1 = await makeRoom(solo.token, "media expectation solo");
    const a = await newPage(browser, { user: solo });
    await joinViaUI(a, room1);
    await sleep(12000);
    report.solo = { banner: await silentBanner(a), receivers: await receiverSnapshot(a), guide: await a.evaluate(() => !!document.querySelector(".guide")) };
    check("solo-no-silent-banner", report.solo.banner === null, JSON.stringify(report.solo.banner));
    check("solo-guide-visible", report.solo.guide === true);

    // --- 2. peer joins signaling with mic denied (never publishes): still no banner ---
    const b = await newPage(browser, { user: peer });
    await b.addInitScript(MIC_DENY_SHIM);
    await joinViaUIExpectMicDenied(b, room1);
    await sleep(12000);
    report.micDeniedPeer = { banner: await silentBanner(a), micBannerOnB: await b.evaluate(() => !!document.querySelector('[role="alert"].banner, .banner-signal')), receivers: await receiverSnapshot(a) };
    check("unpublished-peer-no-silent-banner", report.micDeniedPeer.banner === null, JSON.stringify(report.micDeniedPeer.banner));
    check("mic-denied-peer-gets-mic-banner", report.micDeniedPeer.micBannerOnB === true);
    await b.close();

    // --- 3/4/5/6. two正常 peers in a fresh room ---
    const room2 = await makeRoom(host.token, "media expectation pair");
    const c = await newPage(browser, { user: host });
    const d = await newPage(browser, { user: peer });
    await joinViaUI(c, room2);
    await joinViaUI(d, room2);
    await openMic(c);
    await openMic(d);
    await c.waitForFunction(() => window.__sfu.remoteStreams.size >= 1, null, { timeout: 15000 });
    await d.waitForFunction(() => window.__sfu.remoteStreams.size >= 1, null, { timeout: 15000 });

    // --- 4. normal speech: both unmuted, packets flow, no banner on either side ---
    await sleep(12000);
    report.normal = { cBanner: await silentBanner(c), dBanner: await silentBanner(d), cIn: await inboundAudio(c), dIn: await inboundAudio(d) };
    check("normal-speech-no-banner", report.normal.cBanner === null && report.normal.dBanner === null, JSON.stringify(report.normal));
    check("normal-speech-packets-flow", report.normal.cIn > 0 && report.normal.dIn > 0, `${report.normal.cIn}/${report.normal.dIn}`);

    // --- 3. all others muted: D mutes via UI (broadcast) AND truly stops sending ---
    await clickMute(d);
    await d.waitForFunction(() => document.querySelector('[aria-label="麦克风"]')?.getAttribute("aria-pressed") === "false", null, { timeout: 5000 });
    check("mute-ui-toggled", await isMutedUi(d));
    await sleep(300); // let the mute broadcast land
    check("stall-injected", await stallAudio(d));
    await sleep(12000);
    report.allMuted = { cBanner: await silentBanner(c), cIn: await inboundAudio(c) };
    check("all-muted-no-silent-banner", report.allMuted.cBanner === null, JSON.stringify(report.allMuted.cBanner));

    // --- 5. real no-media: D unmutes (business expects audio) but sender stays stalled ---
    await clickMute(d); // unmute broadcast; track still null on the sender
    await d.waitForFunction(() => document.querySelector('[aria-label="麦克风"]')?.getAttribute("aria-pressed") === "true", null, { timeout: 5000 });
    await sleep(13000);
    report.realSilence = { cBanner: await silentBanner(c), cIn: await inboundAudio(c) };
    check("real-no-media-shows-banner", report.realSilence.cBanner !== null, JSON.stringify(report.realSilence.cBanner));

    // --- 6. recovery: restore the sender, banner must clear on its own ---
    check("restore-injected", await restoreAudio(d));
    await sleep(7000);
    report.recovery = { cBanner: await silentBanner(c), cIn: await inboundAudio(d) };
    check("recovery-clears-banner", report.recovery.cBanner === null, JSON.stringify(report.recovery.cBanner));

    const allOk = Object.values(results).every(Boolean);
    report.ok = allOk;
    const out = path.join(EVIDENCE, process.env.RC3_BASELINE ? "rc3-baseline/media-expectation.json" : "media-expectation.json");
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, JSON.stringify({ at: new Date().toISOString(), results, report }, null, 2));
    console.log(JSON.stringify(results, null, 2));
    console.log(allOk ? "MEDIA_EXPECTATION_PASS" : "MEDIA_EXPECTATION_FAIL");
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