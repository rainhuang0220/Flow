/* Frozen-tile investigation: when A stops screen share, B's remote tile must
 * revert to the avatar fallback. hasVideo() counts tracks, not liveness, and the
 * 'screen-share-stop' broadcast re-renders B BEFORE the SFU renegotiation removes
 * the video track. This probe records, on B, the remote <video> element presence,
 * its track readyState, and currentTime progression across the stop transition. */
const path = require("path");
const fs = require("fs");
const X = path.resolve(__dirname, "..");
const { ensureBackend, startStack, BASE, SFU_PORT, log } = require(path.join(X, "lib/stack"));
const { launchChromium, newPage, joinViaUI, openMic } = require(path.join(X, "lib/page"));
const { makeUser, makeRoom } = require(path.join(X, "../e2e/helpers"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const DISPLAY_SHIM = () => {
  const md = navigator.mediaDevices; if (!md) return;
  md.getDisplayMedia = async () => {
    const c = document.createElement("canvas"); c.width = 640; c.height = 360;
    const g = c.getContext("2d"); let t = 0;
    const paint = () => { g.fillStyle = "#1e3a8a"; g.fillRect(0, 0, 640, 360); g.fillStyle = "#fff"; g.font = "28px sans-serif"; g.fillText("FLOW SCREEN " + t, 40, 180); };
    paint(); setInterval(() => { t++; paint(); }, 200);
    return c.captureStream(15);
  };
};

async function stackUp() {
  try {
    const a = await fetch(`http://localhost:${SFU_PORT}/health`, { signal: AbortSignal.timeout(2000) });
    const b = await fetch(BASE + "/", { signal: AbortSignal.timeout(2000) });
    return a.ok && (b.ok || b.status === 404);
  } catch (_) { return false; }
}

// Snapshot B's remote video state: every <video> with a srcObject, its track
// liveness, and currentTime (frozen => currentTime stops advancing).
const snap = (p) => p.evaluate(() => {
  const vids = [...document.querySelectorAll("video")]
    .filter((v) => v.srcObject)
    .map((v) => ({
      muted: v.muted,
      paused: v.paused,
      currentTime: +v.currentTime.toFixed(2),
      readyState: v.readyState,
      tracks: v.srcObject.getVideoTracks().map((t) => ({ readyState: t.readyState, muted: t.muted, enabled: t.enabled }))
    }));
  const remote = [...(window.__sfu?.remoteStreams?.values?.() || [])].map((s) => ({
    id: s.id,
    video: s.getVideoTracks().map((t) => t.readyState),
    audio: s.getAudioTracks().map((t) => t.readyState)
  }));
  return {
    videoEls: vids.length,
    vids,
    remote,
    shareBadge: !!document.querySelector(".share-badge"),
    screenTile: !!document.querySelector(".tile.screen, .remote-tile.screen, .screen")
  };
});

async function main() {
  await ensureBackend();
  let cleanup = () => {};
  if (await stackUp()) log("reusing"); else ({ cleanup } = await startStack());
  const host = await makeUser("ss-host"); const peer = await makeUser("ss-peer"); const late = await makeUser("ss-late");
  const roomId = await makeRoom(host.token, "share stop probe");
  const wd = setTimeout(() => { console.error("WATCHDOG 120s"); cleanup(); process.exit(2); }, 120000); wd.unref?.();
  const browser = await launchChromium();
  try {
    const a = await newPage(browser, { user: host, shim: DISPLAY_SHIM });
    a.on("pageerror", (e) => console.error("[pageerror A]", e.message));
    const b = await newPage(browser, { user: peer });
    b.on("pageerror", (e) => console.error("[pageerror B]", e.message));
    await joinViaUI(a, roomId); await joinViaUI(b, roomId);
    await openMic(a);
    await b.waitForFunction(() => window.__sfu.remoteStreams.size >= 1, { timeout: 15000 });
    await sleep(1000);

    await a.evaluate(() => document.querySelector('[aria-label="屏幕共享"]').click());
    await b.waitForFunction(() => [...document.querySelectorAll("video")].some((v) => v.srcObject), { timeout: 15000 });
    await sleep(1500);
    const during0 = await snap(b);
    await sleep(700);
    const during1 = await snap(b);
    const advancingDuring = during1.vids.some((v, i) => during0.vids[i] && v.currentTime > during0.vids[i].currentTime);
    console.error("[B during-share]", JSON.stringify({ videoEls: during1.videoEls, advancing: advancingDuring, tracks: during1.vids.flatMap((v) => v.tracks) }));

    // Late joiner C must still see the ongoing share: the sharer re-broadcasts
    // 'screen-share-start' on peer-joined, setting C.sharingPeerId (the video gate).
    const c = await newPage(browser, { user: late });
    c.on("pageerror", (e) => console.error("[pageerror C]", e.message));
    await joinViaUI(c, roomId);
    let lateSeesVideo = true;
    try {
      await c.waitForFunction(() => [...document.querySelectorAll("video")].some((v) => v.srcObject), { timeout: 15000 });
    } catch (_) { lateSeesVideo = false; }
    const lateSnap = await snap(c);
    console.error("[C late-join]", JSON.stringify({ videoEls: lateSnap.videoEls, badge: lateSnap.shareBadge, lateSeesVideo }));

    // A stops sharing
    await a.evaluate(() => document.querySelector('[aria-label="屏幕共享"]').click());
    const timeline = [];
    for (const dt of [300, 700, 1000, 2000]) {
      await sleep(dt);
      const s = await snap(b);
      timeline.push({ atMs: timeline.reduce((a, x) => a + x.dt, 0) + dt, dt, ...s });
    }
    const last = timeline[timeline.length - 1];
    const prev = timeline[timeline.length - 2];
    const frozen = last.vids.some((v, i) => {
      const endedTrack = v.tracks.some((t) => t.readyState === "ended");
      const stalled = prev.vids[i] && v.currentTime <= prev.vids[i].currentTime;
      return endedTrack || stalled;
    });
    const lingeringVideo = last.videoEls > 0;
    const lateAfter = await snap(c);
    const lateLingering = lateAfter.videoEls > 0;
    for (const t of timeline) console.error(`[B +${t.atMs}ms]`, JSON.stringify({ videoEls: t.videoEls, badge: t.shareBadge, vids: t.vids.map((v) => ({ ct: v.currentTime, tracks: v.tracks })), remote: t.remote }));
    console.error("[C after-stop]", JSON.stringify({ videoEls: lateAfter.videoEls, badge: lateAfter.shareBadge }));

    // Clean teardown = no lingering remote video on either viewer; late joiner saw the share.
    const ok = !lingeringVideo && !last.shareBadge && lateSeesVideo && !lateLingering && !lateAfter.shareBadge;
    const evidence = { kind: "share-stop", at: new Date().toISOString(), room: roomId, during: during1, lateSnap, timeline, lateAfter, frozen, lingeringVideo, lateLingering, lateSeesVideo, ok };
    fs.mkdirSync(path.join(X, "evidence"), { recursive: true });
    fs.writeFileSync(path.join(X, "evidence", "share-stop.json"), JSON.stringify(evidence, null, 2));
    console.log(JSON.stringify(evidence, null, 2));
    console.log(ok ? "SHARE_STOP_PASS" : "SHARE_STOP_FAIL");
    if (!ok) process.exitCode = 1;
  } finally { clearTimeout(wd); await Promise.race([browser.close(), sleep(5000)]); cleanup(); }
}
main().catch((e) => { console.error("ERR", e.message); process.exit(1); });