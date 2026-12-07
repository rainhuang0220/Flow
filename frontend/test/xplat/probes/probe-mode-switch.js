/* Runtime dual-mode switch gate (isolated stack :8180/:7200/:3100, db flow_cross_platform).
 * Verifies the CLIENT honors the runtime mode-switch contract (docs/product/floor-control.md,
 * server c1124e0 / d3c026f) end-to-end through the real UI — NOT the old honest-500 path:
 *  - create-time picker still yields open / hosted rooms (distinct create-time evidence)
 *  - host switches 自由讨论 -> 主持会议 -> 自由讨论 in-meeting, no rejoin: room number,
 *    member roster and host identity stay identical; modeGen/floorGen/screenGen monotonic
 *  - open->hosted stops a non-holder's send tracks; the reused speaker keeps talking
 *  - hosted->open never auto-opens anyone's mic; the speaker may continue; a stopped
 *    member re-establishes capture only by explicitly pressing the mic button
 *  - a normal member cannot switch (403) and has no mode entry in open mode
 *  - hosted reconnect preserves the floor snapshot and does NOT auto-resume capture
 *  - screen share by a non-holder stops when the room turns hosted
 *  - mediaApplied=false renders the honest "策略同步中" state (simulated SFU lag on a real
 *    switch) and converges once the media layer confirms — never claims restrictions early
 *  - returning to open above the verified free-discussion capacity (20) is refused with 409
 *    and the room stays hosted
 * Server state asserted via REST; client publish state via window.__sfu + getStats.
 * Evidence: evidence/mode-switch.json. No secrets written out. */
