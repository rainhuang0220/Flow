/* P0 真机失败专项门禁：屏幕共享必须独立于麦克风（isolated stack :8180/:7200/:3100）。
 *
 * 根因（生产 90f224a sfu-client.js）：replaceVideoTrack 在无视频 sender 时
 *   pc.addTransceiver(track, { direction:'sendonly', streams:[this.localStream] })
 * 主持式纯收听成员（从未开麦）localStream===null → streams:[null] → 原生
 *   "Failed to convert value to 'MediaStream'"。且 localStream 为 null 时共享轨
 *   从未挂入任何本地流，disableVideo 无法定位停止它（采集泄漏）。
 * 既有 share 门禁只用 open 房（入会即开麦）或先开过麦的 guest（disableMic 后留下
 *   非 null 的空 MediaStream），严格 null 路径从未被覆盖 —— 这就是 26/26 漏掉真机失败的原因。
 *
 * 诚实边界：getDisplayMedia 用 canvas.captureStream 产出「真实 MediaStream / 真实轨道」，
 *   addTransceiver / MediaStream 构造器走引擎原生路径（不被 shim），故原生类型错误真实暴露。
 *   麦克风拒绝用 __denyMic 标志模拟权限态（不触碰屏幕/MediaStream 路径）。
 *   真实 OS 屏幕选择器需人工干预，列为人工门禁，不在此冒充。
 * RED（未修复客户端）→ GREEN（修复后）。证据：evidence/share-no-mic.json（+ red/ 修复前）。 */
