/* Verify the remote-audio output path for audio-only peers (voice-first default).
 * Checks whether any media element is bound to the remote stream and playing. */
const path = require("path");
const X = path.resolve(__dirname, "..");
const { ensureBackend, startStack, BASE, SFU_PORT, log } = require(path.join(X, "lib/stack"));
const { launchChromium, newPage, joinViaUI } = require(path.join(X, "lib/page"));
const { makeUser, makeRoom } = require(path.join(X, "../e2e/helpers"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function stackUp() {
  try {
    const a = await fetch(`http://localhost:${SFU_PORT}/health`, { signal: AbortSignal.timeout(2000) });
    const b = await fetch(BASE + "/", { signal: AbortSignal.timeout(2000) });
    return a.ok && (b.ok || b.status === 404);
  } catch (_) { return false; }
}

async function main() {
  const deadline = Date.now() + 90000; let up = false;
  while (Date.now() < deadline) { try { const r = await fetch("http://localhost:8080/api/health", { signal: AbortSignal.timeout(2000) }); if (r.ok) { up = true; break; } } catch (_) {} await sleep(1500); }
  if (!up) throw new Error("backend not up");
  await ensureBackend();
  let cleanup = () => {};
  if (await stackUp()) log("reusing"); else ({ cleanup } = await startStack());

  const host = await makeUser("ap-host"); const peer = await makeUser("ap-peer");
  const roomId = await makeRoom(host.token, "audio path probe");
  console.error("[step] room", roomId);
  const watchdog = setTimeout(() => { console.error("[step] WATCHDOG 70s"); cleanup(); process.exit(2); }, 70000); watchdog.unref?.();
  const browser = await launchChromium();
  try {
    const a = await newPage(browser, { user: host });
    a.on("pageerror", (e) => console.error("[pageerror A]", e.message));
    a.on("console", (m) => { if (m.type() === "error") console.error("[console A]", m.text()); });
    console.error("[step] join A"); await joinViaUI(a, roomId); console.error("[step] A connected");
    const b = await newPage(browser, { user: peer });
    b.on("pageerror", (e) => console.error("[pageerror B]", e.message));
    console.error("[step] join B"); await joinViaUI(b, roomId); console.error("[step] B connected");
    await a.waitForFunction(() => window.__sfu.remoteStreams.size >= 1, { timeout: 15000 });
    await sleep(1500);
    const inspect = (p) => p.evaluate(() => {
      const els = [...document.querySelectorAll("audio,video")].map((e) => ({
        tag: e.tagName, hasSrc: !!e.srcObject, paused: e.paused, muted: e.muted,
        tracks: e.srcObject ? e.srcObject.getTracks().map((t) => t.kind) : []
      }));
      let remoteAudioTracks = 0;
      window.__sfu.remoteStreams.forEach((s) => { remoteAudioTracks += s.getAudioTracks().length; });
      return { els, remoteStreams: window.__sfu.remoteStreams.size, remoteAudioTracks };
    });
    const A = await inspect(a), B = await inspect(b);
    console.log(JSON.stringify({ room: roomId, A, B }, null, 2));
    const audibleA = A.els.some((e) => e.hasSrc && !e.paused && !e.muted && e.tracks.includes("audio"));
    console.log("A_HAS_PLAYING_AUDIO_OUTPUT:", audibleA);
  } finally { clearTimeout(watchdog); await Promise.race([browser.close(), sleep(5000)]); cleanup(); }
}
main().catch((e) => { console.error("ERR", e.message); process.exit(1); });