/* Commit 7 mobile layout: diagnostics inside the bottom-sheet test tab at 390x844.
 * No horizontal overflow, copy button reachable, screenshot for visual inspection. */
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
  const host = await makeUser("dm-host"); const peer = await makeUser("dm-peer");
  const roomId = await makeRoom(host.token, "diag mobile");
  const wd = setTimeout(() => { console.error("WATCHDOG 80s"); cleanup(); process.exit(2); }, 80000); wd.unref?.();
  const browser = await launchChromium();
  try {
    const a = await newPage(browser, { user: host, viewport: { width: 390, height: 844 } });
    const b = await newPage(browser, { user: peer, viewport: { width: 390, height: 844 } });
    a.on("pageerror", (e) => console.error("[pageerror A]", e.message));
    await joinViaUI(a, roomId); await joinViaUI(b, roomId);
    await openMic(a); await openMic(b);
    await a.waitForFunction(() => window.__sfu.remoteStreams.size >= 1, { timeout: 15000 });
    await sleep(600);
    await clickButton(a, "测试", ".topbar");
    await a.waitForSelector(".diag-sec", { timeout: 8000 });
    await sleep(2600);
    // scroll diagnostics into view within the sheet
    await a.evaluate(() => document.querySelector(".diag-copy")?.scrollIntoView({ block: "center" }));
    await sleep(400);
    const layout = await a.evaluate(() => {
      const sec = document.querySelector(".diag-sec");
      const list = document.querySelector(".drawer-list");
      const copy = document.querySelector(".diag-copy");
      const dock = document.querySelector(".dock");
      const cr = copy?.getBoundingClientRect();
      const dr = dock?.getBoundingClientRect();
      const docOverflow = document.documentElement.scrollWidth > window.innerWidth + 1;
      return {
        secOverflowX: sec ? sec.scrollWidth > sec.clientWidth + 1 : null,
        listOverflowX: list ? list.scrollWidth > list.clientWidth + 1 : null,
        docOverflowX: docOverflow,
        copyInView: cr ? (cr.top >= 0 && cr.bottom <= window.innerHeight && cr.width > 0) : false,
        copyClearsDock: cr && dr ? cr.bottom <= dr.top + 1 : false,
        copyBox: cr ? { w: Math.round(cr.width), h: Math.round(cr.height), top: Math.round(cr.top), bottom: Math.round(cr.bottom) } : null,
        dockTop: dr ? Math.round(dr.top) : null,
        innerH: window.innerHeight
      };
    });
    console.error("[mobile layout]", JSON.stringify(layout));
    await a.screenshot({ path: "/tmp/diag-mobile.png" });
    const ok = layout.secOverflowX === false && layout.listOverflowX === false && !layout.docOverflowX && layout.copyInView && layout.copyClearsDock && layout.copyBox.h >= 44;
    console.log(JSON.stringify({ room: roomId, layout }, null, 2));
    console.log(ok ? "DIAG_MOBILE_PASS" : "DIAG_MOBILE_FAIL");
    if (!ok) process.exitCode = 1;
  } finally { clearTimeout(wd); await Promise.race([browser.close(), sleep(5000)]); cleanup(); }
}
main().catch((e) => { console.error("ERR", e.message); process.exit(1); });