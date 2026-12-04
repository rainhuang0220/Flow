const path = require("path");
const X = path.resolve(__dirname, "..");
const { ensureBackend, startStack, BASE, SFU_PORT, log } = require(path.join(X, "lib/stack"));
const { launchChromium, newPage, joinViaUI, clickButton } = require(path.join(X, "lib/page"));
const { makeUser, makeRoom } = require(path.join(X, "../e2e/helpers"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const wd = setTimeout(() => { console.error("WATCHDOG 60s"); process.exit(2); }, 60000); wd.unref?.();

async function stackUp() { try { const a = await fetch(`http://localhost:${SFU_PORT}/health`, { signal: AbortSignal.timeout(2000) }); const b = await fetch(BASE + "/", { signal: AbortSignal.timeout(2000) }); return a.ok && (b.ok || b.status === 404); } catch (_) { return false; } }
// ping with hard timeout: reveals main-thread block vs slow
async function ping(p, label) {
  const t = Date.now();
  try {
    const r = await Promise.race([
      p.evaluate(() => ({ path: location.pathname, pc: window.__sfu?.pc?.connectionState || null, audio: document.querySelectorAll("audio").length, video: document.querySelectorAll("video").length, blocked: document.body.innerText.includes("被浏览器拦截") })),
      sleep(3000).then(() => "TIMEOUT_BLOCKED")
    ]);
    console.error(`[ping ${label} ${Date.now() - t}ms]`, JSON.stringify(r));
    return r;
  } catch (e) { console.error(`[ping ${label}] ERR`, e.message); return "ERR"; }
}

async function main() {
  await ensureBackend();
  let cleanup = () => {};
  if (!(await stackUp())) ({ cleanup } = await startStack());
  const host = await makeUser("dg-host"); const peer = await makeUser("dg-peer");
  const roomId = await makeRoom(host.token, "diag");
  const browser = await launchChromium();
  try {
    const a = await newPage(browser, { user: host });
    a.on("pageerror", (e) => console.error("[pageerror A]", e.message));
    await joinViaUI(a, roomId); console.error("[A joined]");
    await ping(a, "A-alone");
    const b = await newPage(browser, { user: peer });
    b.on("pageerror", (e) => console.error("[pageerror B]", e.message));
    b.on("console", (m) => { if (m.type() === "error" || m.type() === "warning") console.error("[console B]", m.text()); });
    // manual B join with pings
    await b.goto(BASE + "/", { waitUntil: "domcontentloaded" });
    await b.waitForSelector('[data-testid="room-id-input"]', { timeout: 15000 });
    await b.evaluate((room) => { const el = document.querySelector('[data-testid="room-id-input"]'); Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set.call(el, room); el.dispatchEvent(new Event("input", { bubbles: true })); }, roomId);
    await clickButton(b, "加入会议", ".actions");
    console.error("[B clicked join]");
    const cdp = await a.context().newCDPSession(a);
    await cdp.send("Debugger.enable");
    cdp.on("Debugger.paused", (ev) => {
      const frames = (ev.callFrames || []).slice(0, 12).map((f) => `${f.functionName || "(anon)"} @ ${f.url.split("/").pop()}:${f.location.lineNumber + 1}`);
      console.error("[PAUSED A STACK]\n" + frames.join("\n"));
    });
    for (let i = 0; i < 6; i++) {
      await sleep(2000);
      if (i === 1) { try { await cdp.send("Debugger.pause"); } catch (e) { console.error("pause err", e.message); } }
      if (i === 2) { try { await cdp.send("Debugger.resume"); } catch (_) {} }
      await ping(b, `B-${i}`);
    }
  } finally { clearTimeout(wd); await Promise.race([browser.close(), sleep(4000)]); cleanup(); }
}
main().catch((e) => { console.error("ERR", e.message); process.exit(1); });