/**
 * Two real Chrome windows over HTTPS against the compose deployment, fake
 * capture devices, real WebRTC through Caddy -> Go SFU on the published UDP
 * port. Chrome is told to trust the served certificate's SPKI, so the page is
 * a secure context without touching the system keychain; the served leaf must
 * first verify against ./flow ca's root, so nothing else is trusted.
 *
 *   cd deploy && ./flow up && ./flow ca && node test/e2e-https.js
 *
 * The default env file is deploy/.env, the live deployment. An acceptance or
 * candidate run sets FLOW_ENV_FILE so this call does not write accounts into
 * the live database or talk to project flow-deploy. FLOW_ROOT_CRT is that
 * run's exported root when it is not deploy/flow-root.crt.
 *
 * Needs frontend/test/e2e/node_modules (cd frontend/test/e2e && npm ci) for
 * puppeteer-core, Google Chrome, openssl and docker. Evidence goes to
 * docs/deployment-evidence/e2e-https/. Passwords and tokens are not written;
 * addresses other than the site's are replaced with x.x.x.x.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { execFileSync } = require("child_process");

const deploy = path.resolve(__dirname, "..");
const puppeteer = require(require.resolve("puppeteer-core", { paths: [path.resolve(deploy, "../frontend/test/e2e")] }));

const evidence = process.env.FLOW_E2E_EVIDENCE
  ? path.resolve(process.env.FLOW_E2E_EVIDENCE)
  : path.resolve(deploy, "../docs/deployment-evidence/e2e-https");
const chrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
// Random for every run. The two accounts stay in the operator's database;
// a password nobody knows makes them inert.
const roomPassword = crypto.randomBytes(6).toString("hex");
const userPassword = "E2e-" + crypto.randomBytes(9).toString("hex");
const report = { steps: [], stats: [] };

const envFile = process.env.FLOW_ENV_FILE || ".env";
const envPath = path.isAbsolute(envFile) ? envFile : path.join(deploy, envFile);

function env(name, fallback = "") {
  const line = fs
    .readFileSync(envPath, "utf8")
    .split("\n")
    .filter((item) => item.startsWith(name + "="))
    .pop();
  return line ? line.slice(name.length + 1).trim() : fallback;
}

const site = env("FLOW_SITE_ADDRESS");
const httpsPort = env("FLOW_HTTPS_PORT", "443");
const siteHost = site.split(":")[0];
const dbName = env("DB_NAME", "flow_deploy");
const origin = "https://" + site;
if (!site) throw new Error("FLOW_SITE_ADDRESS is empty in " + envPath);

function log(step, extra) {
  const row = { step, at: new Date().toISOString(), ...extra };
  report.steps.push(row);
  console.log("[e2e-https]", step, extra ? JSON.stringify(extra) : "");
}

function compose(args, options = {}) {
  return execFileSync(
    "docker",
    ["compose", "--env-file", envPath, "-f", "docker-compose.yml", ...args],
    { cwd: deploy, encoding: "utf8", env: { ...process.env, MYSQL_PWD: env("DB_PASSWORD") }, ...options }
  ).trim();
}

function sql(statement) {
  return compose(["exec", "-T", "-e", "MYSQL_PWD", "mysql", "mysql", "-uroot", "-N", "-B", dbName, "-e", statement]);
}

function sfuProbe(room) {
  try {
    return compose(["exec", "-T", "-e", "MYSQL_PWD=x", "spring", "wget", "-qO-", "--content-on-error", "--header", "X-Flow-Internal: " + env("FLOW_INTERNAL_TOKEN"), `http://sfu:7100/internal/rooms/${room}`], { stdio: ["ignore", "pipe", "ignore"] });
  } catch (error) {
    return error.stdout ? String(error.stdout) : "";
  }
}

// The SPKI Chrome may trust. Only after the served leaf verified against the
// exported root, so this is not a general "ignore certificate errors".
function servedLeafSpki() {
  const shown = execFileSync("openssl", ["s_client", "-connect", `${siteHost}:${httpsPort}`, "-showcerts"], {
    input: "",
    encoding: "utf8",
    stdio: ["pipe", "pipe", "ignore"],
  });
  const chain = shown.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g) || [];
  if (chain.length < 2) throw new Error("the edge served " + chain.length + " certificate(s); Caddy's CA serves a leaf and its intermediate");
  // The leaf is issued by Caddy's intermediate: the root verifies it only with
  // that intermediate passed as untrusted.
  const root = process.env.FLOW_ROOT_CRT
    ? path.resolve(process.env.FLOW_ROOT_CRT)
    : path.join(deploy, "flow-root.crt");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "flow-chain-"));
  try {
    const leafFile = path.join(dir, "leaf.pem");
    const intermediateFile = path.join(dir, "intermediate.pem");
    fs.writeFileSync(leafFile, chain[0] + "\n");
    fs.writeFileSync(intermediateFile, chain.slice(1).join("\n") + "\n");
    execFileSync("openssl", ["verify", "-CAfile", root, "-untrusted", intermediateFile, leafFile], { encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] });
    const pub = execFileSync("openssl", ["x509", "-in", leafFile, "-pubkey", "-noout"], { encoding: "utf8" });
    const der = execFileSync("openssl", ["pkey", "-pubin", "-outform", "der"], { input: pub });
    return execFileSync("openssl", ["dgst", "-sha256", "-binary"], { input: der }).toString("base64");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function shot(page, name) {
  const file = path.join(evidence, name + ".png");
  await page.screenshot({ path: file, fullPage: true });
  return file;
}

async function installHooks(page) {
  await page.evaluateOnNewDocument(() => {
    const sockets = [];
    const pcs = [];
    window.__sockets = sockets;
    window.__pcs = pcs;
    window.WebSocket = new Proxy(window.WebSocket, {
      construct(target, args) {
        const socket = new target(...args);
        sockets.push(socket);
        return socket;
      },
    });
    window.RTCPeerConnection = new Proxy(window.RTCPeerConnection, {
      construct(target, args) {
        const pc = new target(...args);
        pcs.push(pc);
        return pc;
      },
    });
  });
}

async function browser(spki) {
  return puppeteer.launch({
    executablePath: chrome,
    headless: "new",
    args: [
      "--use-fake-device-for-media-stream",
      "--use-fake-ui-for-media-stream",
      "--auto-select-desktop-capture-source=Entire screen",
      "--enable-usermedia-screen-capturing",
      "--allow-http-screen-capture",
      "--auto-accept-this-tab-capture",
      "--ignore-certificate-errors-spki-list=" + spki,
      "--no-first-run",
      "--window-size=1280,900",
    ],
    defaultViewport: { width: 1280, height: 900 },
  });
}

async function registerAndLogin(page, username) {
  await page.goto(origin + "/login", { waitUntil: "networkidle0" });
  const context = await page.evaluate(() => ({
    secure: window.isSecureContext,
    media: typeof navigator.mediaDevices?.getUserMedia === "function",
    protocol: location.protocol,
  }));
  if (!context.secure || !context.media || context.protocol !== "https:") {
    throw new Error("page is not a secure context with media devices: " + JSON.stringify(context));
  }
  log("secure-context", context);
  await page.click("button.switch-link");
  await page.waitForSelector("input[placeholder='再输一次，防手滑']");
  const fields = await page.$$("input.fi");
  await fields[0].type(username);
  await fields[1].type(userPassword);
  await fields[2].type(userPassword);
  await page.click("button[type=submit]");
  await page.waitForFunction(() => document.body.innerText.includes("登录以加入会议"));
  const loginFields = await page.$$("input.fi");
  await loginFields[1].type(userPassword);
  await page.click("button[type=submit]");
  await page.waitForFunction(() => location.pathname === "/");
  log("logged-in", { username });
}

async function createPrivateRoom(page) {
  await page.click("button.btn-ghost");
  await page.waitForSelector("input[placeholder='留空为公开会议']");
  await page.type("input[placeholder='留空为公开会议']", roomPassword);
  await page.click("form.create-card button[type=submit]");
  await page.waitForFunction(() => /^\/meeting\/\d{9}$/.test(location.pathname), { timeout: 20000 });
  await page.waitForSelector("[data-testid=conn-chip]", { timeout: 20000 });
  const room = await page.evaluate(() => location.pathname.split("/").pop());
  // The socket opens after the ICE config and the ticket: wait for it.
  await page.waitForFunction(() => (window.__sockets || []).some((socket) => socket.readyState === 1 && String(socket.url).includes("/sfu/ws")), { timeout: 20000 });
  const sockets = await page.evaluate(() => (window.__sockets || []).map((socket) => socket.url.replace(/ticket=[^&]*/, "ticket=<redacted>")));
  if (!sockets.some((url) => url.startsWith("wss://") && new URL(url).pathname === "/sfu/ws")) {
    throw new Error("signaling socket is not wss://<site>/sfu/ws: " + JSON.stringify(sockets));
  }
  log("host-joined", { room, sockets });
  return room;
}

