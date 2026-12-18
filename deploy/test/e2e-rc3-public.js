/**
 * Two real Chrome windows against a public Flow site, over its real domain
 * and a certificate the browser trusts by itself: the RC3 contract as people
 * use it. A room that starts as open and is switched to hosted while everybody
 * stays; the speaking right asked for, denied, granted, transferred and
 * revoked; the screen right asked for, granted and revoked, with one screen
 * publisher; a 1920x1080 screen and the annotation on it; what stays visible
 * after the screen stops; nobody speaking and nobody alarmed; back to open
 * without a microphone opening by itself; a reconnect that keeps the right;
 * the host leaving; a room created as hosted from the home page; history.
 *
 *   deploy/test/public-accept.sh https://flow.example.com       # first: no media
 *   node deploy/test/e2e-public.js https://flow.example.com 54100
 *   node deploy/test/e2e-rc3-public.js https://flow.example.com 54100
 *
 * The second argument is the UDP port the SFU publishes. Exit 2 for a wrong
 * call, 3 when the site does not serve (a maintenance marker answers 503 to
 * everything), 1 when a step fails; evidence is written in the last case too.
 * Needs frontend/test/e2e/node_modules (cd frontend/test/e2e && npm ci) for
 * puppeteer-core, and Google Chrome. It changes nothing on the host, apart
 * from what two accounts and three ended meetings leave in the site's
 * database; the accounts stay, with passwords nobody knows. Evidence goes to
 * docs/deployment-evidence/e2e-rc3-public/ unless FLOW_E2E_EVIDENCE names a
 * directory. Passwords and tokens are not written; addresses other than the
 * site's are replaced with x.x.x.x.
 *
 * The screen is not this computer's: in these two pages only, the display
 * capture call is answered with a drawn picture of the size the page asks
 * for, changing with every frame. That proves what the page asks for and
 * what crosses the network at that size; what a real monitor gives is
 * section 8 of deploy/test/device-checklist.md.
 *
 * Both windows run on this computer, on one network: they do not prove a
 * second network, a phone, or cellular data.
 */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const dns = require("dns");
const https = require("https");
const puppeteer = require(require.resolve("puppeteer-core", { paths: [path.resolve(__dirname, "../../frontend/test/e2e")] }));

const evidence = process.env.FLOW_E2E_EVIDENCE
  ? path.resolve(process.env.FLOW_E2E_EVIDENCE)
  : path.resolve(__dirname, "../../docs/deployment-evidence/e2e-rc3-public");
const chrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
// Random for every run. The two accounts stay in the operator's database;
// a password nobody knows makes them inert.
const userPassword = "E2e-" + crypto.randomBytes(9).toString("hex");
const report = { steps: [], stats: [] };

const site = (process.argv[2] || "").replace(/\/+$/, "");
const udpPort = String(Number(process.argv[3] || 54100));
if (!/^https:\/\/[^/?#]+$/.test(site)) {
  console.error("usage: node deploy/test/e2e-rc3-public.js https://flow.example.com [udp-port]");
  process.exit(2);
}
const origin = site;
const siteHost = new URL(origin).hostname;

function log(step, extra) {
  const row = { step, at: new Date().toISOString(), ...extra };
  report.steps.push(row);
  console.log("[e2e-rc3]", step, extra ? JSON.stringify(extra) : "");
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function siteAddress(host) {
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) return host;
  try {
    return (await dns.promises.resolve4(host))[0];
  } catch (error) {
    return (await dns.promises.lookup(host)).address;
  }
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
    window.__displayRequests = [];
    window.__displayTracks = [];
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
    // A drawn picture in place of the monitor, in this page only, at the
    // size and rate the page asks for. The page sees a stream with a video
    // track that ends when it stops it, as with a real capture.
    navigator.mediaDevices.getDisplayMedia = async (constraints) => {
      const video = (constraints && constraints.video) || {};
      const number = (value, fallback) => (value == null ? fallback : Number(value));
      const width = number(video.width && (video.width.exact || video.width.ideal || video.width), 1920);
      const height = number(video.height && (video.height.exact || video.height.ideal || video.height), 1080);
      const frameRate = number(video.frameRate && (video.frameRate.exact || video.frameRate.ideal || video.frameRate.max), 15);
      window.__displayRequests.push({ width, height, frameRate, audio: constraints ? constraints.audio : undefined });
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext("2d");
      let frame = 0;
      const draw = () => {
        context.fillStyle = "#102030";
        context.fillRect(0, 0, width, height);
        context.fillStyle = "#e8c040";
        context.fillRect((frame * 9) % width, height / 3, width / 5, height / 6);
        context.fillStyle = "#40c0e8";
        context.fillRect(width / 3, (frame * 5) % height, width / 4, height / 8);
        context.fillStyle = "#ffffff";
        context.font = Math.round(height / 12) + "px sans-serif";
        context.fillText("Flow " + width + "x" + height + "  frame " + frame, width / 12, height / 2);
        frame += 1;
      };
      draw();
      const timer = setInterval(draw, Math.max(1, Math.round(1000 / Math.max(1, frameRate))));
      const stream = canvas.captureStream(Math.max(1, frameRate));
      const [track] = stream.getVideoTracks();
      const stop = track.stop.bind(track);
      track.stop = () => {
        clearInterval(timer);
        stop();
      };
      window.__displayTracks.push(track);
      return stream;
    };
  });
}

async function browser() {
  // Chrome connects directly. A proxy configured on the system would answer
  // in place of the network path that is being measured.
  return puppeteer.launch({
    executablePath: chrome,
    headless: "new",
    args: [
      "--no-proxy-server",
      "--use-fake-device-for-media-stream",
      "--use-fake-ui-for-media-stream",
      "--no-first-run",
      "--window-size=1280,900",
    ],
    defaultViewport: { width: 1280, height: 900 },
  });
}

