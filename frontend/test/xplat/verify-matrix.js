/**
 * 跨浏览器 × 跨尺寸测试矩阵编排器。
 *
 * 默认：布局矩阵 {chromium, webkit} × {desktop 1280×900, mobile 390×844,
 *       tablet 820×1180, landscape 844×390} + 双引擎媒体门禁（真 WebRTC/SFU）。
 * --full：追加 Chromium 专项门禁（触控批注 / 诊断 / PWA / 离开 / 重连 /
 *       共享音频 / 共享停止定格 / 自动播放拦截 / 设备切换 /
 *       RC2：共享生命周期 / 麦克风重试单轨 / 终止通知信任边界）。
 *
 * 栈只起一次，各 probe 复用 :7200/:3100（隔离 backend :8180 需已启动，见 start-backend.sh）。
 * 证据：evidence/matrix.json（逐格 pass/exit/token/耗时/输出尾）。exit 0 = 全过。
 *
 * 诚实边界：webkit 为 playwright 的 WebKit 引擎构建（非实体 Safari/iOS）。
 * 媒体经原型级 WebAudio shim 注入真实音轨（playwright mock 音频首加入者静音）。
 * 实体 iPhone 验收见 docs/client/acceptance，不在此矩阵冒充。
 */
const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");
const { ensureBackend, startStack, BASE, SFU_PORT, log } = require("./lib/stack");
const EVIDENCE = path.join(__dirname, "evidence");
const full = process.argv.includes("--full");

const SIZES = [
  { name: "desktop", w: 1280, h: 900, flags: [] },
  { name: "mobile", w: 390, h: 844, flags: ["--mobile"] },
  { name: "tablet", w: 820, h: 1180, flags: ["--touch"] },
  { name: "landscape", w: 844, h: 390, flags: ["--mobile"] },
];

function layoutCells() {
  const cells = [];
  for (const engine of ["chromium", "webkit"]) {
    for (const s of SIZES) {
      const label = `${engine}-${s.name}`;
      cells.push({
        name: `layout/${label}`, engine, size: `${s.w}x${s.h}`, kind: "layout",
        script: "probes/probe-layout.js",
        args: [`--engine=${engine}`, `--w=${s.w}`, `--h=${s.h}`, `--label=${label}`, ...s.flags],
        token: "LAYOUT_PASS",
      });
    }
  }
  return cells;
}

const MEDIA_CELLS = [
  { name: "media/chromium", engine: "chromium", size: "1280x900", kind: "media", script: "verify-media.js", args: ["--reuse"], token: "PASS" },
  { name: "media/webkit", engine: "webkit", size: "1280x900", kind: "media", script: "probes/probe-webkit-media.js", args: [], token: "PASS" },
];

const FULL_CELLS = [
  ["touch", "probes/probe-touch.js", "TOUCH_PASS", "390x844"],
  ["diag-panel", "probes/probe-diag-panel.js", "DIAG_PANEL_PASS", "1280x900"],
  ["diag-mobile", "probes/probe-diag-mobile.js", "DIAG_MOBILE_PASS", "390x844"],
  ["pwa", "probes/probe-pwa.js", "PWA_PASS", "mixed"],
  ["leave", "probes/probe-leave.js", "LEAVE_PASS", "1280x900"],
  ["reconnect", "probes/probe-reconnect.js", "RECONNECT_PASS", "1280x900"],
  ["share-audio", "probes/probe-share-audio.js", "SHARE_AUDIO_PASS", "1280x900"],
  ["share-stop", "probes/probe-share-stop.js", "SHARE_STOP_PASS", "1280x900"],
  ["autoplay-block", "probes/probe-autoplay-block.js", "AUTOPLAY_BLOCK_PASS", "1280x900"],
  ["device", "probes/probe-device.js", "DEVICE_PASS", "1280x900"],
  ["share-lifecycle", "probes/probe-share-lifecycle.js", "SHARE_LIFECYCLE_PASS", "1280x900"],
  ["mic-retry", "probes/probe-mic-retry.js", "MIC_RETRY_PASS", "1280x900"],
  ["ended-defense", "probes/probe-ended-defense.js", "ENDED_DEFENSE_PASS", "1280x900"],
  ["floor-control", "probes/probe-floor-control.js", "FLOOR_CONTROL_PASS", "1280x900"],
  ["mode-switch", "probes/probe-mode-switch.js", "MODE_SWITCH_PASS", "1280x900"],
  ["multi-person", "probes/probe-multi-person.js", "MULTI_PERSON_PASS", "1280x900"],
  ["share-no-mic", "probes/probe-share-no-mic.js", "SHARE_NO_MIC_PASS", "1280x900"],
  ["host-grant", "probes/probe-host-grant.js", "HOST_GRANT_PASS", "1280x900"],
  ["invite", "probes/probe-invite.js", "INVITE_PASS", "1280x900"],
  ["walk", "probes/probe-walk.js", "WALK_PASS", "1280x900"],
  ["session-401", "probes/probe-session-401.js", "SESSION_401_PASS", "1280x900"],
  ["audio-path", "probes/probe-audio-path.js", "OPEN_AUDIO_PATH_PASS", "1280x900"],
].map(([name, script, token, size]) => ({ name: `gate/${name}`, engine: "chromium", size, kind: "gate", script, args: [], token }));

