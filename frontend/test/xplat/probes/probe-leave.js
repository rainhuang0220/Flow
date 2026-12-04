/* Commit 6: authenticated keepalive leave + bfcache guard.
 * - pagehide persisted=true (bfcache) must NOT register leave.
 * - pagehide persisted=false (real unload) must POST /api/meeting/leave with
 *   keepalive:true + Authorization: Bearer <token> + {participantId}, and the
 *   backend must accept it (code 200). sendBeacon could not carry the header. */
const path = require("path");
const X = path.resolve(__dirname, "..");
const { ensureBackend, startStack, BASE, SFU_PORT, log } = require(path.join(X, "lib/stack"));
const { launchChromium, newPage, joinViaUI } = require(path.join(X, "lib/page"));
const { makeUser, makeRoom } = require(path.join(X, "../e2e/helpers"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function stackUp() {
  try {
    const a = await fetch(`http://localhost:${SFU_PORT}/health`, { signal: AbortSignal.timeout(2000) });
    const b = await fetch(BASE + "/", { signal: AbortSignal.timeout(2000) });
    return a.ok && (b.ok || b.status === 404);
  } catch (_) { return false; }
}

async function main() {
  await ensureBackend();
  let cleanup = () => {};
  if (await stackUp()) log("reusing"); else ({ cleanup } = await startStack());
  const host = await makeUser("lv-host"); const peer = await makeUser("lv-peer");
  const roomId = await makeRoom(host.token, "leave probe");
  const wd = setTimeout(() => { console.error("WATCHDOG 80s"); cleanup(); process.exit(2); }, 80000); wd.unref?.();
  const browser = await launchChromium();
  try {
    const a = await newPage(browser, { user: host });
    const b = await newPage(browser, { user: peer });
    b.on("pageerror", (e) => console.error("[pageerror B]", e.message));
    await joinViaUI(a, roomId); await joinViaUI(b, roomId);
    await b.waitForFunction(() => window.__sfu?.pc?.connectionState === "connected", { timeout: 15000 });
    await sleep(800);

    // install fetch spy on B (records args + response for /meeting/leave)
    await b.evaluate(() => {
      window.__leaveCalls = [];
      const orig = window.fetch;
      window.fetch = function (url, opts) {
        const p = orig.apply(this, arguments);
        if (String(url).includes("/meeting/leave")) {
          const rec = { url: String(url), method: opts?.method, keepalive: opts?.keepalive, headers: opts?.headers, body: opts?.body, status: null, code: null };
          window.__leaveCalls.push(rec);
          p.then((r) => { rec.status = r.status; return r.clone().json().then((j) => { rec.code = j?.code; }).catch(() => {}); }).catch(() => {});
        }
        return p;
      };
    });

    // bfcache entry: persisted=true -> must NOT leave
    await b.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true })));
    await sleep(300);
    const bfcacheCalls = await b.evaluate(() => window.__leaveCalls.length);

    // real unload: persisted=false -> authenticated keepalive leave
    await b.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: false })));
    await sleep(900);
    const calls = await b.evaluate(() => window.__leaveCalls);
    const token = await b.evaluate(() => localStorage.getItem("token"));

    const c = calls[0] || {};
    let bodyPid = null; try { bodyPid = JSON.parse(c.body || "{}").participantId; } catch (_) {}
    const authOk = !!c.headers && (c.headers.Authorization || c.headers.authorization) === `Bearer ${token}`;
    const ok =
      bfcacheCalls === 0 &&
      calls.length === 1 &&
      c.method === "POST" && c.keepalive === true &&
      authOk && !!bodyPid &&
      c.status === 200 && c.code === 200;
    console.log(JSON.stringify({ room: roomId, bfcacheCalls, call: { ...c, headers: c.headers }, tokenPresent: !!token, bodyPid, authOk }, null, 2));
    console.log(ok ? "LEAVE_PASS" : "LEAVE_FAIL");
    if (!ok) process.exitCode = 1;
  } finally { clearTimeout(wd); await Promise.race([browser.close(), sleep(5000)]); cleanup(); }
}
main().catch((e) => { console.error("ERR", e.message); process.exit(1); });