async function registerAndLogin(page, username) {
  const response = await page.goto(origin + "/login", { waitUntil: "networkidle0" });
  const context = await page.evaluate(() => ({
    secure: window.isSecureContext,
    media: typeof navigator.mediaDevices?.getUserMedia === "function",
    protocol: location.protocol,
  }));
  if (!context.secure || !context.media || context.protocol !== "https:") {
    throw new Error("page is not a secure context with media devices: " + JSON.stringify(context));
  }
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
  return response;
}

// Click the one element of a list whose text is this one.
async function clickText(page, selector, text, { includes = false, timeout = 10000 } = {}) {
  const find = `const node = [...document.querySelectorAll(selector)].find((item) => {
    const value = item.textContent.replace(/\\s+/g, " ").trim();
    return includes ? value.includes(text) : value === text;
  });
  if (!node) throw new Error("no " + selector + " with the text " + text);
  node.click();`;
  await page.waitForFunction(
    (selector, text, includes) =>
      [...document.querySelectorAll(selector)].some((item) => {
        const value = item.textContent.replace(/\s+/g, " ").trim();
        return includes ? value.includes(text) : value === text;
      }),
    { timeout },
    selector,
    text,
    includes
  );
  await page.evaluate(new Function("selector", "text", "includes", find), selector, text, includes);
}

async function waitText(page, selector, text, timeout = 10000) {
  await page.waitForFunction(
    (selector, text) =>
      [...document.querySelectorAll(selector)].some((item) => item.textContent.replace(/\s+/g, " ").trim() === text),
    { timeout },
    selector,
    text
  );
}

async function waitGone(page, selector, timeout = 15000) {
  await page.waitForFunction((selector) => !document.querySelector(selector), { timeout }, selector);
}

// A room from the home page's dialog: public or with a password, open or
// hosted. Returns the room number.
async function createRoom(page, { password = null, mode = "open" } = {}) {
  await page.goto(origin + "/", { waitUntil: "domcontentloaded" });
  await page.waitForSelector("[data-testid=room-id-input]", { visible: true });
  await page.click("button.btn-ghost");
  await page.waitForSelector("input[placeholder='留空为公开会议']");
  if (password) await page.type("input[placeholder='留空为公开会议']", password);
  if (mode !== "open") await clickText(page, ".mode-card .mc-name", "主持会议");
  await page.click("form.create-card button[type=submit]");
  await page.waitForFunction(() => /^\/meeting\/\d{9}$/.test(location.pathname), { timeout: 20000 });
  await page.waitForSelector("[data-testid=conn-chip]", { timeout: 20000 });
  const room = await page.evaluate(() => location.pathname.split("/").pop());
  await joinedSocket(page);
  log("room-created", { room, mode, password: Boolean(password) });
  return room;
}

async function joinedSocket(page) {
  // The socket opens after the ICE config and the ticket: wait for it.
  await page.waitForFunction(() => (window.__sockets || []).some((socket) => socket.readyState === 1 && String(socket.url).includes("/sfu/ws")), { timeout: 20000 });
  const sockets = await page.evaluate(() => (window.__sockets || []).map((socket) => socket.url.replace(/ticket=[^&]*/, "ticket=<redacted>")));
  if (!sockets.some((url) => url.startsWith("wss://" + siteHost + "/sfu/ws?ticket="))) {
    throw new Error("signaling socket is not wss://<site>/sfu/ws: " + JSON.stringify(sockets));
  }
}

async function joinFromHome(page, room, password = null) {
  await page.goto(origin + "/", { waitUntil: "domcontentloaded" });
  await page.waitForSelector("[data-testid=room-id-input]", { visible: true });
  await page.click("[data-testid=room-id-input]");
  await page.type("[data-testid=room-id-input]", room);
  await page.evaluate(() => {
    const button = [...document.querySelectorAll("button")].find((item) => item.textContent.includes("加入会议"));
    button.click();
  });
  await page.waitForFunction(() => location.pathname.startsWith("/meeting/"), { timeout: 15000 });
  if (password) {
    await page.waitForSelector("input[placeholder='请输入会议密码']");
    await page.evaluate((value) => {
      const input = document.querySelector("input[placeholder='请输入会议密码']");
      input.value = value;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }, password);
    await page.click("form.gate-card button[type=submit]");
  }
  await page.waitForSelector("[data-testid=conn-chip]", { timeout: 20000 });
  await joinedSocket(page);
  log("joined", { room, password: Boolean(password) });
}

// An address that is not the site's is this computer's or its network's: it
// is replaced before it leaves the page.
async function stats(page, siteIp) {
  return page.evaluate(async (siteIp) => {
    const shown = (address) => (address === siteIp ? address : "x.x.x.x");
    const pcs = (window.__pcs || []).filter((pc) => pc.connectionState !== "closed");
    const pc = pcs[pcs.length - 1];
    if (!pc) return null;
    const rows = [];
    const pairs = [];
    const report = await pc.getStats();
    // Chrome >= 126 returns a Map; older versions an array-like object.
    const list = typeof report.values === "function" ? [...report.values()] : [...report];
    const byId = new Map(list.map((item) => [item.id, item]));
    list.forEach((item) => {
      if (item.type === "inbound-rtp" || item.type === "outbound-rtp") {
        rows.push({
          type: item.type,
          kind: item.kind,
          bytes: item.bytesReceived || item.bytesSent || 0,
          packets: item.packetsReceived || item.packetsSent || 0,
          framesDecoded: item.framesDecoded || 0,
          framesEncoded: item.framesEncoded || 0,
          frameWidth: item.frameWidth || 0,
          frameHeight: item.frameHeight || 0,
          limitedBy: item.qualityLimitationReason || null,
        });
      }
      if (item.type === "candidate-pair") {
        const remote = byId.get(item.remoteCandidateId) || {};
        const local = byId.get(item.localCandidateId) || {};
        const describe = (candidate) =>
          `${candidate.protocol || "?"} ${candidate.address ? shown(candidate.address) : "unknown"}:${candidate.port || "?"} (${candidate.candidateType || "?"})`;
        pairs.push({
          nominated: Boolean(item.nominated),
          state: item.state,
          local: describe(local),
          remote: describe(remote),
          roundTripMs: Math.round((item.currentRoundTripTime || 0) * 1000),
        });
      }
    });
    return { state: pc.connectionState, ice: pc.iceConnectionState, rows, pairs };
  }, siteIp);
}

