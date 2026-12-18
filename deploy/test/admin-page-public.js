/**
 * The administrator's page of a public Flow site, in one headless Chrome, as
 * somebody who is not the administrator. Without a login the router sends
 * /admin to the login page and keeps the way back. Logged in as a USER
 * account, the page opens, says in its own words that there is no right, and
 * shows no card of the service's state; its two APIs answer 403 to that
 * account.
 *
 *   node deploy/test/admin-page-public.js https://flow.example.com
 *
 * What the page shows to the administrator is not seen here: on a site
 * whose administrator is the owner, that account is not used by a test. The
 * administrator's APIs are read by the smoke script of the upgrade, over the
 * loopback of the host.
 *
 * Exit 2 for a wrong call, 3 when the site does not serve (a maintenance
 * marker answers 503 to everything), 1 when a check fails. Needs
 * frontend/test/e2e/node_modules (cd frontend/test/e2e && npm ci) for
 * puppeteer-core, and Google Chrome. It changes nothing on the host apart
 * from one USER account that stays in the site's database, with a password
 * nobody knows. Evidence goes to docs/deployment-evidence/admin-page-public/
 * unless FLOW_E2E_EVIDENCE names a directory. Passwords and tokens are not
 * written.
 */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const https = require("https");
const puppeteer = require(require.resolve("puppeteer-core", { paths: [path.resolve(__dirname, "../../frontend/test/e2e")] }));

const evidence = process.env.FLOW_E2E_EVIDENCE
  ? path.resolve(process.env.FLOW_E2E_EVIDENCE)
  : path.resolve(__dirname, "../../docs/deployment-evidence/admin-page-public");
const chrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const refusal = "没有权限。系统管理员和会议主持人不是同一个角色。";
const site = (process.argv[2] || "").replace(/\/+$/, "");
if (!/^https:\/\/[^/?#]+$/.test(site)) {
  console.error("usage: node deploy/test/admin-page-public.js https://flow.example.com");
  process.exit(2);
}
const origin = site;

// Random for every run. The account stays in the operator's database; a
// password nobody knows makes it inert.
const userPassword = "Adm-" + crypto.randomBytes(9).toString("hex");
const stamp = Date.now().toString(36);
const userName = ("ft-ra" + stamp).slice(0, 19);
const report = { site: origin, checks: [], pageErrors: [], consoleErrors: [], ok: false };
let failed = 0;

function check(name, holds, seen) {
  report.checks.push({ name, holds: Boolean(holds), seen: seen === undefined ? null : seen });
  console.log("[admin-page]", holds ? "ok  " : "FAIL", name, seen === undefined ? "" : JSON.stringify(seen));
  if (!holds) failed += 1;
}

function healthStatus() {
  return new Promise((resolve, reject) => {
    const request = https.get(origin + "/api/health", { timeout: 15000 }, (response) => {
      response.resume();
      resolve(response.statusCode);
    });
    request.on("timeout", () => request.destroy(new Error("GET /api/health timed out")));
    request.on("error", reject);
  });
}

async function pageState(page) {
  return page.evaluate((sentence) => ({
    path: location.pathname,
    search: location.search,
    secure: window.isSecureContext,
    protocol: location.protocol,
    heading: document.querySelector("h1") ? document.querySelector("h1").textContent.trim() : null,
    refusal: document.body.innerText.includes(sentence),
    cards: document.querySelectorAll(".card").length,
    auditRows: document.querySelectorAll("tbody tr").length,
    role: localStorage.getItem("role"),
    hasToken: Boolean(localStorage.getItem("token")),
  }), refusal);
}

async function main() {
  const health = await healthStatus();
  if (health !== 200) {
    console.error(`GET /api/health answers ${health}: the site is not serving (a maintenance marker answers 503 to everything)`);
    process.exit(3);
  }
  fs.mkdirSync(evidence, { recursive: true });
  const browser = await puppeteer.launch({
    executablePath: chrome,
    headless: "new",
    // Chrome connects directly. A proxy configured on the system would
    // answer in place of the site.
    args: ["--no-proxy-server", "--no-first-run", "--window-size=1280,900"],
    defaultViewport: { width: 1280, height: 900 },
  });
  const page = await browser.newPage();
  page.on("pageerror", (error) => report.pageErrors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") report.consoleErrors.push(message.text().slice(0, 200));
  });

  try {
    // --- not logged in: the router sends /admin to the login page ---
    await page.goto(origin + "/admin", { waitUntil: "networkidle0" });
    await page.waitForFunction(() => location.pathname === "/login", { timeout: 15000 });
    const out = await pageState(page);
    check("without-a-login-the-page-is-not-shown", out.path === "/login" && /redirect=.*admin/.test(out.search), out);
    check("the-page-is-a-secure-context", out.secure && out.protocol === "https:", { secure: out.secure, protocol: out.protocol });

    // --- an account is made and logs in through the page ---
    await page.click("button.switch-link");
    await page.waitForSelector("input[placeholder='再输一次，防手滑']");
    const fields = await page.$$("input.fi");
    await fields[0].type(userName);
    await fields[1].type(userPassword);
    await fields[2].type(userPassword);
    await page.click("button[type=submit]");
    await page.waitForFunction(() => document.body.innerText.includes("登录以加入会议"));
    const loginFields = await page.$$("input.fi");
    await loginFields[1].type(userPassword);
    await page.click("button[type=submit]");
    // The login page keeps the way it was opened by: from /admin it goes back
    // there, from the home page to the home page.
    await page.waitForFunction(() => ["/", "/admin"].includes(location.pathname), { timeout: 15000 });
    const afterLogin = await pageState(page);

    // --- logged in as USER: the page opens and refuses ---
    await page.goto(origin + "/admin", { waitUntil: "domcontentloaded" });
    await page.waitForFunction((sentence) => document.body.innerText.includes(sentence), { timeout: 15000 }, refusal);
    const user = await pageState(page);
    check("a-user-account-is-refused-in-the-page-s-own-words", user.refusal && user.role === "USER" && user.path === "/admin", { ...user, afterLogin: afterLogin.path });
    check("the-refused-page-shows-no-state-of-the-service", user.cards === 0 && user.auditRows === 0, { cards: user.cards, auditRows: user.auditRows, heading: user.heading });
    await page.screenshot({ path: path.join(evidence, "01-admin-as-user.png"), fullPage: true });

    // The two APIs the page reads, asked from the page with the account's own
    // token, which stays in the page.
    const statuses = await page.evaluate(async () => {
      const headers = { Authorization: "Bearer " + localStorage.getItem("token") };
      const ask = async (url) => (await fetch(url, { headers })).status;
      return { health: await ask("/api/admin/health"), audit: await ask("/api/admin/audit?page=1&size=1") };
    });
    check("the-admin-apis-refuse-the-user-account", statuses.health === 403 && statuses.audit === 403, statuses);

    // --- logged out: the way back to the login page again ---
    await page.evaluate(() => localStorage.clear());
    await page.goto(origin + "/admin", { waitUntil: "networkidle0" });
    await page.waitForFunction(() => location.pathname === "/login", { timeout: 15000 });
    const again = await pageState(page);
    check("logged-out-the-page-is-not-shown-again", again.path === "/login" && !again.hasToken, again);

    check("no-uncaught-error-in-the-page", report.pageErrors.length === 0, report.pageErrors);
  } catch (error) {
    failed += 1;
    report.error = String(error && error.message ? error.message : error).slice(0, 400);
    console.error("[admin-page] stopped:", report.error);
  } finally {
    await browser.close();
  }

  report.ok = failed === 0;
  fs.writeFileSync(path.join(evidence, "result.json"), JSON.stringify(report, null, 2) + "\n");
  console.log(`[admin-page] ${failed === 0 ? "ok" : "FAILED"}: ${report.checks.length} checks, ${failed} failed; evidence in ${path.relative(process.cwd(), evidence)}`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error("[admin-page] stopped:", String(error && error.message ? error.message : error).slice(0, 400));
  process.exit(1);
});
