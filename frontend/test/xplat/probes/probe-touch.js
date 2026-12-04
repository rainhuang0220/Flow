/* Commit 4 probe: touch annotation hardening + bottom-sheet drag-to-dismiss.
 * Real CDP touch pointers (pointerType touch, isPrimary, active capture).
 * Display-capture shim = canvas.captureStream (only the capture device is faked;
 * WebRTC/SFU/renegotiation stay real). Audio shim from lib/page.js. */
const path = require("path");
const X = path.resolve(__dirname, "..");
const { ensureBackend, startStack, BASE, SFU_PORT, log } = require(path.join(X, "lib/stack"));
const { launchChromium, newPage, joinViaUI, clickButton } = require(path.join(X, "lib/page"));
const { makeUser, makeRoom } = require(path.join(X, "../e2e/helpers"));

const DISPLAY_SHIM = () => {
  const md = navigator.mediaDevices;
  if (!md) return;
  md.getDisplayMedia = async () => {
    const c = document.createElement("canvas"); c.width = 640; c.height = 360;
    const g = c.getContext("2d");
    let t = 0;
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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  // wait for detached backend to boot
  const deadline = Date.now() + 90000;
  let up = false;
  while (Date.now() < deadline) {
    try { const r = await fetch("http://localhost:8080/api/health", { signal: AbortSignal.timeout(2000) }); if (r.ok) { up = true; break; } } catch (_) {}
    await sleep(1500);
  }
  if (!up) throw new Error("backend did not boot in 90s");
  await ensureBackend();
  let cleanup = () => {};
  if (await stackUp()) log("reusing running SFU+vite");
  else ({ cleanup } = await startStack());
  const watchdog = setTimeout(() => { console.error("WATCHDOG 120s"); cleanup(); process.exit(2); }, 120000);
  watchdog.unref?.();
  const host = await makeUser("xt-host");
  const roomId = await makeRoom(host.token, "xplat touch gate");
  log(`room=${roomId}`);

  const browser = await launchChromium();
  const page = await newPage(browser, { user: host, viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  await page.addInitScript(DISPLAY_SHIM);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const cdp = await page.context().newCDPSession(page);
  const touch = (type, x, y) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" || type === "touchCancel" ? [] : [{ x, y }] });

  const out = { room: roomId, viewport: "390x844", hasTouch: true, isMobile: true };
  try {
    await joinViaUI(page, roomId);
    out.coarse = await page.evaluate(() => matchMedia("(pointer: coarse)").matches);

    // ---- A. bottom-sheet drag-to-dismiss ----
    await clickButton(page, "参与者 1", ".tb-right"); // topbar 参与者 text-btn
    await page.waitForSelector(".drawer.open", { timeout: 5000 });
    await sleep(320); // let the 250ms open transition settle before measuring
    const grip = await page.locator(".drawer-grip").boundingBox();
    if (!grip) throw new Error("grip not visible on compact");
    const gx = Math.round(grip.x + grip.width / 2), gy = Math.round(grip.y + grip.height / 2);

    // A1: short drag (<80) -> snap back, stays open
    await touch("touchStart", gx, gy);
    await touch("touchMove", gx, gy + 30);
    const midTransform = await page.evaluate(() => getComputedStyle(document.querySelector(".drawer")).transform);
    await touch("touchEnd", gx, gy + 30);
    await sleep(350);
    out.shortDrag = { midTransform, stillOpen: await page.evaluate(() => document.querySelector(".drawer").classList.contains("open")) };

    // A2: long drag (>80) -> dismiss
    await sleep(320);
    const grip2 = await page.locator(".drawer-grip").boundingBox();
    const gx2 = Math.round(grip2.x + grip2.width / 2), gy2 = Math.round(grip2.y + grip2.height / 2);
    await touch("touchStart", gx2, gy2);
    for (let d = 30; d <= 150; d += 30) await touch("touchMove", gx2, gy2 + d);
    await touch("touchEnd", gx2, gy2 + 150);
    await sleep(350);
    out.longDrag = { closed: await page.evaluate(() => !document.querySelector(".drawer").classList.contains("open")) };

    // ---- B. touch annotation ----
    // start screen share via dock aria-label
    await page.evaluate(() => { document.querySelector('[aria-label="屏幕共享"]').click(); });
    await page.waitForSelector(".tile.screen .anno-cv", { timeout: 10000 });
    await page.evaluate(() => { document.querySelector('[aria-label="互动批注"]').click(); });
    await page.waitForFunction(() => { const c = document.querySelector(".tile.screen .anno-cv"); return c && getComputedStyle(c).pointerEvents === "auto"; }, { timeout: 5000 });
    await sleep(200);

    // spy broadcast + count canvas pointerdown hits (diagnose toolbar interception)
    await page.evaluate(() => {
      window.__annoCalls = []; const o = window.__sfu.broadcast.bind(window.__sfu);
      window.__sfu.broadcast = (t, d) => { window.__annoCalls.push({ t, d }); return o(t, d); };
      window.__cvHits = 0;
      document.querySelector(".tile.screen .anno-cv").addEventListener("pointerdown", () => { window.__cvHits++; });
    });

    const cv = await page.locator(".tile.screen .anno-cv").boundingBox();
    out.cvBox = { x: Math.round(cv.x), y: Math.round(cv.y), w: Math.round(cv.width), h: Math.round(cv.height) };
    // start well below the top-left toolbar overlay, mid-tile
    const sx = Math.round(cv.x + cv.width * 0.5), sy = Math.round(cv.y + cv.height * 0.55);
    await touch("touchStart", sx, sy);
    for (let i = 1; i <= 8; i++) await touch("touchMove", sx + i * 10, sy + i * 4);
    await touch("touchEnd", sx + 80, sy + 32);
    await sleep(250);
    const stroke = await page.evaluate(() => {
      const calls = window.__annoCalls.map((c) => c.t);
      const c = document.querySelector(".tile.screen .anno-cv");
      const g = c.getContext("2d");
      const d = g.getImageData(0, 0, c.width, c.height).data;
      let painted = 0; for (let i = 3; i < d.length; i += 4) if (d[i] > 0) painted++;
      return { calls, painted, hits: window.__cvHits, points: (window.__annoCalls.find((x) => x.t === "anno-points")?.d?.points?.length) || 0 };
    });
    out.stroke = stroke;

    // B2: pointercancel must finalize stroke and reset drawing (next touch starts fresh)
    const cy = Math.round(cv.y + cv.height * 0.78);
    await page.evaluate(() => { window.__annoCalls = []; });
    await touch("touchStart", sx, cy);
    await touch("touchMove", sx + 30, cy + 8);
    await touch("touchCancel", sx + 30, cy + 8);
    await sleep(150);
    const afterCancel = await page.evaluate(() => window.__annoCalls.map((c) => c.t));
    await page.evaluate(() => { window.__annoCalls = []; });
    await touch("touchStart", sx, cy);
    await touch("touchMove", sx + 20, cy + 6);
    await touch("touchEnd", sx + 20, cy + 6);
    await sleep(150);
    const afterRestart = await page.evaluate(() => window.__annoCalls.map((c) => c.t));
    out.cancel = { afterCancel, afterRestart };

    // B3: color hit areas
    out.colorBoxes = await page.evaluate(() => [...document.querySelectorAll(".anno-color")].map((b) => { const r = b.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height) }; }));
    out.toolBoxes = await page.evaluate(() => [...document.querySelectorAll(".anno-tool")].map((b) => { const r = b.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height) }; }));

    out.pageerrors = errors;
    console.log(JSON.stringify(out, null, 2));

    const pass =
      out.shortDrag.stillOpen === true &&
      out.longDrag.closed === true &&
      stroke.calls.includes("anno-start") && stroke.calls.includes("anno-end") && stroke.painted > 0 &&
      afterCancel.includes("anno-end") && afterRestart.includes("anno-start") &&
      (!out.coarse || out.colorBoxes.every((b) => b.w >= 44 && b.h >= 44)) &&
      errors.length === 0;
    console.log(pass ? "TOUCH_PASS" : "TOUCH_FAIL");
    process.exitCode = pass ? 0 : 1;
  } catch (e) {
    console.log("PROBE_ERROR", e.message, JSON.stringify(out));
    process.exitCode = 1;
  } finally {
    await Promise.race([browser.close(), sleep(5000)]);
    cleanup();
    clearTimeout(watchdog);
  }
}
main();