/**
 * Two real Chrome windows against a public Flow site, over its real domain
 * and a certificate the browser trusts by itself: the page, REST, the
 * signaling WebSocket and WebRTC through the web server -> Go SFU on the
 * published UDP port, from outside the host. Fake capture devices, a real
 * network. The browsers skip no certificate check and trust nothing extra,
 * and connect directly: a proxy configured on this system is not used.
 *
 *   deploy/test/public-accept.sh https://flow.example.com       # first: no media
 *   node deploy/test/e2e-public.js https://flow.example.com 54100
 *
 * The second argument is the UDP port the SFU publishes. Exit 2 for a wrong
 * call, 3 when the site does not serve (a maintenance marker answers 503 to
 * everything), 1 when a step fails; evidence is written in the last case too.
 * Needs frontend/test/e2e/node_modules (cd frontend/test/e2e && npm ci) for
 * puppeteer-core, and Google Chrome. It reads nothing from the host and
 * changes nothing there, apart from what two accounts and one ended meeting
 * leave in the site's database; the accounts stay, with passwords nobody
 * knows. Evidence goes to docs/deployment-evidence/e2e-public/ unless
 * FLOW_E2E_EVIDENCE names a directory. Passwords and tokens are not written;
 * addresses other than the site's are replaced with x.x.x.x.
 *
 * Both windows run on this computer, on one network. They prove the public
 * path from that network. They do not prove a second network, a phone, or
 * cellular data: section 8 of deploy/test/device-checklist.md is that test.
 *
 * FLOW_E2E_NO_STUN=1 gives the browsers no STUN server: the hook below
 * empties the list before each peer connection is made, so no server-reflexive
 * candidate is learned. That is what a network leaves a browser with when the
 * two STUN servers the site hands out are unreachable from it.
 */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const dns = require("dns");
const https = require("https");
const puppeteer = require(require.resolve("puppeteer-core", { paths: [path.resolve(__dirname, "../../frontend/test/e2e")] }));

const evidence = process.env.FLOW_E2E_EVIDENCE
  ? path.resolve(process.env.FLOW_E2E_EVIDENCE)
  : path.resolve(__dirname, "../../docs/deployment-evidence/e2e-public");
const chrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
// Random for every run. The two accounts stay in the operator's database;
// a password nobody knows makes them inert.
const roomPassword = crypto.randomBytes(6).toString("hex");
const userPassword = "E2e-" + crypto.randomBytes(9).toString("hex");
const report = { steps: [], stats: [] };

const site = (process.argv[2] || "").replace(/\/+$/, "");
const udpPort = String(Number(process.argv[3] || 54100));
if (!/^https:\/\/[^/?#]+$/.test(site)) {
  console.error("usage: node deploy/test/e2e-public.js https://flow.example.com [udp-port]");
  process.exit(2);
}
const origin = site;
const siteHost = new URL(origin).hostname;

function log(step, extra) {
  const row = { step, at: new Date().toISOString(), ...extra };
  report.steps.push(row);
  console.log("[e2e-public]", step, extra ? JSON.stringify(extra) : "");
}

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

const noStun = process.env.FLOW_E2E_NO_STUN === "1";

async function installHooks(page) {
  await page.evaluateOnNewDocument((noStun) => {
    const sockets = [];
    const pcs = [];
    window.__sockets = sockets;
    window.__pcs = pcs;
    window.__iceErrors = [];
    window.WebSocket = new Proxy(window.WebSocket, {
      construct(target, args) {
        const socket = new target(...args);
        sockets.push(socket);
        return socket;
      },
    });
    window.RTCPeerConnection = new Proxy(window.RTCPeerConnection, {
      construct(target, args) {
        // No STUN server: the site's list is dropped here, in this page only.
        const config =
          noStun && args[0] && Array.isArray(args[0].iceServers) ? { ...args[0], iceServers: [] } : args[0];
        const pc = new target(config);
        pcs.push(pc);
        pc.addEventListener("icecandidateerror", (event) => {
          window.__iceErrors.push({ url: event.url, code: event.errorCode, text: event.errorText });
        });
        return pc;
      },
    });
  }, noStun);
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
      "--auto-select-desktop-capture-source=Entire screen",
      "--enable-usermedia-screen-capturing",
      "--allow-http-screen-capture",
      "--auto-accept-this-tab-capture",
      "--no-first-run",
      "--window-size=1280,900",
    ],
    defaultViewport: { width: 1280, height: 900 },
  });
}

