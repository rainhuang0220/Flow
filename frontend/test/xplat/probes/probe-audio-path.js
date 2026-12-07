/* Verify the remote-audio output path for audio-only peers (voice-first default).
 * Checks whether any media element is bound to the remote stream and playing. */
const path = require("path");
const X = path.resolve(__dirname, "..");
const { ensureBackend, startStack, BASE, BACKEND, SFU_PORT, log } = require(path.join(X, "lib/stack"));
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
  while (Date.now() < deadline) { try { const r = await fetch(BACKEND + "/api/health", { signal: AbortSignal.timeout(2000) }); if (r.ok) { up = true; break; } } catch (_) {} await sleep(1500); }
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
    const assert = require("node:assert/strict");
    for (const page of [a, b]) {
      assert.equal(await page.evaluate(() => window.__sfu.localStream?.getAudioTracks().length || 0), 0);
    }
    const mic = '[aria-label="麦克风"]';
    async function receivedEnergy(page) {
      return page.evaluate(async () => {
        let energy = 0;
        (await window.__sfu.pc.getStats()).forEach(r => {
          if (r.type === "inbound-rtp" && r.kind === "audio") energy += r.totalAudioEnergy || 0;
        });
        return energy;
      });
    }
    async function verifyVoice(sender, listener, label) {
      const before = await receivedEnergy(listener);
      await sender.click(mic);
      const end = Date.now() + 15000;
      let energy, playing;
      do {
        await sleep(250);
        energy = await receivedEnergy(listener);
        playing = await listener.evaluate(() => [...document.querySelectorAll("audio")].some(el =>
          !el.paused && !el.muted && el.srcObject?.getAudioTracks().some(t => t.readyState === "live")));
      } while ((!playing || energy - before < 0.001) && Date.now() < end);
      assert.ok(playing && energy - before >= 0.001, label + ": no playing remote audio with rising energy");
      console.log(label, "received energy", before, "->", energy);
    }
    await verifyVoice(a, b, "host first unmute");
    await a.click(mic);
    assert.equal(await a.evaluate(() => window.__sfu.audioSender.track.enabled), false);
    await sleep(600);
    await verifyVoice(a, b, "host unmute again");
    await verifyVoice(b, a, "guest first unmute");
    console.log("OPEN_AUDIO_PATH_PASS");
  } finally { clearTimeout(watchdog); await Promise.race([browser.close(), sleep(5000)]); cleanup(); }
}
main().catch((e) => { console.error("ERR", e.message); process.exit(1); });