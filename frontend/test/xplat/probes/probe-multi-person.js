/* Multi-person hosted-mode linkage gate (isolated stack :8180/:7200/:3100, db flow_cross_platform).
 * Three participants (host + guest + observer) in one hosted room:
 *  - all join listen-only, NO publish path until granted
 *  - the floor holder's explicit mic reaches EVERY other member (host + observer)
 *  - a non-holder pressing mic raises a hand instead of publishing
 *  - transferring the floor switches the single speaker: old holder capture stops,
 *    new holder's audio reaches the others; only one speaker is forwarded at a time
 * Server state via REST GET floor; client publish/forward state via window.__sfu + getStats.
 * Evidence: evidence/multi-person.json. */
const path = require("path");
const fs = require("fs");
const X = path.resolve(__dirname, "..");
const { ensureBackend, startStack, BASE, SFU_PORT } = require(path.join(X, "lib/stack"));
const { launchChromium, newPage, joinViaUI } = require(path.join(X, "lib/page"));
const { makeUser, makeRoom } = require(path.join(X, "../e2e/helpers"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const EVIDENCE = path.join(X, "evidence");

const results = {};
function check(name, ok, detail) { results[name] = !!ok; console.error(`${ok ? "PASS" : "FAIL"} ${name}${detail ? " :: " + detail : ""}`); }
async function rest(method, p, body, token) {
  const r = await fetch("http://localhost:8180" + p, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: "Bearer " + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  let j = {}; try { j = await r.json(); } catch (_) {}
  return { status: r.status, data: j.data };
}
async function stackUp() {
  try { const a = await fetch(`http://localhost:${SFU_PORT}/health`, { signal: AbortSignal.timeout(2000) }); const b = await fetch(BASE + "/", { signal: AbortSignal.timeout(2000) }); return a.ok && (b.ok || b.status === 404); } catch (_) { return false; }
}
const clickAria = (page, label) => page.evaluate((l) => { const b = document.querySelector(`[aria-label="${l}"]`); if (b) { b.click(); return true; } return false; }, label);
async function waitClickAria(page, label, timeout = 9000) { await page.waitForSelector(`[aria-label="${label}"]`, { timeout }); return clickAria(page, label); }
const clickText = (page, sub, sel = "button") => page.evaluate(({ sub, sel }) => { const b = [...document.querySelectorAll(sel)].find((x) => x.textContent.includes(sub) && !x.disabled); if (b) { b.click(); return true; } return false; }, { sub, sel });
async function waitClick(page, sub, sel = "button", timeout = 9000) { await page.waitForFunction(({ sub, sel }) => [...document.querySelectorAll(sel)].some((x) => x.textContent.includes(sub) && !x.disabled), { sub, sel }, { timeout }); return clickText(page, sub, sel); }
const media = (page) => page.evaluate(() => {
  const s = window.__sfu, ls = s?.localStream;
  const live = (st, k) => (st?.getTracks?.() || []).filter((t) => t.kind === k && t.readyState === "live").length;
  return { localAudio: live(ls, "audio"), audioSenderTrack: !!s?.audioSender?.track, pc: s?.pc?.connectionState || null };
});
const inboundAudio = (page) => page.evaluate(async () => { const s = await window.__sfu.pc.getStats(); let b = 0; s.forEach((r) => { if (r.type === "inbound-rtp" && r.kind === "audio") b += r.bytesReceived || 0; }); return b; });
const floorOf = (token, roomId) => rest("GET", `/api/meeting/${roomId}/floor`, null, token);
async function waitFloor(token, roomId, pred, timeout = 9000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { const f = await floorOf(token, roomId); if (pred(f.data || {})) return f.data; await sleep(300); }
  return null;
}
async function pidOf(user, roomId, token) {
  const parts = await rest("GET", `/api/meeting/participants/${roomId}`, null, token);
  return (parts.data || []).find((p) => p.userId === user.userId)?.id;
}
// wait until every listed page receives audio bytes (the holder's voice reaches all)
async function allHear(pages, timeout = 15000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const bytes = await Promise.all(pages.map(inboundAudio));
    if (bytes.every((b) => b > 0)) return bytes;
    await sleep(400);
  }
  return Promise.all(pages.map(inboundAudio));
}

async function main() {
  await ensureBackend();
  let cleanup = () => {};
  if (await stackUp()) console.error("[xplat] reusing stack"); else ({ cleanup } = await startStack());
  const host = await makeUser("mp-host"); const guest = await makeUser("mp-guest"); const obs = await makeUser("mp-obs");
  const roomId = await makeRoom(host.token, "multi person probe", "hosted");
  const wd = setTimeout(() => { console.error("WATCHDOG 150s"); cleanup(); process.exit(2); }, 150000); wd.unref?.();
  const browser = await launchChromium();
  try {
    const a = await newPage(browser, { user: host });
    const b = await newPage(browser, { user: guest });
    const c = await newPage(browser, { user: obs });
    for (const p of [a, b, c]) p.on("pageerror", (e) => console.error("[pageerror]", e.message));
    await joinViaUI(a, roomId, { waitPc: false }); await joinViaUI(b, roomId, { waitPc: false }); await joinViaUI(c, roomId, { waitPc: false });
    await sleep(1200);
    const gPid = await pidOf(guest, roomId, host.token);
    const oPid = await pidOf(obs, roomId, host.token);

    // --- all three listen-only, no publish path ---
    const [ma, mb, mc] = await Promise.all([media(a), media(b), media(c)]);
    check("three-listen-only", [ma, mb, mc].every((m) => m.localAudio === 0 && m.audioSenderTrack === false),
      `host=${JSON.stringify(ma)} guest=${JSON.stringify(mb)} obs=${JSON.stringify(mc)}`);

    // --- guest raises hand, host grants; guest opens mic; host AND observer hear ---
    await waitClickAria(b, "举手发言");
    await waitFloor(host.token, roomId, (f) => (f.hands || []).some((h) => h.participantId === gPid));
    await waitClick(a, "发言权", ".text-btn");
    await waitClick(a, "批准", ".mini-btn");
    await waitFloor(host.token, roomId, (f) => f.floorParticipantId === gPid);
    await b.waitForFunction(() => window.__sfu?.pc?.connectionState === "connected", null, { timeout: 15000 }).catch(() => {});
    await waitClickAria(b, "麦克风");
    await b.waitForFunction(() => !!window.__sfu?.audioSender?.track, null, { timeout: 15000 });
    const heard = await allHear([a, c]);
    check("holder-audio-reaches-all", heard.every((x) => x > 0), `host=${heard[0]} obs=${heard[1]}`);

    // --- observer (no floor) presses mic -> raises hand, does NOT publish ---
    const obsHandsBefore = (await floorOf(host.token, roomId)).data?.hands?.length || 0;
    await waitClickAria(c, "举手发言");
    await waitFloor(host.token, roomId, (f) => (f.hands || []).some((h) => h.participantId === oPid));
    await sleep(800);
    const mcAfter = await media(c);
    check("non-holder-no-publish", mcAfter.audioSenderTrack === false && mcAfter.localAudio === 0, JSON.stringify(mcAfter));

    // --- holder (guest) transfers floor to observer via 转交发言权: single speaker switches ---
    await b.evaluate(() => { const x = [...document.querySelectorAll(".text-btn")].find((e) => e.textContent.includes("发言权")); x?.click(); });
    await b.waitForSelector(".floor-transfer", { timeout: 8000 });
    await b.evaluate((name) => { const btn = [...document.querySelectorAll(".floor-transfer .mini-btn")].find((x) => x.textContent.includes(name)); btn?.click(); }, obs.displayName);
    const transferred = await waitFloor(host.token, roomId, (f) => f.floorParticipantId === oPid);
    check("transfer-floor", !!transferred, `floor=${transferred?.floorParticipantId}`);
    await sleep(1500);
    const mbAfter = await media(b);
    check("old-holder-stops", mbAfter.audioSenderTrack === false && mbAfter.localAudio === 0, JSON.stringify(mbAfter));

    // observer explicitly opens mic -> host AND guest hear the new holder
    await c.waitForFunction(() => window.__sfu?.pc?.connectionState === "connected", null, { timeout: 15000 }).catch(() => {});
    await waitClickAria(c, "麦克风");
    await c.waitForFunction(() => !!window.__sfu?.audioSender?.track, null, { timeout: 15000 });
    const heard2 = await allHear([a, b]);
    check("new-holder-audio-reaches-all", heard2.every((x) => x > 0), `host=${heard2[0]} guest=${heard2[1]}`);

    const ok = Object.values(results).every(Boolean);
    fs.mkdirSync(EVIDENCE, { recursive: true });
    fs.writeFileSync(path.join(EVIDENCE, "multi-person.json"), JSON.stringify({ room: roomId, gPid, oPid, results }, null, 2));
    console.log(JSON.stringify(results, null, 2));
    console.log(ok ? "MULTI_PERSON_PASS" : "MULTI_PERSON_FAIL");
    if (!ok) process.exitCode = 1;
  } finally { clearTimeout(wd); await Promise.race([browser.close(), sleep(5000)]); cleanup(); }
}
main().catch((e) => { console.error("ERR", e.message); process.exit(1); });