// What flowed in one direction and of one kind between two snapshots. A count
// read once is not a stream: the first frame alone would pass. Null when the
// stream itself is gone in the second snapshot: then nothing flows.
function delta(before, after, direction, kind) {
  const sum = (snapshot) =>
    (snapshot?.rows || [])
      .filter((row) => row.type === direction && row.kind === kind)
      .reduce(
        (total, row) => ({
          bytes: total.bytes + row.bytes,
          packets: total.packets + row.packets,
          framesDecoded: total.framesDecoded + row.framesDecoded,
          framesEncoded: total.framesEncoded + row.framesEncoded,
        }),
        { bytes: 0, packets: 0, framesDecoded: 0, framesEncoded: 0 }
      );
  const present = (snapshot) => (snapshot?.rows || []).some((row) => row.type === direction && row.kind === kind);
  const first = sum(before);
  const last = sum(after);
  if (!present(before) || (!present(after) && last.bytes === 0)) return null;
  return {
    bytes: last.bytes - first.bytes,
    packets: last.packets - first.packets,
    framesDecoded: last.framesDecoded - first.framesDecoded,
    framesEncoded: last.framesEncoded - first.framesEncoded,
  };
}

// The size of the video that crosses in one direction, and how many streams
// it is: one layer is what the site promises for a screen.
function videoLayers(snapshot, direction) {
  return (snapshot?.rows || []).filter((row) => row.type === direction && row.kind === "video").map((row) => ({
    frameWidth: row.frameWidth,
    frameHeight: row.frameHeight,
    bytes: row.bytes,
    frames: direction === "inbound-rtp" ? row.framesDecoded : row.framesEncoded,
    limitedBy: row.limitedBy,
  }));
}

async function waitForMedia(page, name, siteIp) {
  try {
    await page.waitForFunction(
      () => {
        const pcs = (window.__pcs || []).filter((pc) => pc.connectionState !== "closed");
        const pc = pcs[pcs.length - 1];
        return Boolean(pc) && ["connected", "completed"].includes(pc.iceConnectionState);
      },
      { timeout: 25000 }
    );
  } catch (error) {
    const snapshot = await stats(page, siteIp);
    throw new Error(`${name}: ICE did not connect in 25 s: ${JSON.stringify(snapshot)} `);
  }
}

function nominatedPairs(snapshot, siteIp) {
  return (snapshot?.pairs || []).filter(
    (pair) => pair.nominated && pair.state === "succeeded" && pair.remote.startsWith(`udp ${siteIp}:${udpPort} (`)
  );
}

async function nominatedSnapshot(page, siteIp, name, timeout) {
  const deadline = Date.now() + timeout;
  for (;;) {
    const snapshot = await stats(page, siteIp);
    if (nominatedPairs(snapshot, siteIp).length) return snapshot;
    if (Date.now() >= deadline) {
      throw new Error("no nominated UDP pair to the published port on the " + name + " in " + timeout / 1000 + " s: " + JSON.stringify(snapshot?.pairs));
    }
    await sleep(500);
  }
}

// The stream has to exist before the first snapshot is read: a stream that
// starts in between would count everything it ever carried. What the page
// has instead is in the error: a missing stream is not mistaken for silence.
async function waitInbound(page, kind, siteIp, name) {
  const deadline = Date.now() + 15000;
  for (;;) {
    const snapshot = await stats(page, siteIp);
    if ((snapshot?.rows || []).some((row) => row.type === "inbound-rtp" && row.kind === kind)) return snapshot;
    if (Date.now() >= deadline) {
      const rows = (snapshot?.rows || []).map((row) => `${row.type} ${row.kind} ${row.bytes}`).join("; ");
      throw new Error(`the ${name} receives no ${kind} stream in 15 s (${snapshot ? snapshot.state : "no connection"}; rows: ${rows || "none"})`);
    }
    await sleep(300);
  }
}

// Measure for some seconds what each side receives of audio and video. Only
// a side named in `hear` has to receive audio: in the hosted meeting the
// others are not sent a stream at all, which is nothing flowing.
async function measure(pages, siteIp, seconds, hear = { host: true, guest: true }) {
  if (hear.host) await waitInbound(pages.host, "audio", siteIp, "host");
  if (hear.guest) await waitInbound(pages.guest, "audio", siteIp, "guest");
  const before = { host: await stats(pages.host, siteIp), guest: await stats(pages.guest, siteIp) };
  await sleep(seconds * 1000);
  const after = { host: await stats(pages.host, siteIp), guest: await stats(pages.guest, siteIp) };
  return {
    before,
    after,
    hostReceivesAudio: delta(before.host, after.host, "inbound-rtp", "audio"),
    guestReceivesAudio: delta(before.guest, after.guest, "inbound-rtp", "audio"),
    hostReceivesVideo: delta(before.host, after.host, "inbound-rtp", "video"),
    guestReceivesVideo: delta(before.guest, after.guest, "inbound-rtp", "video"),
    hostSendsVideo: delta(before.host, after.host, "outbound-rtp", "video"),
    guestSendsVideo: delta(before.guest, after.guest, "outbound-rtp", "video"),
  };
}

const bytes = (flow) => (flow ? flow.bytes : 0);

