/**
 * RC3.0.1 regression through the public site.
 *
 * The screen in these pages is a canvas MediaStream of the size the page
 * asks for. It is not the operating system's screen picker, and it is not
 * a claim that an IDE, a slide deck, or a phone was watched.
 *
 * It does check the defect that reached the public site: a host in a hosted
 * room can share without opening a microphone and without asking for and
 * approving their own request; a refused microphone still allows the share;
 * cancelling a takeover leaves the other person's share running; a member
 * still has to ask; stopping the share ends the capture.
 *
 *   node deploy/test/e2e-rc301-public.js https://flow.example.com
 *
 * Exit 3 while the site answers 503. Evidence, without passwords or tokens,
 * goes to docs/deployment-evidence/rc301-share/ unless FLOW_E2E_EVIDENCE
 * names a directory.
 */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const https = require("https");
const puppeteer = require(require.resolve("puppeteer-core", { paths: [path.resolve(__dirname, "../../frontend/test/e2e")] }));

const evidence = process.env.FLOW_E2E_EVIDENCE
  ? path.resolve(process.env.FLOW_E2E_EVIDENCE)
  : path.resolve(__dirname, "../../docs/deployment-evidence/rc301-share");
const chrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const userPassword = "E2e-" + crypto.randomBytes(9).toString("hex");
const report = { capture: "canvas-shim, not an operating-system screen picker", steps: [] };
const site = (process.argv[2] || "").replace(/\/+$/, "");
if (!/^https:\/\/[^/?#]+$/.test(site)) {
  console.error("usage: node deploy/test/e2e-rc301-public.js https://flow.example.com");
  process.exit(2);
}
const siteHost = new URL(site).hostname;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function log(step, extra) {
  report.steps.push({ step, at: new Date().toISOString(), ...extra });
  console.log("[rc301]", step, extra ? JSON.stringify(extra) : "");
}
async function must(name, ok, detail) {
  log(name, { ok: Boolean(ok), detail });
  if (!ok) throw new Error(name);
}

function healthStatus() {
  return new Promise((resolve, reject) => {
    const request = https.get(site + "/api/health", { timeout: 15000 }, (response) => {
      response.resume();
      resolve(response.statusCode);
    });
    request.on("timeout", () => request.destroy(new Error("health timed out")));
    request.on("error", reject);
  });
}

async function installHooks(page, { denyMic = false } = {}) {
  await page.evaluateOnNewDocument((denyMic) => {
    window.__denyMic = denyMic;
    window.__gum = { audio: 0, video: 0 };
    window.__displayTracks = [];
    const md = navigator.mediaDevices;
    const orig = md.getUserMedia.bind(md);
    md.getUserMedia = async function (constraints) {
      if (constraints && constraints.audio) window.__gum.audio += 1;
      if (constraints && constraints.video) window.__gum.video += 1;
      if (window.__denyMic && constraints && constraints.audio && !constraints.video) {
        throw new DOMException("Permission denied", "NotAllowedError");
      }
      return orig(constraints);
    };
    // A drawn picture in this page only. The constructor of MediaStream and
    // addTransceiver stay the browser's own.
    md.getDisplayMedia = async (constraints) => {
      const video = (constraints && constraints.video) || {};
      const number = (value, fallback) => (value == null ? fallback : Number(value));
      const width = number(video.width && (video.width.ideal || video.width), 1280);
      const height = number(video.height && (video.height.ideal || video.height), 720);
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext("2d");
      let frame = 0;
      const draw = () => {
        context.fillStyle = "#123";
        context.fillRect(0, 0, width, height);
        context.fillStyle = "#fff";
        context.font = "48px sans-serif";
        context.fillText("canvas shim " + frame, 40, height / 2);
        frame += 1;
      };
      draw();
      const timer = setInterval(draw, 200);
      const stream = canvas.captureStream(5);
      const track = stream.getVideoTracks()[0];
      track.addEventListener("ended", () => clearInterval(timer));
      window.__canvases = window.__canvases || [];
      window.__canvases.push(canvas);
      window.__displayTracks.push(track);
      return stream;
    };
  }, denyMic);
}

async function browser() {
  return puppeteer.launch({
    executablePath: chrome,
    headless: "new",
    args: ["--no-proxy-server", "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", "--no-first-run", "--window-size=1280,900"],
    defaultViewport: { width: 1280, height: 900 },
  });
}

async function registerAndLogin(page, username) {
  await page.goto(site + "/login", { waitUntil: "networkidle0" });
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
}

async function createHosted(page) {
  await page.goto(site + "/", { waitUntil: "domcontentloaded" });
  await page.waitForSelector("[data-testid=room-id-input]", { visible: true });
  await page.click("button.btn-ghost");
  await page.waitForSelector("input[placeholder='留空为公开会议']");
  await page.evaluate(() => {
    const card = [...document.querySelectorAll(".mode-card .mc-name")].find((item) => item.textContent.trim() === "主持会议");
    card.click();
  });
  await page.click("form.create-card button[type=submit]");
  await page.waitForFunction(() => /^\/meeting\/\d{9}$/.test(location.pathname), { timeout: 20000 });
  await page.waitForSelector("[data-testid=conn-chip]", { timeout: 20000 });
  await page.waitForFunction(() => window.__sfu && window.__sfu.localPeerId, { timeout: 20000 });
  return page.evaluate(() => location.pathname.split("/").pop());
}

async function joinRoom(page, room) {
  await page.goto(site + "/", { waitUntil: "domcontentloaded" });
  await page.waitForSelector("[data-testid=room-id-input]", { visible: true });
  await page.click("[data-testid=room-id-input]");
  await page.type("[data-testid=room-id-input]", room);
  await page.evaluate(() => {
    [...document.querySelectorAll("button")].find((item) => item.textContent.includes("加入会议")).click();
  });
  await page.waitForFunction(() => location.pathname.startsWith("/meeting/"), { timeout: 20000 });
  await page.waitForSelector("[data-testid=conn-chip]", { timeout: 20000 });
  await page.waitForFunction(() => window.__sfu && window.__sfu.localPeerId, { timeout: 20000 });
}

async function media(page) {
  return page.evaluate(() => {
    const stream = window.__sfu && window.__sfu.localStream;
    const live = (tracks) => (tracks || []).filter((track) => track.readyState === "live").map((track) => track.kind);
    return {
      localStreamNull: stream == null,
      localStreamIsMediaStream: typeof MediaStream === "function" && stream instanceof MediaStream,
      localLive: live(stream && stream.getTracks()),
      senderLive: live((window.__sfu && window.__sfu.pc ? window.__sfu.pc.getSenders() : []).map((sender) => sender.track).filter(Boolean)),
      gum: window.__gum,
      display: (window.__displayTracks || []).map((track) => track.readyState),
      sharing: document.querySelector("[aria-label='屏幕共享']")?.getAttribute("aria-pressed") === "true",
      inviteOpen: Boolean(document.querySelector(".invite-dialog")),
    };
  });
}

async function openFloor(page) {
  await page.evaluate(() => {
    const drawer = document.querySelector("aside.drawer");
    const floor = document.querySelector(".drawer-list.floor-panel");
    const floorOn = drawer?.classList.contains("open") && floor && getComputedStyle(floor).display !== "none";
    if (floorOn) return;
    document.querySelector("[data-testid=floor-btn]")?.click();
  });
  await page.waitForFunction(() => {
    const panel = document.querySelector(".drawer-list.floor-panel");
    return document.querySelector("aside.drawer").classList.contains("open") && panel && getComputedStyle(panel).display !== "none";
  });
}

async function main() {
  fs.mkdirSync(evidence, { recursive: true });
  const status = await healthStatus();
  if (status === 503) {
    console.error("site is in maintenance");
    process.exit(3);
  }
  const launched = await browser();
  const failures = [];
  try {
    const host = await launched.newPage();
    host.on("pageerror", (err) => console.log("[pageerror]", err.message));
    host.on("console", (msg) => { if (msg.type() === "error") console.log("[console]", msg.text().slice(0, 400)); });
    host.on("response", (res) => { if (res.status() === 403) console.log("[host-403]", res.url().split("?")[0]); });
    await installHooks(host);
    const hostName = "rc301h" + crypto.randomBytes(3).toString("hex");
    await registerAndLogin(host, hostName);

    const room = await createHosted(host);
    const before = await media(host);
    await must("host-alone-no-mic", before.localStreamNull && before.gum.audio === 0 && before.gum.video === 0, before);
    await must("invite-closed", before.inviteOpen === false, before);
    await host.click("[aria-label='邀请']");
    await host.waitForSelector(".invite-dialog");
    await host.waitForFunction((room) => (document.querySelector(".ir-value.link")?.textContent || "").includes(room), { timeout: 8000 }, room);
    const invite = await host.evaluate(() => ({
      open: Boolean(document.querySelector(".invite-dialog")),
      link: document.querySelector(".ir-value.link")?.textContent || "",
      number: document.querySelector(".ir-value.mono")?.textContent || "",
    }));
    await must("invite-opens-on-click", invite.open && invite.link.includes(room) && invite.number.replace(/\D/g, "") === room, { linkHasRoom: invite.link.includes(room) });
    await host.evaluate(() => document.querySelector(".invite-x").click());
    await host.waitForFunction(() => !document.querySelector(".invite-dialog"));
    await sleep(300);

    await host.evaluate(() => document.querySelector("[aria-label='屏幕共享']").click());
    try {
      await host.waitForFunction(() => window.__sfu?.videoSender?.track?.readyState === "live", { timeout: 20000 });
    } catch (error) {
      const now = await media(host);
      const toast = await host.evaluate(() => [...document.querySelectorAll(".fb-toast")].map((item) => item.textContent).join("|"));
      throw new Error("first share did not publish " + JSON.stringify({ now, toast }));
    }
    await openFloor(host);
    const shared = await media(host);
    const panel = await host.evaluate(() => document.querySelector(".floor-panel")?.textContent || "");
    await must(
      "host-shares-without-request",
      shared.sharing && shared.localStreamIsMediaStream && shared.senderLive.includes("video") && panel.includes("共享中") && !panel.includes("已申请共享") && shared.gum.audio === 0,
      { shared, applied: panel.includes("共享中") }
    );
    await host.screenshot({ path: path.join(evidence, "01-host-share-no-mic.png") });

    await host.evaluate(() => document.querySelector("[aria-label='屏幕共享']").click());
    await host.waitForFunction(() => document.querySelector("[aria-label='屏幕共享']")?.getAttribute("aria-pressed") !== "true", { timeout: 10000 });
    const stopped = await media(host);
    await must("stop-releases-capture", !stopped.sharing && stopped.display.every((state) => state === "ended") && !stopped.senderLive.includes("video"), stopped);
    await host.evaluate(() => document.querySelector("[aria-label='屏幕共享']").click());
    try {
      await host.waitForFunction(() => window.__sfu?.videoSender?.track?.readyState === "live", { timeout: 20000 });
    } catch (error) {
      const now = await media(host);
      const toast = await host.evaluate(() => [...document.querySelectorAll(".fb-toast")].map((item) => item.textContent).join("|"));
      throw new Error("reshare did not publish " + JSON.stringify({ now, toast }) + " " + error.message);
    }
    const reshared = await media(host);
    await must("reshare-one-live-track", reshared.sharing && reshared.senderLive.filter((kind) => kind === "video").length === 1 && reshared.display.filter((state) => state === "live").length === 1, reshared);
    await host.evaluate(() => document.querySelector("[aria-label='屏幕共享']").click());
    await host.waitForFunction(() => document.querySelector("[aria-label='屏幕共享']")?.getAttribute("aria-pressed") !== "true", { timeout: 10000 });

    const guest = await launched.newPage();
    guest.on("pageerror", (err) => console.log("[guest-pageerror]", err.message));
    guest.on("console", (msg) => { if (msg.type() === "error") console.log("[guest-console]", msg.text().slice(0, 400)); });
    guest.on("response", (res) => { if (res.status() === 403) console.log("[guest-403]", res.url().split("?")[0]); });
    await installHooks(guest);
    const guestName = "rc301g" + crypto.randomBytes(3).toString("hex");
    await registerAndLogin(guest, guestName);
    await joinRoom(guest, room);
    const guestBefore = await media(guest);
    await must("member-joins-without-a-mic", guestBefore.localStreamNull && guestBefore.gum.audio === 0, guestBefore);
    await guest.evaluate(() => document.querySelector("[aria-label='举手发言']").click());
    await guest.waitForFunction(() => document.querySelector("[aria-label='举手发言']")?.getAttribute("aria-pressed") === "true", { timeout: 10000 });
    await openFloor(host);
    let sawHand = false;
    for (let i = 0; i < 20 && !sawHand; i += 1) {
      sawHand = await host.evaluate(() => document.querySelectorAll(".floor-req").length > 0);
      if (!sawHand) await sleep(500);
    }
    if (!sawHand) {
      const text = await host.evaluate(() => document.querySelector(".floor-panel")?.textContent || "");
      throw new Error("host did not see the hand: " + text.slice(0, 180));
    }
    const hand = await host.evaluate(() => document.querySelector(".floor-panel").textContent);
    await must("member-asks-for-the-floor", hand.includes(guestName) && hand.includes("批准"), { seen: hand.includes(guestName) });
    await openFloor(host);
    await guest.evaluate(() => document.querySelector("[aria-label='屏幕共享']").click());
    let guestAsked = false;
    for (let i = 0; i < 20 && !guestAsked; i += 1) {
      guestAsked = await guest.evaluate((needle) => (document.querySelector("[aria-label='屏幕共享']")?.getAttribute("title") || "") === needle, "取消共享申请");
      if (!guestAsked) await sleep(400);
    }
    // The hand rows and the screen rows sit in one .floor-sec. Its first
    // title is the hand list, so a section query never reaches the screen
    // rows that follow the screen-request title.
    let sawScreen = false;
    for (let i = 0; i < 30 && !sawScreen; i += 1) {
      sawScreen = await host.evaluate((name) => {
        const title = [...document.querySelectorAll(".floor-sec-title")].find((item) => item.textContent.includes("共享申请"));
        let node = title && title.nextElementSibling;
        while (node && !node.classList.contains("floor-sec-title")) {
          if (node.classList.contains("floor-req") && node.textContent.includes(name)) return true;
          node = node.nextElementSibling;
        }
        return false;
      }, guestName);
      if (!sawScreen) await sleep(400);
    }
    if (!guestAsked || !sawScreen) throw new Error("screen request missing guest=" + guestAsked + " host=" + sawScreen);
    const asked = await media(guest);
    await must("member-asks-for-the-screen", !asked.sharing && asked.display.length === 0, asked);
    const approved = await host.evaluate((name) => {
      const title = [...document.querySelectorAll(".floor-sec-title")].find((item) => item.textContent.includes("共享申请"));
      let node = title && title.nextElementSibling;
      while (node && !node.classList.contains("floor-sec-title")) {
        if (node.classList.contains("floor-req") && node.textContent.includes(name)) {
          const button = [...node.querySelectorAll("button")].find((item) => item.textContent.trim() === "批准");
          if (!button) return "no-button";
          button.click();
          return "clicked";
        }
        node = node.nextElementSibling;
      }
      return "no-row";
    }, guestName);
    if (approved !== "clicked") throw new Error("screen approve " + approved);
    // Poll with evaluate. waitForFunction kept missing this row after the
    // grant had already moved the holder.
    let holderName = "";
    for (let i = 0; i < 25 && holderName !== guestName; i += 1) {
      holderName = await host.evaluate(() => {
        const row = [...document.querySelectorAll(".floor-holder")].find((item) => (item.querySelector(".fh-label")?.textContent || "").trim() === "共享");
        return (row?.querySelector(".fh-name")?.textContent || "").trim();
      });
      if (holderName !== guestName) await sleep(400);
    }
    if (holderName !== guestName) {
      const panel = await host.evaluate(() => document.querySelector(".floor-panel")?.textContent || "");
      const toast = await host.evaluate(() => [...document.querySelectorAll(".fb-toast")].map((item) => item.textContent).join("|"));
      throw new Error("host did not hand the screen over " + JSON.stringify({ holderName, panel: panel.slice(0, 300), toast }));
    }
    let guestTitle = "";
    for (let i = 0; i < 25 && guestTitle !== "屏幕共享"; i += 1) {
      guestTitle = await guest.evaluate(() => document.querySelector("[aria-label='屏幕共享']")?.getAttribute("title") || "");
      if (guestTitle !== "屏幕共享") await sleep(400);
    }
    if (guestTitle !== "屏幕共享") {
      const state = await guest.evaluate(() => document.body.textContent.slice(0, 300));
      throw new Error("guest did not receive the screen right " + JSON.stringify({ guestTitle, state }));
    }
    await guest.evaluate(() => document.querySelector("[aria-label='屏幕共享']").click());
    try {
      await guest.waitForFunction(() => window.__sfu?.videoSender?.track?.readyState === "live", { timeout: 20000 });
    } catch (error) {
      const now = await media(guest);
      const toast = await guest.evaluate(() => [...document.querySelectorAll(".fb-toast")].map((item) => item.textContent).join("|"));
      throw new Error("member share did not publish " + JSON.stringify({ now, toast }) + " " + error.message);
    }
    let hostSawVideo = false;
    for (let i = 0; i < 40 && !hostSawVideo; i += 1) {
      hostSawVideo = await host.evaluate(() => [...document.querySelectorAll(".tile[aria-label$='的共享画面'] video")].some((video) => video.videoWidth > 0));
      if (!hostSawVideo) await sleep(500);
    }
    if (!hostSawVideo) {
      const tiles = await host.evaluate(() => [...document.querySelectorAll("video")].map((video) => ({ w: video.videoWidth, h: video.videoHeight, label: video.closest("[aria-label]")?.getAttribute("aria-label") || "" })));
      throw new Error("host did not receive the member video " + JSON.stringify(tiles));
    }
    await must("host-receives-the-member-video", true, {});
    await host.screenshot({ path: path.join(evidence, "02-member-share.png") });

    await host.evaluate(() => document.querySelector("[aria-label='屏幕共享']").click());
    await host.waitForSelector(".fb-dialog", { timeout: 8000 });
    await host.evaluate(() => [...document.querySelectorAll(".fb-btn")].find((button) => button.textContent.trim() === "取消").click());
    await sleep(800);
    const guestStill = await media(guest);
    const holder = await host.evaluate(() => {
      const row = [...document.querySelectorAll(".floor-holder")].find((item) => item.textContent.includes("共享"));
      return row ? row.textContent : "";
    });
    await must("cancel-takeover-keeps-the-member", guestStill.sharing && guestStill.senderLive.includes("video") && holder.includes(guestName), { holderHasGuest: holder.includes(guestName), guestStill });

    // A new room, with the microphone refused before the share click.
    // The first room is left for the reconciler: ending it from this page
    // stalled the browser, and deleting the rows was not asked for.
    const denied = await launched.newPage();
    denied.on("pageerror", (err) => console.log("[denied-pageerror]", err.message));
    await installHooks(denied, { denyMic: true });
    await registerAndLogin(denied, "rc301d" + crypto.randomBytes(3).toString("hex"));
    await createHosted(denied);
    const deniedBefore = await media(denied);
    await denied.evaluate(() => document.querySelector("[aria-label='麦克风']").click());
    await sleep(1000);
    const deniedMic = await media(denied);
    await denied.evaluate(() => document.querySelector("[aria-label='屏幕共享']").click());
    try {
      await denied.waitForFunction(() => window.__sfu?.videoSender?.track?.readyState === "live", { timeout: 20000 });
    } catch (error) {
      const now = await media(denied);
      const toast = await denied.evaluate(() => [...document.querySelectorAll(".fb-toast")].map((item) => item.textContent).join("|"));
      throw new Error("denied-mic share did not publish " + JSON.stringify({ before: deniedBefore, mic: deniedMic, now, toast }) + " " + error.message);
    }
    const deniedAfter = await media(denied);
    await must(
      "mic-denied-still-shares",
      deniedBefore.localStreamNull && deniedMic.gum.audio >= 1 && !deniedMic.senderLive.includes("audio") && deniedAfter.sharing && deniedAfter.localStreamIsMediaStream && deniedAfter.gum.video === 0,
      { before: deniedBefore, mic: deniedMic, after: deniedAfter }
    );
  } catch (error) {
    failures.push(String(error && error.stack || error));
    console.error(failures[0]);
  } finally {
    report.ok = failures.length === 0;
    report.failures = failures.map((item) => item.split("\n")[0]);
    fs.writeFileSync(path.join(evidence, "result.json"), JSON.stringify(report, null, 2));
    await launched.close();
  }
  if (failures.length) process.exit(1);
  console.log("RC301_SHARE_PASS");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
