/* RC3 P0: screen-share quality measurement — full real encode → SFU → decode chain.
 * Only the capture SOURCE is shimmed (deterministic reference canvas, same philosophy
 * as the audio shim); constraints pass-through is recorded, encoder/SFU/decoder/CSS real.
 *
 * Layers measured (task §3): capture settings + contentHint, sender encodings,
 * negotiated codec, per-layer outbound res/fps/bitrate/qualityLimitationReason,
 * inbound decode res/fps/bitrate/freezes, video element CSS size vs decoded size, DPR.
 *
 * Env: QMODE=canvas|native  QRES=1080|1440  QMOTION=0|1  QVIEW=desktop|mobile
 *      RC3_BASELINE=1 → evidence/rc3-baseline/, screenshots tagged baseline-*
 * Evidence: evidence/share-quality-<mode>-<res>-<motion>-<view>.json
 * Screenshots: docs/client/evidence/rc3-quality/ (committed, before/after comparison). */
const path = require("path");
const fs = require("fs");
const X = path.resolve(__dirname, "..");
const REPO = path.resolve(X, "../../..");
const { ensureBackend, startStack, BASE, SFU_PORT, log } = require(path.join(X, "lib/stack"));
const { launchChromium, newPage, joinViaUI, openMic, CHROMIUM_ARGS } = require(path.join(X, "lib/page"));
const { installQualityDisplay } = require(path.join(X, "lib/reference-frames"));
const { makeUser, makeRoom } = require(path.join(X, "../e2e/helpers"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const EVIDENCE = path.join(X, "evidence");
const SHOTS = path.join(REPO, "docs/client/evidence/rc3-quality");

const MODE = process.env.QMODE || "canvas";
const RES = process.env.QRES === "1440" ? { width: 2560, height: 1440 } : { width: 1920, height: 1080 };
const MOTION = process.env.QMOTION === "1";
const VIEW = process.env.QVIEW === "mobile" ? "mobile" : "desktop";
const FPS = MOTION ? 30 : 15;
const TAG = `${MODE}-${RES.height}-${MOTION ? "motion" : "static"}-${VIEW}`;
const PREFIX = process.env.RC3_BASELINE ? "baseline-" : "after-";

const results = {};
function check(name, ok, detail) { results[name] = ok; console.error(`${ok ? "PASS" : "FAIL"} ${name}${detail ? " :: " + detail : ""}`); }

// One in-page snapshot of every quality-relevant layer. role: 'sharer' | 'viewer'.
const snapshot = (p, role) => p.evaluate(async (role) => {
  const s = window.__sfu;
  if (!s?.pc) return null;
  const st = await s.pc.getStats();
  const codecs = {};
  const out = [];
  const inb = [];
  st.forEach((r) => {
    if (r.type === "codec") codecs[r.id] = { mimeType: r.mimeType, clockRate: r.clockRate, sdpFmtpLine: r.sdpFmtpLine };
    if (r.type === "outbound-rtp" && r.kind === "video") {
      out.push({
        rid: r.rid, ssrc: r.ssrc, frameWidth: r.frameWidth, frameHeight: r.frameHeight,
        framesPerSecond: r.framesPerSecond, framesEncoded: r.framesEncoded, keyFramesEncoded: r.keyFramesEncoded,
        bytesSent: r.bytesSent, packetsSent: r.packetsSent, targetBitrate: r.targetBitrate,
        qualityLimitationReason: r.qualityLimitationReason, qualityLimitationDurations: r.qualityLimitationDurations,
        encoderImplementation: r.encoderImplementation, codec: codecs[r.codecId]?.mimeType,
        pliCount: r.pliCount, nackCount: r.nackCount, firCount: r.firCount,
        totalEncodeTime: r.totalEncodeTime, active: r.active
      });
    }
    if (r.type === "inbound-rtp" && r.kind === "video") {
      inb.push({
        ssrc: r.ssrc, frameWidth: r.frameWidth, frameHeight: r.frameHeight,
        framesPerSecond: r.framesPerSecond, framesDecoded: r.framesDecoded, framesDropped: r.framesDropped,
        bytesReceived: r.bytesReceived, packetsReceived: r.packetsReceived, packetsLost: r.packetsLost,
        jitterBufferDelay: r.jitterBufferDelay, jitterBufferEmittedCount: r.jitterBufferEmittedCount,
        decoderImplementation: r.decoderImplementation, codec: codecs[r.codecId]?.mimeType,
        pliCount: r.pliCount, freezeCount: r.freezeCount, totalFreezesDuration: r.totalFreezesDuration,
        totalInterFrameDelay: r.totalInterFrameDelay, framesRendered: r.framesRendered
      });
    }
  });
  const track = role === "sharer" ? s.videoSender?.track : null;
  const sender = role === "sharer" ? s.videoSender : null;
  const params = sender ? sender.getParameters() : null;
  const el = document.querySelector(".tile.screen video");
  const cs = el ? getComputedStyle(el) : null;
  const rect = el ? el.getBoundingClientRect() : null;
  const remoteTrack = role === "viewer" ? [...s.remoteStreams.values()].flatMap((x) => x.getVideoTracks())[0] : null;
  return {
    t: performance.now(),
    ice: s.pc.iceConnectionState,
    capture: track ? { settings: track.getSettings(), contentHint: track.contentHint, readyState: track.readyState, label: track.label } : null,
    gdmConstraints: window.__gdmConstraints || null,
    sender: params ? { degradationPreference: params.degradationPreference, encodings: params.encodings.map((e) => ({ rid: e.rid, active: e.active, scaleResolutionDownBy: e.scaleResolutionDownBy, maxBitrate: e.maxBitrate, maxFramerate: e.maxFramerate, scalabilityMode: e.scalabilityMode })) } : null,
    outbound: out,
    inbound: inb,
    remoteTrackSettings: remoteTrack ? remoteTrack.getSettings() : null,
    element: el ? {
      videoWidth: el.videoWidth, videoHeight: el.videoHeight,
      clientWidth: el.clientWidth, clientHeight: el.clientHeight,
      rect: rect ? { w: rect.width, h: rect.height } : null,
      objectFit: cs.objectFit, dpr: window.devicePixelRatio,
      tileRect: (() => { const t = el.closest(".tile"); const r = t?.getBoundingClientRect(); return r ? { w: r.width, h: r.height } : null; })()
    } : null
  };
}, role);

function deltas(before, after, key) {
  const dt = (after.t - before.t) / 1000;
  const b = before[key] || [];
  const a = after[key] || [];
  return a.map((row) => {
    const prev = b.find((x) => (row.rid != null ? x.rid === row.rid : x.ssrc === row.ssrc));
    if (!prev || dt <= 0) return { ...row, kbps: null, fpsDelta: null };
    const bytesKey = row.bytesSent != null ? "bytesSent" : "bytesReceived";
    const framesKey = row.framesEncoded != null ? "framesEncoded" : "framesDecoded";
    return {
      ...row,
      kbps: Math.max(0, ((row[bytesKey] - prev[bytesKey]) * 8) / dt / 1000),
      fpsDelta: (row[framesKey] - prev[framesKey]) / dt
    };
  });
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
  fs.mkdirSync(SHOTS, { recursive: true });
  await ensureBackend();
  let cleanup = () => {};
  if (await stackUp()) log("reusing"); else ({ cleanup } = await startStack());
  const wd = setTimeout(() => { console.error("WATCHDOG 150s"); console.log(JSON.stringify(results)); cleanup(); process.exit(2); }, 150000); wd.unref?.();
  const sharer = await makeUser("sq-sharer");
  const viewer = await makeUser("sq-viewer");
  const roomId = await makeRoom(sharer.token, `share quality ${TAG}`);
  const args = MODE === "native"
    ? [...CHROMIUM_ARGS, "--auto-select-desktop-capture-source=Entire screen"]
    : CHROMIUM_ARGS;
  const browser = await launchChromium({ args });
  const report = { config: { mode: MODE, res: RES, motion: MOTION, view: VIEW, fps: FPS }, room: roomId };
  try {
    const a = await newPage(browser, { user: sharer });
    if (MODE === "canvas") await a.addInitScript(installQualityDisplay, { ...RES, fps: FPS, mode: MOTION ? "motion" : "static" });
    const viewOpts = VIEW === "mobile"
      ? { user: viewer, viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true }
      : { user: viewer, viewport: { width: 1280, height: 900 } };
    const b = await newPage(browser, viewOpts);
    a.on("pageerror", (e) => console.error("[pageerror A]", e.message));
    b.on("pageerror", (e) => console.error("[pageerror B]", e.message));
    await joinViaUI(a, roomId);
    await joinViaUI(b, roomId);
    await openMic(a); await openMic(b);
    await a.waitForFunction(() => window.__sfu.remoteStreams.size >= 1, null, { timeout: 15000 });
    await b.waitForFunction(() => window.__sfu.remoteStreams.size >= 1, null, { timeout: 15000 });

    // start share
    await a.evaluate(() => document.querySelector('[aria-label="屏幕共享"]').click());
    await a.waitForFunction(() => document.querySelector('[aria-label="屏幕共享"]')?.getAttribute("aria-pressed") === "true", null, { timeout: 15000 });
    await b.waitForFunction(() => {
      const v = document.querySelector(".tile.screen video");
      return v && v.srcObject && v.videoWidth > 0;
    }, null, { timeout: 20000, polling: 400 });
    // Wait for the viewer to actually decode the full capture layer. Simulcast
    // layers ramp at different times and the SFU auto-upgrades unpinned viewers;
    // a viewer stuck on a low layer (or stalled forwarding) is the key defect.
    // videoWidth reflects the last decoded frame, so it is a faithful proxy.
    const t0 = Date.now();
    let reachedFull = false;
    try {
      await b.waitForFunction(([w, h]) => {
        const v = document.querySelector(".tile.screen video");
        return v && v.videoWidth === w && v.videoHeight === h;
      }, [RES.width, RES.height], { timeout: 15000, polling: 300 });
      reachedFull = true;
    } catch (_) { reachedFull = false; }
    report.timeToFullLayerMs = Date.now() - t0;
    report.reachedFullLayer = reachedFull;
    await sleep(1000); // settle on the reached layer

    const a1 = await snapshot(a, "sharer");
    const b1 = await snapshot(b, "viewer");
    await sleep(5000);
    const a2 = await snapshot(a, "sharer");
    const b2 = await snapshot(b, "viewer");
    report.sharer = { before: a1, after: a2, outboundDeltas: deltas(a1, a2, "outbound") };
    report.viewer = { before: b1, after: b2, inboundDeltas: deltas(b1, b2, "inbound") };

    // screenshots: ground-truth canvas, viewer video element, viewer full page, sharer preview
    if (MODE === "canvas") {
      const dataUrl = await a.evaluate(() => window.__qualityCanvas.toDataURL("image/png"));
      fs.writeFileSync(path.join(SHOTS, `${PREFIX}${TAG}-source.png`), Buffer.from(dataUrl.split(",")[1], "base64"));
    }
    const bVideo = b.locator(".tile.screen video");
    await bVideo.screenshot({ path: path.join(SHOTS, `${PREFIX}${TAG}-viewer-video.png`) });
    await b.screenshot({ path: path.join(SHOTS, `${PREFIX}${TAG}-viewer-page.png`) });
    const aVideo = a.locator(".tile.screen video");
    if (await aVideo.count()) await aVideo.screenshot({ path: path.join(SHOTS, `${PREFIX}${TAG}-sharer-preview.png`) });
    await a.screenshot({ path: path.join(SHOTS, `${PREFIX}${TAG}-sharer-page.png`) });

    // Fullscreen presentation: the tile downscales the delivered frame to ~883/364 CSS px,
    // so small text is unreadable even at full capture res. The viewer's fullscreen overlay
    // presents at viewport size. Measure it and capture before/after evidence.
    const fsBtn = b.locator(".tile.screen .fs-btn");
    if (await fsBtn.count()) {
      try {
        await fsBtn.first().click();
        await b.waitForFunction(() => {
          const v = document.querySelector(".fs-overlay video");
          return v && v.videoWidth > 0;
        }, null, { timeout: 8000, polling: 300 });
        await sleep(600);
        const fs = await b.evaluate(() => {
          const v = document.querySelector(".fs-overlay video");
          if (!v) return null;
          const cs = getComputedStyle(v);
          const r = v.getBoundingClientRect();
          return {
            videoWidth: v.videoWidth, videoHeight: v.videoHeight,
            clientWidth: v.clientWidth, clientHeight: v.clientHeight,
            rect: { w: r.width, h: r.height }, objectFit: cs.objectFit,
            dpr: window.devicePixelRatio, innerWidth: window.innerWidth, innerHeight: window.innerHeight
          };
        });
        if (fs) {
          report.fullscreen = fs;
          report.fullscreenPresentationScale = +(fs.videoWidth / (fs.clientWidth * fs.dpr)).toFixed(3);
          check("fullscreen-fills-viewport", fs.clientWidth >= fs.innerWidth * 0.9, `css=${fs.clientWidth} vs innerWidth=${fs.innerWidth} (tile css=${b2.element?.clientWidth})`);
          check("fullscreen-not-upscaled", fs.videoWidth >= fs.clientWidth * fs.dpr, JSON.stringify({ video: [fs.videoWidth, fs.videoHeight], css: [fs.clientWidth, fs.clientHeight], dpr: fs.dpr, scale: report.fullscreenPresentationScale }));
          await b.locator(".fs-overlay video").screenshot({ path: path.join(SHOTS, `${PREFIX}${TAG}-fullscreen-video.png`) });
          await b.screenshot({ path: path.join(SHOTS, `${PREFIX}${TAG}-fullscreen-page.png`) });
        }
        await b.evaluate(() => document.querySelector(".fs-act.strong")?.click());
        await b.waitForFunction(() => !document.querySelector(".fs-overlay"), null, { timeout: 5000 }).catch(() => {});
      } catch (e) { console.error("[fullscreen]", e.message); }
    }

    // objective invariants (subjective 60/75 scoring stays with the user)
    const vIn = report.viewer.inboundDeltas[0];
    const vEl = b2.element;
    if (vEl) report.presentationScale = +(vEl.videoWidth / (vEl.clientWidth * vEl.dpr)).toFixed(3);
    check("viewer-decodes-video", !!vIn && vIn.framesDecoded > 0, JSON.stringify(vIn && { w: vIn.frameWidth, h: vIn.frameHeight, dec: vIn.framesDecoded }));
    if (MODE === "canvas") {
      check("viewer-gets-full-layer", reachedFull && !!vIn && vIn.frameWidth === RES.width && vIn.frameHeight === RES.height, `${vIn?.frameWidth}×${vIn?.frameHeight} reached=${reachedFull} in ${report.timeToFullLayerMs}ms vs capture ${RES.width}×${RES.height}`);
    }
    check("viewer-forwarding-live", !!vIn && (vIn.kbps || 0) > 1, `kbps=${vIn?.kbps?.toFixed(0)} (~0 means forwarding stalled)`);
    check("element-not-upscaled", !!vEl && vEl.videoWidth >= vEl.clientWidth * vEl.dpr, JSON.stringify(vEl && { video: [vEl.videoWidth, vEl.videoHeight], css: [vEl.clientWidth, vEl.clientHeight], dpr: vEl.dpr, scale: report.presentationScale }));
    if (MOTION) {
      check("motion-fps-at-least-10", !!vIn && vIn.fpsDelta >= 10, `fps=${vIn?.fpsDelta?.toFixed(1)}`);
      check("no-freeze-storm", !!vIn && (vIn.totalFreezesDuration || 0) - (b1.inbound[0]?.totalFreezesDuration || 0) < 2, `freezeDelta=${((vIn?.totalFreezesDuration || 0) - (b1.inbound[0]?.totalFreezesDuration || 0)).toFixed(2)}s`);
    }
    const limitReasons = report.sharer.outboundDeltas.map((r) => r.qualityLimitationReason);
    report.qualityLimitationReasons = limitReasons;

    // restrained quality entry (自动/清晰/流畅): a live switch must re-apply encoder params.
    const sqClear = a.locator(".share-quality .sq-btn", { hasText: "清晰" });
    if (await sqClear.count()) {
      await sqClear.click();
      await sleep(400);
      const switched = await a.evaluate(() => {
        const s = window.__sfu;
        const p = s?.videoSender?.getParameters();
        return {
          degradationPreference: p?.degradationPreference,
          maxBitrate: p?.encodings?.[0]?.maxBitrate,
          maxFramerate: p?.encodings?.[0]?.maxFramerate,
          contentHint: s?.videoSender?.track?.contentHint,
          pressed: document.querySelector(".share-quality .sq-btn.on")?.textContent
        };
      });
      report.profileSwitch = switched;
      check("quality-switch-applies", switched.degradationPreference === "maintain-resolution" && switched.maxBitrate === 5000000 && switched.contentHint === "detail" && switched.pressed === "清晰", JSON.stringify(switched));
      await a.locator(".share-quality .sq-btn", { hasText: "自动" }).click();
      await sleep(200);
    }

    // stop share, verify release (RC2 lifecycle invariant still holds)
    await a.evaluate(() => document.querySelector('[aria-label="屏幕共享"]').click());
    await a.waitForFunction(() => document.querySelector('[aria-label="屏幕共享"]')?.getAttribute("aria-pressed") !== "true", null, { timeout: 10000 });
    await sleep(800);
    const released = await a.evaluate(() => ({
      senderTrack: window.__sfu.videoSender?.track?.readyState || null,
      videoSenders: window.__sfu.pc.getSenders().filter((x) => x.track?.kind === "video").length
    }));
    check("stop-releases-video", released.senderTrack === null && released.videoSenders === 0, JSON.stringify(released));

    const allOk = Object.values(results).every(Boolean);
    report.ok = allOk;
    report.screenshots = fs.readdirSync(SHOTS).filter((f) => f.startsWith(`${PREFIX}${TAG}`));
    const outName = `share-quality-${TAG}.json`;
    const out = path.join(EVIDENCE, process.env.RC3_BASELINE ? "rc3-baseline" : "", outName);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, JSON.stringify({ at: new Date().toISOString(), results, report }, null, 2));
    console.log(JSON.stringify(results, null, 2));
    console.log(allOk ? "SHARE_QUALITY_PASS" : "SHARE_QUALITY_FAIL");
    if (!allOk) process.exitCode = 1;
  } catch (e) {
    console.error("ERR", e.stack || e.message);
    process.exitCode = 1;
  } finally {
    clearTimeout(wd);
    await Promise.race([browser.close(), sleep(5000)]);
    cleanup();
  }
}
main().catch((e) => { console.error("ERR", e.message); process.exit(1); });