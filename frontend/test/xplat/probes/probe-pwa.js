/* Commit 8 PWA gate (prod build via vite preview :4173).
 * Verifies the SAFETY properties of a real-time meeting PWA:
 *  - manifest valid + icons reachable
 *  - SW registers in prod, controls page; dev does NOT register
 *  - offline: app shell boots from cache; API is NOT cached (bypass)
 *  - cache holds only shell + static, never /api /sfu /ws
 *  - update is user-triggered: new SW -> banner on home -> click 刷新 -> reload -> new version
 *  - meeting-safe: update banner hidden on /meeting/* even when an update is pending
 *  - iOS Safari: add-to-home-screen hint renders (no beforeinstallprompt on iOS)
 */
const fs = require("fs");
const path = require("path");
const X = path.resolve(__dirname, "..");
const { launchChromium, AUDIO_SHIM, seedAuth } = require(path.join(X, "lib/page"));
const { ensureBackend, startStack, startPreview, BASE, PREVIEW, SFU_PORT, log } = require(path.join(X, "lib/stack"));
const { makeUser, makeRoom } = require(path.join(X, "../e2e/helpers"));
const DEV = BASE;
const DIST_SW = path.join(X, "../../dist/sw.js");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = {};
function check(name, ok, detail) { results[name] = ok; console.error(`${ok ? "PASS" : "FAIL"} ${name}${detail ? " :: " + detail : ""}`); }
async function stackUp() {
  try {
    const a = await fetch(`http://localhost:${SFU_PORT}/health`, { signal: AbortSignal.timeout(2000) });
    const b = await fetch(BASE + "/", { signal: AbortSignal.timeout(2000) });
    return a.ok && (b.ok || b.status === 404);
  } catch (_) { return false; }
}

