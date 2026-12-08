/* P1 product walk — end-to-end acceptance in USER OPERATION ORDER (isolated stack).
 * Walks the real UI as a first-time user would and captures desktop + mobile key states:
 *   home → join → wait alone → invite → open mic → share → peer joins → watch →
 *   fullscreen → annotate → switch to hosted → host speaks → end-meeting confirm.
 * Each step records {step, ok, shot, note} into evidence/walk.json; PNGs land in
 * evidence/walk/. Permission-heavy flows (grant/revoke/transfer/reconnect) are covered
 * by the floor-control / host-grant / mode-switch gates; this walk is the visual +
 * user-order narrative. Real OS capture picker stays a manual gate (canvas shim here). */
const path = require("path");
const fs = require("fs");
const X = path.resolve(__dirname, "..");
const { ensureBackend, startStack, BASE, SFU_PORT, log } = require(path.join(X, "lib/stack"));
const { launchChromium, newPage, joinViaUI } = require(path.join(X, "lib/page"));
const { makeUser, makeRoom } = require(path.join(X, "../e2e/helpers"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const EVIDENCE = path.join(X, "evidence");
const SHOTS = path.join(EVIDENCE, "walk");

const DISPLAY_SHIM = () => {
  const md = navigator.mediaDevices; if (!md) return;
  md.getDisplayMedia = async () => {
    const c = document.createElement("canvas"); c.width = 960; c.height = 540;
    const g = c.getContext("2d"); let t = 0;
    const paint = () => {
      g.fillStyle = "#0f172a"; g.fillRect(0, 0, 960, 540);
      g.fillStyle = "#2563eb"; g.fillRect(60, 60, 840, 90);
      g.fillStyle = "#fff"; g.font = "bold 40px sans-serif"; g.fillText("Flow 屏幕共享 " + t, 90, 120);
      g.fillStyle = "#94a3b8"; g.font = "26px sans-serif"; g.fillText("演示内容 · 单层高清", 90, 220);
      g.fillStyle = "#16a34a"; g.fillRect(90, 280, 300, 160);
      g.fillStyle = "#d97706"; g.fillRect(430, 280, 300, 160);
    };
    paint(); setInterval(() => { t++; paint(); }, 250);
    return c.captureStream(15);
  };
};

const steps = [];
function step(name, ok, shot, note) { steps.push({ step: name, ok: !!ok, shot: shot || null, note: note || "" }); console.error(`${ok ? "OK  " : "BAD "} ${name}${note ? " :: " + note : ""}`); }
const clickSel = (p, sel) => p.evaluate((s) => { const el = document.querySelector(s); if (el) { el.click(); return true; } return false; }, sel);
const clickText = (p, sub, sel = "button") => p.evaluate(({ sub, sel }) => { const b = [...document.querySelectorAll(sel)].find((x) => x.textContent.includes(sub) && !x.disabled); if (b) { b.click(); return true; } return false; }, { sub, sel });
const has = (p, sel) => p.evaluate((s) => !!document.querySelector(s), sel);
const shot = async (p, name) => { const f = path.join(SHOTS, name); await p.screenshot({ path: f }); return name; };
const noOverflow = (p) => p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
const guideFits = (p) => p.evaluate(() => {
  const g = document.querySelector(".guide"); if (!g) return { centered: false, fits: false };
  const r = g.getBoundingClientRect(); const vw = window.innerWidth;
  return { centered: Math.abs((r.left + r.right) / 2 - vw / 2) <= 2, fits: r.left >= -1 && r.right <= vw + 1, left: Math.round(r.left), right: Math.round(r.right), vw };
});

async function stackUp() {
  try {
    const a = await fetch(`http://localhost:${SFU_PORT}/health`, { signal: AbortSignal.timeout(2000) });
    const b = await fetch(BASE + "/", { signal: AbortSignal.timeout(2000) });
    return a.ok && (b.ok || b.status === 404);
  } catch (_) { return false; }
}

async function main() {
  fs.mkdirSync(SHOTS, { recursive: true });
  await ensureBackend();
  let cleanup = () => {};
  if (await stackUp()) log("reusing stack"); else ({ cleanup } = await startStack());
  const wd = setTimeout(() => { console.error("WATCHDOG 180s"); fs.writeFileSync(path.join(EVIDENCE, "walk.json"), JSON.stringify({ at: new Date().toISOString(), steps, partial: true }, null, 2)); cleanup(); process.exit(2); }, 180000); wd.unref?.();
  const host = await makeUser("wk-host");
  const guest = await makeUser("wk-guest");
  const room = await makeRoom(host.token, "产品走查演示房"); // open mode
  const browser = await launchChromium();
  const errors = [];
  try {
    const a = await newPage(browser, { user: host, viewport: { width: 1280, height: 900 } });
    await a.addInitScript(DISPLAY_SHIM);
    a.on("pageerror", (e) => errors.push("A:" + e.message));

    // 1. 首页（加入入口）
    await a.goto(BASE + "/", { waitUntil: "domcontentloaded" });
    await a.waitForSelector('[data-testid="room-id-input"]', { timeout: 15000 });
    await sleep(700);
    step("home", await has(a, '[data-testid="room-id-input"]'), await shot(a, "01-home.png"), "首页加入入口");

    // 2. 加入 → 独自等待
    await joinViaUI(a, room);
    await a.waitForSelector(".guide", { timeout: 8000 });
    await sleep(500);
    const gA = await guideFits(a);
    step("wait-alone", await has(a, ".guide") && !(await has(a, ".btn-copy")) && gA.centered && gA.fits, await shot(a, "02-solo-waiting.png"), `克制等待态居中无营销卡 ${JSON.stringify(gA)}`);

    // 3. 邀请入口 → 弹层
    await clickSel(a, ".invite-chip");
    await a.waitForSelector(".invite-dialog", { timeout: 5000 });
    await sleep(400);
    step("invite-dialog", await has(a, ".invite-dialog"), await shot(a, "03-invite.png"), "点击邀请才展示会议号/链接/复制");
    await clickSel(a, ".invite-x");
    await sleep(250);

    // 4. 入会默认闭麦，点麦克风才采集
    const micOnJoin = await a.evaluate(() => window.__sfu?.localStream?.getAudioTracks?.().some((t) => t.readyState === "live"));
    step("join-muted", !micOnJoin, null, `localAudioLive=${micOnJoin}`);
    await clickSel(a, '[aria-label="麦克风"]');
    await a.waitForFunction(() => window.__sfu?.localStream?.getAudioTracks?.().some((t) => t.readyState === "live"), null, { timeout: 10000 });
    step("open-mic", true, null, "explicit unmute publishes a live track");

    // 5. 共享屏幕（主讲视图）
    await clickSel(a, '[aria-label="屏幕共享"]');
    await a.waitForSelector(".tile.screen .share-badge", { timeout: 12000 });
    await sleep(1000);
    step("share-screen", await has(a, ".tile.screen .share-badge"), await shot(a, "04-share-presenter.png"), "本地共享主讲视图");

    // 6. 同伴加入 → 观看
    const b = await newPage(browser, { user: guest, viewport: { width: 1280, height: 900 } });
    b.on("pageerror", (e) => errors.push("B:" + e.message));
    await joinViaUI(b, room);
    await b.waitForFunction(() => [...document.querySelectorAll("video")].some((v) => v.srcObject), null, { timeout: 15000 });
    await sleep(1200);
    await b.bringToFront();
    step("peer-watches", await has(b, ".tile.screen .share-badge"), await shot(b, "05-peer-watch.png"), "远端看到共享画面");
    await a.bringToFront();
    await sleep(400);
    step("duo-grid", (await a.evaluate(() => document.querySelectorAll(".stage .tile").length)) >= 1, await shot(a, "06-duo.png"), "双人会中");

    // 7. 全屏观看
    await clickSel(a, ".tile.screen .fs-btn");
    await a.waitForSelector(".fs-overlay", { timeout: 6000 });
    await sleep(800);
    step("fullscreen", await has(a, ".fs-overlay"), await shot(a, "07-fullscreen.png"), "全屏共享");
    // 8. 全屏内批注
    await clickText(a, "批注", ".fs-act");
    await sleep(400);
    const fsBox = await a.evaluate(() => { const c = document.querySelector(".fs-stage canvas"); if (!c) return null; const r = c.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });
    if (fsBox) {
      await a.mouse.move(fsBox.x + fsBox.w * 0.3, fsBox.y + fsBox.h * 0.4);
      await a.mouse.down();
      for (let i = 1; i <= 10; i++) { await a.mouse.move(fsBox.x + fsBox.w * (0.3 + i * 0.03), fsBox.y + fsBox.h * (0.4 + Math.sin(i / 2) * 0.1)); await sleep(25); }
      await a.mouse.up();
      await sleep(500);
    }
    step("annotate", await has(a, ".fs-overlay"), await shot(a, "08-annotate.png"), "全屏批注");
    await clickText(a, "退出全屏", ".fs-act");
    await sleep(500);

    // 9. 停止共享
    await clickSel(a, '[aria-label="屏幕共享"]');
    await a.waitForFunction(() => !document.querySelector(".tile.screen .share-badge"), null, { timeout: 8000 }).catch(() => {});
    await sleep(600);
    step("stop-share", !(await has(a, ".tile.screen .share-badge")), null, "停止共享回到网格");

    // 10. 切换会议模式（自由讨论 → 主持会议）
    await a.click("[data-testid=settings-btn]");
    await a.waitForSelector(".drawer.open .mode-switch", { timeout: 6000 });
    await sleep(400);
    step("mode-drawer", await has(a, ".mode-switch"), await shot(a, "09-mode-drawer.png"), "会议模式切换入口");
    await clickText(a, "主持会议", ".mode-opt");
    await a.waitForFunction(() => document.querySelector(".mode-chip.hosted"), null, { timeout: 8000 }).catch(() => {});
    await sleep(800);
    step("switch-hosted", await has(a, ".mode-chip.hosted"), await shot(a, "10-hosted.png"), "切到主持会议");

    // 11. 房主直接发言（自获发言权，无需自审批）
    await clickSel(a, '[aria-label="麦克风"]');
    await a.waitForFunction(() => window.__sfu?.localStream?.getAudioTracks?.().some((t) => t.readyState === "live"), null, { timeout: 10000 }).catch(() => {});
    await sleep(600);
    const hostFloor = await a.evaluate(() => !!document.querySelector(".floor-state.live"));
    step("host-speaks", hostFloor, await shot(a, "11-host-floor.png"), "房主点麦克风即发言（自获权）");
    await clickSel(a, ".drawer-close");
    await sleep(400);

    // 12. 结束会议确认
    await clickText(a, "结束会议", ".leave-btn");
    await a.waitForSelector(".fb-dialog", { timeout: 5000 });
    await sleep(400);
    step("end-confirm", await has(a, ".fb-dialog"), await shot(a, "12-end-confirm.png"), "结束会议二次确认");
    await clickText(a, "取消", ".fb-dialog .fb-btn");
    await sleep(300);

    // ---------- 移动端关键态 ----------
    const m = await newPage(browser, { user: host, viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true });
    await m.addInitScript(DISPLAY_SHIM);
    m.on("pageerror", (e) => errors.push("M:" + e.message));
    await joinViaUI(m, room);
    await m.waitForSelector(".invite-chip", { timeout: 8000 });
    await sleep(600);
    const gM = await guideFits(m);
    step("mobile-wait", await has(m, ".guide") && (await noOverflow(m)) && gM.centered && gM.fits, await shot(m, "m1-solo.png"), `移动端等待态居中适配 ${JSON.stringify(gM)}`);
    await clickSel(m, ".invite-chip");
    await m.waitForSelector(".invite-dialog", { timeout: 5000 });
    await sleep(450);
    const mFits = await m.evaluate(() => { const r = document.querySelector(".invite-dialog").getBoundingClientRect(); return r.left >= -1 && r.right <= window.innerWidth + 1 && r.bottom <= window.innerHeight + 1; });
    step("mobile-invite", mFits && (await noOverflow(m)), await shot(m, "m2-invite.png"), "移动端邀请弹层适配");
    await clickSel(m, ".invite-x");
    await sleep(250);
    // 移动端会中（同伴仍在房）
    await sleep(600);
    step("mobile-meeting", await noOverflow(m), await shot(m, "m3-meeting.png"), "移动端会中布局");

    const allOk = steps.every((s) => s.ok) && errors.length === 0;
    fs.writeFileSync(path.join(EVIDENCE, "walk.json"), JSON.stringify({ at: new Date().toISOString(), room, steps, pageerrors: errors, ok: allOk }, null, 2));
    console.log(JSON.stringify({ ok: allOk, steps: steps.length, pageerrors: errors }, null, 2));
    console.log(allOk ? "WALK_PASS" : "WALK_FAIL");
    if (!allOk) process.exitCode = 1;
  } catch (e) {
    console.error("ERR", e.stack || e.message);
    fs.writeFileSync(path.join(EVIDENCE, "walk.json"), JSON.stringify({ at: new Date().toISOString(), room, steps, pageerrors: errors, error: e.message }, null, 2));
    process.exitCode = 1;
  } finally {
    clearTimeout(wd);
    await Promise.race([browser.close(), sleep(5000)]);
    cleanup();
  }
}
main().catch((e) => { console.error("ERR", e.message); process.exit(1); });