async function registerAndLogin(page, username) {
  // The response of the document itself: its certificate is the one the
  // browser saw.
  const response = await page.goto(origin + "/login", { waitUntil: "networkidle0" });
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
  return response;
}

async function createPrivateRoom(page) {
  const later = await page.$("[data-testid=invite-push-later]");
  if (later) await later.click();
  await page.click("[data-testid=create-meeting]");
  await page.waitForSelector("input[placeholder='留空为公开会议']");
  await page.type("input[placeholder='留空为公开会议']", roomPassword);
  await page.click("form.create-card button[type=submit]");
  await page.waitForFunction(() => /^\/meeting\/\d{9}$/.test(location.pathname), { timeout: 20000 });
  await page.waitForSelector("[data-testid=conn-chip]", { timeout: 20000 });
  const room = await page.evaluate(() => location.pathname.split("/").pop());
  // The socket opens after the ICE config and the ticket: wait for it.
  await page.waitForFunction(() => (window.__sockets || []).some((socket) => socket.readyState === 1 && String(socket.url).includes("/sfu/ws")), { timeout: 20000 });
  const sockets = await page.evaluate(() => (window.__sockets || []).map((socket) => socket.url.replace(/ticket=[^&]*/, "ticket=<redacted>")));
  if (!sockets.some((url) => url.startsWith("wss://" + siteHost + "/sfu/ws?ticket="))) {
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
          bytesSent: item.bytesSent || 0,
          bytesReceived: item.bytesReceived || 0,
        });
      }
    });
    // What the browser gathered, by type only: the addresses are its own.
    const localCandidateTypes = {};
    list.forEach((item) => {
      if (item.type === "local-candidate") {
        const type = item.candidateType || "?";
        localCandidateTypes[type] = (localCandidateTypes[type] || 0) + 1;
      }
    });
    const candidateErrors = (window.__iceErrors || []).map((item) => ({ url: item.url, code: item.code, text: item.text }));
    return { state: pc.connectionState, ice: pc.iceConnectionState, rows, pairs, candidateErrors, localCandidateTypes };
  }, siteIp);
}

