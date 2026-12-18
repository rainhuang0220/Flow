/**
 * verify-devices.js — 设备测试面板的 UI 级验证
 * 覆盖：设备枚举/诊断读数（含设备名）/ 切换麦克风后电平存活 / favicon 不 404
 *
 * 前提：backend(8080) + SFU(7100) + vite(3000) 都在跑（本脚本不自行清场/起服务）。
 * 运行：node verify-devices.js
 *
 * 注意时序（2026-08-15 排查实录）：
 * - updateDiag 每 500ms 才刷新一次 DOM，断言前要给引擎至少 2s 起跑窗口；
 * - headless 假设备下 join 刚完成就调 enumerateDevices 会挂起，前端有 3s 超时兜底，
 *   本脚本等 option 出现用 10s 轮询，不做瞬时断言。
 */
const puppeteer = require("puppeteer-core");
const { ensureBackend, makeUser, seedAuth } = require("./helpers");

const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const BASE = "http://localhost:3000";
let failed = 0;
const assert = (c, n) => { if (c) console.log(`  PASS ${n}`); else { failed++; console.log(`  FAIL ${n}`) } };
const clickByText = (page, text, scope = "") => page.evaluate((t, sc) => {
  const b = [...document.querySelectorAll((sc ? sc + " " : "") + "button")].find(x => x.textContent.trim().includes(t));
  if (b) b.click();
}, text, scope);

(async () => {
  await ensureBackend();
  const host = await makeUser("devsel");
  const browser = await puppeteer.launch({
    executablePath: CHROME, headless: "new", timeout: 45000,
    args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", "--no-sandbox", "--autoplay-policy=no-user-gesture-required", "--window-size=1440,900"]
  });
  try {
    const h = await browser.newPage();
    h.on("pageerror", e => console.log("[pageerror]", e.message.slice(0, 300)));
    await h.setViewport({ width: 1440, height: 900 });
    const notFound = [];
    h.on("response", r => { if (r.status() === 404) notFound.push(r.url()) });
    await seedAuth(h, host);
    await h.goto(BASE + "/", { waitUntil: "domcontentloaded" });
    await h.waitForSelector("[data-testid=room-id-input]", { visible: true });
    await clickByText(h, "创建新会议");
    await h.waitForSelector(".create-card", { timeout: 8000 });
    await clickByText(h, "创建", ".create-card");
    await h.waitForFunction(() => window.__sfu?.pc?.connectionState === "connected", { timeout: 25000, polling: 500 });

    console.log("[1] 设备选择器与诊断读数");
    await new Promise(r => setTimeout(r, 2000)); // 引擎起跑窗口
    await clickByText(h, "测试");
    await h.waitForSelector(".drawer.open .dev-select", { timeout: 8000 });
    await h.waitForFunction(() => document.querySelectorAll(".dev-select option").length >= 1, { timeout: 10000, polling: 300 });
    const opts = await h.$$eval(".dev-select option", os => os.map(o => o.textContent));
    assert(opts.length >= 1 && opts[0].length > 0, `枚举到输入设备 (${JSON.stringify(opts)})`);
    await h.waitForFunction(() => !document.querySelector(".test-diag")?.textContent.includes("未启动"), { timeout: 5000, polling: 300 });
    const diag = await h.$eval(".test-diag", el => el.textContent);
    assert(/引擎 running · 轨道 live · .+/.test(diag), `诊断含设备名 (${diag})`);

    console.log("[2] 切换设备后电平存活");
    await h.select(".dev-select", await h.$eval(".dev-select option", o => o.value));
    await new Promise(r => setTimeout(r, 500));
    const max = await h.evaluate(async () => {
      const el = document.querySelector(".drawer .meter.big .meter-fill");
      let m = 0;
      const t0 = performance.now();
      while (performance.now() - t0 < 6000) {
        m = Math.max(m, parseFloat(el?.style.width || 0));
        await new Promise(r => setTimeout(r, 80));
      }
      return m;
    });
    assert(max > 5, `切换后大电平条有起伏 (峰值 ${max.toFixed(1)}%)`);

    console.log("[3] favicon 不再 404");
    await h.goto(BASE + "/", { waitUntil: "domcontentloaded" });
    await h.waitForSelector("[data-testid=room-id-input]", { visible: true });
    assert(!notFound.some(u => u.includes("favicon")), `无 favicon 404 (${notFound.join(",") || "clean"})`);
  } finally {
    await Promise.race([browser.close(), new Promise(r => setTimeout(r, 5000))]);
  }
  console.log(failed === 0 ? "EXIT=0" : `EXIT=1 (${failed} 项失败)`);
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error("FATAL", e.message); process.exit(2) });