async function main() {
  const wd = setTimeout(() => { console.error("WATCHDOG 180s"); console.log(JSON.stringify(results)); process.exit(2); }, 180000); wd.unref?.();
  let stackCleanup = () => {}, previewCleanup = () => {}, browser = null, originalSw = null;
  try {
    await ensureBackend();
    if (await stackUp()) log("reusing running SFU+vite");
    else ({ cleanup: stackCleanup } = await startStack());
    ({ cleanup: previewCleanup } = await startPreview()); // vite build → dist，再起 preview :4173
    originalSw = fs.readFileSync(DIST_SW, "utf8");
    const host = await makeUser("pwa-host");
    const roomId = await makeRoom(host.token, "pwa gate");
    browser = await launchChromium();
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    await ctx.addInitScript(AUDIO_SHIM);
    const page = await ctx.newPage();
    const errs = [];
    page.on("pageerror", (e) => errs.push(e.message));

    // --- manifest + icons ---
    await page.goto(PREVIEW + "/", { waitUntil: "networkidle" });
    const manifest = await page.evaluate(async () => {
      const link = document.querySelector('link[rel="manifest"]');
      if (!link) return null;
      const r = await fetch(link.href); return r.ok ? r.json() : null;
    });
    check("manifest", !!manifest && manifest.name && manifest.short_name === "Flow" && manifest.display === "standalone" &&
      manifest.start_url === "/" && manifest.scope === "/" && Array.isArray(manifest.icons) && manifest.icons.length >= 3,
      manifest ? `${manifest.name} / ${manifest.icons.length} icons` : "missing");
    const icons = await page.evaluate(async () => {
      const out = [];
      for (const p of ["/icons/icon-192.png", "/icons/icon-512.png", "/icons/maskable-512.png", "/icons/apple-touch-icon.png"]) {
        const r = await fetch(p); out.push({ p, ok: r.ok, ct: r.headers.get("content-type") });
      }
      const apple = document.querySelector('link[rel="apple-touch-icon"]');
      return { out, apple: !!apple };
    });
    check("icons", icons.apple && icons.out.every((i) => i.ok && /image\/png/.test(i.ct)), JSON.stringify(icons.out.map(i => i.p + ":" + i.ok)));

    // --- SW registers in prod + controls after reload ---
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.reload({ waitUntil: "networkidle" });
    await sleep(600);
    const controlled = await page.evaluate(() => !!navigator.serviceWorker.controller);
    check("sw-control", controlled, controlled ? "controller present" : "no controller");

    // --- cache contents: shell + static, never realtime ---
    const cacheInfo = await page.evaluate(async () => {
      const keys = await caches.keys();
      const shellKey = keys.find((k) => k.startsWith("flow-"));
      if (!shellKey) return { keys, entries: [] };
      const c = await caches.open(shellKey);
      const reqs = await c.keys();
      return { keys, entries: reqs.map((r) => new URL(r.url).pathname) };
    });
    const hasShell = cacheInfo.entries.some((p) => p === "/" || p === "/index.html");
    const hasAsset = cacheInfo.entries.some((p) => p.startsWith("/assets/"));
    const noRealtime = cacheInfo.entries.every((p) => !p.startsWith("/api") && !p.startsWith("/sfu") && !p.startsWith("/ws"));
    check("cache-shell", hasShell && hasAsset, `${cacheInfo.entries.length} entries, shell=${hasShell} asset=${hasAsset}`);
    check("cache-no-realtime", noRealtime, cacheInfo.entries.filter(p => /api|sfu|ws/.test(p)).join(",") || "clean");

    // --- offline: shell boots, API bypassed (not served from cache) ---
    await ctx.setOffline(true);
    await page.reload({ waitUntil: "domcontentloaded" });
    await sleep(1200);
    const offline = await page.evaluate(async () => {
      const shellBooted = !!document.querySelector(".home, .wordmark, #app .stage");
      let apiFromCache = false;
      try { const r = await fetch("/api/health"); apiFromCache = r.ok; } catch (_) { apiFromCache = false; }
      return { shellBooted, apiFromCache, appHtml: (document.querySelector("#app")?.innerHTML || "").length };
    });
    check("offline-shell", offline.shellBooted && offline.appHtml > 200, `booted=${offline.shellBooted} html=${offline.appHtml}`);
    check("offline-api-bypass", !offline.apiFromCache, offline.apiFromCache ? "API SERVED FROM CACHE (BAD)" : "API not cached, fails offline as expected");
    await ctx.setOffline(false);
    await page.reload({ waitUntil: "networkidle" });
    await sleep(500);

    // --- dev does NOT register SW ---
    const devPage = await ctx.newPage();
    await devPage.goto(DEV + "/", { waitUntil: "networkidle" });
    await sleep(800);
    const devReg = await devPage.evaluate(async () => {
      const regs = await navigator.serviceWorker.getRegistrations();
      return { count: regs.length, controller: !!navigator.serviceWorker.controller };
    });
    check("dev-no-sw", devReg.count === 0 && !devReg.controller, JSON.stringify(devReg));
    await devPage.close();

    // --- update flow: bump SW to v2, detect, gate by route, user-apply ---
    fs.writeFileSync(DIST_SW, originalSw.replace("flow-shell-v1", "flow-shell-v2").replace("const VERSION", "const VERSION /* v2 test */"));
    await page.evaluate(async () => { const r = await navigator.serviceWorker.getRegistration(); await r.update(); });
    await page.waitForSelector(".pwa-update", { timeout: 10000 });
    const bannerText = await page.evaluate(() => document.querySelector(".pwa-update")?.textContent || "");
    check("update-banner-home", /新版本已就绪/.test(bannerText) && /刷新/.test(bannerText), bannerText.trim());

    // meeting-safe: pending update must NOT show on a real /meeting/* route
    await seedAuth(page, host);
    await page.goto(PREVIEW + "/meeting/" + roomId, { waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => location.pathname.startsWith("/meeting/"), { timeout: 10000 });
    await sleep(1500);
    const onMeeting = await page.evaluate(() => ({
      path: location.pathname,
      banner: !!document.querySelector(".pwa-update")
    }));
    check("update-gated-in-meeting", onMeeting.path.startsWith("/meeting") && !onMeeting.banner, `path=${onMeeting.path} banner=${onMeeting.banner}`);

    // back home -> banner reappears (update still pending)
    await page.goto(PREVIEW + "/", { waitUntil: "networkidle" });
    await page.waitForSelector(".pwa-update", { timeout: 8000 });
    check("update-banner-returns-home", true, "banner visible again after leaving meeting");

    // user clicks 刷新 -> reload -> v2 active, old cache purged
    await page.evaluate(() => [...document.querySelectorAll(".pwa-update button")].find((b) => b.textContent.trim() === "刷新")?.click());
    await page.waitForFunction(() => !document.querySelector(".pwa-update"), { timeout: 10000 }).catch(() => {});
    await sleep(1500);
    const afterUpdate = await page.evaluate(async () => {
      const keys = await caches.keys();
      return { keys, controller: !!navigator.serviceWorker.controller };
    });
    check("update-applied", afterUpdate.keys.includes("flow-shell-v2") && !afterUpdate.keys.includes("flow-shell-v1") && afterUpdate.controller,
      JSON.stringify(afterUpdate.keys));

    // --- iOS Safari add-to-home hint ---
    const iosCtx = await browser.newContext({
      viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
      userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1"
    });
    const iosPage = await iosCtx.newPage();
    await iosPage.goto(PREVIEW + "/", { waitUntil: "networkidle" });
    await sleep(700);
    const ios = await iosPage.evaluate(() => {
      const chip = document.querySelector(".pwa-install");
      return { present: !!chip, text: chip?.textContent || "", standalone: window.matchMedia("(display-mode: standalone)").matches };
    });
    check("ios-install-hint", ios.present && /添加到主屏幕/.test(ios.text), ios.text.trim().slice(0, 60));
    await iosCtx.close();

    check("no-page-errors", errs.length === 0, errs.slice(0, 3).join(" | ") || "clean");

    const allOk = Object.values(results).every(Boolean);
    console.log(JSON.stringify(results, null, 2));
    console.log(allOk ? "PWA_PASS" : "PWA_FAIL");
    if (!allOk) process.exitCode = 1;
  } finally {
    if (originalSw != null) { try { fs.writeFileSync(DIST_SW, originalSw); } catch (_) {} } // restore dist sw.js
    clearTimeout(wd);
    if (browser) await Promise.race([browser.close(), sleep(5000)]);
    previewCleanup();
    stackCleanup();
  }
}
main().catch((e) => { console.error("ERR", e.message); process.exit(1); });