/* Commit 6: device hot-plug awareness.
 * - local mic track 'ended' (device unplug / OS interruption) surfaces an
 *   actionable banner; the existing 重试 path recovers.
 * - navigator.mediaDevices 'devicechange' refreshes the panel's device list. */
const path = require("path");
const X = path.resolve(__dirname, "..");
const { ensureBackend, startStack, BASE, SFU_PORT, log } = require(path.join(X, "lib/stack"));
const { launchChromium, newPage, joinViaUI, openMic, clickButton } = require(path.join(X, "lib/page"));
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
  await ensureBackend();
  let cleanup = () => {};
  if (await stackUp()) log("reusing"); else ({ cleanup } = await startStack());
  const host = await makeUser("dv-host");
  const roomId = await makeRoom(host.token, "device probe");
  const wd = setTimeout(() => { console.error("WATCHDOG 70s"); cleanup(); process.exit(2); }, 70000); wd.unref?.();
  const browser = await launchChromium();
  try {
    const a = await newPage(browser, { user: host });
    a.on("pageerror", (e) => console.error("[pageerror A]", e.message));
    await joinViaUI(a, roomId);
    const joined = await a.evaluate(() => window.__sfu?.localStream?.getAudioTracks?.().length || 0);
    if (joined !== 0) throw new Error("join captured a microphone");
    const remembered = await a.evaluate(async () => {
      const before = window.__sfu.localStream?.getAudioTracks?.().length || 0;
      const stream = await window.__sfu.switchMic("preferred-mic-id", "Desk mic");
      return {
        before,
        stream: stream == null,
        tracks: window.__sfu.localStream?.getAudioTracks?.().length || 0,
        id: localStorage.getItem("flow.preferredMic"),
        label: localStorage.getItem("flow.preferredMicLabel"),
        shown: document.querySelector(".dock-device")?.textContent || "",
      };
    });
    if (!remembered.stream || remembered.tracks !== 0 || remembered.id !== "preferred-mic-id" || remembered.label !== "Desk mic") {
      throw new Error("muted device choice started capture: " + JSON.stringify(remembered));
    }
    await sleep(200);
    const shownMuted = await a.evaluate(() => document.querySelector(".dock-device")?.textContent || "");
    if (!shownMuted.includes("Desk mic")) throw new Error("saved device is not shown: " + shownMuted);
    await a.evaluate(() => {
      const md = navigator.mediaDevices;
      const orig = md.getUserMedia.bind(md);
      md.getUserMedia = async function (constraints) {
        window.__audioConstraint = constraints && constraints.audio;
        const exact = constraints && constraints.audio && constraints.audio.deviceId && constraints.audio.deviceId.exact;
        const stream = await orig(exact === "preferred-mic-id"
          ? { audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false }
          : constraints);
        if (exact === "preferred-mic-id") {
          const track = stream.getAudioTracks()[0];
          if (track) {
            const read = track.getSettings.bind(track);
            track.getSettings = () => Object.assign({}, read(), { deviceId: exact });
          }
        }
        return stream;
      };
    });
    await openMic(a);
    const used = await a.evaluate(() => ({
      exact: window.__audioConstraint && window.__audioConstraint.deviceId && window.__audioConstraint.deviceId.exact,
      live: window.__sfu.localStream.getAudioTracks()[0].readyState,
      shown: document.querySelector(".dock-device")?.textContent || "",
    }));
    if (used.exact !== "preferred-mic-id" || used.live !== "live" || !used.shown.startsWith("正在使用：")) {
      throw new Error("opened mic ignored the saved device: " + JSON.stringify(used));
    }
    await sleep(600);

    // spy enumerateDevices, then fire devicechange -> panel must re-enumerate
    await a.evaluate(() => {
      window.__enumCalls = 0;
      const md = navigator.mediaDevices; const orig = md.enumerateDevices.bind(md);
      md.enumerateDevices = function () { window.__enumCalls++; return orig(); };
    });
    const enumBefore = await a.evaluate(() => window.__enumCalls);
    await a.evaluate(() => navigator.mediaDevices.dispatchEvent(new Event("devicechange")));
    await sleep(600);
    const enumAfter = await a.evaluate(() => window.__enumCalls);

    // simulate mic device loss: fire 'ended' on the live local audio track
    await a.evaluate(() => {
      const t = window.__sfu.localStream.getAudioTracks()[0];
      t.dispatchEvent(new Event("ended"));
    });
    await sleep(400);
    const lost = await a.evaluate(() => {
      const banner = [...document.querySelectorAll(".banner")].map((b) => b.innerText).find((t) => t.includes("麦克风已断开")) || null;
      return { banner };
    });
    console.error("[mic lost]", JSON.stringify(lost), "[enum]", enumBefore, "->", enumAfter);

    // recover via the banner 重试 button (retryMic)
    await clickButton(a, "重试", ".banner");
    await a.waitForFunction(() => ![...document.querySelectorAll(".banner")].some((b) => b.innerText.includes("麦克风已断开")), { timeout: 10000 });
    await sleep(600);
    const recovered = await a.evaluate(() => ({
      bannerGone: ![...document.querySelectorAll(".banner")].some((b) => b.innerText.includes("麦克风已断开")),
      trackLive: window.__sfu.localStream.getAudioTracks()[0]?.readyState === "live",
      pc: window.__sfu.pc.connectionState,
    }));
    console.error("[mic recovered]", JSON.stringify(recovered));

    const ok = enumAfter > enumBefore && !!lost.banner && recovered.bannerGone && recovered.trackLive && recovered.pc === "connected";
    console.log(JSON.stringify({ room: roomId, enumBefore, enumAfter, lost, recovered }, null, 2));
    console.log(ok ? "DEVICE_PASS" : "DEVICE_FAIL");
    if (!ok) process.exitCode = 1;
  } finally { clearTimeout(wd); await Promise.race([browser.close(), sleep(5000)]); cleanup(); }
}
main().catch((e) => { console.error("ERR", e.message); process.exit(1); });