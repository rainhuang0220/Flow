/* Dual-mode UX gate (isolated stack :8180/:7200/:3100, db flow_cross_platform).
 * Verifies the CLIENT dual-mode experience through the real UI:
 *  - HomePage create dialog offers 自由讨论 / 主持会议 picker; selecting 主持会议
 *    creates a hosted room (mode-chip 主持会议), selecting 自由讨论 an open room.
 *  - In-meeting host drawer exposes a 会议模式 entry (no rejoin, same page).
 *  - Runtime switch is wired to POST /meeting/{id}/mode. That endpoint is NOT yet
 *    implemented by the backend (proposed contract, pending Grok): the client must
 *    surface the server error honestly and leave the mode unchanged — never silently
 *    pretend the switch succeeded. This probe asserts that honest-failure behavior.
 * Evidence: evidence/mode-switch.json. */
const path = require("path");
const fs = require("fs");
const X = path.resolve(__dirname, "..");
const { ensureBackend, startStack, BASE, SFU_PORT } = require(path.join(X, "lib/stack"));
const { launchChromium, newPage, clickButton } = require(path.join(X, "lib/page"));
const { makeUser } = require(path.join(X, "../e2e/helpers"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const EVIDENCE = path.join(X, "evidence");

const results = {};
function check(name, ok, detail) { results[name] = !!ok; console.error(`${ok ? "PASS" : "FAIL"} ${name}${detail ? " :: " + detail : ""}`); }

async function stackUp() {
  try {
    const a = await fetch(`http://localhost:${SFU_PORT}/health`, { signal: AbortSignal.timeout(2000) });
    const b = await fetch(BASE + "/", { signal: AbortSignal.timeout(2000) });
    return a.ok && (b.ok || b.status === 404);
  } catch (_) { return false; }
}

const modeChip = (page) => page.evaluate(() => document.querySelector(".mode-chip")?.textContent?.trim() || null);
const clickModeCard = (page, name) => page.evaluate((n) => {
  const c = [...document.querySelectorAll(".mode-card")].find((x) => x.textContent.includes(n));
  if (c) { c.click(); return true; } return false;
}, name);

async function createViaUI(page, modeName) {
  await page.goto(BASE + "/", { waitUntil: "domcontentloaded" });
  await page.waitForSelector('[data-testid="room-id-input"]', { timeout: 15000 });
  await clickButton(page, "创建新会议", ".actions");
  await page.waitForSelector(".mode-pick", { timeout: 8000 });
  const cards = await page.evaluate(() => [...document.querySelectorAll(".mode-card")].map((c) => c.textContent.trim()));
  await clickModeCard(page, modeName);
  const checked = await page.evaluate((n) => {
    const c = [...document.querySelectorAll(".mode-card")].find((x) => x.textContent.includes(n));
    return c?.getAttribute("aria-checked");
  }, modeName);
  await clickButton(page, "创建", ".create-actions");
  await page.waitForFunction(() => location.pathname.startsWith("/meeting/"), null, { timeout: 20000, polling: 300 });
  const roomId = await page.evaluate(() => location.pathname.split("/meeting/")[1]);
  await page.waitForFunction(() => !!window.__sfu?.localPeerId, null, { timeout: 25000, polling: 300 });
  await sleep(800);
  return { roomId, cards, checked };
}

async function main() {
  await ensureBackend();
  let cleanup = () => {};
  if (await stackUp()) console.error("[xplat] reusing stack"); else ({ cleanup } = await startStack());
  const host = await makeUser("ms-host");
  const wd = setTimeout(() => { console.error("WATCHDOG 90s"); cleanup(); process.exit(2); }, 90000); wd.unref?.();
  const browser = await launchChromium();
  try {
    const a = await newPage(browser, { user: host });
    a.on("pageerror", (e) => console.error("[pageerror A]", e.message));

    // --- create hosted via the real picker ---
    const h = await createViaUI(a, "主持会议");
    check("mode-picker-present", h.cards.length === 2 && h.cards.some((c) => c.includes("自由讨论")) && h.cards.some((c) => c.includes("主持会议")), JSON.stringify(h.cards));
    check("picker-select-hosted", h.checked === "true", `aria-checked=${h.checked}`);
    check("create-hosted-chip", (await modeChip(a)) === "主持会议", `chip=${await modeChip(a)} room=${h.roomId}`);

    // --- in-meeting host mode entry (same page, no rejoin) ---
    await a.evaluate(() => { const b = [...document.querySelectorAll(".text-btn")].find((x) => x.textContent.includes("发言权")); b?.click(); });
    await a.waitForSelector(".mode-switch", { timeout: 8000 });
    const opts = await a.evaluate(() => [...document.querySelectorAll(".mode-opt")].map((o) => ({ t: o.textContent.trim(), on: o.classList.contains("on") })));
    check("host-mode-entry", opts.length === 2 && opts.find((o) => o.t === "主持会议")?.on === true, JSON.stringify(opts));
    const pathBefore = await a.evaluate(() => location.pathname);

    // --- runtime switch: backend endpoint not implemented -> honest error, mode unchanged ---
    await a.evaluate(() => { const o = [...document.querySelectorAll(".mode-opt")].find((x) => x.textContent.trim() === "自由讨论"); o?.click(); });
    let toastErr = null;
    try {
      await a.waitForSelector(".fb-toast.error", { timeout: 8000 });
      toastErr = await a.evaluate(() => document.querySelector(".fb-toast.error")?.textContent?.trim() || null);
    } catch (_) {}
    await sleep(600);
    const chipAfter = await modeChip(a);
    const pathAfter = await a.evaluate(() => location.pathname);
    check("runtime-switch-honest-failure", !!toastErr && chipAfter === "主持会议", `toast=${toastErr} chip=${chipAfter}`);
    check("switch-no-rejoin", pathBefore === pathAfter && pathAfter.startsWith("/meeting/"), `${pathBefore} -> ${pathAfter}`);

    // --- create open via picker: chip 自由讨论, no floor panel ---
    const o = await createViaUI(a, "自由讨论");
    check("create-open-chip", (await modeChip(a)) === "自由讨论", `chip=${await modeChip(a)} room=${o.roomId}`);
    const floorTab = await a.evaluate(() => [...document.querySelectorAll(".text-btn")].some((x) => x.textContent.includes("发言权")));
    check("open-no-floor-entry", floorTab === false, `floorTab=${floorTab}`);

    const ok = Object.values(results).every(Boolean);
    fs.mkdirSync(EVIDENCE, { recursive: true });
    fs.writeFileSync(path.join(EVIDENCE, "mode-switch.json"), JSON.stringify({ hostedRoom: h.roomId, openRoom: o.roomId, results }, null, 2));
    console.log(JSON.stringify(results, null, 2));
    console.log(ok ? "MODE_SWITCH_PASS" : "MODE_SWITCH_FAIL");
    if (!ok) process.exitCode = 1;
  } finally { clearTimeout(wd); await Promise.race([browser.close(), sleep(5000)]); cleanup(); }
}
main().catch((e) => { console.error("ERR", e.message); process.exit(1); });