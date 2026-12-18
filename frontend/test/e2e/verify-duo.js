/**
 * Two real Chrome windows, fake capture devices, real WebRTC through Vite → Go SFU.
 * Evidence is written next to this run. Passwords and tokens are not written out.
 */
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");
const puppeteer = require("puppeteer-core");

const origin = process.env.APP_ORIGIN;
const sfuBase = process.env.SFU_BASE;
const evidence = path.resolve(__dirname, "../../../docs/capstone/evidence/duo");
const chrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const roomPassword = "duo-room-pass";
const userPassword = "e2e-pass-1234";
const report = { origin, steps: [], stats: [] };

function log(step, extra) {
  const row = { step, at: new Date().toISOString(), ...extra };
  report.steps.push(row);
  console.log("[duo]", step, extra ? JSON.stringify(extra) : "");
}

function sql(statement) {
  return execFileSync(
    "mysql",
    [
      "--protocol=TCP",
      "-h127.0.0.1",
      "-P" + (process.env.DB_PORT || "3306"),
      "-u" + (process.env.DB_USERNAME || "root"),
      "-N",
      "-e",
      statement,
      "flow_capstone_test",
    ],
    { encoding: "utf8", env: { ...process.env, MYSQL_PWD: process.env.DB_PASSWORD } }
  ).trim();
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

async function browser() {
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
      "--no-first-run",
      "--window-size=1280,900",
    ],
    defaultViewport: { width: 1280, height: 900 },
  });
}

