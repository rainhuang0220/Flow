/**
 * Checks the opt-in TURN relay with the stack running and the turn profile on:
 *
 *   cd deploy && ./flow up && ./flow ca && node test/turn-check.js
 *
 * Registers an account, reads the ICE servers Spring hands a browser at
 * /api/meeting/ice, and does what the browser does next: a TURN Allocate over
 * UDP with that username and credential (RFC 5766, long-term credentials).
 * The allocation is tried from this computer at the address in the turn: URL,
 * and once more from inside Docker's host network, which is where the turn
 * profile runs Coturn. A wrong credential must be refused with 401.
 *
 * Exit 0: the address in the turn: URL answered and the credential was
 *         accepted.
 * Exit 1: a check failed: a malformed credential, Coturn refusing it, or
 *         accepting a wrong one.
 * Exit 2: the credential is accepted inside Docker, but nothing answered at
 *         the address in the turn: URL. A firewall drops the port, or this is
 *         Docker Desktop for macOS or Windows, where host networking is the
 *         Docker VM's and not the computer's.
 *
 * Needs Node 22 or newer, curl, openssl and docker. The credential is printed
 * as its length only.
 */
const crypto = require("crypto");
const dgram = require("dgram");
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");
const zlib = require("zlib");

const deploy = path.resolve(__dirname, "..");
const COOKIE = 0x2112a442;
const FINGERPRINT_XOR = 0x5354554e;
const ALLOCATE = 0x0003;
const PASSWORD = "Turn-pass-1234";

function env(name, fallback = "") {
  const line = fs
    .readFileSync(path.join(deploy, ".env"), "utf8")
    .split("\n")
    .filter((item) => item.startsWith(name + "="))
    .pop();
  return line ? line.slice(name.length + 1).trim() : fallback;
}

function log(step, extra) {
  console.log("[turn-check]", step, extra ? JSON.stringify(extra) : "");
}

// ---- STUN encoding, just enough for an Allocate --------------------------

function header(type, length, tid) {
  const buffer = Buffer.alloc(20);
  buffer.writeUInt16BE(type, 0);
  buffer.writeUInt16BE(length, 2);
  buffer.writeUInt32BE(COOKIE, 4);
  tid.copy(buffer, 8);
  return buffer;
}

function encode(type, tid, attributes) {
  const size = attributes.reduce((sum, [, value]) => sum + 4 + Math.ceil(value.length / 4) * 4, 0);
  const buffer = Buffer.alloc(20 + size);
  header(type, size, tid).copy(buffer);
  let offset = 20;
  for (const [kind, value] of attributes) {
    buffer.writeUInt16BE(kind, offset);
    buffer.writeUInt16BE(value.length, offset + 2);
    value.copy(buffer, offset + 4);
    offset += 4 + Math.ceil(value.length / 4) * 4;
  }
  return buffer;
}

// MESSAGE-INTEGRITY and FINGERPRINT each cover the message before them, each
// with a header length that already includes that attribute.
function message(type, tid, attributes, key) {
  let body = encode(type, tid, attributes);
  if (key) {
    const integrity = crypto
      .createHmac("sha1", key)
      .update(header(type, body.length - 20 + 24, tid))
      .update(body.subarray(20))
      .digest();
    body = encode(type, tid, [...attributes, [0x0008, integrity]]);
  }
  const crc = (zlib.crc32(header(type, body.length - 20 + 8, tid)) ^ FINGERPRINT_XOR) >>> 0;
  const fingerprint = Buffer.alloc(4);
  fingerprint.writeUInt32BE(crc);
  return Buffer.concat([header(type, body.length - 20 + 8, tid), body.subarray(20), encode(0, tid, [[0x8022, fingerprint]]).subarray(20)]);
}

function parse(buffer) {
  if (buffer.length < 20 || buffer.readUInt32BE(4) !== COOKIE) throw new Error("not a STUN message");
  const end = 20 + Math.min(buffer.readUInt16BE(2), buffer.length - 20);
  const parsed = { type: buffer.readUInt16BE(0), tid: buffer.subarray(8, 20), attributes: new Map() };
  for (let offset = 20; offset + 4 <= end; ) {
    const kind = buffer.readUInt16BE(offset);
    const length = buffer.readUInt16BE(offset + 2);
    if (offset + 4 + length > end) break;
    parsed.attributes.set(kind, buffer.subarray(offset + 4, offset + 4 + length));
    offset += 4 + Math.ceil(length / 4) * 4;
  }
  return parsed;
}

const isErrorResponse = (reply) => (reply.type & 0x0110) === 0x0110;