// What the page shows of the floor and the mode: read from the page's own
// answer, whether or not the drawer is open.
async function floorPanel(page) {
  return page.evaluate(() => {
    const text = (node) => (node ? node.textContent.replace(/\s+/g, " ").trim() : null);
    const panel = document.querySelector(".drawer-list.floor-panel");
    const holders = {};
    if (panel) {
      panel.querySelectorAll(".floor-holder").forEach((row) => {
        holders[text(row.querySelector(".fh-label"))] = {
          name: text(row.querySelector(".fh-name")),
          canRevoke: Boolean(row.querySelector("button.danger")),
        };
      });
    }
    return {
      chip: text(document.querySelector(".mode-chip")),
      states: panel ? [...panel.querySelectorAll(".floor-me .floor-state")].map(text) : [],
      holders,
      syncing: Boolean(panel && panel.querySelector(".floor-warn")),
      requests: panel
        ? [...panel.querySelectorAll(".floor-req")].map((row) => ({ name: text(row.querySelector(".fr-name")), buttons: [...row.querySelectorAll("button")].map(text) }))
        : [],
      transfer: panel ? [...panel.querySelectorAll(".floor-transfer button")].map(text) : [],
      modeOptions: panel ? [...panel.querySelectorAll(".mode-switch .mode-opt")].map((button) => ({ text: text(button), on: button.classList.contains("on") })) : [],
      dock: [...document.querySelectorAll(".dock .dock-btn")].map((button) => ({
        label: button.getAttribute("aria-label"),
        off: button.classList.contains("off"),
        warn: button.classList.contains("warn"),
        blocked: button.classList.contains("blocked"),
        on: button.classList.contains("on"),
        pressed: button.getAttribute("aria-pressed"),
      })),
    };
  });
}

// What this page captures and shows: the tracks it holds, the tracks it
// sends, the screen on screen.
async function localState(page) {
  return page.evaluate(() => {
    const live = (track) => Boolean(track) && track.readyState === "live";
    const local = (window.__sfu?.localStream?.getTracks?.() || []).map((track) => ({ kind: track.kind, live: live(track) }));
    const pcs = (window.__pcs || []).filter((pc) => pc.connectionState !== "closed");
    const pc = pcs[pcs.length - 1];
    const sending = pc
      ? [...pc.getSenders()]
          .filter((sender) => sender.track)
          .map((sender) => ({ kind: sender.track.kind, live: live(sender.track) }))
      : [];
    return {
      localAudioLive: local.some((track) => track.kind === "audio" && track.live),
      sendsAudio: sending.some((track) => track.kind === "audio" && track.live),
      sendsVideo: sending.some((track) => track.kind === "video" && track.live),
      screenTile: Boolean(document.querySelector(".tile.screen:not([role='figure'])")),
      remoteVideos: [...document.querySelectorAll(".tile[aria-label$='的共享画面'] video")].map((video) => ({ width: video.videoWidth, height: video.videoHeight })),
      displayRequests: (window.__displayRequests || []).map((request) => ({ ...request })),
      displayTracks: (window.__displayTracks || []).map((track) => track.readyState),
    };
  });
}

// Every banner, and whether any of them is an alarm.
async function banners(page) {
  return page.evaluate(() => ({
    all: [...document.querySelectorAll(".banner")].map((banner) => banner.textContent.replace(/\s+/g, " ").trim()),
    alerts: [...document.querySelectorAll("[role=alert]")].map((node) => node.textContent.replace(/\s+/g, " ").trim()),
    passive: [...document.querySelectorAll("[data-testid=passive-hint]")].map((node) => ({
      code: node.getAttribute("data-code"),
      text: node.textContent.replace(/\s+/g, " ").trim(),
    })),
    failed: Boolean(document.querySelector(".failed")),
    reconnecting: document.body.innerText.includes("连接中断"),
  }));
}

function alarms(found) {
  return found.alerts.length || found.failed || found.reconnecting ? found : null;
}

async function openFloor(page) {
  await page.evaluate(() => {
    const drawer = document.querySelector("aside.drawer");
    const floor = document.querySelector(".drawer-list.floor-panel");
    const floorOn = drawer?.classList.contains("open") && floor && getComputedStyle(floor).display !== "none";
    if (floorOn) return;
    const hosted = document.querySelector("[data-testid=mode-chip]")?.textContent?.includes("主持");
    const floorBtn = document.querySelector("[data-testid=floor-btn]");
    if (hosted && floorBtn) floorBtn.click();
    else document.querySelector("[data-testid=settings-btn]")?.click();
  });
  await page.waitForFunction(() => {
    const drawer = document.querySelector("aside.drawer");
    if (!drawer?.classList.contains("open")) return false;
    const panel = document.querySelector(".drawer-list.floor-panel");
    const floorOn = panel && getComputedStyle(panel).display !== "none";
    const modeOn = [...document.querySelectorAll(".mode-opt")].some((node) => node.offsetParent !== null);
    return floorOn || modeOn;
  }, { timeout: 10000 });
}

