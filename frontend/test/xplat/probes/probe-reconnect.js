/* Commit 6: graceful in-place reconnect after auto-retry exhaustion.
 * Force the failed state, click the real "重新连接" button (manualReconnect ->
 * sfu.retryNow), and verify media re-establishes WITHOUT a page reload and the
 * remote peer sees us again. */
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
  const host = await makeUser("rc-host"); const peer = await makeUser("rc-peer");
  const roomId = await makeRoom(host.token, "reconnect probe");
  const wd = setTimeout(() => { console.error("WATCHDOG 80s"); cleanup(); process.exit(2); }, 80000); wd.unref?.();
  const browser = await launchChromium();
  try {
    const a = await newPage(browser, { user: host });
    const b = await newPage(browser, { user: peer });
    a.on("pageerror", (e) => console.error("[pageerror A]", e.message));
    b.on("pageerror", (e) => console.error("[pageerror B]", e.message));
    await joinViaUI(a, roomId); await joinViaUI(b, roomId);
    await openMic(a); await openMic(b);
    await a.waitForFunction(() => window.__sfu.remoteStreams.size >= 1, { timeout: 15000 });
    await sleep(800);

    // Force the auto-retry-exhausted failed state on A, then drop the socket (accidental close).
    // attempts=max=1 → scheduleReconnect immediately calls onReconnectFailed (failed UI), while
    // keeping _reconnectAttempts>0 so the merged connect() re-issues a fresh admission ticket on
    // manual recovery. (max=0 left attempts=0 — a state real retry never produces — so connect()
    // skipped refreshTicket and reused the consumed one-time ticket, which Spring rejects.)
    await a.evaluate(() => {
      window.__noReload = true;
      window.__sfu._maxReconnectAttempts = 1;
      window.__sfu._reconnectAttempts = 1;
      window.__sfu._intentionalClose = false;
      window.__sfu.ws.close();
    });
    await a.waitForFunction(() => [...document.querySelectorAll(".failed-title")].some((e) => e.textContent.includes("信令重连没有成功")), { timeout: 10000 });
    const failedShown = await a.evaluate(() => !!document.querySelector(".failed"));
    console.error("[A failed UI]", failedShown);

    // Click the real recovery button -> manualReconnect -> retryNow (in place, no reload)
    await clickButton(a, "重新连接", ".failed-actions");
    await a.waitForFunction(() => window.__sfu?.pc?.connectionState === "connected" && window.__sfu.remoteStreams.size >= 1, { timeout: 20000 });
    await sleep(1200);
    const recovered = await a.evaluate(() => ({
      noReload: window.__noReload === true,
      pc: window.__sfu.pc.connectionState,
      remote: window.__sfu.remoteStreams.size,
      failedGone: !document.querySelector(".failed"),
      max: window.__sfu._maxReconnectAttempts,
    }));
    // B must see A again (A rejoined as a new peer)
    await b.waitForFunction(() => window.__sfu.remoteStreams.size >= 1, { timeout: 15000 });
    const bSees = await b.evaluate(() => window.__sfu.remoteStreams.size);
    console.error("[A recovered]", JSON.stringify(recovered), "[B remote]", bSees);

    const ok = failedShown && recovered.noReload && recovered.pc === "connected" && recovered.remote >= 1 && recovered.failedGone && bSees >= 1;
    console.log(JSON.stringify({ room: roomId, failedShown, recovered, bSees }, null, 2));
    console.log(ok ? "RECONNECT_PASS" : "RECONNECT_FAIL");
    if (!ok) process.exitCode = 1;
  } finally { clearTimeout(wd); await Promise.race([browser.close(), sleep(5000)]); cleanup(); }
}
main().catch((e) => { console.error("ERR", e.message); process.exit(1); });