async function joinFromHome(page, room) {
  await page.goto(origin + "/", { waitUntil: "domcontentloaded" });
  await page.waitForSelector("[data-testid=room-id-input]", { visible: true });
  await page.click("[data-testid=room-id-input]");
  await page.type("[data-testid=room-id-input]", room);
  await page.evaluate(() => {
    const button = [...document.querySelectorAll("button")].find((item) => item.textContent.includes("加入会议"));
    button.click();
  });
  await page.waitForFunction(() => location.pathname.startsWith("/meeting/"), { timeout: 15000 });
}

async function stats(page) {
  return page.evaluate(async () => {
    const pcs = (window.__pcs || []).filter((pc) => pc.connectionState !== "closed");
    const pc = pcs[pcs.length - 1];
    if (!pc) return null;
    const rows = [];
    const pairs = [];
    const report = await pc.getStats();
    // Chrome ≥ 126 returns a Map; older versions an array-like object.
    const list = typeof report.values === "function" ? [...report.values()] : [...report];
    const byId = new Map(list.map((item) => [item.id, item]));
    list.forEach((item) => {
      if (item.type === "inbound-rtp" || item.type === "outbound-rtp") {
        rows.push({
          type: item.type,
          kind: item.kind,
          bytesReceived: item.bytesReceived || 0,
          bytesSent: item.bytesSent || 0,
          packetsReceived: item.packetsReceived || 0,
          packetsSent: item.packetsSent || 0,
          framesDecoded: item.framesDecoded || 0,
        });
      }
      if (item.type === "candidate-pair" && item.nominated) {
        const remote = byId.get(item.remoteCandidateId) || {};
        const local = byId.get(item.localCandidateId) || {};
        pairs.push({
          state: item.state,
          remote: `${remote.protocol || "?"} ${remote.address || "?"}:${remote.port || "?"} (${remote.candidateType || "?"})`,
          local: `${local.protocol || "?"} ${local.address || "?"}:${local.port || "?"}`,
          roundTripMs: item.currentRoundTripTime,
        });
      }
    });
    return { state: pc.connectionState, ice: pc.iceConnectionState, rows, pairs };
  });
}