async function main() {
  const health = await healthStatus();
  if (health !== 200) {
    console.error(`GET /api/health answers ${health}: the site is not serving (a maintenance marker answers 503 to everything)`);
    process.exit(3);
  }
  fs.mkdirSync(evidence, { recursive: true });
  const siteIp = await siteAddress(siteHost);
  log("site", { origin, siteIp, udpPort });
  const stamp = Date.now().toString(36);
  const hostName = ("ft-rh" + stamp).slice(0, 19);
  const guestName = ("ft-rg" + stamp).slice(0, 19);
  const hostBrowser = await browser();
  const guestBrowser = await browser();
  const host = await hostBrowser.newPage();
  const guest = await guestBrowser.newPage();
  const pages = { host, guest };
  host.on("pageerror", (error) => log("host-pageerror", { message: error.message }));
  guest.on("pageerror", (error) => log("guest-pageerror", { message: error.message }));
  await installHooks(host);
  await installHooks(guest);

  // A step that must hold, with what was seen when it does not.
  async function must(name, condition, seen) {
    if (!condition) throw new Error(name + ": " + JSON.stringify(seen));
    log(name, seen);
  }

  try {
    await registerAndLogin(host, hostName);
    await registerAndLogin(guest, guestName);

    // --- a room that starts as open ---
    const room = await createRoom(host, { mode: "open" });
    await waitForMedia(host, "host alone", siteIp);
    await sleep(5000);
    const alone = await localState(host);
    const alonePanels = await floorPanel(host);
    const aloneBanners = await banners(host);
    report.stats.push({ phase: "alone", alone, alonePanels, aloneBanners });
    await must("open-room-alone", alonePanels.chip === "自由讨论" && !alarms(aloneBanners), { chip: alonePanels.chip, banners: aloneBanners });
    await shot(host, "01-open-room-alone");

    await joinFromHome(guest, room);
    await host.waitForFunction(
      () => [...document.querySelectorAll("button")].some((button) => button.textContent.includes("参与者 2")),
      { timeout: 15000 }
    );
    await waitForMedia(host, "host", siteIp);
    await waitForMedia(guest, "guest", siteIp);
    await host.click("[aria-label='麦克风']");
    await host.waitForFunction(() => !document.querySelector("[aria-label='麦克风']").classList.contains("off"), { timeout: 10000 });
    await guest.click("[aria-label='麦克风']");
    await guest.waitForFunction(() => !document.querySelector("[aria-label='麦克风']").classList.contains("off"), { timeout: 10000 });
    const open = await measure(pages, siteIp, 2.5);
    report.stats.push({ phase: "open-audio", ...open });
    await must(
      "audio-both-ways-in-open",
      bytes(open.hostReceivesAudio) > 0 && bytes(open.guestReceivesAudio) > 0,
      { hostReceived: open.hostReceivesAudio, guestReceived: open.guestReceivesAudio }
    );

    // --- the same room becomes hosted ---
    await openFloor(host);
    await clickText(host, ".mode-switch .mode-opt", "主持会议");
    await waitText(host, ".mode-chip", "主持会议");
    await waitText(guest, ".mode-chip", "主持会议");
    await waitGone(host, ".floor-warn", 15000);
    await sleep(1500);
    const hosted = { host: await floorPanel(host), guest: await floorPanel(guest), guestLocal: await localState(guest), hostLocal: await localState(host) };
    report.stats.push({ phase: "hosted", ...hosted });
    await must(
      "switched-to-hosted",
      hosted.host.holders["发言"]?.name === hostName &&
        hosted.host.holders["共享"]?.name === "无人" &&
        !hosted.host.syncing &&
        hosted.guest.states.join() === "收听中" &&
        !hosted.guestLocal.localAudioLive &&
        hosted.guest.dock.some((button) => button.label === "举手发言"),
      hosted
    );
    await shot(host, "02-hosted-host-panel");
    const silent = await measure(pages, siteIp, 3, { guest: true });
    report.stats.push({ phase: "hosted-audio", ...silent });
    await must(
      "one-speaker-after-the-switch",
      bytes(silent.guestReceivesAudio) > 0 && bytes(silent.hostReceivesAudio) === 0,
      { guestReceived: silent.guestReceivesAudio, hostReceived: silent.hostReceivesAudio }
    );

    // --- the speaking right ---
    await guest.click("[aria-label='举手发言']");
    await waitText(guest, ".floor-me .floor-state", "已举手");
    await openFloor(host);
    await host.waitForFunction((name) => [...document.querySelectorAll(".floor-req")].some((row) => row.textContent.includes(name)), { timeout: 10000 }, guestName);
    log("hand-raised", { host: await floorPanel(host) });
    await clickText(host, ".floor-req button", "拒绝");
    await waitText(guest, ".floor-me .floor-state", "收听中");
    await must("hand-denied", (await floorPanel(host)).requests.length === 0, await floorPanel(host));

    await guest.click("[aria-label='举手发言']");
    await waitText(guest, ".floor-me .floor-state", "已举手");
    await host.waitForFunction((name) => [...document.querySelectorAll(".floor-req")].some((row) => row.textContent.includes(name)), { timeout: 10000 }, guestName);
    await clickText(host, ".floor-req button", "批准");
    await waitText(guest, ".floor-me .floor-state", "已获发言权");
    await waitGone(host, ".floor-warn", 15000);
    await sleep(1500);
    const granted = { host: await floorPanel(host), guest: await floorPanel(guest), guestLocal: await localState(guest), hostLocal: await localState(host) };
    report.stats.push({ phase: "granted", ...granted });
    await must(
      "floor-granted",
      granted.host.holders["发言"]?.name === guestName &&
        granted.hostLocal.localAudioLive === false &&
        granted.guestLocal.localAudioLive === false &&
        granted.guest.dock.some((button) => button.label === "麦克风" && button.off),
      granted
    );

    await guest.click("[aria-label='麦克风']");
    await waitText(guest, ".floor-me .floor-state", "发言中");
    const speaking = await measure(pages, siteIp, 2.5, { host: true });
    report.stats.push({ phase: "speaking", ...speaking });
    await must(
      "one-speaker-in-hosted",
      bytes(speaking.hostReceivesAudio) > 0 && bytes(speaking.guestReceivesAudio) === 0,
      { hostReceived: speaking.hostReceivesAudio, guestReceived: speaking.guestReceivesAudio }
    );

    // --- transfer: the right goes to the host, whose microphone stays off ---
    await openFloor(guest);
    await clickText(guest, ".floor-transfer button", hostName);
    await waitText(host, ".floor-me .floor-state", "已获发言权");
    await waitGone(host, ".floor-warn", 15000);
    await sleep(1500);
    const transferred = { host: await floorPanel(host), guest: await floorPanel(guest), hostLocal: await localState(host), guestLocal: await localState(guest) };
    report.stats.push({ phase: "transferred", ...transferred });
    await must(
      "floor-transferred",
      transferred.host.holders["发言"]?.name === hostName &&
        transferred.hostLocal.localAudioLive === false &&
        transferred.guestLocal.localAudioLive === false &&
        transferred.guest.states.join() === "收听中",
      transferred
    );
    await host.click("[aria-label='麦克风']");
    await waitText(host, ".floor-me .floor-state", "发言中");
    const transferredAudio = await measure(pages, siteIp, 2.5, { guest: true });
    report.stats.push({ phase: "transferred-audio", ...transferredAudio });
    await must(
      "audio-after-the-transfer",
      bytes(transferredAudio.guestReceivesAudio) > 0 && bytes(transferredAudio.hostReceivesAudio) === 0,
      { guestReceived: transferredAudio.guestReceivesAudio, hostReceived: transferredAudio.hostReceivesAudio }
    );

    // --- revoke: the host takes the right back from the speaker ---
    await guest.click("[aria-label='举手发言']");
    await waitText(guest, ".floor-me .floor-state", "已举手");
    await host.waitForFunction((name) => [...document.querySelectorAll(".floor-req")].some((row) => row.textContent.includes(name)), { timeout: 10000 }, guestName);
    await clickText(host, ".floor-req button", "批准");
    await waitText(guest, ".floor-me .floor-state", "已获发言权");
    await guest.click("[aria-label='麦克风']");
    await waitText(guest, ".floor-me .floor-state", "发言中");
    await openFloor(host);
    await host.evaluate(() => {
      [...document.querySelectorAll(".floor-holder")].find((row) => row.textContent.includes("发言")).querySelector("button.danger").click();
    });
    await waitText(guest, ".floor-me .floor-state", "收听中");
    await waitGone(host, ".floor-warn", 15000);
    await sleep(2000);
    const revoked = { host: await floorPanel(host), guest: await floorPanel(guest), guestLocal: await localState(guest) };
    const revokedAudio = await measure(pages, siteIp, 3, {});
    report.stats.push({ phase: "revoked", ...revoked, ...revokedAudio });
    await must(
      "floor-revoked",
      revoked.host.holders["发言"]?.name === "无人" &&
        revoked.guestLocal.localAudioLive === false &&
        !revoked.guestLocal.sendsAudio &&
        bytes(revokedAudio.hostReceivesAudio) === 0,
      { ...revoked, hostReceived: revokedAudio.hostReceivesAudio }
    );

    // --- nobody speaks: no alarm ---
    await sleep(4000);
    const quiet = { host: await banners(host), guest: await banners(guest), hostLocal: await localState(host), guestLocal: await localState(guest) };
    report.stats.push({ phase: "quiet", ...quiet });
    await must(
      "nobody-speaks-without-an-alarm",
      !alarms(quiet.host) &&
        !alarms(quiet.guest) &&
        !quiet.hostLocal.localAudioLive &&
        !quiet.guestLocal.localAudioLive &&
        !quiet.hostLocal.sendsAudio &&
        !quiet.guestLocal.sendsAudio,
      quiet
    );

    // --- the screen right ---
    await guest.click("[aria-label='屏幕共享']");
    await waitText(guest, ".floor-me .floor-state", "已申请共享");
    await host.waitForFunction((name) => [...document.querySelectorAll(".floor-req")].some((row) => row.textContent.includes(name)), { timeout: 10000 }, guestName);
    await openFloor(host);
    await clickText(host, ".floor-req button", "批准");
    await waitText(guest, ".floor-me .floor-state", "已获共享权");
    await waitGone(host, ".floor-warn", 15000);
    await must("screen-granted", (await floorPanel(host)).holders["共享"]?.name === guestName, await floorPanel(host));

    // The host no longer files a request for their own share. Another member
    // already holds the screen, so the click asks to take it over. Cancelling
    // must leave that member's grant, and must not start a capture.
    const requestsBefore = (await localState(host)).displayRequests.length;
    await host.click("[aria-label='屏幕共享']");
    await host.waitForSelector(".fb-dialog", { timeout: 8000 });
    await host.evaluate(() => [...document.querySelectorAll(".fb-btn")].find((button) => button.textContent.trim() === "取消").click());
    await sleep(600);
    const afterCancel = await floorPanel(host);
    const hostLocal = await localState(host);
    await must(
      "takeover-cancel-keeps-the-holder",
      afterCancel.holders["共享"]?.name === guestName &&
        hostLocal.displayRequests.length === requestsBefore &&
        !hostLocal.sendsVideo,
      { holder: afterCancel.holders["共享"], hostLocal }
    );

    // --- the screen itself, 1920x1080, one layer ---
    await guest.click("[aria-label='屏幕共享']");
    await guest.waitForSelector(".tile.screen", { timeout: 20000 });
    await host.waitForFunction(
      () => [...document.querySelectorAll(".tile[aria-label$='的共享画面'] video")].some((video) => video.videoWidth > 0),
      { timeout: 20000 }
    );
    const screen = await measure(pages, siteIp, 5, {});
    const screenLocal = { host: await localState(host), guest: await localState(guest) };
    const pairs = await nominatedSnapshot(guest, siteIp, "guest sharing", 10000);
    report.stats.push({ phase: "screen", ...screen, ...screenLocal, pairs: nominatedPairs(pairs, siteIp) });
    const sent = videoLayers(screen.after.guest, "outbound-rtp");
    const received = videoLayers(screen.after.host, "inbound-rtp");
    const screenSeen = {
      asked: screenLocal.guest.displayRequests.at(-1),
      sent,
      received,
      hostReceived: screen.hostReceivesVideo,
      hostRemoteVideos: screenLocal.host.remoteVideos,
      pairs: nominatedPairs(pairs, siteIp).length,
    };
    await must(
      "screen-1080p-one-layer",
      screenSeen.asked?.width === 1920 &&
        screenSeen.asked?.height === 1080 &&
        screenSeen.asked?.audio === false &&
        sent.length === 1 &&
        sent[0].frameWidth === 1920 &&
        sent[0].frameHeight === 1080 &&
        received.length === 1 &&
        received[0].frameWidth === 1920 &&
        received[0].frameHeight === 1080 &&
        bytes(screen.hostReceivesVideo) > 0 &&
        screen.hostReceivesVideo.framesDecoded > 0 &&
        screenSeen.pairs > 0,
      screenSeen
    );
    await shot(guest, "03-screen-sharer");
    await shot(host, "04-screen-viewer");

    // --- annotation on the screen ---
    await host.waitForSelector("[aria-label='互动批注']");
    await guest.waitForSelector("[aria-label='互动批注']", { timeout: 10000 });
    await host.click("[aria-label='互动批注']");
    await guest.click("[aria-label='互动批注']");
    const rect = await guest.evaluate(() => {
      const boxes = [...document.querySelectorAll(".anno-cv")].map((canvas) => {
        const r = canvas.getBoundingClientRect();
        return { x: r.x, y: r.y, w: r.width, h: r.height };
      });
      return boxes.sort((a, b) => b.w * b.h - a.w * a.h)[0];
    });
    const x = rect.x + 90;
    const y = rect.y + Math.max(120, rect.h * 0.45);
    await guest.mouse.move(x, y);
    await guest.mouse.down();
    await guest.mouse.move(x + 260, y + 30, { steps: 24 });
    await guest.mouse.up();
    const painted = (page) =>
      page.waitForFunction(
        () =>
          [...document.querySelectorAll(".anno-cv")].some((canvas) => {
            if (!canvas.width || !canvas.height) return false;
            const data = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data;
            for (let i = 3; i < data.length; i += 16) {
              if (data[i] > 0) return true;
            }
            return false;
          }),
        { timeout: 8000 }
      );
    await painted(guest);
    await painted(host);
    log("annotation-synced");
    await shot(host, "05-annotation");

    // --- the screen stops: nothing of it stays on screen or on the wire ---
    await guest.click("[aria-label='屏幕共享']");
    await waitGone(guest, ".tile.screen", 10000);
    await host.waitForFunction(() => ![...document.querySelectorAll(".tile[aria-label$='的共享画面'] video")].some((video) => video.videoWidth > 0), { timeout: 10000 });
    await sleep(2000);
    const stopped = await measure(pages, siteIp, 3, {});
    const stoppedLocal = { host: await localState(host), guest: await localState(guest) };
    report.stats.push({ phase: "screen-stopped", ...stopped, ...stoppedLocal });
    await must(
      "screen-stopped",
      !stoppedLocal.guest.screenTile &&
        stoppedLocal.guest.displayTracks.every((state) => state === "ended") &&
        !stoppedLocal.guest.sendsVideo &&
        stoppedLocal.host.remoteVideos.length === 0 &&
        bytes(stopped.hostReceivesVideo) === 0 &&
        (stopped.hostReceivesVideo === null || stopped.hostReceivesVideo.framesDecoded === 0),
      { ...stoppedLocal, hostReceived: stopped.hostReceivesVideo }
    );

    // --- the host revokes the screen right ---
    await guest.click("[aria-label='屏幕共享']");
    await guest.waitForSelector(".tile.screen", { timeout: 20000 });
    await openFloor(host);
    await host.evaluate(() => {
      [...document.querySelectorAll(".floor-holder")].find((row) => row.textContent.includes("共享")).querySelector("button.danger").click();
    });
    await waitGone(guest, ".tile.screen", 15000);
    await waitText(guest, ".floor-me .floor-state", "收听中");
    await must("screen-revoked", (await floorPanel(host)).holders["共享"]?.name === "无人", await floorPanel(host));

    // --- back to open: no microphone opens by itself ---
    await openFloor(host);
    await clickText(host, ".mode-switch .mode-opt", "自由讨论");
    await waitText(host, ".mode-chip", "自由讨论");
    await waitText(guest, ".mode-chip", "自由讨论");
    await sleep(2000);
    const openAgain = { hostLocal: await localState(host), guestLocal: await localState(guest), host: await floorPanel(host), guest: await floorPanel(guest) };
    report.stats.push({ phase: "open-again", ...openAgain });
    await must(
      "back-to-open-without-a-microphone",
      !openAgain.hostLocal.localAudioLive && !openAgain.guestLocal.localAudioLive && !openAgain.hostLocal.sendsAudio && !openAgain.guestLocal.sendsAudio,
      openAgain
    );
    await host.click("[aria-label='麦克风']");
    await host.waitForFunction(() => !document.querySelector("[aria-label='麦克风']").classList.contains("off"), { timeout: 10000 });
    await guest.click("[aria-label='麦克风']");
    await guest.waitForFunction(() => !document.querySelector("[aria-label='麦克风']").classList.contains("off"), { timeout: 10000 });
    const openAgainAudio = await measure(pages, siteIp, 2.5);
    report.stats.push({ phase: "open-again-audio", ...openAgainAudio });
    await must(
      "audio-both-ways-after-the-switch-back",
      bytes(openAgainAudio.hostReceivesAudio) > 0 && bytes(openAgainAudio.guestReceivesAudio) > 0,
      { hostReceived: openAgainAudio.hostReceivesAudio, guestReceived: openAgainAudio.guestReceivesAudio }
    );

    // --- hosted again; a reconnect keeps the right ---
    await openFloor(host);
    await clickText(host, ".mode-switch .mode-opt", "主持会议");
    await waitText(host, ".mode-chip", "主持会议");
    await waitGone(host, ".floor-warn", 15000);
    // The host spoke in the open meeting: as the holder it goes on speaking.
    await host.waitForFunction(
      () => [...document.querySelectorAll(".floor-me .floor-state")].some((node) => ["发言中", "已获发言权"].includes(node.textContent.trim())),
      { timeout: 10000 }
    );
    if ((await floorPanel(host)).states[0] !== "发言中") {
      await host.click("[aria-label='麦克风']");
      await waitText(host, ".floor-me .floor-state", "发言中");
    }

    await guest.evaluate(() => {
      const open = (window.__sockets || []).filter((socket) => socket.readyState === 1 && String(socket.url).includes("/sfu/"));
      if (!open.length) throw new Error("no open socket");
      open[open.length - 1].close();
    });
    await guest.waitForFunction(() => document.body.innerText.includes("连接中断"), { timeout: 10000 });
    await guest.waitForFunction(
      () =>
        !document.body.innerText.includes("连接中断") &&
        (window.__sockets || []).some((socket) => socket.readyState === 1 && String(socket.url).includes("/sfu/")),
      { timeout: 30000 }
    );
    await waitForMedia(guest, "guest after reconnect", siteIp);
    const guestBack = await measure(pages, siteIp, 2.5, { guest: true });
    report.stats.push({ phase: "guest-reconnected", ...guestBack });
    await must(
      "listener-hears-again-after-a-reconnect",
      bytes(guestBack.guestReceivesAudio) > 0,
      { guestReceived: guestBack.guestReceivesAudio, guest: await floorPanel(guest) }
    );

    await host.evaluate(() => {
      const open = (window.__sockets || []).filter((socket) => socket.readyState === 1 && String(socket.url).includes("/sfu/"));
      if (!open.length) throw new Error("no open socket");
      open[open.length - 1].close();
    });
    await host.waitForFunction(() => document.body.innerText.includes("连接中断"), { timeout: 10000 });
    await host.waitForFunction(
      () =>
        !document.body.innerText.includes("连接中断") &&
        (window.__sockets || []).some((socket) => socket.readyState === 1 && String(socket.url).includes("/sfu/")),
      { timeout: 30000 }
    );
    await waitForMedia(host, "host after reconnect", siteIp);
    await sleep(1500);
    const holderBack = await measure(pages, siteIp, 3, {});
    const holderPanel = await floorPanel(host);
    report.stats.push({ phase: "holder-reconnected", ...holderBack, holderPanel });
    // Whether the sound resumes by itself after that is recorded, not required.
    await must(
      "the-right-survives-the-holder-s-reconnect",
      holderPanel.holders["发言"]?.name === hostName && ["发言中", "已获发言权"].includes(holderPanel.states[0]),
      { holderPanel, guestReceived: holderBack.guestReceivesAudio }
    );

    // --- the host leaves; the guest becomes the host and ends the meeting ---
    await host.click("button.leave-btn:not(.solid)");
    await host.waitForSelector(".fb-btn");
    await host.evaluate(() => {
      [...document.querySelectorAll(".fb-btn")].find((item) => item.textContent.trim() === "离开").click();
    });
    await host.waitForFunction(() => location.pathname === "/", { timeout: 15000 });
    await guest.waitForFunction(
      () => Boolean(document.querySelector("button.leave-btn.solid")) && document.querySelectorAll(".mode-switch .mode-opt").length === 2,
      { timeout: 15000 }
    );
    const newHost = await floorPanel(guest);
    await must("host-handed-over", newHost.modeOptions.length === 2, newHost);
    await shot(guest, "06-new-host");

    await guest.click("button.leave-btn.solid");
    await guest.waitForFunction(() => [...document.querySelectorAll(".fb-btn")].some((button) => button.textContent.trim() === "结束会议"));
    await guest.evaluate(() => {
      [...document.querySelectorAll(".fb-btn")].find((item) => item.textContent.trim() === "结束会议").click();
    });
    await guest.waitForFunction(() => location.pathname === "/", { timeout: 15000 });
    await guest.waitForFunction(
      () => (window.__sockets || []).filter((socket) => socket.readyState === 1 && String(socket.url).includes("/sfu/")).length === 0,
      { timeout: 8000 }
    );
    log("meeting-ended");

    // --- history ---
    await guest.goto(origin + "/history", { waitUntil: "domcontentloaded" });
    await guest.waitForFunction((id) => document.body.innerText.replace(/\s/g, "").includes(id), { timeout: 10000 }, room);
    await guest.waitForSelector(".st.off");
    log("history-shows-ended");
    await shot(guest, "07-history");

    // --- a room created as hosted, from the home page ---
    const hostedRoom = await createRoom(guest, { mode: "hosted" });
    await waitForMedia(guest, "host alone in a hosted room", siteIp);
    const alonePanel = await floorPanel(guest);
    await must(
      "hosted-room-from-home",
      alonePanel.chip === "主持会议" &&
        alonePanel.states.join() === "收听中" &&
        alonePanel.dock.some((button) => button.label === "麦克风") &&
        !alonePanel.dock.some((button) => button.label === "举手发言"),
      alonePanel
    );
    // The host speaks by taking the floor directly. There is no request to approve.
    await guest.click("[aria-label='麦克风']");
    await waitText(guest, ".floor-me .floor-state", "发言中");
    await sleep(3000);
    const hostedAlone = await banners(guest);
    await must("speaking-alone-in-a-hosted-room", !alarms(hostedAlone) && (await localState(guest)).sendsAudio, { banners: hostedAlone });
    await shot(guest, "08-hosted-room-alone");
    await guest.click("button.leave-btn.solid");
    await guest.waitForFunction(() => [...document.querySelectorAll(".fb-btn")].some((button) => button.textContent.trim() === "结束会议"));
    await guest.evaluate(() => {
      [...document.querySelectorAll(".fb-btn")].find((item) => item.textContent.trim() === "结束会议").click();
    });
    await guest.waitForFunction(() => location.pathname === "/", { timeout: 15000 });
    log("hosted-room-ended", { room: hostedRoom });

    report.ok = true;
  } catch (error) {
    report.ok = false;
    report.error = error.stack || error.message;
    console.error(error);
    for (const [name, page] of [["host", host], ["guest", guest]]) {
      try {
        report.stats.push({
          phase: "failure",
          side: name,
          snapshot: await stats(page, siteIp),
          local: await localState(page),
          floor: await floorPanel(page),
          banners: await banners(page),
        });
      } catch (_) {}
      try { await shot(page, "fail-" + name); } catch (_) {}
    }
    process.exitCode = 1;
  } finally {
    report.site = site;
    // The report is committed: this computer's addresses other than the site's
    // (ICE local candidates) are not evidence.
    const ipv4 = /\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/g;
    fs.writeFileSync(path.join(evidence, "result.json"), JSON.stringify(report, null, 2).replace(ipv4, (ip) => (ip === siteIp ? ip : "x.x.x.x")) + "\n");
    log("evidence-written", { file: path.join(evidence, "result.json") });
    await hostBrowser.close();
    log("host-browser-closed");
    await guestBrowser.close();
    log("guest-browser-closed");
  }
}

// The helper processes of the two browsers hold the launcher's pipes for
// minutes after close(). The report is written by then: the process does not
// wait for them, only for what it has written.
main()
  .then(() => new Promise((resolve) => process.stdout.write("", resolve)))
  .then(() => process.exit(process.exitCode || 0));