// What flowed in one direction and of one kind between two snapshots. A count
// read once is not a stream: the first frame alone would pass.
function delta(before, after, direction, kind) {
  const sum = (snapshot) =>
    (snapshot?.rows || [])
      .filter((row) => row.type === direction && row.kind === kind)
      .reduce(
        (total, row) => ({
          bytes: total.bytes + row.bytes,
          packets: total.packets + row.packets,
          framesDecoded: total.framesDecoded + row.framesDecoded,
        }),
        { bytes: 0, packets: 0, framesDecoded: 0 }
      );
  const first = sum(before);
  const last = sum(after);
  return {
    bytes: last.bytes - first.bytes,
    packets: last.packets - first.packets,
    framesDecoded: last.framesDecoded - first.framesDecoded,
  };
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

// The pair that carries the media must be UDP to the published port of the
// site itself: media that reaches the SFU does it on that path.
function nominatedPairs(snapshot, siteIp) {
  return (snapshot?.pairs || []).filter(
    (pair) => pair.nominated && pair.state === "succeeded" && pair.remote.startsWith(`udp ${siteIp}:${udpPort} (`)
  );
}

// The browser's own report says "succeeded" a moment after the connection is
// up, and media a moment after that: read until it does, not once.
async function nominatedSnapshot(page, siteIp, name, timeout) {
  const deadline = Date.now() + timeout;
  for (;;) {
    const snapshot = await stats(page, siteIp);
    if (nominatedPairs(snapshot, siteIp).length) return snapshot;
    if (Date.now() >= deadline) {
      throw new Error("no nominated UDP pair to the published port on the " + name + " in " + timeout / 1000 + " s: " + JSON.stringify(snapshot?.pairs));
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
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
  if (noStun) log("no-stun", { servers: ["stun.l.google.com", "stun1.l.google.com"], how: "removed from every peer connection's configuration" });
  const stamp = Date.now().toString(36);
  const hostName = ("ft-h" + stamp).slice(0, 19);
  const guestName = ("ft-g" + stamp).slice(0, 19);
  const hostBrowser = await browser();
  const guestBrowser = await browser();
  const host = await hostBrowser.newPage();
  const guest = await guestBrowser.newPage();
  host.on("pageerror", (error) => log("host-pageerror", { message: error.message }));
  guest.on("pageerror", (error) => log("guest-pageerror", { message: error.message }));
  await installHooks(host);
  await installHooks(guest);

  try {
    const login = await registerAndLogin(host, hostName);
    // From the browser's own connection, not from openssl beside it.
    const details = login?.securityDetails?.();
    if (details) {
      log("tls", {
        subject: details.subjectName(),
        issuer: details.issuer(),
        protocol: details.protocol(),
        validTo: new Date(details.validTo() * 1000).toISOString(),
      });
    } else {
      log("tls-details-unavailable");
    }
    await registerAndLogin(guest, guestName);
    await shot(host, "01-home");

    const room = await createPrivateRoom(host);
    await shot(host, "02-host-meeting");
    const alone = await stats(host, siteIp);
    report.stats.push({ phase: "host-alone", host: alone });
    await waitForMedia(host, "host", siteIp);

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

    await host.waitForFunction(
      () => [...document.querySelectorAll("button")].some((button) => button.textContent.includes("参与者 2")),
      { timeout: 15000 }
    );
    log("count-two");
    await waitForMedia(host, "host", siteIp);
    await waitForMedia(guest, "guest", siteIp);
    await shot(guest, "04-guest-meeting");

    await host.click("[aria-label='麦克风']");
    await host.waitForSelector("[aria-label='麦克风']:not(.off)", { timeout: 15000 });
    await guest.click("[aria-label='麦克风']");
    await guest.waitForSelector("[aria-label='麦克风']:not(.off)", { timeout: 15000 });

    const beforeHost = await stats(host, siteIp);
    const beforeGuest = await stats(guest, siteIp);
    await new Promise((resolve) => setTimeout(resolve, 2500));
    const afterHost = await stats(host, siteIp);
    const afterGuest = await stats(guest, siteIp);
    report.stats.push({ phase: "audio", beforeHost, afterHost, beforeGuest, afterGuest });
    const hostAudio = delta(beforeHost, afterHost, "inbound-rtp", "audio");
    const guestAudio = delta(beforeGuest, afterGuest, "inbound-rtp", "audio");
    if (hostAudio.bytes <= 0 || guestAudio.bytes <= 0) {
      throw new Error(
        "audio RTP did not flow both ways in 2.5 s: " +
          `host received ${hostAudio.bytes} bytes and ${hostAudio.packets} packets, ` +
          `guest received ${guestAudio.bytes} bytes and ${guestAudio.packets} packets`
      );
    }
    log("audio-both-ways", { hostReceived: hostAudio, guestReceived: guestAudio });

    const pairsHost = await nominatedSnapshot(host, siteIp, "host", 10000);
    const pairsGuest = await nominatedSnapshot(guest, siteIp, "guest", 10000);
    const pairs = [...nominatedPairs(pairsHost, siteIp), ...nominatedPairs(pairsGuest, siteIp)];
    log("ice-pairs", { pairs, localCandidates: { host: pairsHost.localCandidateTypes, guest: pairsGuest.localCandidateTypes } });
    const errors = [...(afterHost.candidateErrors || []), ...(afterGuest.candidateErrors || [])];
    if (errors.length) log("ice-candidate-errors", { errors });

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
    const beforeAgain = await stats(guest, siteIp);
    await new Promise((resolve) => setTimeout(resolve, 2500));
    const afterAgain = await stats(guest, siteIp);
    const again = delta(beforeAgain, afterAgain, "inbound-rtp", "audio");
    const playing = await guest.evaluate(() => [...document.querySelectorAll("audio")].some((el) => !el.paused && !el.muted && el.srcObject && [...el.srcObject.getAudioTracks()].some((track) => track.readyState === "live")));
    if (again.bytes <= 0 || !playing) {
      throw new Error("guest did not hear the host after unmute: bytes=" + again.bytes + " playing=" + playing);
    }
    log("audio-after-remute", { guestReceived: again, playing });

    await host.click("[data-testid=share-btn]");
    await host.waitForSelector("[data-testid=share-btn].warn", { timeout: 15000 });
    await guest.waitForFunction(
      async () => {
        const pcs = (window.__pcs || []).filter((pc) => pc.connectionState !== "closed");
        const pc = pcs[pcs.length - 1];
        if (!pc) return false;
        const report = await pc.getStats();
        let total = 0;
        report.forEach((item) => {
          if (item.type === "inbound-rtp" && item.kind === "video") total += item.bytesReceived || 0;
        });
        return total > 0;
      },
      { timeout: 20000 }
    );
    const screenBefore = { guest: await stats(guest, siteIp), host: await stats(host, siteIp) };
    await new Promise((resolve) => setTimeout(resolve, 3000));
    const screenAfter = { guest: await stats(guest, siteIp), host: await stats(host, siteIp) };
    const screen = {
      hostSent: delta(screenBefore.host, screenAfter.host, "outbound-rtp", "video"),
      guestReceived: delta(screenBefore.guest, screenAfter.guest, "inbound-rtp", "video"),
    };
    report.stats.push({ phase: "screen", before: screenBefore, after: screenAfter });
    log("screen-video-in-3s", screen);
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
      { timeout: 30000 }
    );
    await waitForMedia(guest, "guest after reconnect", siteIp);
    const sockets = await guest.evaluate(() => (window.__sockets || []).filter((socket) => socket.readyState === 1 && String(socket.url).includes("/sfu/")).length);
    if (sockets !== 1) throw new Error("the guest has " + sockets + " signaling sockets after reconnecting");
    const reconnectStart = await nominatedSnapshot(guest, siteIp, "guest after reconnecting", 15000);
    await new Promise((resolve) => setTimeout(resolve, 2000));
    const reconnectEnd = await stats(guest, siteIp);
    const resumed = delta(reconnectStart, reconnectEnd, "inbound-rtp", "audio");
    if (resumed.bytes <= 0) {
      throw new Error("no audio reached the guest in 2 s after the reconnect: " + JSON.stringify(reconnectEnd.rows));
    }
    report.stats.push({ phase: "reconnect", before: reconnectStart, after: reconnectEnd });
    log("reconnected", { sockets, pairs: nominatedPairs(reconnectStart, siteIp), localCandidates: reconnectStart.localCandidateTypes, audioReceived: resumed });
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
    log("host-migrated", { host: guestName });

    await guest.click("button.leave-btn.danger");
    await guest.waitForSelector(".fb-btn");
    await guest.evaluate(() => {
      const button = [...document.querySelectorAll(".fb-btn")].find((item) => item.textContent.trim() === "结束会议");
      button.click();
    });
    await guest.waitForFunction(() => location.pathname === "/", { timeout: 15000 });
    await guest.waitForFunction(
      () => (window.__sockets || []).filter((socket) => socket.readyState === 1 && String(socket.url).includes("/sfu/")).length === 0,
      { timeout: 8000 }
    );
    log("meeting-ended");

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

    report.ok = true;
  } catch (error) {
    report.ok = false;
    report.error = error.stack || error.message;
    console.error(error);
    for (const [name, page] of [["host", host], ["guest", guest]]) {
      try {
        report.stats.push({ phase: "failure", side: name, snapshot: await stats(page, siteIp) });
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
