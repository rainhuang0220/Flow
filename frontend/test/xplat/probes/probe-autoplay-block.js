/* Autoplay-block resilience (SIMULATED Safari/iOS policy).
 * Chrome exempts MediaStream srcObject autoplay once mic permission is granted,
 * so a real block can't be reproduced in Chromium. We faithfully simulate the
 * Safari/iOS rule: unmuted HTMLMediaElement.play() rejects with NotAllowedError
 * until a TRUSTED user gesture. This exercises useMediaPlayback's mark/recount/
 * unlock logic deterministically. NOT a physical Safari test (see known-limitations). */
const path = require("path");
const X = path.resolve(__dirname, "..");
const { ensureBackend, startStack, BASE, SFU_PORT, log } = require(path.join(X, "lib/stack"));
const { launchChromium, newPage, joinViaUI, openMic } = require(path.join(X, "lib/page"));
const { makeUser, makeRoom } = require(path.join(X, "../e2e/helpers"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Install before app code: reject unmuted play() until a trusted pointer/key gesture.
const PLAY_BLOCK_SHIM = () => {
  const origPlay = HTMLMediaElement.prototype.play;
  let activated = false;
  // capture phase: set activation BEFORE the app's bubble-phase unlock listener runs
  // Activation lasts only for the gesture turn. A join click must not
  // unlock a track that arrives later.
  const arm = () => {
    activated = true;
    setTimeout(() => { activated = false; }, 0);
  };
  window.addEventListener("pointerdown", arm, true);
  window.addEventListener("keydown", arm, true);
  HTMLMediaElement.prototype.play = function () {
    if (!this.muted && !activated) {
      return Promise.reject(new DOMException(
        "play() failed because the user didn't interact with the document first.", "NotAllowedError"));
    }
    return origPlay.apply(this, arguments);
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
  const audios = [...document.querySelectorAll("audio")].map((e) => ({ hasSrc: !!e.srcObject, paused: e.paused, muted: e.muted }));
  const banner = [...document.querySelectorAll(".banner")].map((b) => b.innerText.trim()).find((t) => t.includes("被浏览器拦截")) || null;
  return { audios, banner };
});

async function main() {
  await ensureBackend();
  let cleanup = () => {};
  if (await stackUp()) log("reusing"); else ({ cleanup } = await startStack());
  const host = await makeUser("ab-host"); const peer = await makeUser("ab-peer");
  const roomId = await makeRoom(host.token, "autoplay block probe");
  const wd = setTimeout(() => { console.error("WATCHDOG 80s"); cleanup(); process.exit(2); }, 80000); wd.unref?.();
  const browser = await launchChromium();
  try {
    const a = await newPage(browser, { user: host });
    a.on("pageerror", (e) => console.error("[pageerror A]", e.message));
    const b = await newPage(browser, { user: peer });
    b.on("pageerror", (e) => console.error("[pageerror B]", e.message));
    await b.addInitScript(PLAY_BLOCK_SHIM); // simulate Safari unmuted-autoplay block on B
    await joinViaUI(a, roomId); await joinViaUI(b, roomId);
    await openMic(a);
    await b.waitForFunction(() => window.__sfu.remoteStreams.size >= 1, { timeout: 15000 });
    await sleep(1500);
    const blocked = await inspect(b);
    console.error("[B blocked-state]", JSON.stringify(blocked));

    // TRUSTED gesture (playwright mouse -> CDP Input.dispatchMouseEvent) grants activation
    await b.mouse.click(640, 300);
    await sleep(1200);
    const recovered = await inspect(b);
    console.error("[B after-gesture]", JSON.stringify(recovered));

    // The banner is the app's blocked-state contract (driven by play() promise result).
    // Chromium's internal MediaStream autoplay bypasses the prototype mock, so
    // element.paused is NOT a reliable block indicator here; assert on the banner.
    const wasBlocked = !!blocked.banner && blocked.banner.includes("被浏览器拦截");
    const didRecover = !recovered.banner && recovered.audios.some((e) => e.hasSrc && !e.muted && !e.paused);
    console.log(JSON.stringify({ room: roomId, blocked, recovered }, null, 2));
    console.log(wasBlocked && didRecover ? "AUTOPLAY_BLOCK_PASS" : "AUTOPLAY_BLOCK_FAIL");
    if (!(wasBlocked && didRecover)) process.exitCode = 1;
  } finally { clearTimeout(wd); await Promise.race([browser.close(), sleep(5000)]); cleanup(); }
}
main().catch((e) => { console.error("ERR", e.message); process.exit(1); });