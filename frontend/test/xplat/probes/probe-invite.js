/* P1 invite-entry gate (isolated stack :8180/:7200/:3100, db flow_cross_platform).
 * Verifies the rectified invite UX through the real UI, desktop + mobile:
 *  - a single always-accessible 「邀请」 entry in the topbar (no permanent number marketing card)
 *  - the alone state is a restrained waiting card (no copy-invite button stacked on it)
 *  - clicking the entry reveals meeting number + invite link + copy actions in a dialog
 *  - copy writes the correct value to the clipboard and gives concise feedback (toast + 已复制)
 *  - dialog closes via X / Escape / scrim; keyboard 'i' reopens; no duplicate invite affordances
 *  - mobile (375x812, touch): entry visible & tappable, dialog fits, no horizontal overflow
 * Clipboard writeText is instrumented (records value AND performs the real write) so the
 * assertion is on what the app actually copies, not a loose stub. Evidence: evidence/invite.json. */
const path = require("path");
const fs = require("fs");
const X = path.resolve(__dirname, "..");
const { ensureBackend, startStack, BASE, SFU_PORT, log } = require(path.join(X, "lib/stack"));
const { launchChromium, newPage, joinViaUI } = require(path.join(X, "lib/page"));
const { makeUser, makeRoom } = require(path.join(X, "../e2e/helpers"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const EVIDENCE = path.join(X, "evidence");

const results = {};
function check(name, ok, detail) { results[name] = !!ok; console.error(`${ok ? "PASS" : "FAIL"} ${name}${detail ? " :: " + detail : ""}`); }

// Record every clipboard write while still performing it (real write, granted permission).
const CLIPBOARD_SHIM = () => {
  const c = navigator.clipboard; if (!c || !c.writeText) return;
  const orig = c.writeText.bind(c);
  window.__lastCopy = null;
  c.writeText = (t) => { window.__lastCopy = String(t); return orig(t); };
};

const digits = (s) => String(s || "").replace(/\D/g, "");
const visible = (page, sel) => page.evaluate((s) => {
  const el = document.querySelector(s); if (!el) return false;
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0 && el.offsetParent !== null;
}, sel);
const clickSel = (page, sel) => page.evaluate((s) => { const el = document.querySelector(s); if (el) { el.click(); return true; } return false; }, sel);
const clickCopy = (page, idx) => page.evaluate((i) => { const b = document.querySelectorAll(".ir-copy")[i]; if (b) { b.click(); return true; } return false; }, idx);
const copyLabel = (page, idx) => page.evaluate((i) => document.querySelectorAll(".ir-copy")[i]?.textContent.trim(), idx);
const toastText = (page) => page.evaluate(() => [...document.querySelectorAll(".fb-toast .fb-msg")].map((x) => x.textContent).join("|"));
const lastCopy = (page) => page.evaluate(() => window.__lastCopy);
const dialogState = (page) => page.evaluate(() => {
  const d = document.querySelector(".invite-dialog");
  const ov = document.querySelector(".invite-overlay");
  const num = document.querySelector(".ir-value.mono")?.textContent || "";
  const link = document.querySelector(".ir-value.link")?.textContent || "";
  const copies = [...document.querySelectorAll(".ir-copy")].map((b) => b.textContent.trim());
  const r = d?.getBoundingClientRect();
  const o = ov?.getBoundingClientRect();
  return {
    open: !!d, num, link, copies,
    rect: r ? { top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), right: Math.round(r.right), h: Math.round(r.height) } : null,
    overlay: o ? { top: Math.round(o.top), bottom: Math.round(o.bottom), h: Math.round(o.height) } : null,
    vp: { innerW: window.innerWidth, innerH: window.innerHeight, vvh: getComputedStyle(document.documentElement).getPropertyValue("--vvh").trim(), docH: document.documentElement.clientHeight },
    fits: r ? (r.left >= -1 && r.right <= window.innerWidth + 1 && r.top >= -1 && r.bottom <= window.innerHeight + 1) : false,
    overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
  };
});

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
  if (await stackUp()) log("reusing stack"); else ({ cleanup } = await startStack());
  const wd = setTimeout(() => { console.error("WATCHDOG 120s"); console.log(JSON.stringify(results)); cleanup(); process.exit(2); }, 120000); wd.unref?.();
  const host = await makeUser("iv-host");
  const room = await makeRoom(host.token, "invite entry gate"); // open mode -> connected, alone
  const report = { room };
  const browser = await launchChromium();
  const perms = ["microphone", "camera", "clipboard-read", "clipboard-write"];
  try {
    // ---------- desktop ----------
    const a = await newPage(browser, { user: host, viewport: { width: 1280, height: 900 }, permissions: perms });
    await a.addInitScript(CLIPBOARD_SHIM);
    a.on("pageerror", (e) => console.error("[pageerror A]", e.message));
    await joinViaUI(a, room);
    await a.waitForSelector(".invite-chip", { timeout: 8000 });

    check("invite-entry-visible", await visible(a, ".invite-chip"));
    const aria = await a.evaluate(() => document.querySelector(".invite-chip")?.getAttribute("aria-label"));
    check("invite-entry-labeled", aria === "邀请", `aria=${aria}`);
    // restrained waiting card: present, but no stacked copy-invite button / permanent number card
    const guide = await a.evaluate(() => ({
      guide: !!document.querySelector(".guide"),
      btnCopy: !!document.querySelector(".btn-copy"),
      rcValue: !!document.querySelector(".rc-value"),
      title: document.querySelector(".guide-title")?.textContent || "",
    }));
    report.guide = guide;
    check("guide-restrained", guide.guide && !guide.btnCopy && !guide.rcValue, JSON.stringify(guide));
    // before opening: the ONLY invite affordance is the chip (no duplicate copy buttons in the page)
    const preCopy = await a.evaluate(() => document.querySelectorAll(".ir-copy, .btn-copy").length);
    check("no-duplicate-invite", preCopy === 0, `copyButtons=${preCopy}`);

    // open dialog
    await clickSel(a, ".invite-chip");
    await a.waitForSelector(".invite-dialog", { timeout: 5000 });
    await sleep(250); // link resolves via loadPublicConfig
    const d1 = await dialogState(a);
    report.dialog = d1;
    check("dialog-opens", d1.open && d1.fits, JSON.stringify({ open: d1.open, fits: d1.fits }));
    check("dialog-shows-number", digits(d1.num) === String(room), `num=${d1.num} room=${room}`);
    check("dialog-shows-link", /^https?:\/\/.+\/meeting\/\d+$/.test(d1.link.trim()) && d1.link.includes(String(room)), `link=${d1.link}`);
    check("dialog-two-copies", d1.copies.length === 2, JSON.stringify(d1.copies));

    // copy number -> correct clipboard value + concise feedback
    await clickCopy(a, 0);
    await sleep(200);
    const numCopy = await lastCopy(a);
    const numToast = await toastText(a);
    const numBtn = await copyLabel(a, 0);
    check("copy-number-correct", numCopy === String(room), `copied=${numCopy}`);
    check("copy-number-feedback", numToast.includes("会议号已复制") && numBtn === "已复制", `toast=${numToast} btn=${numBtn}`);

    // copy link -> correct clipboard value + feedback
    await clickCopy(a, 1);
    await sleep(200);
    const linkCopy = await lastCopy(a);
    const linkToast = await toastText(a);
    check("copy-link-correct", !!linkCopy && linkCopy.includes(`/meeting/${room}`), `copied=${linkCopy}`);
    check("copy-link-feedback", linkToast.includes("邀请链接已复制"), `toast=${linkToast}`);
    report.copies = { numCopy, linkCopy };

    // close via X
    await clickSel(a, ".invite-x");
    await sleep(200);
    check("close-via-x", !(await visible(a, ".invite-dialog")));
    // reopen via keyboard 'i'
    await a.keyboard.press("i");
    await sleep(250);
    check("keyboard-i-opens", await visible(a, ".invite-dialog"));
    // close via Escape
    await a.keyboard.press("Escape");
    await sleep(200);
    check("escape-closes", !(await visible(a, ".invite-dialog")));
    // reopen + scrim click closes
    await clickSel(a, ".invite-chip");
    await a.waitForSelector(".invite-dialog", { timeout: 4000 });
    await a.evaluate(() => {
      const ov = document.querySelector(".invite-overlay");
      const r = ov.getBoundingClientRect();
      ov.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: r.left + 4, clientY: r.top + 4 }));
    });
    await sleep(200);
    check("scrim-closes", !(await visible(a, ".invite-dialog")));

    // ---------- mobile (375x812, touch) ----------
    const m = await newPage(browser, { user: host, viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true, permissions: perms });
    await m.addInitScript(CLIPBOARD_SHIM);
    m.on("pageerror", (e) => console.error("[pageerror M]", e.message));
    await joinViaUI(m, room);
    await m.waitForSelector(".invite-chip", { timeout: 8000 });
    const chipBox = await m.evaluate(() => {
      const el = document.querySelector(".invite-chip"); const r = el.getBoundingClientRect();
      return { w: Math.round(r.width), h: Math.round(r.height), right: Math.round(r.right), within: r.right <= window.innerWidth + 1 && r.left >= -1 };
    });
    report.mobileChip = chipBox;
    check("mobile-entry-visible", chipBox.w > 0 && chipBox.h > 0 && chipBox.within, JSON.stringify(chipBox));
    await clickSel(m, ".invite-chip");
    await m.waitForSelector(".invite-dialog", { timeout: 5000 });
    await sleep(450);
    const dm = await dialogState(m);
    report.mobileDialog = dm;
    check("mobile-dialog-fits", dm.open && dm.fits && !dm.overflow, JSON.stringify({ fits: dm.fits, overflow: dm.overflow }));
    await clickCopy(m, 0);
    await sleep(200);
    const mCopy = await lastCopy(m);
    check("mobile-copy-works", mCopy === String(room), `copied=${mCopy}`);
    // mobile topbar must not overflow with the entry present
    const mOverflow = await m.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    check("mobile-no-overflow", !mOverflow, `scrollOverflow=${mOverflow}`);

    const allOk = Object.values(results).every(Boolean);
    report.ok = allOk;
    fs.writeFileSync(path.join(EVIDENCE, "invite.json"), JSON.stringify({ at: new Date().toISOString(), results, report }, null, 2));
    console.log(JSON.stringify(results, null, 2));
    console.log(allOk ? "INVITE_PASS" : "INVITE_FAIL");
    if (!allOk) process.exitCode = 1;
  } catch (e) {
    console.error("ERR", e.stack || e.message);
    fs.writeFileSync(path.join(EVIDENCE, "invite.json"), JSON.stringify({ at: new Date().toISOString(), results, report, error: e.message }, null, 2));
    process.exitCode = 1;
  } finally {
    clearTimeout(wd);
    await Promise.race([browser.close(), sleep(5000)]);
    cleanup();
  }
}
main().catch((e) => { console.error("ERR", e.message); process.exit(1); });