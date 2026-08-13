/**
 * Flow SFU 浏览器端到端验证（判定 2）
 *
 * 自举流程：启动真实 SFU（go run ./cmd/server，独立端口）→
 * headless Chrome（fake 媒体设备）开两个页面进同一 demo 房间 →
 * 断言：两端 PeerConnection connected、demo 页出现远端磁贴、
 * inbound-rtp bytesReceived 持续增长（真实 RTP 流经 SFU 转发的硬证据）。
 *
 * 用法: node verify.js    （cwd 任意；exit 0 = 通过，非 0 = 失败）
 * 证据: 结果写入本目录 result.json
 */
const { spawn } = require("child_process");
const fs = require("fs");
const path = require("path");
const puppeteer = require("puppeteer-core");

const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SFU_DIR = path.resolve(__dirname, "../.."); // sfu/
const SFU_BIN = path.join(__dirname, ".sfu-bin"); // 构建产物，直接 spawn（go run 杀不死孙进程）
const PORT = 17345;
const BASE = `http://localhost:${PORT}`;
const ROOM = "browser-e2e";
const RESULT_FILE = path.join(__dirname, "result.json");

const log = (msg) => console.log(`[verify] ${new Date().toISOString().slice(11, 19)} ${msg}`);
const fail = (msg) => {
  console.error(`[verify] FAIL: ${msg}`);
  process.exitCode = 1;
  throw new Error(msg);
};

// 全局看门狗：任何阶段卡死超过 120s 直接自杀并留下痕迹
const watchdog = setTimeout(() => {
  console.error("[verify] WATCHDOG: 120s 超时，强制退出（卡点见最后一条日志）");
  process.exit(2);
}, 120000);
watchdog.unref?.();

const exec = (cmd, args, opts) =>
  new Promise((resolve, reject) => {
    const p = spawn(cmd, args, opts);
    let out = "";
    p.stdout?.on("data", (d) => (out += d));
    p.stderr?.on("data", (d) => (out += d));
    p.on("close", (code) => (code === 0 ? resolve(out) : reject(new Error(out || `exit ${code}`))));
    p.on("error", reject);
  });

// 端口清场：上一轮泄漏的服务进程必须死透，否则健康检查会打到旧代码上
async function killPort(port) {
  try {
    const out = await exec("lsof", ["-tnP", `-iTCP:${port}`, "-sTCP:LISTEN"]);
    for (const pid of out.trim().split("\n").filter(Boolean)) {
      log(`killing stale listener on :${port} (pid ${pid})`);
      try { process.kill(Number(pid), "SIGKILL"); } catch (_) {}
    }
  } catch (_) { /* lsof 无结果 = 端口空闲 */ }
}

async function waitHealth(url, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch (_) {}
    await new Promise((r) => setTimeout(r, 300));
  }
  fail(`SFU health check timeout: ${url}`);
}

async function joinRoom(browser, name) {
  const page = await browser.newPage();
  page.on("console", (m) => log(`[${name}] console: ${m.text()}`));
  page.on("pageerror", (e) => log(`[${name}] pageerror: ${e.message}`));
  await page.goto(BASE + "/", { waitUntil: "domcontentloaded" });
  await page.evaluate((n) => {
    document.getElementById("name").value = n;
    document.getElementById("withVideo").checked = true; // 音视频全开，最强断言面
  }, name);
  await page.click("#joinBtn");
  return page;
}

// 取统计：pc 是 demo 页顶层 let 绑定（全局词法环境，evaluate 可达）
async function sample(page, name) {
  return page.evaluate(async () => {
    const stats = await pc.getStats();
    let audioIn = 0, videoIn = 0, bytesOut = 0;
    stats.forEach((r) => {
      if (r.type === "inbound-rtp") {
        if (r.kind === "audio") audioIn += r.bytesReceived || 0;
        if (r.kind === "video") videoIn += r.bytesReceived || 0;
      }
      if (r.type === "outbound-rtp") bytesOut += r.bytesSent || 0;
    });
    return {
      state: pc.connectionState,
      audioIn, videoIn, bytesOut,
      tiles: tiles.size,
      remotePeers: participants.size,
    };
  });
}