async function stackUp() {
  try {
    const a = await fetch(`http://localhost:${SFU_PORT}/health`, { signal: AbortSignal.timeout(2000) });
    const b = await fetch(BASE + "/", { signal: AbortSignal.timeout(2000) });
    return a.ok && (b.ok || b.status === 404);
  } catch (_) { return false; }
}

function runCell(cell) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const p = spawn(process.execPath, [cell.script, ...cell.args], { cwd: __dirname });
    let out = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (out += d));
    const timer = setTimeout(() => { try { p.kill("SIGKILL"); } catch (_) {} }, 150000);
    p.on("close", (code) => {
      clearTimeout(timer);
      const token = out.includes(cell.token);
      const pass = code === 0 && token;
      const tail = out.trim().split("\n").slice(-4).join(" | ").slice(0, 240);
      resolve({ ...cell, pass, exitCode: code, token, ms: Date.now() - t0, tail });
    });
    p.on("error", (e) => { clearTimeout(timer); resolve({ ...cell, pass: false, exitCode: -1, token: false, ms: Date.now() - t0, tail: e.message }); });
  });
}

async function main() {
  fs.mkdirSync(EVIDENCE, { recursive: true });
  await ensureBackend();
  let cleanup = () => {};
  if (await stackUp()) log("reusing running SFU+vite"); else ({ cleanup } = await startStack());
  const cells = [...layoutCells(), ...MEDIA_CELLS, ...(full ? FULL_CELLS : [])];
  const budget = (full ? 1200 : 420) * 1000;
  const watchdog = setTimeout(() => { console.error("[matrix] WATCHDOG", budget / 1000 + "s"); cleanup(); process.exit(2); }, budget); watchdog.unref?.();
  const results = [];
  try {
    for (const cell of cells) {
      const r = await runCell(cell);
      results.push(r);
      log(`${r.pass ? "PASS" : "FAIL"} ${r.name} (${r.ms}ms)${r.pass ? "" : " :: " + r.tail}`);
    }
  } finally { clearTimeout(watchdog); cleanup(); }

  const passed = results.filter((r) => r.pass).length;
  const evidence = { kind: "xplat-matrix", full, at: new Date().toISOString(), total: results.length, passed, failed: results.length - passed, results };
  fs.writeFileSync(path.join(EVIDENCE, "matrix.json"), JSON.stringify(evidence, null, 2));

  console.log("\n================ CROSS-BROWSER × CROSS-SIZE MATRIX ================");
  for (const r of results) console.log(`${r.pass ? "✓" : "✗"} ${r.name.padEnd(26)} ${r.engine.padEnd(9)} ${r.size.padEnd(10)} ${String(r.ms).padStart(6)}ms`);
  console.log(`------------------------------------------------------------------\n${passed}/${results.length} passed${full ? " (full)" : ""}. evidence: evidence/matrix.json`);
  process.exit(passed === results.length ? 0 : 1);
}
main().catch((e) => { console.error("[matrix] ERR:", e.message); process.exit(1); });