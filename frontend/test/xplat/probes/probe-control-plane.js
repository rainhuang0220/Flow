/* Control-plane integration gate (isolated stack :8180/:7200/:3100, db flow_cross_platform).
 * Adapts the principal's verify-duo assertions to playwright + this session's ports/DB.
 * Verifies the CLIENT interoperates with the frozen control-plane contract:
 *  - admission ticket: real v1. ticket admitted, single PC connected
 *  - ICE: client fetches GET /api/meeting/ice and applies it to the PC
 *  - forged + consumed (one-time) tickets are rejected by SFU/Spring
 *  - reconnect re-issues a fresh ticket; conn_gen advances, reconnect_count grows (SQL)
 *  - host succession: REST leave moves host_id to the remaining guest (SQL + guest UI)
 *  - meeting end: REST end -> room status 0 (SQL), SFU room probe 404, sockets closed
 *  - ended room number is rejected on re-entry
 * Evidence: evidence/control-plane.json. Secrets/tokens are not written out. */
const path = require("path");
const fs = require("fs");
const { execFileSync } = require("child_process");
const X = path.resolve(__dirname, "..");
const { ensureBackend, startStack, BASE, SFU_PORT, BACKEND, readEnvLocal } = require(path.join(X, "lib/stack"));
const { launchChromium, newPage, joinViaUI, openMic } = require(path.join(X, "lib/page"));
const { makeUser, makeRoom } = require(path.join(X, "../e2e/helpers"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const EVIDENCE = path.join(X, "evidence");

const env = readEnvLocal();
const DB_PORT = env.DB_PORT || "3306";
const DB_USER = env.DB_USERNAME || "root";
const INTERNAL = process.env.SFU_INTERNAL_TOKEN || env.SFU_INTERNAL_TOKEN || env.FLOW_INTERNAL_TOKEN || "";
function sql(q) {
  return execFileSync("mysql", ["--protocol=TCP", "-h127.0.0.1", "-P" + DB_PORT, "-u" + DB_USER, "-N", "-e", q, "flow_cross_platform"],
    { encoding: "utf8", env: { ...process.env, MYSQL_PWD: env.DB_PASSWORD } }).trim();
}
async function rest(method, p, body, token) {
  const r = await fetch(BACKEND + p, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: "Bearer " + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  let j = {}; try { j = await r.json(); } catch (_) {}
  return { status: r.status, code: j.code, data: j.data, message: j.message };
}
const results = {};
function check(name, ok, detail) { results[name] = ok; console.error(`${ok ? "PASS" : "FAIL"} ${name}${detail ? " :: " + detail : ""}`); }

const HOOKS = () => {
  const s = []; window.__sockets = s;
  window.WebSocket = new Proxy(window.WebSocket, { construct(t, a) { const x = new t(...a); s.push(x); return x; } });
};
const openSfu = (page) => page.evaluate(() => (window.__sockets || []).filter((w) => w.readyState === 1 && String(w.url).includes("/sfu/")).length);
// A raw signaling socket must never reach 'joined' with a bad ticket, and must close.
const probeTicket = (page, ticket) => page.evaluate(async (t) => {
  const u = (location.protocol === "https:" ? "wss" : "ws") + "://" + location.host + "/sfu/ws?ticket=" + encodeURIComponent(t);
  const ws = new WebSocket(u);
  let joined = false, closed = false;
  ws.onmessage = (e) => { try { if (JSON.parse(e.data).type === "joined") joined = true; } catch (_) {} };
  ws.onclose = () => { closed = true; };
  ws.onerror = () => {};
  await new Promise((r) => setTimeout(r, 2500));
  const state = ws.readyState; try { ws.close(); } catch (_) {}
  return { joined, closed, state };
}, ticket);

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
  if (await stackUp()) console.error("[cp] reusing stack"); else ({ cleanup } = await startStack());
  const wd = setTimeout(() => { console.error("WATCHDOG 150s"); console.log(JSON.stringify(results)); cleanup(); process.exit(2); }, 150000); wd.unref?.();
  const host = await makeUser("cp-host");
  const guest = await makeUser("cp-guest");
  const roomId = await makeRoom(host.token, "control plane gate");
  const browser = await launchChromium();
  const report = { room: roomId };
  try {
    const a = await newPage(browser, { user: host });
    const b = await newPage(browser, { user: guest });
    await a.addInitScript(HOOKS); await b.addInitScript(HOOKS);
    let iceRequested = false;
    a.on("response", (r) => { if (r.url().includes("/api/meeting/ice")) iceRequested = true; });
    a.on("pageerror", (e) => console.error("[pageerror A]", e.message));
    b.on("pageerror", (e) => console.error("[pageerror B]", e.message));

    await joinViaUI(a, roomId);
    await joinViaUI(b, roomId);
    await openMic(a); await openMic(b);
    await a.waitForFunction(() => window.__sfu.remoteStreams.size >= 1, null, { timeout: 15000 });
    await b.waitForFunction(() => window.__sfu.remoteStreams.size >= 1, null, { timeout: 15000 });

    // --- admission ticket: real v1. token, single connected PC ---
    const admit = await a.evaluate(() => ({ ticket: window.__sfu.ticket, pc: window.__sfu.pc.connectionState }));
    check("admission-ticket", /^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(admit.ticket || "") && admit.pc === "connected", `pc=${admit.pc} ticket=v1.${(admit.ticket || "").split(".")[1]?.slice(0, 6)}…`);

    // --- ICE: endpoint works + client fetched and applied it ---
    const iceResp = await rest("GET", "/api/meeting/ice", null, host.token);
    const springIce = iceResp.data?.iceServers || [];
    const pcIce = await a.evaluate(() => ({ ready: window.__sfu._iceReady, servers: window.__sfu.pc.getConfiguration().iceServers }));
    check("ice-config", iceResp.code === 200 && springIce.length > 0 && iceRequested && pcIce.ready === true && (pcIce.servers || []).length > 0,
      `spring=${springIce.length} requested=${iceRequested} applied=${(pcIce.servers || []).length}`);
    report.ice = { spring: springIce.map((s) => s.urls), turnEnabled: iceResp.data?.turnEnabled };

    // --- forged + consumed one-time tickets rejected ---
    const forged = await probeTicket(a, "v1.Zm9yZ2Vk.Zm9yZ2Vk");
    check("forged-ticket-rejected", !forged.joined && (forged.closed || forged.state !== 1), JSON.stringify(forged));
    const consumed = await probeTicket(a, admit.ticket);
    check("consumed-ticket-rejected", !consumed.joined && (consumed.closed || consumed.state !== 1), JSON.stringify(consumed));

    // --- reconnect re-ticket + conn_gen / reconnect_count (SQL) ---
    const genQ = "SELECT conn_gen, reconnect_count FROM meeting_participant p JOIN meeting_room r ON r.id=p.room_id JOIN `user` u ON u.id=p.user_id WHERE r.room_id='" + roomId + "' AND u.username='" + guest.username + "' AND p.leave_time IS NULL";
    const genBefore = sql(genQ);
    const ticketBefore = await b.evaluate(() => window.__sfu.ticket);
    await b.evaluate(() => { window.__sfu._intentionalClose = false; window.__sfu.ws.close(); });
    // Wait for the ticket to actually CHANGE (definitive re-ticket signal) — "pc connected" alone
    // was already true before the close, so it would return before the reconnect cycle ran.
    await b.waitForFunction((before) => window.__sfu?.ticket !== before && window.__sfu?.pc?.connectionState === "connected" && window.__sfu.remoteStreams.size >= 1, ticketBefore, { timeout: 25000 });
    await sleep(600);
    const genAfter = sql(genQ);
    const ticketAfter = await b.evaluate(() => window.__sfu.ticket);
    const [g1, r1] = genBefore.split("\t").map(Number);
    const [g2, r2] = genAfter.split("\t").map(Number);
    check("reconnect-reticket", ticketAfter !== ticketBefore && /^v1\./.test(ticketAfter), `changed=${ticketAfter !== ticketBefore}`);
    check("conn-gen-advanced", g2 > g1 && r2 >= r1, `${genBefore} -> ${genAfter}`);
    report.reconnect = { before: genBefore, after: genAfter };

    // --- host succession via REST leave ---
    const hostPid = sql("SELECT p.id FROM meeting_participant p JOIN meeting_room r ON r.id=p.room_id JOIN `user` u ON u.id=p.user_id WHERE r.room_id='" + roomId + "' AND u.username='" + host.username + "' AND p.leave_time IS NULL");
    const leaveResp = await rest("POST", "/api/meeting/leave", { participantId: Number(hostPid) }, host.token);
    await a.goto(BASE + "/", { waitUntil: "domcontentloaded" }); // host client leaves the room view
    await b.waitForFunction(() => [...document.querySelectorAll("button")].some((x) => x.textContent.includes("结束会议")), null, { timeout: 15000 });
    const newHost = sql("SELECT u.username FROM meeting_room r JOIN `user` u ON u.id=r.host_id WHERE r.room_id='" + roomId + "'");
    check("rest-leave", leaveResp.code === 200, `code=${leaveResp.code}`);
    check("host-succession", newHost === guest.username, `host=${newHost} expected=${guest.username}`);
    report.succession = { leaveCode: leaveResp.code, newHost };

    // --- meeting end via REST (guest is now host) ---
    await b.evaluate(() => window.__sfu.suppressReconnect()); // clean socket assertion; server state is the contract
    const endResp = await rest("POST", "/api/meeting/end/" + roomId, null, guest.token);
    await b.waitForFunction(() => (window.__sockets || []).filter((w) => w.readyState === 1 && String(w.url).includes("/sfu/")).length === 0, null, { timeout: 10000 }).catch(() => {});
    const sockets = await openSfu(b);
    const status = sql("SELECT status FROM meeting_room WHERE room_id='" + roomId + "'");
    let probeStatus = 0, probeBody = "";
    for (let i = 0; i < 12; i++) {
      const pr = await fetch(`http://localhost:${SFU_PORT}/internal/rooms/${roomId}`, { headers: { "X-Flow-Internal": INTERNAL } });
      probeStatus = pr.status; probeBody = (await pr.text()).slice(0, 160);
      if (probeStatus === 404) break;
      await sleep(250);
    }
    check("rest-end", endResp.code === 200, `code=${endResp.code}`);
    check("end-room-status", status === "0", `status=${status}`);
    check("end-sfu-closed", probeStatus === 404, `probe=${probeStatus} ${probeBody}`);
    check("end-sockets-closed", sockets === 0, `open=${sockets}`);
    report.end = { endCode: endResp.code, status, sfuProbe: probeStatus, sockets };

    // --- ended room number rejected on re-entry ---
    await b.goto(BASE + "/meeting/" + roomId, { waitUntil: "domcontentloaded" });
    await b.waitForFunction(() => location.pathname === "/" || document.body.innerText.includes("会议已结束"), null, { timeout: 10000 });
    const rejected = await b.evaluate(() => ({ path: location.pathname, ended: document.body.innerText.includes("会议已结束") }));
    check("ended-room-rejected", rejected.path === "/" || rejected.ended, JSON.stringify(rejected));

    const allOk = Object.values(results).every(Boolean);
    report.ok = allOk;
    fs.writeFileSync(path.join(EVIDENCE, "control-plane.json"), JSON.stringify({ at: new Date().toISOString(), results, report }, null, 2));
    console.log(JSON.stringify(results, null, 2));
    console.log(allOk ? "CONTROL_PLANE_PASS" : "CONTROL_PLANE_FAIL");
    if (!allOk) process.exitCode = 1;
  } catch (e) {
    console.error("ERR", e.stack || e.message);
    fs.writeFileSync(path.join(EVIDENCE, "control-plane.json"), JSON.stringify({ at: new Date().toISOString(), results, report, error: e.message }, null, 2));
    process.exitCode = 1;
  } finally {
    clearTimeout(wd);
    await Promise.race([browser.close(), sleep(5000)]);
    cleanup();
  }
}
main().catch((e) => { console.error("ERR", e.message); process.exit(1); });