function inboundAudio(snapshot) {
  return (snapshot?.rows || [])
    .filter((row) => row.type === "inbound-rtp" && row.kind === "audio")
    .reduce((sum, row) => sum + row.bytesReceived, 0);
}

function inboundVideo(snapshot) {
  return (snapshot?.rows || [])
    .filter((row) => row.type === "inbound-rtp" && row.kind === "video")
    .reduce((sum, row) => sum + row.bytesReceived, 0);
}

function openSockets(page) {
  return page.evaluate(
    () => (window.__sockets || []).filter((socket) => socket.readyState === 1 && String(socket.url).includes("/sfu/")).length
  );
}

async function main() {
  fs.mkdirSync(evidence, { recursive: true });
  const spki = servedLeafSpki();
  log("served-leaf-verified-against-root", { spki: spki.slice(0, 12) + "..." });
  const stamp = Date.now().toString(36);
  const hostName = ("ft-h" + stamp).slice(0, 19);
  const guestName = ("ft-g" + stamp).slice(0, 19);
  const hostBrowser = await browser(spki);
  const guestBrowser = await browser(spki);
  const host = await hostBrowser.newPage();
  const guest = await guestBrowser.newPage();
  host.on("pageerror", (error) => log("host-pageerror", { message: error.message }));
  guest.on("pageerror", (error) => log("guest-pageerror", { message: error.message }));
  await installHooks(host);
  await installHooks(guest);

  try {
    await registerAndLogin(host, hostName);
    await registerAndLogin(guest, guestName);
    await shot(host, "01-home");

    const room = await createPrivateRoom(host);
    await shot(host, "02-host-meeting");
    const probeBefore = sfuProbe(room);
    if (!probeBefore.includes('"present":true') || !/"peers":[1-9]/.test(probeBefore)) {
      throw new Error("SFU room probe from inside the network: " + probeBefore.slice(0, 120));
    }
    log("sfu-room-from-inside", { body: probeBefore.slice(0, 120) });

    await joinFromHome(guest, room);
    await guest.waitForSelector("input[placeholder='请输入会议密码']");
    await guest.type("input[placeholder='请输入会议密码']", "wrong-room-pass");
    await guest.click("form.gate-card button[type=submit]");
    await guest.waitForSelector(".gate-err");
    const gateText = await guest.$eval(".gate-err", (node) => node.textContent);
    if (!gateText.includes("密码错误")) throw new Error("wrong password was not rejected: " + gateText);
    log("wrong-password-rejected");
    await shot(guest, "03-bad-password");
    await guest.evaluate((value) => {
      const input = document.querySelector("input[placeholder='请输入会议密码']");
      input.value = value;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }, roomPassword);
    await guest.click("form.gate-card button[type=submit]");
    await guest.waitForSelector("[data-testid=conn-chip]", { timeout: 20000 });
    log("guest-joined");
    await shot(guest, "04-guest-meeting");

    await host.waitForFunction(
      () => [...document.querySelectorAll("button")].some((button) => button.textContent.includes("参与者 2")),
      { timeout: 15000 }
    );
    log("count-two");

    const beforeHost = await stats(host);
    const beforeGuest = await stats(guest);
    await new Promise((resolve) => setTimeout(resolve, 2500));
    const afterHost = await stats(host);
    const afterGuest = await stats(guest);
    report.stats.push({ phase: "audio", beforeHost, afterHost, beforeGuest, afterGuest });
    const hostGrew = inboundAudio(afterHost) > inboundAudio(beforeHost);
    const guestGrew = inboundAudio(afterGuest) > inboundAudio(beforeGuest);
    if (!hostGrew || !guestGrew) {
      throw new Error(`audio RTP did not grow host=${hostGrew} guest=${guestGrew}`);
    }
    log("audio-rtp-grew", {
      host: [inboundAudio(beforeHost), inboundAudio(afterHost)],
      guest: [inboundAudio(beforeGuest), inboundAudio(afterGuest)],
    });
    const pairs = [...(afterHost?.pairs || []), ...(afterGuest?.pairs || [])];
    const udpToMux = pairs.some((pair) => /udp/.test(pair.remote) && new RegExp(`:${env("SFU_UDP_MUX_PORT", "50000")}`).test(pair.remote));
    if (!udpToMux) throw new Error("no nominated UDP pair to the published mux port: " + JSON.stringify(pairs));
    log("ice-pairs", { pairs });

    await host.click("[aria-label='麦克风']");
    await host.waitForSelector("[aria-label='麦克风'].off");
    const muted = await host.evaluate(() => {
      const pc = (window.__pcs || []).filter((item) => item.connectionState !== "closed").at(-1);
      const sender = pc?.getSenders().find((item) => item.track && item.track.kind === "audio");
      return sender ? sender.track.enabled === false : null;
    });
    if (muted !== true) throw new Error("mute did not disable the audio track");
    await host.click("[aria-label='麦克风']");
    await host.waitForSelector("[aria-label='麦克风']:not(.off)");
    log("mute-unmute");

    await host.click("[aria-label='屏幕共享']");
    await host.waitForSelector("[aria-label='屏幕共享'].warn", { timeout: 15000 });
    await guest.waitForFunction(
      async () => {
        const pcs = (window.__pcs || []).filter((pc) => pc.connectionState !== "closed");
        const pc = pcs[pcs.length - 1];
        if (!pc) return false;
        const report = await pc.getStats();
        let bytes = 0;
        report.forEach((item) => {
          if (item.type === "inbound-rtp" && item.kind === "video") bytes += item.bytesReceived || 0;
        });
        return bytes > 0;
      },
      { timeout: 20000 }
    );
    const video = await stats(guest);
    report.stats.push({ phase: "screen", guest: video });
    log("screen-video-received", { bytes: inboundVideo(video) });
    await shot(host, "05-screen-host");
    await shot(guest, "06-screen-guest");

    await host.waitForSelector("[aria-label='互动批注']");
    await guest.waitForSelector("[aria-label='互动批注']", { timeout: 10000 });
    await host.click("[aria-label='互动批注']");
    await guest.click("[aria-label='互动批注']");
    const rect = await host.evaluate(() => {
      const boxes = [...document.querySelectorAll(".anno-cv")].map((canvas) => {
        const r = canvas.getBoundingClientRect();
        return { x: r.x, y: r.y, w: r.width, h: r.height };
      });
      return boxes.sort((a, b) => b.w * b.h - a.w * a.h)[0];
    });
    const x = rect.x + 90;
    const y = rect.y + Math.max(120, rect.h * 0.45);
    await host.mouse.move(x, y);
    await host.mouse.down();
    await host.mouse.move(x + 260, y + 30, { steps: 24 });
    await host.mouse.up();
    const painted = (page) => page.waitForFunction(() => {
      return [...document.querySelectorAll(".anno-cv")].some((canvas) => {
        if (!canvas.width || !canvas.height) return false;
        const data = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data;
        for (let i = 3; i < data.length; i += 16) {
          if (data[i] > 0) return true;
        }
        return false;
      });
    }, { timeout: 8000 });
    await painted(host);
    await painted(guest);
    log("annotation-synced");
    await shot(guest, "07-annotation");

    const participantSql =
      `SELECT conn_gen, reconnect_count FROM meeting_participant p JOIN meeting_room r ON r.id=p.room_id JOIN \`user\` u ON u.id=p.user_id WHERE r.room_id='${room}' AND u.username='${guestName}' AND p.leave_time IS NULL`;
    const genBefore = sql(participantSql);
    await guest.evaluate(() => {
      const open = (window.__sockets || []).filter((socket) => socket.readyState === 1 && String(socket.url).includes("/sfu/"));
      if (!open.length) throw new Error("no open socket");
      open[open.length - 1].close();
    });
    await guest.waitForFunction(() => document.body.innerText.includes("连接中断"), { timeout: 10000 });
    log("reconnect-banner");
    await guest.waitForFunction(
      () =>
        !document.body.innerText.includes("连接中断") &&
        [...document.querySelectorAll("button")].some((button) => button.textContent.includes("参与者 2")),
      { timeout: 20000 }
    );
    const genAfter = sql(participantSql);
    report.generation = { before: genBefore, after: genAfter };
    const [gen1, rec1] = genBefore.split("\t").map(Number);
    const [gen2, rec2] = genAfter.split("\t").map(Number);
    if (!(gen2 > gen1) || !(rec2 >= rec1)) {
      throw new Error("reconnect did not advance generation: " + genBefore + " -> " + genAfter);
    }
    log("reconnected", { before: genBefore, after: genAfter });
    await shot(guest, "08-reconnected");

    await host.click("button.leave-btn:not(.solid)");
    await host.waitForSelector(".fb-btn");
    await host.evaluate(() => {
      const button = [...document.querySelectorAll(".fb-btn")].find((item) => item.textContent.trim() === "离开");
      button.click();
    });
    await host.waitForFunction(() => location.pathname === "/", { timeout: 15000 });
    await guest.waitForFunction(
      () => [...document.querySelectorAll("button")].some((button) => button.textContent.includes("结束会议")),
      { timeout: 15000 }
    );
    const hostId = sql(
      "SELECT u.username FROM meeting_room r JOIN `user` u ON u.id=r.host_id WHERE r.room_id='" + room + "'"
    );
    if (hostId !== guestName) throw new Error("host did not move to the guest, got " + hostId);
    log("host-migrated", { host: hostId });

    await guest.click("button.leave-btn.solid");
    await guest.waitForFunction(() => [...document.querySelectorAll("button")].some((button) => button.textContent.trim() === "结束会议"));
    await guest.evaluate(() => {
      const button = [...document.querySelectorAll(".fb-btn")].find((item) => item.textContent.trim() === "结束会议");
      button.click();
    });
    await guest.waitForFunction(() => location.pathname === "/", { timeout: 15000 });
    await guest.waitForFunction(
      () => (window.__sockets || []).filter((socket) => socket.readyState === 1 && String(socket.url).includes("/sfu/")).length === 0,
      { timeout: 8000 }
    );
    const sockets = await openSockets(guest);
    const status = sql("SELECT status FROM meeting_room WHERE room_id='" + room + "'");
    if (status !== "0") throw new Error("room status " + status);
    let probeBody = "";
    for (let attempt = 0; attempt < 10; attempt++) {
      probeBody = sfuProbe(room);
      if (probeBody.includes('"present":false')) break;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    report.sfuProbe = { body: probeBody.slice(0, 180) };
    log("meeting-ended", { sockets, status, sfu: probeBody.slice(0, 120) });

    await guest.goto(origin + "/meeting/" + room, { waitUntil: "domcontentloaded" });
    await guest.waitForFunction(() => location.pathname === "/" || document.body.innerText.includes("会议已结束"), {
      timeout: 10000,
    });
    log("room-number-rejected");

    await guest.goto(origin + "/history", { waitUntil: "domcontentloaded" });
    await guest.waitForFunction((id) => document.body.innerText.replace(/\s/g, "").includes(id), { timeout: 10000 }, room);
    await guest.waitForSelector(".st.off");
    log("history-shows-ended");
    await shot(guest, "09-history");

    sql(`UPDATE \`user\` SET role='ADMIN' WHERE username='${guestName}'`);
    await guest.goto(origin + "/login", { waitUntil: "networkidle0" });
    const again = await guest.$$("input.fi");
    await again[0].type(guestName);
    await again[1].type(userPassword);
    await guest.click("button[type=submit]");
    await guest.waitForFunction(() => location.pathname === "/");
    await guest.goto(origin + "/admin", { waitUntil: "domcontentloaded" });
    await guest.waitForFunction((name) => document.body.innerText.includes(name), { timeout: 10000 }, dbName);
    await guest.waitForFunction(() => document.body.innerText.includes("Spring"));
    await guest.waitForFunction(() => document.body.innerText.includes("ok"));
    log("admin-health", { database: dbName });
    await shot(guest, "10-admin");
    sql(`UPDATE \`user\` SET role='USER' WHERE username='${guestName}'`);
    log("admin-role-removed", { username: guestName });
    if (!report.sfuProbe.body.includes('"present":false')) {
      throw new Error("SFU room probe after the end: " + report.sfuProbe.body);
    }

    report.ok = true;
  } catch (error) {
    report.ok = false;
    report.error = error.stack || error.message;
    console.error(error);
    try { await shot(host, "fail-host"); } catch (_) {}
    try { await shot(guest, "fail-guest"); } catch (_) {}
    process.exitCode = 1;
  } finally {
    report.site = site;
    report.origin = origin;
    // The report is committed: this computer's addresses other than the site's
    // (ICE local candidates) are not evidence.
    const ipv4 = /\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/g;
    fs.writeFileSync(path.join(evidence, "result.json"), JSON.stringify(report, null, 2).replace(ipv4, (ip) => (ip === siteHost ? ip : "x.x.x.x")) + "\n");
    await hostBrowser.close();
    await guestBrowser.close();
  }
}

main();
