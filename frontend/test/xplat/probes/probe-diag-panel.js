/* Commit 7: connection diagnostics panel.
 * Open the test drawer, let it sample getStats, verify humane readouts populate
 * (state/path/audio bitrate/quality), and that 复制诊断快照 yields a real snapshot. */
const path = require("path");
const X = path.resolve(__dirname, "..");
const { ensureBackend, startStack, BASE, SFU_PORT, log } = require(path.join(X, "lib/stack"));
const { launchChromium, newPage, joinViaUI, openMic, clickButton } = require(path.join(X, "lib/page"));
const { makeUser, makeRoom } = require(path.join(X, "../e2e/helpers"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function stackUp() {
  try {
    const a = await fetch(`http://localhost:${SFU_PORT}/health`, { signal: AbortSignal.timeout(2000) });
    const b = await fetch(BASE + "/", { signal: AbortSignal.timeout(2000) });
    return a.ok && (b.ok || b.status === 404);
  } catch (_) { return false; }
}

const readDiag = (p) => p.evaluate(() => {
  const rows = [...document.querySelectorAll(".diag-row")].map((r) => ({
    k: r.querySelector(".diag-k")?.textContent?.trim(),
    v: r.querySelector(".diag-v")?.textContent?.trim()
  }));
  const pill = document.querySelector(".diag-pill");
  return { rows, pill: pill ? { label: pill.textContent.trim(), cls: pill.className } : null };
});

async function main() {
  await ensureBackend();
  let cleanup = () => {};
  if (await stackUp()) log("reusing"); else ({ cleanup } = await startStack());
  const host = await makeUser("dg2-host"); const peer = await makeUser("dg2-peer");
  const roomId = await makeRoom(host.token, "diag panel probe");
  const wd = setTimeout(() => { console.error("WATCHDOG 80s"); cleanup(); process.exit(2); }, 80000); wd.unref?.();
  const browser = await launchChromium();
  try {
    const a = await newPage(browser, { user: host, permissions: ["microphone", "camera", "clipboard-read", "clipboard-write"] });
    const b = await newPage(browser, { user: peer });
    a.on("pageerror", (e) => console.error("[pageerror A]", e.message));
    await joinViaUI(a, roomId); await joinViaUI(b, roomId);
    await openMic(a); await openMic(b);
    await a.waitForFunction(() => window.__sfu.remoteStreams.size >= 1, { timeout: 15000 });
    await sleep(800);

    await clickButton(a, "测试", ".topbar");
    await a.waitForSelector(".diag-sec", { timeout: 8000 });
    await sleep(3000); // >=3 samples so bitrate/loss deltas populate
    const d = await readDiag(a);
    console.error("[diag]", JSON.stringify(d));

    // copy snapshot
    await clickButton(a, "复制诊断快照", ".diag-sec");
    await sleep(500);
    const clip = await a.evaluate(() => navigator.clipboard.readText().catch(() => null));
    const toastText = await a.evaluate(() => document.body.innerText.includes("诊断快照已复制"));
    console.error("[clipboard]", JSON.stringify(clip), "[toast]", toastText);

    const get = (k) => (d.rows.find((r) => r.k === k) || {}).v || "";
    const ok =
      get("状态").includes("已连接") &&
      get("通路") !== "—" && get("通路") !== "" &&
      /\d+\s*kbps/.test(get("音频下行")) &&
      d.pill && ["良好", "一般", "较差", "测量中"].includes(d.pill.label) &&
      ((clip && clip.includes("Flow 连接诊断")) || toastText);
    console.log(JSON.stringify({ room: roomId, diag: d, clipboard: clip, toastText }, null, 2));
    console.log(ok ? "DIAG_PANEL_PASS" : "DIAG_PANEL_FAIL");
    if (!ok) process.exitCode = 1;
  } finally { clearTimeout(wd); await Promise.race([browser.close(), sleep(5000)]); cleanup(); }
}
main().catch((e) => { console.error("ERR", e.message); process.exit(1); });