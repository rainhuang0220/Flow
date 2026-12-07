/* A home page that still shows a name must not keep a token the server rejects. */
const path = require("path");
const X = path.resolve(__dirname, "..");
const { ensureBackend, startStack, BASE, SFU_PORT, log } = require(path.join(X, "lib/stack"));
const { launchChromium, newPage } = require(path.join(X, "lib/page"));
const { makeUser } = require(path.join(X, "../e2e/helpers"));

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
  const user = await makeUser("stale401");
  const browser = await launchChromium();
  try {
    const page = await newPage(browser, { shim: false });
    await page.goto(BASE + "/login", { waitUntil: "domcontentloaded" });
    await page.evaluate((u) => {
      localStorage.setItem("token", "not-a-jwt");
      localStorage.setItem("userId", String(u.userId));
      localStorage.setItem("username", u.username);
      localStorage.setItem("displayName", u.displayName);
      localStorage.setItem("role", "USER");
    }, user);
    await page.goto(BASE + "/", { waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => location.pathname.startsWith("/login") && !localStorage.getItem("token"), null, { timeout: 15000 });
    const left = await page.evaluate(() => ({
      path: location.pathname,
      token: localStorage.getItem("token"),
      name: localStorage.getItem("displayName"),
    }));
    const ok = left.path.startsWith("/login") && left.token == null && left.name == null;
    console.log(JSON.stringify(left));
    console.log(ok ? "SESSION_401_PASS" : "SESSION_401_FAIL");
    if (!ok) process.exitCode = 1;
  } finally {
    await browser.close();
    cleanup();
  }
}
main().catch((e) => { console.error("ERR", e.message); process.exit(1); });