async function main() {
  // 0. 清场 + 构建（直接跑二进制：go run 的孙进程杀不掉，会污染下一轮）
  await killPort(PORT);
  log("building SFU binary");
  await exec("go", ["build", "-o", SFU_BIN, "./cmd/server"], {
    cwd: SFU_DIR,
    env: { ...process.env, GOPROXY: "https://goproxy.cn,direct" },
  });

  // 1. 启动 SFU
  log("starting SFU on :" + PORT);
  const sfu = spawn(SFU_BIN, ["-port", String(PORT)], {
    cwd: SFU_DIR,
    env: { ...process.env, SFU_LOG_LEVEL: "debug" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  sfu.stdout.on("data", (d) => process.stdout.write(`[sfu] ${d}`));
  sfu.stderr.on("data", (d) => process.stderr.write(`[sfu] ${d}`));
  process.on("exit", () => { try { sfu.kill("SIGKILL"); } catch (_) {} });

  try {
    await waitHealth(BASE + "/health", 30000);
    log("SFU healthy");

    // 2. 启动 Chrome，两个页面进同一房间
    log("SFU healthy, launching Chrome");
    const browser = await puppeteer.launch({
      executablePath: CHROME,
      headless: "new",
      dumpio: true, // Chrome 自身 stderr 透传，卡 launch 时能看到原因
      timeout: 45000,
      args: [
        "--use-fake-device-for-media-stream",
        "--use-fake-ui-for-media-stream",
        "--no-sandbox",
        "--autoplay-policy=no-user-gesture-required",
      ],
    });
    try {
      const a = await joinRoom(browser, "alice");
      // 等 A 连接建立后再让 B 进，覆盖"后来者订阅既有发布者"路径
      // 注意：polling 必须用定时间隔——默认 raf 轮询在后台标签页会被 Chrome 饿死
      await a.waitForFunction(
        () => typeof pc !== "undefined" && pc && pc.connectionState === "connected",
        { timeout: 20000, polling: 500 }
      ).catch(() => fail("A PeerConnection 未在 20s 内 connected"));
      log("A connected");

      const b = await joinRoom(browser, "bob");
      await b.waitForFunction(
        () => typeof pc !== "undefined" && pc && pc.connectionState === "connected",
        { timeout: 20000, polling: 500 }
      ).catch(() => fail("B PeerConnection 未在 20s 内 connected"));
      log("B connected");

      // 3. 等 demo 页双方都出现远端磁贴（ontrack + streamID 映射生效）
      for (const [page, name] of [[a, "A"], [b, "B"]]) {
        const okTiles = await page.waitForFunction(() => tiles.size >= 2, { timeout: 15000, polling: 500 })
          .then(() => true).catch(() => false);
        if (!okTiles) {
          const diag = await page.evaluate(() => ({
            signaling: pc?.signalingState,
            connection: pc?.connectionState,
            tiles: typeof tiles === "undefined" ? "n/a" : tiles.size,
            participants: typeof participants === "undefined" ? "n/a" : [...participants.entries()],
            senders: pc?.getSenders().map(s => s.track?.kind || "null"),
            receivers: pc?.getReceivers().length,
          })).catch((e) => ({ evalErr: e.message }));
          fail(`${name} demo 页未出现远端磁贴，诊断: ${JSON.stringify(diag)}`);
        }
      }
      log("both pages show remote tiles");

      // 4. 双采样断言 inbound-rtp 字节数增长
      const a0 = await sample(a, "A");
      const b0 = await sample(b, "B");
      await new Promise((r) => setTimeout(r, 3000));
      const a1 = await sample(a, "A");
      const b1 = await sample(b, "B");

      const evidence = { a0, a1, b0, b1, room: ROOM, port: PORT, at: new Date().toISOString() };
      fs.writeFileSync(RESULT_FILE, JSON.stringify(evidence, null, 2));
      log("evidence: " + JSON.stringify({ a: [a0.audioIn, a1.audioIn], b: [b0.audioIn, b1.audioIn] }));

      if (a1.state !== "connected") fail(`A state=${a1.state}`);
      if (b1.state !== "connected") fail(`B state=${b1.state}`);
      if (!(a1.audioIn > a0.audioIn && a0.audioIn >= 0 && a1.audioIn > 0))
        fail(`A audio inbound 未增长: ${a0.audioIn} -> ${a1.audioIn}`);
      if (!(b1.audioIn > b0.audioIn && b1.audioIn > 0))
        fail(`B audio inbound 未增长: ${b0.audioIn} -> ${b1.audioIn}`);
      if (!(a1.bytesOut > 0 && b1.bytesOut > 0)) fail("存在未发送媒体的一端");
      if (a1.remotePeers < 1 || b1.remotePeers < 1) fail("参与者名单缺失对端");

      log(`PASS: A audioIn ${a0.audioIn}→${a1.audioIn}, B audioIn ${b0.audioIn}→${b1.audioIn}, ` +
          `A videoIn ${a1.videoIn}, B videoIn ${b1.videoIn}`);
    } finally {
      await browser.close();
    }
  } finally {
    sfu.kill("SIGKILL");
  }
}

main().catch((e) => {
  if (!process.exitCode) process.exitCode = 1;
  console.error(e.message);
});
