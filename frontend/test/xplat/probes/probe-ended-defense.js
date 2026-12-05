/* RC2 F1 regression: participant broadcasts must not end the meeting (isolated stack).
 * Trust contract (read-only verified against sfu source):
 *  - server room-close notification: closeRoomHTTP -> Router.BroadcastExcept("", "broadcast",
 *    {"type":"meeting-ended"}) -> peer.SendJSON -> envelope has NO `from`
 *  - participant broadcast: handleBroadcast -> envelope From = sender peerID (always non-empty),
 *    raw payload forwarded as-is (the casing bypass {"type":"meeting-ended","Type":"chat"}
 *    passes the Go whitelist today; the SFU-side normalization is Grok's primary fix)
 * Client defense: act on meeting-ended ONLY when `from` is absent.
 * Scenarios: forged casing bypass / plain forged / from-spoof must NOT tear down the victim
 * (server-rejected forgeries run first; the casing bypass last so a baseline teardown
 * cannot contaminate the rest). Real host end runs in a FRESH room: server-originated
 * notification (from absent) must still reach every client.
 * Evidence: evidence/ended-defense.json (+ rc2-baseline/ before the fix). */
const path = require("path");
const fs = require("fs");
const X = path.resolve(__dirname, "..");
const { ensureBackend, startStack, BASE, SFU_PORT, BACKEND, log } = require(path.join(X, "lib/stack"));
const { launchChromium, newPage, joinViaUI } = require(path.join(X, "lib/page"));
const { makeUser, makeRoom } = require(path.join(X, "../e2e/helpers"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const EVIDENCE = path.join(X, "evidence");

const results = {};
function check(name, ok, detail) { results[name] = ok; console.error(`${ok ? "PASS" : "FAIL"} ${name}${detail ? " :: " + detail : ""}`); }

const victimState = (p) => p.evaluate(() => ({
  path: location.pathname,
  pc: window.__sfu?.pc?.connectionState || null,
  wsOpen: window.__sfu?.ws?.readyState === 1,
  intentionalClose: !!window.__sfu?._intentionalClose,
  endedToast: document.body.innerText.includes("主持人已结束会议"),
  onAir: !!document.querySelector(".on-air, .onair, [class*=on-air]") || document.body.innerText.includes("ON AIR")
}));
const stillInMeeting = (s) => s.path.startsWith("/meeting/") && s.pc === "connected" && s.wsOpen && !s.intentionalClose && !s.endedToast;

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
  if (await stackUp()) log("reusing"); else ({ cleanup } = await startStack());
  const wd = setTimeout(() => { console.error("WATCHDOG 120s"); console.log(JSON.stringify(results)); cleanup(); process.exit(2); }, 120000); wd.unref?.();
  const host = await makeUser("ed-host"); const guest = await makeUser("ed-guest");
  const roomId = await makeRoom(host.token, "ended defense");
  const browser = await launchChromium();
  const report = { room: roomId };
  try {
    const a = await newPage(browser, { user: host });   // victim (host)
    const b = await newPage(browser, { user: guest });  // attacker (ordinary participant)
    a.on("pageerror", (e) => console.error("[pageerror A]", e.message));
    b.on("pageerror", (e) => console.error("[pageerror B]", e.message));
    await joinViaUI(a, roomId);
    await joinViaUI(b, roomId);
    await a.waitForFunction(() => window.__sfu.remoteStreams.size >= 1, null, { timeout: 15000 });
    await b.waitForFunction(() => window.__sfu.remoteStreams.size >= 1, null, { timeout: 15000 });
    // record the `from` of any meeting-ended the victim receives
    await a.evaluate(() => {
      const s = window.__sfu; const orig = s.onMessage;
      window.__endedFrom = "none";
      s.onMessage = (from, data) => { if (data?.type === "meeting-ended") window.__endedFrom = from === undefined || from === null || from === "" ? "absent" : String(from); return orig(from, data); };
    });

    // --- forged broadcasts from an ordinary participant must not tear down the victim ---
    // Order: server-rejected forgeries first; the casing bypass (which the Go whitelist
    // lets through today) last, so a baseline teardown cannot contaminate the others.
    const forgeries = [
      ["plain-forged", { type: "broadcast", data: { type: "meeting-ended" } }],
      ["from-spoof", { type: "broadcast", from: "", data: { type: "meeting-ended" } }],
      ["casing-bypass", { type: "broadcast", data: { type: "meeting-ended", Type: "chat" } }]
    ];
    for (const [name, msg] of forgeries) {
      await b.evaluate((m) => window.__sfu.ws.send(JSON.stringify(m)), msg);
      await sleep(1500);
      const s = await victimState(a);
      report[name] = s;
      check(`forged-${name}-ignored`, stillInMeeting(s), JSON.stringify(s));
    }

    // --- real host end: fresh room (the forgery room may be torn down on unfixed code) ---
    const host2 = await makeUser("ed-host2"); const guest2 = await makeUser("ed-guest2");
    const roomId2 = await makeRoom(host2.token, "ended defense real");
    report.realRoom = roomId2;
    const c = await newPage(browser, { user: host2 });
    const d = await newPage(browser, { user: guest2 });
    c.on("pageerror", (e) => console.error("[pageerror C]", e.message));
    d.on("pageerror", (e) => console.error("[pageerror D]", e.message));
    await joinViaUI(c, roomId2);
    await joinViaUI(d, roomId2);
    await c.waitForFunction(() => window.__sfu.remoteStreams.size >= 1, null, { timeout: 15000 });
    await c.evaluate(() => {
      const s = window.__sfu; const orig = s.onMessage;
      window.__endedFrom = "none";
      s.onMessage = (from, data) => { if (data?.type === "meeting-ended") window.__endedFrom = from === undefined || from === null || from === "" ? "absent" : String(from); return orig(from, data); };
    });
    const endResp = await fetch(BACKEND + "/api/meeting/end/" + roomId2, { method: "POST", headers: { Authorization: "Bearer " + host2.token } });
    const endJson = await endResp.json().catch(() => ({}));
    await d.waitForFunction(() => location.pathname === "/" || document.body.innerText.includes("会议已结束"), null, { timeout: 15000 });
    await c.waitForFunction(() => location.pathname === "/" || document.body.innerText.includes("会议已结束"), null, { timeout: 15000 });
    await sleep(500);
    const endedFrom = await c.evaluate(() => window.__endedFrom);
    const dAfter = await victimState(d);
    report.realEnd = { endCode: endJson.code, endedFrom, dAfter };
    check("real-end-code", endJson.code === 200, `code=${endJson.code}`);
    check("real-end-server-origin", endedFrom === "absent", `from=${endedFrom}`);
    check("real-end-guest-left", dAfter.path === "/" || !dAfter.wsOpen, JSON.stringify(dAfter));

    const allOk = Object.values(results).every(Boolean);
    report.ok = allOk;
    const out = path.join(EVIDENCE, process.env.RC2_BASELINE ? "rc2-baseline/ended-defense.json" : "ended-defense.json");
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, JSON.stringify({ at: new Date().toISOString(), results, report }, null, 2));
    console.log(JSON.stringify(results, null, 2));
    console.log(allOk ? "ENDED_DEFENSE_PASS" : "ENDED_DEFENSE_FAIL");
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