// ERROR-CODE: class in the hundreds, then the number (RFC 5389 section 15.6).
const errorCode = (reply) => {
  const error = reply.attributes.get(0x0009);
  return error && error.length >= 4 ? error[2] * 100 + error[3] : 0;
};

function describe(reply) {
  const error = reply.attributes.get(0x0009);
  if (!error || error.length < 4) return `type ${reply.type.toString(16)}`;
  return `${errorCode(reply)} ${error.subarray(4).toString("utf8").trim()}`;
}

// The XOR- form of an IPv4 address and port (RFC 5380 section 15.2).
function xorAddress(value) {
  if (!value || value.length < 8 || value[1] !== 1) return null;
  const bytes = Buffer.from(value.subarray(4));
  for (let i = 0; i < 4; i += 1) bytes[i] ^= (COOKIE >>> (24 - 8 * i)) & 255;
  return `${[...bytes].join(".")}:${value.readUInt16BE(2) ^ (COOKIE >>> 16)}`;
}

function transact(socket, request, tid) {
  return new Promise((resolve, reject) => {
    const onMessage = (data) => {
      let reply;
      try {
        reply = parse(data);
      } catch {
        return;
      }
      if (!reply.tid.equals(tid)) return;
      clearTimeout(timer);
      socket.off("message", onMessage);
      resolve(reply);
    };
    const timer = setTimeout(() => {
      socket.off("message", onMessage);
      reject(new Error("timeout: nothing answered"));
    }, 3000);
    socket.on("message", onMessage);
    socket.send(request);
  });
}

async function allocate(host, port, username, credential) {
  const socket = dgram.createSocket("udp4");
  const transport = [[0x0019, Buffer.from([17, 0, 0, 0])]]; // REQUESTED-TRANSPORT: UDP
  try {
    // Later socket errors are absorbed here; a request that gets none then
    // ends with the timeout.
    await new Promise((resolve, reject) => socket.on("error", reject).connect(port, host, resolve));
    const first = crypto.randomBytes(12);
    const challenge = await transact(socket, message(ALLOCATE, first, transport), first);
    const realm = challenge.attributes.get(0x0014);
    const nonce = challenge.attributes.get(0x0015);
    if (!isErrorResponse(challenge) || errorCode(challenge) !== 401 || !realm || !nonce) {
      return { ok: false, reason: `expected a 401 challenge, got ${describe(challenge)}` };
    }
    const key = crypto.createHash("md5").update(`${username}:${realm}:${credential}`).digest();
    const second = crypto.randomBytes(12);
    const reply = await transact(
      socket,
      message(ALLOCATE, second, [...transport, [0x0006, Buffer.from(username)], [0x0014, realm], [0x0015, nonce]], key),
      second
    );
    if (isErrorResponse(reply)) return { ok: false, reason: `Allocate refused: ${describe(reply)}` };
    const relay = xorAddress(reply.attributes.get(0x0016));
    if (!relay) return { ok: false, reason: "Allocate success without an IPv4 XOR-RELAYED-ADDRESS" };
    return { ok: true, relay };
  } catch (error) {
    return { ok: false, reason: error.code === "ENOTFOUND" ? "name not resolved" : error.message };
  } finally {
    socket.close();
  }
}

// ---- the check ------------------------------------------------------------

