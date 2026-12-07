/* P0 权限流程整改专项门禁（isolated stack :8180/:7200/:3100）。
 * 验证「房主自我申请/自我批准」缺陷已消除，且不绕过服务端授权：
 *  - 房主发言权空闲点麦克风 → 自获合法发言权并开麦（无需举手/自我批准）
 *  - 房主共享权空闲点共享 → 自获合法共享权并共享（见 probe-share-no-mic）
 *  - 他人持有时房主接管 → 明确确认框；取消不动对方，确认才接管
 *  - 普通成员仍走举手/申请 + 主持人审批（不自动获权）
 *  - 获权 ≠ 自动采集：REST 授共享权后成员不采集，显式点共享才采集
 * 复用既有 floor/grant、screen/grant（服务端只校验主持人+目标在会）。证据 evidence/host-grant.json。 */
const path = require("path");
const fs = require("fs");
const X = path.resolve(__dirname, "..");
const { ensureBackend, startStack, BASE, SFU_PORT, log } = require(path.join(X, "lib/stack"));
const { launchChromium, newPage, joinViaUI } = require(path.join(X, "lib/page"));
const { makeUser, makeRoom } = require(path.join(X, "../e2e/helpers"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const EVIDENCE = path.join(X, "evidence");

const DISPLAY_SHIM = () => {
  const md = navigator.mediaDevices; if (!md) return;
  window.__displayStreams = [];
  md.getDisplayMedia = async () => {
    const c = document.createElement("canvas"); c.width = 640; c.height = 360;
    const g = c.getContext("2d"); let t = 0;
    const paint = () => { g.fillStyle = "#1e3a8a"; g.fillRect(0, 0, 640, 360); g.fillStyle = "#fff"; g.font = "28px sans-serif"; g.fillText("HOST GRANT " + t, 40, 180); };
    paint(); const iv = setInterval(() => { t++; paint(); }, 200);
    const s = c.captureStream(15); s.getVideoTracks()[0].addEventListener("ended", () => clearInterval(iv));
    window.__displayStreams.push(s); return s;
  };
};
const results = {};
function check(name, ok, detail) { results[name] = !!ok; console.error(`${ok ? "PASS" : "FAIL"} ${name}${detail ? " :: " + detail : ""}`); }
async function rest(method, p, body, token) {
  const r = await fetch("http://localhost:8180" + p, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: "Bearer " + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  let j = {}; try { j = await r.json(); } catch (_) {}
  return { status: r.status, code: j.code, data: j.data, message: j.message };
}
const clickAria = (page, label) => page.evaluate((l) => { const b = document.querySelector(`[aria-label="${l}"]`); if (b) { b.click(); return true; } return false; }, label);
const clickText = (page, sub, sel = "button") => page.evaluate(({ sub, sel }) => { const b = [...document.querySelectorAll(sel)].find((x) => x.textContent.includes(sub) && !x.disabled); if (b) { b.click(); return true; } return false; }, { sub, sel });
const media = (page) => page.evaluate(() => {
  const s = window.__sfu, ls = s?.localStream;
  const live = (st, k) => (st?.getTracks?.() || []).filter((t) => t.kind === k && t.readyState === "live").length;
  return { localAudio: live(ls, "audio"), localVideo: live(ls, "video"), audioSenderTrack: !!s?.audioSender?.track, videoSenderTrack: !!s?.videoSender?.track,
    displayTracks: (window.__displayStreams || []).flatMap((st) => st.getTracks().map((t) => t.readyState)) };
});
const confirmVisible = (p) => p.evaluate(() => !!document.querySelector(".fb-overlay .fb-dialog"));
async function waitConfirm(p, timeout = 6000) { await p.waitForFunction(() => !!document.querySelector(".fb-overlay .fb-dialog"), null, { timeout, polling: 150 }).catch(() => {}); return confirmVisible(p); }
async function stackUp() {
  try { const a = await fetch(`http://localhost:${SFU_PORT}/health`, { signal: AbortSignal.timeout(2000) }); const b = await fetch(BASE + "/", { signal: AbortSignal.timeout(2000) }); return a.ok && (b.ok || b.status === 404); } catch (_) { return false; }
}

async function main() {
  fs.mkdirSync(EVIDENCE, { recursive: true });
  await ensureBackend();
  let cleanup = () => {};
  if (await stackUp()) log("[host-grant] reusing stack"); else ({ cleanup } = await startStack());
  const wd = setTimeout(() => { console.error("WATCHDOG 160s"); console.log(JSON.stringify(results)); cleanup(); process.exit(2); }, 160000); wd.unref?.();
  const host = await makeUser("hg-host");
  const guest = await makeUser("hg-guest");
  const room = await makeRoom(host.token, "host grant gate", "hosted");
  const report = { room };
  const floorOf = (token) => rest("GET", `/api/meeting/${room}/floor`, null, token);
  async function waitFloor(token, pred, timeout = 7000) { const t0 = Date.now(); while (Date.now() - t0 < timeout) { const f = await floorOf(token); if (f.data && pred(f.data)) return f.data; await sleep(200); } return null; }
  async function pidOf(user) { const r = await rest("GET", `/api/meeting/participants/${room}`, null, host.token); return (r.data || []).find((x) => Number(x.userId) === Number(user.userId))?.id; }
  const browser = await launchChromium();
  try {
    const a = await newPage(browser, { user: host });
    await a.addInitScript(DISPLAY_SHIM);
    const b = await newPage(browser, { user: guest });
    await b.addInitScript(DISPLAY_SHIM);
    a.on("pageerror", (e) => console.error("[pageerror A]", e.message));
    b.on("pageerror", (e) => console.error("[pageerror B]", e.message));
    await joinViaUI(a, room, { waitPc: false });
    await joinViaUI(b, room, { waitPc: false });
    const hPid = await pidOf(host), gPid = await pidOf(guest);
    report.pids = { host: hPid, guest: gPid };

    // --- 1. 房主发言权空闲点麦克风 → 自获权并开麦，无需举手/自我批准 ---
    await clickAria(a, "麦克风");
    await a.waitForFunction(() => !!window.__sfu?.audioSender?.track, null, { timeout: 12000 }).catch(() => {});
    const f1 = await waitFloor(host.token, (f) => f.floorParticipantId === hPid);
    const ma1 = await media(a);
    check("host-mic-idle-direct", !!f1 && f1.you?.holdsFloor === true && ma1.audioSenderTrack === true && (f1.hands || []).length === 0,
      JSON.stringify({ floor: f1?.floorParticipantId, holds: f1?.you?.holdsFloor, hands: (f1?.hands || []).length, audioSender: ma1.audioSenderTrack }));
    // 房主让出，回到空闲
    await rest("POST", `/api/meeting/${room}/floor/revoke`, {}, host.token);
    await waitFloor(host.token, (f) => f.floorParticipantId == null);
    await a.waitForFunction(() => !window.__sfu?.audioSender?.track, null, { timeout: 8000 }).catch(() => {});

    // --- 2. 普通成员点麦克风仍举手（不自动获权）---
    await clickAria(b, "举手发言");
    const f2 = await waitFloor(host.token, (f) => (f.hands || []).some((h) => h.participantId === gPid));
    const fb2 = await floorOf(guest.token);
    check("member-mic-raises-hand", !!f2 && fb2.data?.you?.holdsFloor === false, JSON.stringify({ hands: (f2?.hands || []).length, holds: fb2.data?.you?.holdsFloor }));
    await rest("POST", `/api/meeting/${room}/floor/deny`, { participantId: gPid }, host.token);

    // --- 3. 普通成员点共享仍申请（不自动获权/不采集）---
    await clickAria(b, "屏幕共享");
    const f3 = await waitFloor(host.token, (f) => (f.screenRequests || []).some((s) => s.participantId === gPid));
    const fb3 = await floorOf(guest.token); const mb3 = await media(b);
    check("member-share-requests", !!f3 && fb3.data?.you?.holdsScreen === false && mb3.localVideo === 0, JSON.stringify({ reqs: (f3?.screenRequests || []).length, holds: fb3.data?.you?.holdsScreen, video: mb3.localVideo }));
    await rest("POST", `/api/meeting/${room}/screen/deny`, { participantId: gPid }, host.token);

    // --- 4. 获权 ≠ 自动采集：REST 授共享权给成员，成员不采集；显式点共享才采集 ---
    await rest("POST", `/api/meeting/${room}/screen/grant`, { participantId: gPid }, host.token);
    await waitFloor(guest.token, (f) => f.you?.holdsScreen === true);
    await sleep(800);
    const mbG = await media(b); const fbG = await floorOf(guest.token);
    check("grant-not-auto-capture", fbG.data?.you?.holdsScreen === true && mbG.localVideo === 0 && mbG.videoSenderTrack === false, JSON.stringify({ holds: fbG.data?.you?.holdsScreen, video: mbG.localVideo }));
    await clickAria(b, "屏幕共享");
    await b.waitForFunction(() => !!window.__sfu?.videoSender?.track, null, { timeout: 12000 }).catch(() => {});
    const mbShare = await media(b);
    check("member-explicit-share-after-grant", mbShare.videoSenderTrack === true && mbShare.localVideo >= 1, JSON.stringify({ video: mbShare.localVideo }));

    // --- 5. 房主接管共享权需确认：取消 → 成员仍持有仍在共享 ---
    await clickAria(a, "屏幕共享");
    const dlg5 = await waitConfirm(a);
    check("takeover-screen-confirm-shown", dlg5, `dialog=${dlg5}`);
    await clickText(a, "取消", ".fb-btn");
    await sleep(700);
    const f5 = await floorOf(host.token); const mb5 = await media(b);
    check("takeover-screen-cancel-keeps-holder", f5.data?.screenParticipantId === gPid && mb5.videoSenderTrack === true, JSON.stringify({ screen: f5.data?.screenParticipantId, guestVideo: mb5.videoSenderTrack }));

    // --- 6. 房主接管共享权确认 → 房主持有，成员共享停止 ---
    await a.evaluate(() => { window.__shareErr = null; const s = window.__sfu; const o = s.startScreenShare.bind(s); s.startScreenShare = async (x) => { try { return await o(x); } catch (e) { window.__shareErr = String(e.message || e); throw e; } }; });
    await clickAria(a, "屏幕共享");
    const dlg6 = await waitConfirm(a);
    const clicked6 = await clickText(a, "接管", ".fb-btn");
    const f6 = await waitFloor(host.token, (f) => f.screenParticipantId === hPid);
    await b.waitForFunction(() => !window.__sfu?.videoSender?.track && document.querySelector('[aria-label="屏幕共享"]')?.getAttribute("aria-pressed") !== "true", null, { timeout: 10000 }).catch(() => {});
    await sleep(600);
    const mb6 = await media(b);
    report.takeoverScreen = { dlg6, clicked6, f6screen: f6?.screenParticipantId, shareErr: await a.evaluate(() => window.__shareErr), hostMedia: await media(a) };
    console.error("[diag6]", JSON.stringify(report.takeoverScreen));
    check("takeover-screen-accept", !!f6 && f6.screenParticipantId === hPid && mb6.videoSenderTrack === false && mb6.displayTracks.every((s) => s === "ended"),
      JSON.stringify({ screen: f6?.screenParticipantId, guestVideo: mb6.videoSenderTrack, tracks: mb6.displayTracks }));
    // 房主接管后应已开始共享（采集源于这次明确点击）
    await a.waitForFunction(() => !!window.__sfu?.videoSender?.track, null, { timeout: 12000 }).catch(() => {});
    const ma6 = await media(a);
    check("takeover-screen-host-shares", ma6.videoSenderTrack === true, JSON.stringify({ hostVideo: ma6.videoSenderTrack }));
    await rest("POST", `/api/meeting/${room}/screen/revoke`, {}, host.token);
    await a.waitForFunction(() => !window.__sfu?.videoSender?.track, null, { timeout: 8000 }).catch(() => {});

    // --- 7. 房主接管发言权需确认：成员先持有并开麦 ---
    await rest("POST", `/api/meeting/${room}/floor/grant`, { participantId: gPid }, host.token);
    await waitFloor(guest.token, (f) => f.you?.holdsFloor === true);
    await clickAria(b, "麦克风");
    await b.waitForFunction(() => !!window.__sfu?.audioSender?.track, null, { timeout: 12000 }).catch(() => {});
    await clickAria(a, "麦克风");
    const dlg7 = await waitConfirm(a);
    check("takeover-floor-confirm-shown", dlg7, `dialog=${dlg7}`);
    await clickText(a, "取消", ".fb-btn");
    await sleep(600);
    const f7 = await floorOf(host.token);
    check("takeover-floor-cancel-keeps-holder", f7.data?.floorParticipantId === gPid, JSON.stringify({ floor: f7.data?.floorParticipantId }));
    await clickAria(a, "麦克风");
    await waitConfirm(a);
    await clickText(a, "接管", ".fb-btn");
    const f8 = await waitFloor(host.token, (f) => f.floorParticipantId === hPid);
    await b.waitForFunction(() => !window.__sfu?.audioSender?.track, null, { timeout: 8000 }).catch(() => {});
    const mb8 = await media(b); const ma8 = await media(a);
    check("takeover-floor-accept", !!f8 && f8.floorParticipantId === hPid && mb8.audioSenderTrack === false && ma8.audioSenderTrack === true,
      JSON.stringify({ floor: f8?.floorParticipantId, guestAudio: mb8.audioSenderTrack, hostAudio: ma8.audioSenderTrack }));

    const allOk = Object.values(results).every(Boolean);
    report.ok = allOk;
    fs.writeFileSync(path.join(EVIDENCE, "host-grant.json"), JSON.stringify({ at: new Date().toISOString(), results, report }, null, 2));
    console.log(JSON.stringify(results, null, 2));
    console.log(allOk ? "HOST_GRANT_PASS" : "HOST_GRANT_FAIL");
    if (!allOk) process.exitCode = 1;
  } catch (e) {
    console.error("ERR", e.stack || e.message);
    fs.writeFileSync(path.join(EVIDENCE, "host-grant.json"), JSON.stringify({ at: new Date().toISOString(), results, report, error: e.message }, null, 2));
    process.exitCode = 1;
  } finally {
    clearTimeout(wd);
    await Promise.race([browser.close(), sleep(5000)]);
    cleanup();
  }
}
main().catch((e) => { console.error("ERR", e.message); process.exit(1); });