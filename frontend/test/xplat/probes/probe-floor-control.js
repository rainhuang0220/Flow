/* Hosted-mode floor-control gate (isolated stack :8180/:7200/:3100, db flow_cross_platform).
 * Verifies the CLIENT honors docs/product/floor-control.md end-to-end through the real UI:
 *  - hosted room: members join listen-only, establish NO audio/video publish path
 *  - raise hand -> host approve -> grant; a grant does NOT auto-open the mic
 *  - holder explicitly opens mic -> SFU forwards -> host hears; host revoke stops capture
 *  - screen request -> host approve -> grant does NOT auto-capture; explicit share works
 *  - holder yield (release) and transfer to another member
 *  - reconnect preserves the grant but does NOT auto-resume capture (user re-opens)
 * Server state asserted via REST GET floor; client publish state via window.__sfu.
 * Evidence: evidence/floor-control.json. No secrets written out. */
const path = require("path");
const fs = require("fs");
const X = path.resolve(__dirname, "..");
const { ensureBackend, startStack, BASE, SFU_PORT } = require(path.join(X, "lib/stack"));
const { launchChromium, newPage, joinViaUI } = require(path.join(X, "lib/page"));
const { makeUser, makeRoom } = require(path.join(X, "../e2e/helpers"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const EVIDENCE = path.join(X, "evidence");

const DISPLAY_SHIM = () => {
  const md = navigator.mediaDevices; if (!md) return;
  md.getDisplayMedia = async () => {
    const c = document.createElement("canvas"); c.width = 640; c.height = 360;
    const g = c.getContext("2d"); let t = 0;
    const paint = () => { g.fillStyle = "#1e3a8a"; g.fillRect(0, 0, 640, 360); g.fillStyle = "#fff"; g.font = "28px sans-serif"; g.fillText("FLOOR SCREEN " + t, 40, 180); };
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
const clickAria = (page, label) => page.evaluate((l) => { const b = document.querySelector(`[aria-label="${l}"]`); if (b) { b.click(); return true; } return false; }, label);
async function waitClick(page, sub, sel = "button", timeout = 9000) {
  await page.waitForFunction(({ sub, sel }) => [...document.querySelectorAll(sel)].some((x) => x.textContent.includes(sub) && !x.disabled), { sub, sel }, { timeout });
  return clickText(page, sub, sel);
}
async function waitClickAria(page, label, timeout = 9000) {
  await page.waitForSelector(`[aria-label="${label}"]`, { timeout });
  return clickAria(page, label);
}
const media = (page) => page.evaluate(() => {
  const s = window.__sfu, ls = s?.localStream;
  const live = (st, k) => (st?.getTracks?.() || []).filter((t) => t.kind === k && t.readyState === "live").length;
  return {
    localAudio: live(ls, "audio"), localVideo: live(ls, "video"),
    audioSenderTrack: !!s?.audioSender?.track, videoSenderTrack: !!s?.videoSender?.track,
    pc: s?.pc?.connectionState || null, remote: s?.remoteStreams?.size || 0,
    remoteAudio: [...(s?.remoteStreams?.values?.() || [])].filter((st) => live(st, "audio")).length,
    remoteVideo: [...(s?.remoteStreams?.values?.() || [])].filter((st) => live(st, "video")).length,
  };
});
const inboundAudio = (page) => page.evaluate(async () => {
  const s = await window.__sfu.pc.getStats(); let b = 0;
  s.forEach((r) => { if (r.type === "inbound-rtp" && r.kind === "audio") b += r.bytesReceived || 0; });
  return b;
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
  if (await stackUp()) console.error("[floor] reusing stack"); else ({ cleanup } = await startStack());
  const wd = setTimeout(() => { console.error("WATCHDOG 150s"); console.log(JSON.stringify(results)); cleanup(); process.exit(2); }, 150000); wd.unref?.();
  const host = await makeUser("fl-host");
  const guest = await makeUser("fl-guest");
  const room = await makeRoom(host.token, "floor control gate", "hosted");
  const report = { room };
  const floorOf = (token) => rest("GET", `/api/meeting/${room}/floor`, null, token);
  async function waitFloor(token, pred, timeout = 7000) {
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) { const f = await floorOf(token); if (f.data && pred(f.data)) return f.data; await sleep(200); }
    return null;
  }
  async function pidOf(user) {
    const r = await rest("GET", `/api/meeting/participants/${room}`, null, host.token);
    return (r.data || []).find((x) => Number(x.userId) === Number(user.userId))?.id;
  }
  const browser = await launchChromium();
  try {
    const a = await newPage(browser, { user: host });
    const b = await newPage(browser, { user: guest });
    await b.addInitScript(DISPLAY_SHIM);
    a.on("pageerror", (e) => console.error("[pageerror A]", e.message));
    b.on("pageerror", (e) => console.error("[pageerror B]", e.message));
    await joinViaUI(a, room, { waitPc: false });
    await joinViaUI(b, room, { waitPc: false });
    const hPid = await pidOf(host), gPid = await pidOf(guest);
    report.pids = { host: hPid, guest: gPid };

    // --- hosted mode + listen-only, no publish path ---
    const f0 = await floorOf(host.token);
    check("hosted-mode", f0.data?.mode === "hosted" && f0.data?.you?.host === true, `mode=${f0.data?.mode}`);
    const ma0 = await media(a), mb0 = await media(b);
    check("listen-only-no-publish", ma0.localAudio === 0 && ma0.audioSenderTrack === false && mb0.localAudio === 0 && mb0.audioSenderTrack === false && mb0.localVideo === 0,
      `host=${JSON.stringify(ma0)} guest=${JSON.stringify(mb0)}`);

    // --- raise hand -> host approve -> grant; grant is NOT auto-mic ---
    await waitClickAria(b, "举手发言");
    const raised = await waitFloor(host.token, (f) => (f.hands || []).some((h) => h.participantId === gPid));
    check("raise-hand", !!raised, `hands=${JSON.stringify(raised?.hands)}`);
    await waitClick(a, "发言权", "[data-testid=floor-btn]"); // open host floor drawer
    await waitClick(a, "批准", ".mini-btn");
    const granted = await waitFloor(host.token, (f) => f.floorParticipantId === gPid);
    check("host-grant-floor", !!granted, `floor=${granted?.floorParticipantId} gen=${granted?.floorGen}`);
    await sleep(700); // give the client a chance to (wrongly) auto-open mic
    const mbG = await media(b);
    const bfG = await floorOf(guest.token);
    check("grant-not-auto-mic", bfG.data?.you?.holdsFloor === true && mbG.localAudio === 0 && mbG.audioSenderTrack === false,
      `holdsFloor=${bfG.data?.you?.holdsFloor} media=${JSON.stringify(mbG)}`);

    // --- holder explicitly opens mic -> host hears ---
    await waitClickAria(b, "麦克风");
    await b.waitForFunction(() => window.__sfu?.localStream?.getAudioTracks?.().some((t) => t.readyState === "live") && !!window.__sfu?.audioSender?.track, null, { timeout: 12000 });
    const mbOn = await media(b);
    check("explicit-mic-on", mbOn.localAudio >= 1 && mbOn.audioSenderTrack === true, JSON.stringify(mbOn));
    await a.waitForFunction(() => [...window.__sfu.remoteStreams.values()].some((st) => st.getAudioTracks().some((t) => t.readyState === "live")), null, { timeout: 15000 });
    await sleep(1200);
    const bytes = await inboundAudio(a);
    const maOn = await media(a);
    check("host-hears-holder", maOn.remoteAudio >= 1 && bytes > 0, `remoteAudio=${maOn.remoteAudio} inboundBytes=${bytes}`);
    report.hears = { remoteAudio: maOn.remoteAudio, inboundBytes: bytes };

    // --- host revoke stops the holder's capture ---
    await waitClick(a, "撤销", ".mini-btn");
    const revoked = await waitFloor(host.token, (f) => f.floorParticipantId == null);
    check("host-revoke-floor", !!revoked, `floor=${revoked?.floorParticipantId}`);
    await b.waitForFunction(() => !window.__sfu?.audioSender?.track && !(window.__sfu?.localStream?.getAudioTracks?.() || []).some((t) => t.readyState === "live"), null, { timeout: 8000 }).catch(() => {});
    const mbRev = await media(b);
    check("revoke-stops-mic", mbRev.localAudio === 0 && mbRev.audioSenderTrack === false, JSON.stringify(mbRev));

    // --- yield (release) and transfer by the holder ---
    await rest("POST", `/api/meeting/${room}/floor/grant`, { participantId: gPid }, host.token);
    await waitFloor(guest.token, (f) => f.you?.holdsFloor === true);
    await waitClick(b, "发言权", "[data-testid=floor-btn]");
    await waitClick(b, "让出发言权", ".mini-btn");
    const yielded = await waitFloor(host.token, (f) => f.floorParticipantId == null);
    check("holder-yield-floor", !!yielded, `floor=${yielded?.floorParticipantId}`);
    await rest("POST", `/api/meeting/${room}/floor/grant`, { participantId: gPid }, host.token);
    await waitFloor(guest.token, (f) => f.you?.holdsFloor === true);
    await b.waitForFunction(() => [...document.querySelectorAll(".floor-transfer .mini-btn")].length > 0, null, { timeout: 6000 }).catch(() => {});
    await waitClick(b, host.displayName, ".floor-transfer .mini-btn");
    const transferred = await waitFloor(host.token, (f) => f.floorParticipantId === hPid);
    check("holder-transfer-floor", !!transferred, `floor=${transferred?.floorParticipantId} expected=${hPid}`);
    await rest("POST", `/api/meeting/${room}/floor/revoke`, {}, host.token);

    // --- screen request -> approve -> grant is NOT auto-capture; explicit share works ---
    await waitClickAria(b, "屏幕共享"); // hosted, no screen right -> request
    const sreq = await waitFloor(host.token, (f) => (f.screenRequests || []).some((s) => s.participantId === gPid));
    check("screen-request", !!sreq, `reqs=${JSON.stringify(sreq?.screenRequests)}`);
    await waitClick(a, "批准", ".mini-btn");
    const sgrant = await waitFloor(host.token, (f) => f.screenParticipantId === gPid);
    check("host-grant-screen", !!sgrant, `screen=${sgrant?.screenParticipantId}`);
    await sleep(700);
    const mbSG = await media(b);
    const bfSG = await floorOf(guest.token);
    check("grant-not-auto-capture", bfSG.data?.you?.holdsScreen === true && mbSG.localVideo === 0 && mbSG.videoSenderTrack === false,
      `holdsScreen=${bfSG.data?.you?.holdsScreen} media=${JSON.stringify(mbSG)}`);
    await waitClickAria(b, "屏幕共享"); // now holds screen -> start capture
    await b.waitForFunction(() => !!window.__sfu?.videoSender?.track, null, { timeout: 12000 });
    await a.waitForFunction(() => [...window.__sfu.remoteStreams.values()].some((st) => st.getVideoTracks().some((t) => t.readyState === "live")), null, { timeout: 15000 }).catch(() => {});
    const mbShare = await media(b), maShare = await media(a);
    check("explicit-share-on", mbShare.videoSenderTrack === true && mbShare.localVideo >= 1, JSON.stringify(mbShare));
    report.share = { guestVideo: mbShare.localVideo, hostRemoteVideo: maShare.remoteVideo };

    // --- reconnect preserves grant, does NOT auto-resume capture ---
    const ticketBefore = await b.evaluate(() => window.__sfu.ticket);
    await b.evaluate(() => { window.__sfu._intentionalClose = false; window.__sfu.ws.close(); });
    await b.waitForFunction((before) => window.__sfu?.ticket !== before && !!window.__sfu?.localPeerId, ticketBefore, { timeout: 25000 });
    await sleep(1000);
    const bfRec = await floorOf(guest.token);
    const mbRec = await media(b);
    check("reconnect-preserves-grant", bfRec.data?.you?.holdsScreen === true, `holdsScreen=${bfRec.data?.you?.holdsScreen} holdsFloor=${bfRec.data?.you?.holdsFloor}`);
    check("reconnect-no-auto-capture", mbRec.localVideo === 0 && mbRec.localAudio === 0 && mbRec.videoSenderTrack === false,
      JSON.stringify(mbRec));
    report.reconnect = { ticketChanged: true, holdsScreen: bfRec.data?.you?.holdsScreen, media: mbRec };

    const allOk = Object.values(results).every(Boolean);
    report.ok = allOk;
    fs.writeFileSync(path.join(EVIDENCE, "floor-control.json"), JSON.stringify({ at: new Date().toISOString(), results, report }, null, 2));
    console.log(JSON.stringify(results, null, 2));
    console.log(allOk ? "FLOOR_CONTROL_PASS" : "FLOOR_CONTROL_FAIL");
    if (!allOk) process.exitCode = 1;
  } catch (e) {
    console.error("ERR", e.stack || e.message);
    fs.writeFileSync(path.join(EVIDENCE, "floor-control.json"), JSON.stringify({ at: new Date().toISOString(), results, report, error: e.message }, null, 2));
    process.exitCode = 1;
  } finally {
    clearTimeout(wd);
    await Promise.race([browser.close(), sleep(5000)]);
    cleanup();
  }
}
main().catch((e) => { console.error("ERR", e.message); process.exit(1); });