async function registerAndLogin(page, username) {
  await page.goto(origin + "/login", { waitUntil: "networkidle0" });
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
  log("host-joined", { room });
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
    const report = await pc.getStats();
    report.forEach((item) => {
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
    });
    return { state: pc.connectionState, ice: pc.iceConnectionState, rows };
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

async function openSockets(page) {
  return page.evaluate(
    () => (window.__sockets || []).filter((socket) => socket.readyState === 1 && String(socket.url).includes("/sfu/")).length
  );
}

async function main() {
  fs.mkdirSync(evidence, { recursive: true });
  const stamp = Date.now().toString(36);
  const hostName = ("h" + stamp).slice(0, 12);
  const guestName = ("g" + stamp).slice(0, 12);
  const hostBrowser = await browser();
  const guestBrowser = await browser();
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
    const noTranscription = await host.$("[aria-label='会议转录']");
    if (noTranscription) throw new Error("transcription control is still in the default UI");
    log("transcription-hidden");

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

    const joining = await host.$eval("[data-testid=conn-chip]", (el) => el.innerText);
    const tierWhileCopy = await host.$eval("[data-testid=network-bars]", (el) => el.getAttribute("data-quality"));
    if ((joining.includes("正在加入") || joining.includes("测量中") || joining.includes("正在重连")) && tierWhileCopy === "good") {
      throw new Error("quality looked good during " + joining);
    }
    log("quality-not-false-good", { text: joining, tier: tierWhileCopy });

    async function unmute(page) {
      const live = await page.$eval("[aria-label='麦克风']", (el) => el.getAttribute("aria-pressed") === "true");
      if (!live) {
        await page.click("[aria-label='麦克风']");
        await page.waitForSelector("[aria-label='麦克风']:not(.off)");
      }
      await page.waitForSelector(".level-ring");
      const cap = await page.$eval(".level-ring circle", (el) => el.getAttribute("stroke-linecap"));
      if (cap !== "butt") throw new Error("level ring cap is " + cap);
    }
    await unmute(host);
    await unmute(guest);
    log("both-unmuted");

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

    await host.click("[data-testid=conn-chip]");
    await host.waitForSelector("[data-testid=network-quality-pop]");
    const popText = await host.$eval("[data-testid=network-quality-pop]", (el) => el.innerText);
    for (const label of ["往返时延", "丢包率", "抖动", "音频下行", "完整连接诊断"]) {
      if (!popText.includes(label)) throw new Error("quality popover missing " + label);
    }
    const tier = await host.$eval("[data-testid=network-bars]", (el) => el.getAttribute("data-quality"));
    if ((popText.startsWith("测量中") || popText.startsWith("正在重连") || popText.startsWith("正在加入")) && tier === "good") {
      throw new Error("popover painted a good link while unsettled");
    }
    log("quality-popover", { tier, text: popText.replace(/\s+/g, " ").slice(0, 160) });
    await host.keyboard.press("Escape");

    await host.click("[aria-label='麦克风']");
    await host.waitForSelector("[aria-label='麦克风'].off");
    const muted = await host.evaluate(() => {
      const pc = (window.__pcs || []).filter((item) => item.connectionState !== "closed").at(-1);
      const sender = pc?.getSenders().find((item) => item.track && item.track.kind === "audio");
      return sender ? sender.track.enabled === false : null;
    });
    if (muted !== true) throw new Error("mute did not disable the audio track");
    const localRing = await host.evaluate(() => !!document.querySelector(".stage .tile")?.querySelector(".level-ring"));
    if (localRing) throw new Error("muted local tile still shows the level ring");
    await host.click("[aria-label='麦克风']");
    await host.waitForSelector("[aria-label='麦克风']:not(.off)");
    await host.waitForSelector(".level-ring");
    log("mute-unmute");

    await host.click("[data-testid=share-btn]");
    await host.waitForSelector("[data-testid=share-btn].warn", { timeout: 15000 });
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

    const genBefore = sql(
      "SELECT conn_gen, reconnect_count FROM meeting_participant p JOIN meeting_room r ON r.id=p.room_id JOIN `user` u ON u.id=p.user_id WHERE r.room_id='" +
        room +
        "' AND u.username='" +
        guestName +
        "' AND p.leave_time IS NULL"
    );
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
    const genAfter = sql(
      "SELECT conn_gen, reconnect_count FROM meeting_participant p JOIN meeting_room r ON r.id=p.room_id JOIN `user` u ON u.id=p.user_id WHERE r.room_id='" +
        room +
        "' AND u.username='" +
        guestName +
        "' AND p.leave_time IS NULL"
    );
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
    const sockets = await openSockets(guest);
    const status = sql("SELECT status FROM meeting_room WHERE room_id='" + room + "'");
    if (status !== "0") throw new Error("room status " + status);
    let probeStatus = 0;
    let probeBody = "";
    for (let attempt = 0; attempt < 10; attempt++) {
      const probe = await fetch(sfuBase + "/internal/rooms/" + room, {
        headers: { "X-Flow-Internal": process.env.FLOW_INTERNAL_TOKEN },
      });
      probeStatus = probe.status;
      probeBody = (await probe.text()).slice(0, 180);
      if (probeStatus === 404) break;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    report.sfuProbe = { status: probeStatus, body: probeBody };
    log("meeting-ended", { sockets, status, sfu: probeStatus });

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

    sql("UPDATE `user` SET role='ADMIN' WHERE username='" + guestName + "'");
    await guest.goto(origin + "/login", { waitUntil: "networkidle0" });
    const again = await guest.$$("input.fi");
    await again[0].type(guestName);
    await again[1].type(userPassword);
    await guest.click("button[type=submit]");
    await guest.waitForFunction(() => location.pathname === "/");
    await guest.goto(origin + "/admin", { waitUntil: "domcontentloaded" });
    await guest.waitForFunction(() => document.body.innerText.includes("flow_capstone_test"), { timeout: 10000 });
    await guest.waitForFunction(() => document.body.innerText.includes("Spring"));
    log("admin-health");
    await shot(guest, "10-admin");
    if (report.sfuProbe.status !== 404) {
      throw new Error("SFU room probe " + report.sfuProbe.status + " " + report.sfuProbe.body);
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
    fs.writeFileSync(path.join(evidence, "result.json"), JSON.stringify(report, null, 2));
    await hostBrowser.close();
    await guestBrowser.close();
    process.exit(report.ok ? 0 : 1);
  }
}

main();