const path = require("path");
const fs = require("fs");
const X = path.resolve(__dirname, "..");
const { ensureBackend, startStack, BASE, SFU_PORT } = require(path.join(X, "lib/stack"));
const { launchChromium, newPage, joinViaUI, openMic, clickButton } = require(path.join(X, "lib/page"));
const { makeUser, makeRoom } = require(path.join(X, "../e2e/helpers"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const EVIDENCE = path.join(X, "evidence");

const DISPLAY_SHIM = () => {
  const md = navigator.mediaDevices; if (!md) return;
  md.getDisplayMedia = async () => {
    const c = document.createElement("canvas"); c.width = 640; c.height = 360;
    const g = c.getContext("2d"); let t = 0;
    const paint = () => { g.fillStyle = "#1e3a8a"; g.fillRect(0, 0, 640, 360); g.fillStyle = "#fff"; g.font = "28px sans-serif"; g.fillText("MODE SCREEN " + t, 40, 180); };
    paint(); setInterval(() => { t++; paint(); }, 200);
    return c.captureStream(15);
  };
};

async function rest(method, p, body, token) {
  const r = await fetch("http://localhost:8180" + p, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: "Bearer " + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  let j = {}; try { j = await r.json(); } catch (_) {}
  return { status: r.status, code: j.code, data: j.data, message: j.message };
}
const results = {};
function check(name, ok, detail) { results[name] = !!ok; console.error(`${ok ? "PASS" : "FAIL"} ${name}${detail ? " :: " + detail : ""}`); }

const clickText = (page, sub, sel = "button") => page.evaluate(({ sub, sel }) => {
  const b = [...document.querySelectorAll(sel)].find((x) => x.textContent.includes(sub) && !x.disabled);
  if (b) { b.click(); return true; } return false;
}, { sub, sel });
async function waitClick(page, sub, sel = "button", timeout = 9000) {
  await page.waitForFunction(({ sub, sel }) => [...document.querySelectorAll(sel)].some((x) => x.textContent.includes(sub) && !x.disabled), { sub, sel }, { timeout });
  return clickText(page, sub, sel);
}
const clickAria = (page, label) => page.evaluate((l) => { const b = document.querySelector(`[aria-label="${l}"]`); if (b) { b.click(); return true; } return false; }, label);
async function waitClickAria(page, label, timeout = 9000) { await page.waitForSelector(`[aria-label="${label}"]`, { timeout }); return clickAria(page, label); }
// The toolbar entry uses toggleDrawer: clicking it while the floor tab is already open
// would CLOSE it. Only click when the mode switch is not currently visible.
async function ensureModeSwitch(page, timeout = 8000) {
  const visible = await page.evaluate(() => [...document.querySelectorAll(".mode-opt")].some((o) => o.offsetParent !== null));
  if (!visible) {
    await page.evaluate(() => { const b = [...document.querySelectorAll(".text-btn")].find((x) => /会议模式|发言权/.test(x.textContent)); b?.click(); });
  }
  await page.waitForFunction(() => [...document.querySelectorAll(".mode-opt")].some((o) => o.offsetParent !== null), null, { timeout });
}
const modeChip = (page) => page.evaluate(() => document.querySelector(".mode-chip")?.textContent?.trim() || null);
const media = (page) => page.evaluate(() => {
  const s = window.__sfu, ls = s?.localStream;
  const live = (st, k) => (st?.getTracks?.() || []).filter((t) => t.kind === k && t.readyState === "live").length;
  return {
    localAudio: live(ls, "audio"), localVideo: live(ls, "video"),
    audioSenderTrack: !!s?.audioSender?.track, videoSenderTrack: !!s?.videoSender?.track,
    pc: s?.pc?.connectionState || null, remote: s?.remoteStreams?.size || 0,
  };
});
const inboundAudio = (page) => page.evaluate(async () => { const s = await window.__sfu.pc.getStats(); let b = 0; s.forEach((r) => { if (r.type === "inbound-rtp" && r.kind === "audio") b += r.bytesReceived || 0; }); return b; });
const floorOf = (token, roomId) => rest("GET", `/api/meeting/${roomId}/floor`, null, token);
const roomOf = (token, roomId) => rest("GET", `/api/meeting/room/${roomId}`, null, token);
async function waitFloor(token, roomId, pred, timeout = 9000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { const f = await floorOf(token, roomId); if (pred(f.data || {})) return f.data; await sleep(250); }
  return null;
}
async function pidOf(user, roomId, token) {
  const parts = await rest("GET", `/api/meeting/participants/${roomId}`, null, token);
  return (parts.data || []).find((p) => Number(p.userId) === Number(user.userId))?.id;
}
async function stackUp() {
  try { const a = await fetch(`http://localhost:${SFU_PORT}/health`, { signal: AbortSignal.timeout(2000) }); const b = await fetch(BASE + "/", { signal: AbortSignal.timeout(2000) }); return a.ok && (b.ok || b.status === 404); } catch (_) { return false; }
}
const clickModeCard = (page, name) => page.evaluate((n) => { const c = [...document.querySelectorAll(".mode-card")].find((x) => x.textContent.includes(n)); if (c) { c.click(); return true; } return false; }, name);
async function createViaUI(page, modeName) {
  await page.goto(BASE + "/", { waitUntil: "domcontentloaded" });
  await page.waitForSelector('[data-testid="room-id-input"]', { timeout: 15000 });
  await clickButton(page, "创建新会议", ".actions");
  await page.waitForSelector(".mode-pick", { timeout: 8000 });
  const cards = await page.evaluate(() => [...document.querySelectorAll(".mode-card")].map((c) => c.textContent.trim()));
  await clickModeCard(page, modeName);
  const checked = await page.evaluate((n) => { const c = [...document.querySelectorAll(".mode-card")].find((x) => x.textContent.includes(n)); return c?.getAttribute("aria-checked"); }, modeName);
  await clickButton(page, "创建", ".create-actions");
  await page.waitForFunction(() => location.pathname.startsWith("/meeting/"), null, { timeout: 20000, polling: 300 });
  const roomId = await page.evaluate(() => location.pathname.split("/meeting/")[1]);
  await page.waitForFunction(() => !!window.__sfu?.localPeerId, null, { timeout: 25000, polling: 300 });
  await sleep(800);
  return { roomId, cards, checked };
}

async function main() {
  fs.mkdirSync(EVIDENCE, { recursive: true });
  await ensureBackend();
  let cleanup = () => {};
  if (await stackUp()) console.error("[mode] reusing stack"); else ({ cleanup } = await startStack());
  const host = await makeUser("ms-host");
  const guest = await makeUser("ms-guest");
  const wd = setTimeout(() => { console.error("WATCHDOG 180s"); console.log(JSON.stringify(results)); cleanup(); process.exit(2); }, 180000); wd.unref?.();
  const report = {};
  const browser = await launchChromium();
  try {
    const a = await newPage(browser, { user: host });
    const b = await newPage(browser, { user: guest });
    await b.addInitScript(DISPLAY_SHIM);
    a.on("pageerror", (e) => console.error("[pageerror A]", e.message));
    b.on("pageerror", (e) => console.error("[pageerror B]", e.message));

    // --- Phase 1: create-time picker (distinct from runtime switch) ---
    const hRoom = await createViaUI(a, "主持会议");
    check("create-hosted-chip", (await modeChip(a)) === "主持会议", `chip=${await modeChip(a)} room=${hRoom.roomId}`);
    const oRoom = await createViaUI(a, "自由讨论");
    const room = oRoom.roomId; report.openRoom = room; report.createdHostedRoom = hRoom.roomId;
    check("mode-picker-present", oRoom.cards.length === 2 && oRoom.cards.some((c) => c.includes("自由讨论")) && oRoom.cards.some((c) => c.includes("主持会议")), JSON.stringify(oRoom.cards));
    check("picker-select-open", oRoom.checked === "true", `aria-checked=${oRoom.checked}`);
    check("create-open-chip", (await modeChip(a)) === "自由讨论", `chip=${await modeChip(a)} room=${room}`);

    // --- Phase 2: guest joins; both stay muted until they explicitly open the mic ---
    await joinViaUI(b, room, { waitPc: true });
    await sleep(400);
    const hPid = await pidOf(host, room, host.token);
    const gPid = await pidOf(guest, room, host.token);
    report.pids = { host: hPid, guest: gPid };
    const maJoin = await media(a), mbJoin = await media(b);
    check("open-join-muted", maJoin.localAudio === 0 && !maJoin.audioSenderTrack && mbJoin.localAudio === 0 && !mbJoin.audioSenderTrack,
      `host=${JSON.stringify(maJoin)} guest=${JSON.stringify(mbJoin)}`);
    await openMic(a);
    await openMic(b);
    const ma0 = await media(a), mb0 = await media(b);
    check("open-explicit-mic", ma0.localAudio >= 1 && ma0.audioSenderTrack && mb0.localAudio >= 1 && mb0.audioSenderTrack,
      `host=${JSON.stringify(ma0)} guest=${JSON.stringify(mb0)}`);

    // --- Phase 3: host reaches the mode switch from OPEN mode (会议模式 entry) ---
    await ensureModeSwitch(a);
    const opts0 = await a.evaluate(() => [...document.querySelectorAll(".mode-opt")].map((o) => ({ t: o.textContent.trim(), on: o.classList.contains("on") })));
    check("host-mode-entry-open", opts0.length === 2 && opts0.find((o) => o.t === "自由讨论")?.on === true, JSON.stringify(opts0));

    // identity baseline (must survive the switch unchanged)
    const pathBefore = await a.evaluate(() => location.pathname);
    const partsBefore = (await rest("GET", `/api/meeting/participants/${room}`, null, host.token)).data || [];
    const roomBefore = (await roomOf(host.token, room)).data || {};
    const fBefore = (await floorOf(host.token, room)).data || {};

    // --- Phase 4: runtime 自由讨论 -> 主持会议 ---
    await waitClick(a, "主持会议", ".mode-opt");
    const fHosted = await waitFloor(host.token, room, (f) => f.mode === "hosted");
    await a.waitForFunction(() => document.querySelector(".mode-chip")?.textContent?.trim() === "主持会议", null, { timeout: 8000 }).catch(() => {});
    check("runtime-open-to-hosted", !!fHosted && (await modeChip(a)) === "主持会议", `mode=${fHosted?.mode} chip=${await modeChip(a)}`);
    const pathAfter = await a.evaluate(() => location.pathname);
    const partsAfter = (await rest("GET", `/api/meeting/participants/${room}`, null, host.token)).data || [];
    const roomAfter = (await roomOf(host.token, room)).data || {};
    check("switch-no-rejoin", pathBefore === pathAfter && pathAfter === `/meeting/${room}`, `${pathBefore} -> ${pathAfter}`);
    check("switch-identity-stable",
      Number(roomAfter.hostId) === Number(roomBefore.hostId) && partsAfter.length === partsBefore.length && fHosted?.you?.host === true,
      `host=${roomBefore.hostId}->${roomAfter.hostId} members=${partsBefore.length}->${partsAfter.length} youHost=${fHosted?.you?.host}`);
    check("gens-monotonic",
      Number(fHosted?.modeGen) > Number(fBefore.modeGen) && Number(fHosted?.floorGen) > Number(fBefore.floorGen) && Number(fHosted?.screenGen) > Number(fBefore.screenGen),
      `mode ${fBefore.modeGen}->${fHosted?.modeGen} floor ${fBefore.floorGen}->${fHosted?.floorGen} screen ${fBefore.screenGen}->${fHosted?.screenGen}`);
    // host is reused as the single speaker; guest (non-holder) must stop publishing
    await b.waitForFunction(() => !window.__sfu?.audioSender?.track && !(window.__sfu?.localStream?.getAudioTracks?.() || []).some((t) => t.readyState === "live"), null, { timeout: 8000 }).catch(() => {});
    const mbH = await media(b), maH = await media(a);
    check("non-holder-stops-on-hosted", mbH.localAudio === 0 && mbH.audioSenderTrack === false && Number(fHosted?.floorParticipantId) === Number(hPid),
      `guest=${JSON.stringify(mbH)} floor=${fHosted?.floorParticipantId} hostPid=${hPid}`);
    check("reused-speaker-continues", maH.localAudio >= 1 && maH.audioSenderTrack === true, JSON.stringify(maH));
    report.hosted = { floor: fHosted?.floorParticipantId, hostMedia: maH, guestMedia: mbH };

    // --- Phase 5: hosted reconnect preserves snapshot, does NOT auto-resume capture ---
    const ticketBefore = await b.evaluate(() => window.__sfu.ticket);
    await b.evaluate(() => { window.__sfu._intentionalClose = false; window.__sfu.ws.close(); });
    await b.waitForFunction((before) => window.__sfu?.ticket !== before && !!window.__sfu?.localPeerId, ticketBefore, { timeout: 25000 }).catch(() => {});
    await sleep(1200);
    const fRec = (await floorOf(guest.token, room)).data || {};
    const mbRec = await media(b);
    check("reconnect-floor-sync", fRec.mode === "hosted" && fRec.you?.holdsFloor === false, `mode=${fRec.mode} holdsFloor=${fRec.you?.holdsFloor}`);
    check("reconnect-hosted-no-auto-capture", mbRec.localAudio === 0 && mbRec.audioSenderTrack === false, JSON.stringify(mbRec));

    // --- Phase 6: runtime 主持会议 -> 自由讨论 (no auto-mic) ---
    await ensureModeSwitch(a);
    await waitClick(a, "自由讨论", ".mode-opt");
    const fOpen = await waitFloor(host.token, room, (f) => f.mode === "open");
    await a.waitForFunction(() => document.querySelector(".mode-chip")?.textContent?.trim() === "自由讨论", null, { timeout: 8000 }).catch(() => {});
    check("runtime-hosted-to-open", !!fOpen && (await modeChip(a)) === "自由讨论", `mode=${fOpen?.mode} chip=${await modeChip(a)}`);
    await sleep(900); // give the client a chance to (wrongly) auto-open the guest mic
    const mbO = await media(b), maO = await media(a);
    check("no-auto-mic-on-open", mbO.localAudio === 0 && mbO.audioSenderTrack === false, JSON.stringify(mbO));
    check("speaker-continues-on-open", maO.localAudio >= 1 && maO.audioSenderTrack === true, JSON.stringify(maO));
    check("open-gens-monotonic",
      Number(fOpen?.modeGen) > Number(fHosted?.modeGen) && Number(fOpen?.floorGen) > Number(fHosted?.floorGen) && Number(fOpen?.screenGen) > Number(fHosted?.screenGen),
      `mode ${fHosted?.modeGen}->${fOpen?.modeGen} floor ${fHosted?.floorGen}->${fOpen?.floorGen} screen ${fHosted?.screenGen}->${fOpen?.screenGen}`);

    // --- Phase 7: stopped member re-establishes capture ONLY by explicit mic press ---
    await waitClickAria(b, "麦克风");
    await b.waitForFunction(() => window.__sfu?.localStream?.getAudioTracks?.().some((t) => t.readyState === "live") && !!window.__sfu?.audioSender?.track, null, { timeout: 12000 }).catch(() => {});
    await sleep(1000);
    const mbOn = await media(b);
    const heard = await inboundAudio(a);
    check("open-mic-reestablish", mbOn.localAudio >= 1 && mbOn.audioSenderTrack === true && heard > 0, `guest=${JSON.stringify(mbOn)} hostInbound=${heard}`);

    // --- Phase 8: a normal member cannot switch and has no mode entry in open ---
    const memberSwitch = await rest("POST", `/api/meeting/${room}/mode`, { mode: "hosted" }, guest.token);
    const stillOpen = (await roomOf(host.token, room)).data?.mode;
    check("member-cannot-switch-403", memberSwitch.status === 403 && stillOpen === "open", `status=${memberSwitch.status} msg=${memberSwitch.message} mode=${stillOpen}`);
    const guestEntry = await b.evaluate(() => [...document.querySelectorAll(".text-btn")].some((x) => /会议模式|发言权/.test(x.textContent)));
    check("member-no-mode-entry", guestEntry === false, `guestEntry=${guestEntry}`);

    // --- Phase 9: non-holder screen share stops when the room turns hosted ---
    await waitClickAria(b, "屏幕共享");
    await b.waitForFunction(() => !!window.__sfu?.videoSender?.track, null, { timeout: 12000 }).catch(() => {});
    const mbShare = await media(b);
    check("open-share-on", mbShare.videoSenderTrack === true && mbShare.localVideo >= 1, JSON.stringify(mbShare));
    await ensureModeSwitch(a);
    await waitClick(a, "主持会议", ".mode-opt");
    await waitFloor(host.token, room, (f) => f.mode === "hosted");
    await b.waitForFunction(() => !window.__sfu?.videoSender?.track, null, { timeout: 8000 }).catch(() => {});
    const mbShareH = await media(b);
    check("screen-stops-on-hosted", mbShareH.videoSenderTrack === false && mbShareH.localVideo === 0, JSON.stringify(mbShareH));
    // back to open for the mediaApplied scenario
    await ensureModeSwitch(a);
    await waitClick(a, "自由讨论", ".mode-opt");
    await waitFloor(host.token, room, (f) => f.mode === "open");

    // --- Phase 10: mediaApplied=false honest syncing state (simulated SFU lag on a REAL switch) ---
    // The server contract defines mediaApplied=false while the SFU push is unconfirmed. We
    // simulate that lag by rewriting the response of a real switch, then let the real GET
    // converge. This verifies the CLIENT renders syncing (not "restrictions in effect").
    const rewrite = async (route) => {
      const resp = await route.fetch();
      let json = {}; try { json = await resp.json(); } catch (_) {}
      if (json && json.data) json.data.mediaApplied = false;
      await route.fulfill({ status: resp.status(), contentType: "application/json", body: JSON.stringify(json) });
    };
    await a.route("**/api/meeting/*/mode", rewrite);
    await a.route("**/api/meeting/*/floor", async (route) => { if (route.request().method() !== "GET") return route.fallback(); return rewrite(route); });
    await ensureModeSwitch(a);
    await waitClick(a, "主持会议", ".mode-opt");
    await a.waitForFunction(() => [...document.querySelectorAll(".fb-toast.info")].some((t) => /策略同步中/.test(t.textContent)), null, { timeout: 8000 }).catch(() => {});
    const syncToast = await a.evaluate(() => [...document.querySelectorAll(".fb-toast.info")].map((t) => t.textContent.trim()).find((t) => /策略同步中/.test(t)) || "");
    const warnText = await a.evaluate(() => document.querySelector(".floor-warn")?.textContent?.trim() || null);
    check("mediaApplied-syncing-toast", /策略同步中/.test(syncToast), syncToast);
    check("mediaApplied-syncing-warn", warnText === "策略同步中：媒体限制尚未生效", String(warnText));
    report.mediaApplied = { syncToast, warnText };
    // release the simulation; a real floor broadcast (host grants) drives GET -> applied
    await a.unroute("**/api/meeting/*/mode");
    await a.unroute("**/api/meeting/*/floor");
    await rest("POST", `/api/meeting/${room}/floor/grant`, { participantId: gPid }, host.token);
    await a.waitForFunction(() => !document.querySelector(".floor-warn"), null, { timeout: 10000 }).catch(() => {});
    const warnGone = await a.evaluate(() => !document.querySelector(".floor-warn"));
    const fApplied = (await floorOf(host.token, room)).data || {};
    check("mediaApplied-converges", warnGone && fApplied.mediaApplied === true, `warnGone=${warnGone} mediaApplied=${fApplied.mediaApplied}`);
    await rest("POST", `/api/meeting/${room}/floor/revoke`, {}, host.token);

    // --- Phase 11: capacity 409 — above the verified free-discussion limit, stay hosted ---
    const capRoom = await makeRoom(host.token, "capacity gate", "hosted");
    report.capacityRoom = capRoom;
    let joined = 0;
    for (let i = 0; i < 21; i++) {
      const u = await makeUser("ms-cap" + i);
      const r = await rest("POST", "/api/meeting/join", { roomId: capRoom }, u.token);
      if (r.code === 200) joined++;
    }
    const capCount = (await rest("GET", `/api/meeting/participants/${capRoom}`, null, host.token)).data?.length || 0;
    const capSwitch = await rest("POST", `/api/meeting/${capRoom}/mode`, { mode: "open" }, host.token);
    const capMode = (await roomOf(host.token, capRoom)).data?.mode;
    check("capacity-409-stays-hosted", joined > 20 && capSwitch.status === 409 && /20/.test(capSwitch.message || "") && capMode === "hosted",
      `joined=${joined} count=${capCount} status=${capSwitch.status} msg=${capSwitch.message} mode=${capMode}`);
    report.capacity = { joined, capCount, status: capSwitch.status, message: capSwitch.message, mode: capMode };

    const allOk = Object.values(results).every(Boolean);
    report.ok = allOk;
    fs.writeFileSync(path.join(EVIDENCE, "mode-switch.json"), JSON.stringify({ at: new Date().toISOString(), results, report }, null, 2));
    console.log(JSON.stringify(results, null, 2));
    console.log(allOk ? "MODE_SWITCH_PASS" : "MODE_SWITCH_FAIL");
    if (!allOk) process.exitCode = 1;
  } catch (e) {
    console.error("ERR", e.stack || e.message);
    fs.writeFileSync(path.join(EVIDENCE, "mode-switch.json"), JSON.stringify({ at: new Date().toISOString(), results, report, error: e.message }, null, 2));
    process.exitCode = 1;
  } finally {
    clearTimeout(wd);
    await Promise.race([browser.close(), sleep(5000)]);
    cleanup();
  }
}
main().catch((e) => { console.error("ERR", e.message); process.exit(1); });