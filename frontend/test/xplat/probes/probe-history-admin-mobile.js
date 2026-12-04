/* History + Admin MOBILE experience gate (isolated stack, db flow_cross_platform).
 * Verifies the two secondary pages are usable at 390x844 (iPhone-class viewport):
 *  - /history lists an ended room with .st.off, room number readable, no horizontal overflow
 *  - /admin (ADMIN role) renders health cards incl. databaseName=flow_cross_platform + Spring,
 *    no permission error, no horizontal overflow
 * Role is granted by SQL + real re-login (ADMIN JWT), then seeded into localStorage.
 * Evidence: evidence/history-admin-mobile.json. */
const path = require("path");
const fs = require("fs");
const { execFileSync } = require("child_process");
const X = path.resolve(__dirname, "..");
const { ensureBackend, startStack, BASE, SFU_PORT, BACKEND, readEnvLocal } = require(path.join(X, "lib/stack"));
const { launchChromium, newPage, joinViaUI } = require(path.join(X, "lib/page"));
const { makeUser, makeRoom } = require(path.join(X, "../e2e/helpers"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const EVIDENCE = path.join(X, "evidence");
const env = readEnvLocal();
function sql(q) {
  return execFileSync("mysql", ["--protocol=TCP", "-h127.0.0.1", "-P" + (env.DB_PORT || "3306"), "-u" + (env.DB_USERNAME || "root"), "-N", "-e", q, "flow_cross_platform"],
    { encoding: "utf8", env: { ...process.env, MYSQL_PWD: env.DB_PASSWORD } }).trim();
}
async function rest(method, p, body, token) {
  const r = await fetch(BACKEND + p, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: "Bearer " + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  let j = {}; try { j = await r.json(); } catch (_) {}
  return { status: r.status, code: j.code, data: j.data, message: j.message };
}
const results = {};
function check(name, ok, detail) { results[name] = ok; console.error(`${ok ? "PASS" : "FAIL"} ${name}${detail ? " :: " + detail : ""}`); }
const MOBILE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 };
const overflow = (page) => page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }));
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
  if (await stackUp()) console.error("[ha] reusing stack"); else ({ cleanup } = await startStack());
  const wd = setTimeout(() => { console.error("WATCHDOG 120s"); console.log(JSON.stringify(results)); cleanup(); process.exit(2); }, 120000); wd.unref?.();
  const browser = await launchChromium();
  const report = {};
  try {
    // --- history: participate in a room, end it, then view /history on mobile ---
    const h = await makeUser("ha-hist");
    const roomId = await makeRoom(h.token, "history mobile");
    const d = await newPage(browser, { user: h });
    await joinViaUI(d, roomId);
    await rest("POST", "/api/meeting/end/" + roomId, null, h.token);
    await d.close();
    report.room = roomId;

    const m = await newPage(browser, { user: h, ...MOBILE });
    await m.goto(BASE + "/history", { waitUntil: "networkidle" });
    await m.waitForFunction((id) => document.body.innerText.replace(/\s/g, "").includes(id), roomId, { timeout: 12000 });
    await m.waitForSelector(".st.off", { timeout: 8000 });
    const hist = await m.evaluate(() => ({
      off: !!document.querySelector(".st.off"),
      deadRow: !!document.querySelector(".row.dead"),
      chips: [...document.querySelectorAll(".chip")].map((c) => c.textContent.trim()).slice(0, 4),
    }));
    const histOv = await overflow(m);
    check("history-ended-listed", hist.off && hist.deadRow, JSON.stringify(hist));
    check("history-mobile-no-overflow", histOv.sw <= histOv.iw + 1, `scrollWidth=${histOv.sw} innerWidth=${histOv.iw}`);
    report.history = { ...hist, ...histOv };
    await m.screenshot({ path: path.join(EVIDENCE, "history-mobile.png"), fullPage: true });
    await m.close();

    // --- admin: grant ADMIN by SQL + real re-login (ADMIN JWT), seed role, view /admin on mobile ---
    sql("UPDATE `user` SET role='ADMIN' WHERE username='" + h.username + "'");
    const relogin = await rest("POST", "/api/auth/login", { username: h.username, password: "e2e-pass-1234" });
    const adminToken = relogin.data?.token;
    check("admin-relogin", relogin.code === 200 && !!adminToken, `code=${relogin.code}`);
    const a = await browser.newContext({ ...MOBILE, permissions: ["microphone", "camera"] });
    const ap = await a.newPage();
    await ap.addInitScript((u) => {
      localStorage.setItem("token", u.token);
      localStorage.setItem("userId", String(u.userId));
      localStorage.setItem("username", u.username);
      localStorage.setItem("displayName", u.displayName);
      localStorage.setItem("role", "ADMIN");
    }, { ...h, token: adminToken });
    await ap.goto(BASE + "/admin", { waitUntil: "networkidle" });
    await ap.waitForFunction(() => document.body.innerText.includes("flow_cross_platform"), null, { timeout: 12000 });
    const admin = await ap.evaluate(() => ({
      denied: document.body.innerText.includes("没有权限"),
      spring: [...document.querySelectorAll(".card")].some((c) => c.textContent.includes("Spring")),
      dbName: [...document.querySelectorAll(".card em")].map((e) => e.textContent.trim()).find((t) => /flow_/.test(t)) || "",
      cards: document.querySelectorAll(".card").length,
    }));
    const adminOv = await overflow(ap);
    check("admin-health-mobile", !admin.denied && admin.spring && admin.dbName === "flow_cross_platform" && admin.cards >= 3, JSON.stringify(admin));
    check("admin-mobile-no-overflow", adminOv.sw <= adminOv.iw + 1, `scrollWidth=${adminOv.sw} innerWidth=${adminOv.iw}`);
    report.admin = { ...admin, ...adminOv };
    await ap.screenshot({ path: path.join(EVIDENCE, "admin-mobile.png"), fullPage: true });
    await a.close();

    const allOk = Object.values(results).every(Boolean);
    report.ok = allOk;
    fs.writeFileSync(path.join(EVIDENCE, "history-admin-mobile.json"), JSON.stringify({ at: new Date().toISOString(), results, report }, null, 2));
    console.log(JSON.stringify(results, null, 2));
    console.log(allOk ? "HISTORY_ADMIN_MOBILE_PASS" : "HISTORY_ADMIN_MOBILE_FAIL");
    if (!allOk) process.exitCode = 1;
  } catch (e) {
    console.error("ERR", e.stack || e.message);
    fs.writeFileSync(path.join(EVIDENCE, "history-admin-mobile.json"), JSON.stringify({ at: new Date().toISOString(), results, report, error: e.message }, null, 2));
    process.exitCode = 1;
  } finally {
    clearTimeout(wd);
    await Promise.race([browser.close(), sleep(5000)]);
    cleanup();
  }
}
main().catch((e) => { console.error("ERR", e.message); process.exit(1); });