async function main() {
  // Second form of the same request, run by this file inside a throwaway
  // container in Docker's host network; the credential arrives in the
  // environment. The outcome is the JSON on stdout, the exit code is always 0.
  const insideHost = process.env.TURN_CHECK_INSIDE_HOST;
  if (insideHost) {
    const result = await allocate(insideHost, Number(process.env.TURN_CHECK_PORT), process.env.TURN_CHECK_USER, process.env.TURN_CHECK_CREDENTIAL);
    process.stdout.write(JSON.stringify(result) + "\n");
    process.exit(0);
  }

  const site = env("FLOW_SITE_ADDRESS");
  if (!site) throw new Error("FLOW_SITE_ADDRESS is empty in deploy/.env");
  if (!fs.existsSync(path.join(deploy, "flow-root.crt"))) throw new Error("deploy/flow-root.crt is missing; run ./flow ca first");
  const compose = ["compose", "--env-file", ".env", "-f", "docker-compose.yml", "--profile", "turn"];
  const docker = (args) =>
    execFileSync("docker", args, { cwd: deploy, encoding: "utf8", stdio: ["pipe", "pipe", "ignore"] }).trim();
  if (!docker([...compose, "ps", "-q", "turn"])) throw new Error("the turn service is not running: COMPOSE_PROFILES=turn in .env, then ./flow up");

  const origin = `https://${site}`;
  const curl = (args) => execFileSync("curl", ["-sS", "--cacert", "flow-root.crt", ...args], { cwd: deploy, encoding: "utf8" });
  const user = `turn${Date.now().toString().slice(-6)}`;
  curl(["-o", "/dev/null", "-H", "Content-Type: application/json", "-d", JSON.stringify({ username: user, password: PASSWORD, displayName: "TURN check" }), `${origin}/api/auth/register`]);
  const token = JSON.parse(curl(["-H", "Content-Type: application/json", "-d", JSON.stringify({ username: user, password: PASSWORD }), `${origin}/api/auth/login`])).data.token;
  const ice = JSON.parse(curl(["-H", `Authorization: Bearer ${token}`, `${origin}/api/meeting/ice`])).data;

  const failures = [];
  const server = (ice.iceServers || []).find((item) => [].concat(item.urls || []).some((url) => url.startsWith("turn:")));
  if (!server) throw new Error("/api/meeting/ice has no turn: entry. Is FLOW_TURN_URLS set, and did ./flow up run since?");
  // new URL() reads "turn:host:port" as a path: the scheme is not special to it.
  const target = /^turn:(\[[^\]]+\]|[^:?#]+)(?::(\d+))?/.exec([].concat(server.urls).find((item) => item.startsWith("turn:")));
  if (!target) throw new Error(`cannot read the host and port of ${server.urls}`);
  const host = target[1].replace(/^\[|\]$/g, "");
  const port = Number(target[2] || 3478);
  const { username, credential } = server;
  if (ice.turnEnabled !== true) failures.push(`turnEnabled is ${ice.turnEnabled}`);
  if (!username || !credential) failures.push("Spring gave a turn: server without a username or a credential");
  if (credential === env("FLOW_TURN_SECRET")) failures.push("Spring hands out the TURN secret itself instead of a derived credential");
  if (!/^\d+:\d+$/.test(username || "")) failures.push(`the username is not "<expiry-unix>:<user-id>": ${username}`);
  else if (Number(username.split(":")[0]) * 1000 < Date.now()) failures.push("the username's expiry is in the past");
  log("ice-from-spring", { urls: server.urls, username, credentialLength: (credential || "").length });
  if (failures.length) throw new Error(failures.join("; "));

  const inside = (withCredential) => {
    try {
      return JSON.parse(
        docker([
          "run", "--rm", "--network", "host",
          "-v", `${__filename}:/turn-check.js:ro`,
          "-e", "TURN_CHECK_INSIDE_HOST=127.0.0.1",
          "-e", `TURN_CHECK_PORT=${port}`,
          "-e", `TURN_CHECK_USER=${username}`,
          "-e", `TURN_CHECK_CREDENTIAL=${withCredential}`,
          "node:24-alpine", "node", "/turn-check.js",
        ])
      );
    } catch (error) {
      return { ok: false, reason: `the request from inside Docker failed to run: ${error.message.split("\n")[0]}` };
    }
  };

  const inDocker = inside(credential);
  log("allocate-inside-docker", inDocker);
  if (!inDocker.ok) {
    console.error(`Coturn did not accept the credential Spring minted (${inDocker.reason}). See ./flow logs turn.`);
    process.exit(1);
  }
  const wrongInDocker = inside("not-the-credential");
  log("wrong-credential-inside-docker", wrongInDocker);
  if (!/Allocate refused: 401\b/.test(wrongInDocker.reason || "")) {
    console.error(`Coturn must refuse a wrong credential with 401, got: ${JSON.stringify(wrongInDocker)}`);
    process.exit(1);
  }

  const here = await allocate(host, port, username, credential);
  log("allocate-at-site-address", here);
  if (!here.ok) {
    console.error(`Nothing answered a TURN Allocate at ${host}:${port}. Inside Docker the credential is accepted, so Spring and Coturn agree.`);
    console.error(`Either a firewall drops UDP ${port} (and TCP ${port}) on the way to this host, or this is Docker`);
    console.error("Desktop for macOS or Windows: host networking there is the Docker VM's network, not the");
    console.error("computer's. On such a machine run Coturn outside Docker (deploy/turn/turnserver.conf.example)");
    console.error("or deploy on Linux.");
    process.exit(2);
  }
  const wrongHere = await allocate(host, port, username, "not-the-credential");
  log("wrong-credential-at-site-address", wrongHere);
  if (!/Allocate refused: 401\b/.test(wrongHere.reason || "")) {
    console.error(`Coturn must refuse a wrong credential with 401 at the site address, got: ${JSON.stringify(wrongHere)}`);
    process.exit(1);
  }
  console.log(`TURN relay ok: ${host}:${port} allocated ${here.relay} for a credential Spring minted, and refused a wrong one.`);
  console.log(`A phone still needs its network to let UDP, or TCP, ${port} through to that address.`);
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
