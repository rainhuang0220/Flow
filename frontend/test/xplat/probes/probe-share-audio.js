/* Audio<->screen-share transition: sound must stay on the dedicated audio element,
 * never drop out and never double-play. Video element is always muted (picture only). */
const path = require("path");
const X = path.resolve(__dirname, "..");
const { ensureBackend, startStack, BASE, SFU_PORT, log } = require(path.join(X, "lib/stack"));
const { launchChromium, newPage, joinViaUI, openMic, clickButton } = require(path.join(X, "lib/page"));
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

const inspect = (p) => p.evaluate(() => {
  const els = [...document.querySelectorAll("audio,video")].map((e) => ({
    tag: e.tagName, hasSrc: !!e.srcObject, paused: e.paused, muted: e.muted,
    tracks: e.srcObject ? e.srcObject.getTracks().map((t) => t.kind) : []
  }));
  const playingAudio = els.filter((e) => e.tag === "AUDIO" && e.hasSrc && !e.paused && !e.muted && e.tracks.includes("audio")).length;
  const mutedVideo = els.filter((e) => e.tag === "VIDEO" && e.hasSrc && e.muted).length;
  const unmutedVideo = els.filter((e) => e.tag === "VIDEO" && !e.muted).length;
  return { playingAudio, mutedVideo, unmutedVideo, els };
});

async function main() {
  await ensureBackend();
  let cleanup = () => {};
  if (await stackUp()) log("reusing"); else ({ cleanup } = await startStack());
  const host = await makeUser("sa-host"); const peer = await makeUser("sa-peer");
  const roomId = await makeRoom(host.token, "share audio probe");
  const wd = setTimeout(() => { console.error("WATCHDOG 80s"); cleanup(); process.exit(2); }, 80000); wd.unref?.();
  const browser = await launchChromium();
  try {
    const a = await newPage(browser, { user: host, shim: DISPLAY_SHIM });
    a.on("pageerror", (e) => console.error("[pageerror A]", e.message));
    const b = await newPage(browser, { user: peer });
    b.on("pageerror", (e) => console.error("[pageerror B]", e.message));
    await joinViaUI(a, roomId); await joinViaUI(b, roomId);
    await openMic(a);
    await b.waitForFunction(() => window.__sfu.remoteStreams.size >= 1, { timeout: 15000 });
    await sleep(1200);
    const before = await inspect(b);
    console.error("[B audio-only]", JSON.stringify({ playingAudio: before.playingAudio, mutedVideo: before.mutedVideo, unmutedVideo: before.unmutedVideo }));

    // A starts screen share (icon-only dock button -> click by aria-label)
    await a.evaluate(() => document.querySelector('[aria-label="屏幕共享"]').click());
    await b.waitForFunction(() => [...document.querySelectorAll("video")].some((v) => v.srcObject), { timeout: 15000 });
    await sleep(1500);
    const during = await inspect(b);
    console.error("[B during-share]", JSON.stringify({ playingAudio: during.playingAudio, mutedVideo: during.mutedVideo, unmutedVideo: during.unmutedVideo }));

    // A stops screen share (same toggle button)
    await a.evaluate(() => document.querySelector('[aria-label="屏幕共享"]').click());
    await sleep(1800);
    const after = await inspect(b);
    console.error("[B after-share]", JSON.stringify({ playingAudio: after.playingAudio, mutedVideo: after.mutedVideo, unmutedVideo: after.unmutedVideo }));

    const ok =
      before.playingAudio === 1 && before.unmutedVideo === 0 &&
      during.playingAudio === 1 && during.mutedVideo >= 1 && during.unmutedVideo === 0 &&
      after.playingAudio === 1 && after.unmutedVideo === 0;
    console.log(JSON.stringify({ room: roomId, before, during, after }, null, 2));
    console.log(ok ? "SHARE_AUDIO_PASS" : "SHARE_AUDIO_FAIL");
    if (!ok) process.exitCode = 1;
  } finally { clearTimeout(wd); await Promise.race([browser.close(), sleep(5000)]); cleanup(); }
}
main().catch((e) => { console.error("ERR", e.message); process.exit(1); });