/* Cross-engine × cross-size layout/rendering gate (no CDP; Chromium + WebKit).
 * Single host joins via HomePage UI; asserts render integrity at the given size:
 * no page errors, ON AIR + connected, no horizontal overflow, dock visible &
 * inside viewport (>=44px touch targets on touch cells), test drawer opens inside
 * viewport with the diagnostics panel, stage tile present, drawer closes.
 * Args: --engine=chromium|webkit --w= --h= --mobile --touch --label=
 * Evidence: evidence/layout-<label>.json. exit 0 = pass. */
const fs = require("fs");
const path = require("path");
const X = path.resolve(__dirname, "..");
const { ensureBackend, startStack, BASE, SFU_PORT, log } = require(path.join(X, "lib/stack"));
const { launchChromium, launchWebkit, newPage, joinViaUI, clickButton } = require(path.join(X, "lib/page"));
const { makeUser, makeRoom } = require(path.join(X, "../e2e/helpers"));
const EVIDENCE = path.join(X, "evidence");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const arg = (k, d) => { const a = process.argv.find((x) => x.startsWith(`--${k}=`)); return a ? a.slice(k.length + 3) : d; };
const engine = arg("engine", "chromium");
const W = +arg("w", "1280"), H = +arg("h", "900");
const mobile = process.argv.includes("--mobile");
const touch = process.argv.includes("--touch") || mobile;
const label = arg("label", `${engine}-${W}x${H}`);

async function stackUp() {
  try {
    const a = await fetch(`http://localhost:${SFU_PORT}/health`, { signal: AbortSignal.timeout(2000) });
    const b = await fetch(BASE + "/", { signal: AbortSignal.timeout(2000) });
    return a.ok && (b.ok || b.status === 404);
  } catch (_) { return false; }
}

async function main() {
  fs.mkdirSync(EVIDENCE, { recursive: true });
  await ensureBackend();
  let cleanup = () => {};
  if (await stackUp()) log(`reusing (${label})`); else ({ cleanup } = await startStack());
  const watchdog = setTimeout(() => { console.error(`[layout ${label}] WATCHDOG 90s`); cleanup(); process.exit(2); }, 90000); watchdog.unref?.();
  const browser = await (engine === "webkit" ? launchWebkit() : launchChromium());
  const host = await makeUser(`lay-${engine}`);
  const roomId = await makeRoom(host.token, `layout ${label}`);
  const ctxOpts = { viewport: { width: W, height: H } };
  if (touch) ctxOpts.hasTouch = true;
  if (mobile && engine === "chromium") ctxOpts.isMobile = true;
  const page = await newPage(browser, { user: host, ...ctxOpts });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const out = { label, engine, viewport: `${W}x${H}`, mobile, touch, room: roomId };
  const save = () => fs.writeFileSync(path.join(EVIDENCE, `layout-${label}.json`), JSON.stringify(out, null, 2));
  try {
    await joinViaUI(page, roomId);
    out.joined = await page.evaluate(() => ({
      onair: !!document.querySelector(".onair-dot"),
      roomChip: document.querySelector(".room-chip .rc-value")?.textContent || "",
      conn: window.__sfu.pc.connectionState,
    }));
    out.overflow = await page.evaluate(() => {
      const de = document.documentElement; const bad = [];
      if (de.scrollWidth > window.innerWidth + 1) {
        document.querySelectorAll("body *").forEach((el) => {
          const r = el.getBoundingClientRect();
          if (r.width > 0 && r.right > window.innerWidth + 1) bad.push({ tag: el.tagName, cls: String(el.className || "").slice(0, 36), right: Math.round(r.right) });
        });
      }
      return { scrollWidth: de.scrollWidth, innerWidth: window.innerWidth, offenders: bad.slice(0, 6) };
    });
    out.dock = await page.evaluate(() => {
      const dw = document.querySelector(".dock-wrap"); const r = dw.getBoundingClientRect();
      const btns = [...document.querySelectorAll(".dock-btn")].map((b) => { const q = b.getBoundingClientRect(); return { w: Math.round(q.width), h: Math.round(q.height), label: b.getAttribute("aria-label"), visible: q.width > 0 && q.height > 0 }; });
      return { visible: r.width > 0 && r.height > 0, bottom: Math.round(r.bottom), right: Math.round(r.right), withinViewport: r.bottom <= window.innerHeight + 1 && r.right <= window.innerWidth + 1, btns };
    });
    await clickButton(page, "测试", ".tb-right");
    await page.waitForSelector(".drawer.open", { timeout: 5000 });
    await sleep(340);
    out.drawer = await page.evaluate(() => {
      const d = document.querySelector(".drawer"); const r = d.getBoundingClientRect();
      return { open: d.classList.contains("open"), left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top), bottom: Math.round(r.bottom), width: Math.round(r.width), withinViewport: r.right <= window.innerWidth + 1 && r.bottom <= window.innerHeight + 1 && r.left >= -1, bottomSheet: r.width >= window.innerWidth - 2, diag: !!document.querySelector(".diag-sec") };
    });
    out.stage = await page.evaluate(() => ({ tiles: document.querySelectorAll(".stage .tile").length }));
    await page.evaluate(() => document.querySelector(".drawer-close")?.click());
    await sleep(320);
    out.drawerClosed = await page.evaluate(() => !document.querySelector(".drawer").classList.contains("open"));
    out.pageerrors = errors;

    const visibleBtns = out.dock.btns.filter((b) => b.visible);
    const dockTouchOk = visibleBtns.length >= 2 && (!touch || visibleBtns.every((b) => b.w >= 43 && b.h >= 43));
    out.checks = {
      joined: out.joined.onair && out.joined.conn === "connected",
      noOverflow: out.overflow.scrollWidth <= out.overflow.innerWidth + 1,
      dockVisible: out.dock.visible && out.dock.withinViewport,
      dockTouch: dockTouchOk,
      drawerOpen: out.drawer.open && out.drawer.withinViewport && out.drawer.diag,
      stage: out.stage.tiles >= 1,
      drawerClosed: out.drawerClosed,
      noErrors: errors.length === 0,
    };
    out.pass = Object.values(out.checks).every(Boolean);
    save();
    console.log(JSON.stringify(out.checks), `dockVisible=${visibleBtns.length}`, `drawerW=${out.drawer.width}`, `scrollW=${out.overflow.scrollWidth}/${out.overflow.innerWidth}`);
    console.log(out.pass ? "LAYOUT_PASS" : "LAYOUT_FAIL");
    process.exitCode = out.pass ? 0 : 1;
  } catch (e) {
    out.error = e.message; out.pass = false; save();
    console.log("PROBE_ERROR", e.message);
    process.exitCode = 1;
  } finally {
    await Promise.race([browser.close(), sleep(5000)]);
    cleanup();
    clearTimeout(watchdog);
  }
}
main();