const path = require("path");
const fs = require("fs");
const X = path.resolve(__dirname, "..");
const { ensureBackend, startStack, BASE, SFU_PORT, log } = require(path.join(X, "lib/stack"));
const { launchChromium, newPage, joinViaUI } = require(path.join(X, "lib/page"));
const { makeUser, makeRoom } = require(path.join(X, "../e2e/helpers"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const EVIDENCE = path.join(X, "evidence");
const RED = !!process.env.SHARE_NO_MIC_RED;

// 音频合成（真实音轨）+ __denyMic 权限态模拟；屏幕走真实 canvas MediaStream；
// getUserMedia(video) 计数（= 摄像头请求，产品无摄像头，必须恒 0）。
const MEDIA_SHIM = () => {
  const md = navigator.mediaDevices; if (!md) return;
  window.__displayStreams = []; window.__gumVideoCalls = 0; window.__denyMic = false;
  const proto = Object.getPrototypeOf(md);
  const target = proto && Object.getOwnPropertyDescriptor(proto, "getUserMedia") ? proto : md;
  const orig = Object.getOwnPropertyDescriptor(target, "getUserMedia").value;
  const AC = window.AudioContext || window.webkitAudioContext; let ctx = null;
  const ensure = () => { if (!ctx && AC) { try { ctx = new AC(); } catch (_) {} } return ctx; };
  const resume = () => { const c = ensure(); if (c && c.state !== "running") { try { c.resume(); } catch (_) {} } };
  for (const ev of ["pointerdown", "click", "keydown", "touchstart"]) window.addEventListener(ev, resume, true);
  Object.defineProperty(target, "getUserMedia", {
    value: async function (c) {
      if (c && c.video) window.__gumVideoCalls++;
      if (c && c.audio && !c.video) {
        if (window.__denyMic) throw new DOMException("Permission denied", "NotAllowedError");
        const cc = ensure();
        if (cc) {
          if (cc.state !== "running") { try { await cc.resume(); } catch (_) {} }
          const o = cc.createOscillator(); o.frequency.value = 440;
          const g = cc.createGain(); g.gain.value = 0.25;
          const d = cc.createMediaStreamDestination(); o.connect(g); g.connect(d); o.start();
          return d.stream;
        }
      }
      return orig.call(this, c);
    }, writable: true, configurable: true
  });
  md.getDisplayMedia = async () => {
    if (window.__rejectDisplayOnce) {
      window.__rejectDisplayOnce = false;
      throw new DOMException("Permission denied", "NotAllowedError");
    }
    if (window.__holdDisplay) {
      await new Promise((resolve) => { window.__releaseDisplay = resolve; });
    }
    const c = document.createElement("canvas"); c.width = 640; c.height = 360;
    const g = c.getContext("2d"); let t = 0;
    const paint = () => { g.fillStyle = "#1e3a8a"; g.fillRect(0, 0, 640, 360); g.fillStyle = "#fff"; g.font = "28px sans-serif"; g.fillText("FLOW NO-MIC " + t, 40, 180); };
    paint(); const iv = setInterval(() => { t++; paint(); }, 200);
    const s = c.captureStream(15);
    s.getVideoTracks()[0].addEventListener("ended", () => clearInterval(iv));
    window.__displayStreams.push(s);
    return s;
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
const isSharing = (p) => p.evaluate(() => document.querySelector('[aria-label="屏幕共享"]')?.getAttribute("aria-pressed") === "true");
const media = (page) => page.evaluate(() => {
  const s = window.__sfu, ls = s?.localStream;
  const live = (st, k) => (st?.getTracks?.() || []).filter((t) => t.kind === k && t.readyState === "live").length;
  return {
    localStreamNull: ls === null,
    localStreamIsMediaStream: ls instanceof MediaStream,
    localAudio: live(ls, "audio"), localVideo: live(ls, "video"),
    audioSenderTrack: !!s?.audioSender?.track, videoSenderTrack: !!s?.videoSender?.track,
    videoSenderReady: s?.videoSender?.track?.readyState || null,
    videoSenders: s?.pc ? s.pc.getSenders().filter((x) => x.track?.kind === "video").length : -1,
    pc: s?.pc?.connectionState || null,
    remoteVideo: [...(s?.remoteStreams?.values?.() || [])].filter((st) => live(st, "video")).length,
    gumVideoCalls: window.__gumVideoCalls,
    displayTracks: (window.__displayStreams || []).flatMap((st) => st.getTracks().map((t) => t.readyState)),
  };
});
// 记录 startScreenShare 的真实抛错（原生 MediaStream 转换错误在此暴露）
async function hookShareError(p) {
  await p.evaluate(() => {
    window.__shareErr = null;
    const s = window.__sfu; const orig = s.startScreenShare.bind(s);
    s.startScreenShare = async (o) => { try { return await orig(o); } catch (e) { window.__shareErr = String((e && e.message) || e); throw e; } };
  });
}
const shareErr = (p) => p.evaluate(() => window.__shareErr);
async function waitShare(p, on, timeout = 12000) {
  await p.waitForFunction((want) => (document.querySelector('[aria-label="屏幕共享"]')?.getAttribute("aria-pressed") === "true") === want, on, { timeout, polling: 200 }).catch(() => {});
}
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
  if (await stackUp()) log("[no-mic] reusing stack"); else ({ cleanup } = await startStack());
  const wd = setTimeout(() => { console.error("WATCHDOG 240s"); console.log(JSON.stringify(results)); cleanup(); process.exit(2); }, 240000); wd.unref?.();
  const host = await makeUser("nm-host");
  const guest = await makeUser("nm-guest");
  const room = await makeRoom(host.token, "share no mic gate", "hosted");
  const report = { room, red: RED };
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
    const a = await newPage(browser, { user: host, shim: false });
    await a.addInitScript(MEDIA_SHIM);
    a.on("pageerror", (e) => console.error("[pageerror A]", e.message));
    await joinViaUI(a, room, { waitPc: false });
    const hPid = await pidOf(host);
    report.hPid = hPid;
    await hookShareError(a);

    // --- 0. 原生 MediaStream 行为（真实 API，不被 shim）：根因复现 ---
    const native = await a.evaluate(() => {
      const out = { msReal: false, trackReal: false, nullStreamsThrows: false, nullStreamsMsg: null, emptyMsOk: false };
      try {
        const ms = new MediaStream(); out.msReal = ms instanceof MediaStream;
        const c = document.createElement("canvas"); c.width = 320; c.height = 180;
        const st = c.captureStream(15); const tr = st.getVideoTracks()[0];
        out.trackReal = tr instanceof MediaStreamTrack;
        const pc = new RTCPeerConnection();
        try { pc.addTransceiver(tr, { direction: "sendonly", streams: [null] }); }
        catch (e) { out.nullStreamsThrows = true; out.nullStreamsMsg = String(e.message); }
        // 非 null 空 MediaStream 是合法的（解释既有门禁为何漏掉严格 null）
        try { pc.addTransceiver(tr, { direction: "sendonly", streams: [new MediaStream()] }); out.emptyMsOk = true; } catch (_) {}
        pc.close(); st.getTracks().forEach((t) => t.stop());
      } catch (e) { out.err = String(e.message); }
      return out;
    });
    report.native = native;
    check("native-mediastream-real", native.msReal && native.trackReal, JSON.stringify(native));
    check("native-null-streams-throws", native.nullStreamsThrows && /MediaStream/.test(native.nullStreamsMsg || ""), native.nullStreamsMsg);

    // --- 1. 房主独处主持式：localStream 严格 null ---
    const m0 = await media(a);
    check("host-alone-listen-only-null", m0.localStreamNull === true && m0.localVideo === 0 && m0.videoSenderTrack === false, JSON.stringify(m0));

    // --- 2. 隔离屏幕 bug：先 REST 授共享权给房主，再点共享（不依赖自获权 UX）---
    await rest("POST", `/api/meeting/${room}/screen/grant`, { participantId: hPid }, host.token);
    await waitFloor(host.token, (f) => f.you?.holdsScreen === true);
    await clickAria(a, "屏幕共享");
    await waitShare(a, true);
    await sleep(800);
    const m2 = await media(a);
    report.restGranted = { media: m2, err: await shareErr(a) };
    check("rest-granted-share-no-mic", m2.videoSenderTrack === true && m2.videoSenderReady === "live" && m2.localVideo >= 1, JSON.stringify({ err: report.restGranted.err, video: m2.videoSenderReady, localVideo: m2.localVideo }));
    check("share-localStream-real-mediastream", m2.localStreamIsMediaStream === true && m2.localStreamNull === false, JSON.stringify({ isMs: m2.localStreamIsMediaStream, null: m2.localStreamNull }));
    check("share-no-camera", m2.gumVideoCalls === 0, `gumVideoCalls=${m2.gumVideoCalls}`);

    // --- 3. 停止 → 再次共享：无泄漏，单视频 sender ---
    await clickAria(a, "屏幕共享");
    await waitShare(a, false);
    await sleep(600);
    const mStop = await media(a);
    check("stop-releases-track", mStop.videoSenderTrack === false && mStop.displayTracks.every((s) => s === "ended"), JSON.stringify({ track: mStop.videoSenderTrack, tracks: mStop.displayTracks }));
    await clickAria(a, "屏幕共享");
    await waitShare(a, true);
    await sleep(600);
    const mRe = await media(a);
    check("reshare-single-sender", mRe.videoSenderTrack === true && mRe.videoSenders === 1 && mRe.localVideo >= 1, JSON.stringify({ senders: mRe.videoSenders, video: mRe.videoSenderReady }));

    // --- 4. 浏览器原生停止（合成 ended）：释放采集，不开摄像头 ---
    await a.evaluate(() => { const t = window.__sfu.localStream?.getVideoTracks?.()[0]; if (t) t.dispatchEvent(new Event("ended")); });
    await waitShare(a, false);
    await sleep(800);
    const mNative = await media(a);
    check("native-stop-releases", mNative.videoSenderTrack === false && mNative.displayTracks.every((s) => s === "ended") && mNative.gumVideoCalls === 0, JSON.stringify({ track: mNative.videoSenderTrack, tracks: mNative.displayTracks }));

    // --- 5. 房主自获共享权 UX：撤销后独处点共享 → 直接共享（无需自我审批）---
    await rest("POST", `/api/meeting/${room}/screen/revoke`, {}, host.token);
    await waitFloor(host.token, (f) => f.screenParticipantId == null);
    await clickAria(a, "屏幕共享");
    await waitShare(a, true);
    await sleep(600);
    const fSelf = await floorOf(host.token);
    const mSelf = await media(a);
    report.selfGrant = { screen: fSelf.data?.screenParticipantId, holdsScreen: fSelf.data?.you?.holdsScreen, reqs: fSelf.data?.screenRequests, media: mSelf };
    check("host-direct-share-self-grant", mSelf.videoSenderTrack === true && fSelf.data?.you?.holdsScreen === true && fSelf.data?.screenParticipantId === hPid && (fSelf.data?.screenRequests || []).length === 0,
      JSON.stringify({ holds: fSelf.data?.you?.holdsScreen, screen: fSelf.data?.screenParticipantId, reqs: (fSelf.data?.screenRequests || []).length, video: mSelf.videoSenderReady }));

    // --- 6. 共享后开麦：两项独立（房主自获发言权 + 显式开麦）---
    await clickAria(a, "麦克风");
    await a.waitForFunction(() => !!window.__sfu?.audioSender?.track && window.__sfu?.localStream?.getAudioTracks?.().some((t) => t.readyState === "live"), null, { timeout: 12000 }).catch(() => {});
    await sleep(600);
    const mBoth = await media(a);
    check("share-then-mic-independent", mBoth.audioSenderTrack === true && mBoth.localAudio >= 1 && mBoth.videoSenderTrack === true, JSON.stringify({ audio: mBoth.localAudio, video: mBoth.videoSenderReady, audioSender: mBoth.audioSenderTrack }));
    // 收尾：停共享停麦，回到干净态
    await clickAria(a, "屏幕共享"); await waitShare(a, false);

    // --- 7. 麦克风被拒仍能共享（open 房，__denyMic 模拟权限拒绝）---
    const openRoom = await makeRoom(host.token, "no mic open", "open");
    const oa = await newPage(browser, { user: host, shim: false });
    await oa.addInitScript(MEDIA_SHIM);
    await oa.addInitScript(() => { window.__denyMic = true; });
    oa.on("pageerror", (e) => console.error("[pageerror OA]", e.message));
    await joinViaUI(oa, openRoom, { waitPc: false });
    await sleep(600);
    const od0 = await media(oa);
    await hookShareError(oa);
    await clickAria(oa, "屏幕共享");
    await waitShare(oa, true);
    await sleep(700);
    const od1 = await media(oa);
    report.micDenied = { before: od0, after: od1, err: await shareErr(oa) };
    check("mic-denied-still-shares", od0.localStreamNull === true && od1.videoSenderTrack === true && od1.localVideo >= 1 && od1.localStreamIsMediaStream === true,
      JSON.stringify({ beforeNull: od0.localStreamNull, video: od1.videoSenderReady, err: report.micDenied.err }));
    await oa.context().close();

    // --- 8. 主持式听众获共享权但无发言权，仍能共享；房主撤销 → 停止 ---
    const b = await newPage(browser, { user: guest, shim: false });
    await b.addInitScript(MEDIA_SHIM);
    b.on("pageerror", (e) => console.error("[pageerror B]", e.message));
    await joinViaUI(b, room, { waitPc: false });
    const gPid = await pidOf(guest);
    await hookShareError(b);
    const gb0 = await media(b);
    await rest("POST", `/api/meeting/${room}/screen/grant`, { participantId: gPid }, host.token);
    await waitFloor(guest.token, (f) => f.you?.holdsScreen === true);
    const fNoFloor = await floorOf(guest.token);
    await clickAria(b, "屏幕共享");
    await waitShare(b, true);
    await b.waitForFunction(() => !!window.__sfu?.videoSender?.track, null, { timeout: 12000 }).catch(() => {});
    await a.waitForFunction(() => [...window.__sfu.remoteStreams.values()].some((st) => st.getVideoTracks().some((t) => t.readyState === "live")), null, { timeout: 15000 }).catch(() => {});
    await sleep(800);
    const gb1 = await media(b), ga1 = await media(a);
    report.listener = { before: gb0, holdsFloor: fNoFloor.data?.you?.holdsFloor, after: gb1, hostRemoteVideo: ga1.remoteVideo, err: await shareErr(b) };
    check("listener-screen-only-shares", gb0.localStreamNull === true && fNoFloor.data?.you?.holdsFloor === false && gb1.videoSenderTrack === true && gb1.localVideo >= 1,
      JSON.stringify({ beforeNull: gb0.localStreamNull, holdsFloor: fNoFloor.data?.you?.holdsFloor, video: gb1.videoSenderReady, err: report.listener.err }));
    check("host-sees-listener-share", ga1.remoteVideo >= 1, `hostRemoteVideo=${ga1.remoteVideo}`);
    // 房主撤销共享权 → 听众采集停止、轨道释放
    await rest("POST", `/api/meeting/${room}/screen/revoke`, {}, host.token);
    await b.waitForFunction(() => !window.__sfu?.videoSender?.track && document.querySelector('[aria-label="屏幕共享"]')?.getAttribute("aria-pressed") !== "true", null, { timeout: 10000 }).catch(() => {});
    await sleep(700);
    const gbRev = await media(b);
    check("revoke-screen-stops-listener", gbRev.videoSenderTrack === false && gbRev.displayTracks.every((s) => s === "ended") && !(await isSharing(b)), JSON.stringify({ track: gbRev.videoSenderTrack, tracks: gbRev.displayTracks }));

    // --- 9. 启动失败释放全部屏幕采集轨道 ---
    await rest("POST", `/api/meeting/${room}/screen/grant`, { participantId: gPid }, host.token);
    await waitFloor(guest.token, (f) => f.you?.holdsScreen === true);
    await b.evaluate(() => { const s = window.__sfu; s.__origReplace = s.replaceVideoTrack.bind(s); s.replaceVideoTrack = async () => { throw new Error("injected publish failure"); }; });
    await clickAria(b, "屏幕共享");
    await sleep(1200);
    const gbFail = await media(b);
    check("failure-releases-all-tracks", !(await isSharing(b)) && gbFail.displayTracks.every((s) => s === "ended") && gbFail.videoSenderTrack === false, JSON.stringify({ tracks: gbFail.displayTracks, track: gbFail.videoSenderTrack }));
    await b.evaluate(() => { const s = window.__sfu; s.replaceVideoTrack = s.__origReplace; });

    // --- 10. 房主空闲时快速双击：第二次在队列里变成停止，不留下第二路采集 ---
    await rest("POST", `/api/meeting/${room}/screen/revoke`, {}, host.token);
    await waitFloor(host.token, (f) => f.screenParticipantId == null);
    await sleep(800);
    const streamsBeforeRapid = await a.evaluate(() => (window.__displayStreams || []).length);
    await a.evaluate(() => {
      const btn = document.querySelector('[aria-label="屏幕共享"]');
      btn.click(); btn.click();
    });
    await sleep(2500);
    const mRapid = await media(a);
    const streamsAfterRapid = await a.evaluate(() => (window.__displayStreams || []).length);
    check("host-rapid-double-click-off", !(await isSharing(a)) && mRapid.videoSenderTrack === false && streamsAfterRapid === streamsBeforeRapid + 1 && mRapid.displayTracks.every((s) => s === "ended"), JSON.stringify({ added: streamsAfterRapid - streamsBeforeRapid, tracks: mRapid.displayTracks, sender: mRapid.videoSenderTrack }));

    // --- 11. 房主确认接管后取消选择器：不授权，对方继续共享 ---
    await rest("POST", `/api/meeting/${room}/screen/grant`, { participantId: gPid }, host.token);
    await waitFloor(guest.token, (f) => f.you?.holdsScreen === true);
    await clickAria(b, "屏幕共享");
    await waitShare(b, true);
    await b.waitForFunction(() => !!window.__sfu?.videoSender?.track, null, { timeout: 12000 }).catch(() => {});
    await clickAria(a, "屏幕共享");
    await a.waitForFunction(() => !!document.querySelector(".fb-overlay .fb-dialog"), null, { timeout: 6000 }).catch(() => {});
    await a.evaluate(() => { window.__rejectDisplayOnce = true; });
    await a.evaluate(() => { const btn = [...document.querySelectorAll(".fb-btn")].find((x) => x.textContent.includes("接管")); if (btn) btn.click(); });
    await sleep(1200);
    const fCancel = await floorOf(host.token);
    const mbCancel = await media(b);
    const maCancel = await media(a);
    check("picker-cancel-does-not-takeover", fCancel.data?.screenParticipantId === gPid && mbCancel.videoSenderTrack === true && !(await isSharing(a)) && maCancel.displayTracks.every((s) => s !== "live"), JSON.stringify({ screen: fCancel.data?.screenParticipantId, guest: mbCancel.videoSenderTrack, hostTracks: maCancel.displayTracks }));

    // --- 12. 选择器还开着时共享权给了别人：回来后不接管 ---
    await clickAria(b, "屏幕共享");
    await waitShare(b, false);
    await rest("POST", `/api/meeting/${room}/screen/revoke`, {}, host.token);
    await waitFloor(host.token, (f) => f.screenParticipantId == null);
    await a.evaluate(() => { window.__holdDisplay = true; window.__releaseDisplay = null; });
    await clickAria(a, "屏幕共享");
    await a.waitForFunction(() => typeof window.__releaseDisplay === "function", null, { timeout: 8000 }).catch(() => {});
    await rest("POST", `/api/meeting/${room}/screen/grant`, { participantId: gPid }, host.token);
    await waitFloor(host.token, (f) => f.screenParticipantId === gPid);
    await a.evaluate(() => { window.__holdDisplay = false; const r = window.__releaseDisplay; window.__releaseDisplay = null; if (r) r(); });
    await sleep(1500);
    const fRace = await floorOf(host.token);
    const maRace = await media(a);
    check("capture-window-does-not-steal", fRace.data?.screenParticipantId === gPid && !(await isSharing(a)) && maRace.videoSenderTrack === false && maRace.displayTracks.every((s) => s === "ended"), JSON.stringify({ screen: fRace.data?.screenParticipantId, tracks: maRace.displayTracks }));

    // --- 13. 自获权之后发布失败：采集释放，不留共享态 ---
    await rest("POST", `/api/meeting/${room}/screen/revoke`, {}, host.token);
    await waitFloor(host.token, (f) => f.screenParticipantId == null);
    await a.evaluate(() => { const s = window.__sfu; s.__origReplace = s.replaceVideoTrack.bind(s); s.replaceVideoTrack = async () => { throw new Error("injected publish failure"); }; });
    await clickAria(a, "屏幕共享");
    await sleep(1500);
    const maFail = await media(a);
    check("self-grant-publish-failure-releases", !(await isSharing(a)) && maFail.videoSenderTrack === false && maFail.displayTracks.every((s) => s === "ended"), JSON.stringify({ tracks: maFail.displayTracks, sender: maFail.videoSenderTrack }));
    await a.evaluate(() => { const s = window.__sfu; s.replaceVideoTrack = s.__origReplace; });

    // --- 14. 授权推送未确认：仍可发布，界面写策略同步中，不说限制已经生效 ---
    await rest("POST", `/api/meeting/${room}/screen/revoke`, {}, host.token);
    await waitFloor(host.token, (f) => f.screenParticipantId == null);
    await a.waitForFunction(() => !(document.querySelector(".floor-panel")?.textContent || "").includes("已获共享权"), null, { timeout: 8000 }).catch(() => {});
    const rewriteApplied = async (route) => {
      const response = await route.fetch();
      let json = {}; try { json = await response.json(); } catch (_) {}
      if (json && json.data) json.data.mediaApplied = false;
      await route.fulfill({ status: response.status(), contentType: "application/json", body: JSON.stringify(json) });
    };
    await a.route("**/api/meeting/*/screen/grant", rewriteApplied);
    // 授权广播随后的 GET 会带回真实的 true，把「策略同步中」冲掉。这条改写停在观察结束。
    await a.route("**/api/meeting/*/floor", async (route) => {
      if (route.request().method() !== "GET") return route.fallback();
      return rewriteApplied(route);
    });
    await clickAria(a, "屏幕共享");
    await waitShare(a, true);
    await a.waitForFunction(() => (document.querySelector(".floor-warn")?.textContent || "").includes("策略同步中"), null, { timeout: 8000 }).catch(() => {});
    const syncText = await a.evaluate(() => document.querySelector(".floor-warn")?.textContent || "");
    const maSync = await media(a);
    check("media-applied-false-syncing", maSync.videoSenderTrack === true && syncText.includes("策略同步中：媒体限制尚未生效"), `warn=${syncText} sender=${maSync.videoSenderReady}`);
    await a.unroute("**/api/meeting/*/screen/grant");
    await a.unroute("**/api/meeting/*/floor");
    await clickAria(a, "屏幕共享");
    await waitShare(a, false);

    // --- 15. 采集窗口内离开：不再向服务端要共享权，轨道不残留 ---
    await rest("POST", `/api/meeting/${room}/screen/revoke`, {}, host.token);
    await waitFloor(host.token, (f) => f.screenParticipantId == null);
    await a.evaluate(() => { window.__holdDisplay = true; window.__releaseDisplay = null; });
    await clickAria(a, "屏幕共享");
    await a.waitForFunction(() => typeof window.__releaseDisplay === "function", null, { timeout: 8000 }).catch(() => {});
    await a.evaluate(() => { const b = document.querySelector(".leave-btn"); if (b) b.click(); });
    await a.waitForFunction(() => !!document.querySelector(".fb-overlay .fb-dialog"), null, { timeout: 6000 }).catch(() => {});
    await a.evaluate(() => { const b = [...document.querySelectorAll(".fb-btn")].find((x) => x.textContent.trim() === "离开"); if (b) b.click(); });
    await sleep(400);
    await a.evaluate(() => { window.__holdDisplay = false; const r = window.__releaseDisplay; window.__releaseDisplay = null; if (r) r(); });
    await sleep(1200);
    const fLeft = await floorOf(guest.token);
    const maLeft = await media(a);
    check("leave-during-capture-no-grant", fLeft.data?.screenParticipantId == null && maLeft.displayTracks.every((s) => s === "ended"), JSON.stringify({ screen: fLeft.data?.screenParticipantId, tracks: maLeft.displayTracks }));

    const allOk = Object.values(results).every(Boolean);
    report.ok = allOk;
    const out = path.join(EVIDENCE, RED ? "red/share-no-mic.json" : "share-no-mic.json");
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, JSON.stringify({ at: new Date().toISOString(), results, report }, null, 2));
    console.log(JSON.stringify(results, null, 2));
    console.log(allOk ? "SHARE_NO_MIC_PASS" : "SHARE_NO_MIC_FAIL");
    if (!allOk) process.exitCode = 1;
  } catch (e) {
    console.error("ERR", e.stack || e.message);
    const out = path.join(EVIDENCE, RED ? "red/share-no-mic.json" : "share-no-mic.json");
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, JSON.stringify({ at: new Date().toISOString(), results, report, error: e.message }, null, 2));
    process.exitCode = 1;
  } finally {
    clearTimeout(wd);
    await Promise.race([browser.close(), sleep(5000)]);
    cleanup();
  }
}
main().catch((e) => { console.error("ERR", e.message); process.exit(1); });