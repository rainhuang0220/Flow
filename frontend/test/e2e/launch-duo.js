/**
 * Starts Spring, the Go SFU, and Vite on free localhost ports, then runs verify-duo.js.
 * Only the processes this script starts are stopped. It does not scan or kill other listeners.
 */
const { spawn } = require("child_process");
const fs = require("fs");
const net = require("net");
const path = require("path");

const root = path.resolve(__dirname, "../../..");
const evidence = path.join(root, "docs/capstone/evidence/duo");
fs.mkdirSync(evidence, { recursive: true });

const children = [];

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function start(name, cmd, args, env, cwd) {
  const log = fs.createWriteStream(path.join(evidence, name + ".log"));
  const child = spawn(cmd, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
  child.stdout.pipe(log);
  child.stderr.pipe(log);
  children.push(child);
  child.on("exit", (code, signal) => {
    fs.appendFileSync(path.join(evidence, name + ".log"), `\n[exit] code=${code} signal=${signal}\n`);
  });
  return child;
}

function stopChildren() {
  for (const child of children) {
    if (child.exitCode == null && child.signalCode == null) {
      child.kill("SIGTERM");
    }
  }
}

async function waitOk(url, ms) {
  const deadline = Date.now() + ms;
  let last = "not tried";
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
      last = String(response.status);
    } catch (error) {
      last = error.message;
    }
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  throw new Error(`${url} not ready (${last})`);
}

async function main() {
  const springPort = await freePort();
  const sfuPort = await freePort();
  const vitePort = await freePort();
  const origin = `http://127.0.0.1:${vitePort}`;
  const env = {
    ...process.env,
    SERVER_ADDRESS: "127.0.0.1",
    DB_PORT: process.env.DB_PORT || "3306",
    SFU_PORT: String(sfuPort),
    SFU_BIND: "127.0.0.1",
    SFU_ADMISSION_SECRET: process.env.FLOW_ADMISSION_SECRET,
    SFU_INTERNAL_TOKEN: process.env.FLOW_INTERNAL_TOKEN,
    SFU_CONTROL_URL: `http://127.0.0.1:${springPort}`,
    FLOW_CORS_ORIGINS: `${origin},http://localhost:${vitePort}`,
    SPRING_DATASOURCE_URL: `jdbc:mysql://127.0.0.1:${process.env.DB_PORT || "3306"}/flow_capstone_test?useUnicode=true&characterEncoding=utf8&useSSL=false&allowPublicKeyRetrieval=true&serverTimezone=Asia/Shanghai`,
    VITE_API_PROXY: `http://127.0.0.1:${springPort}`,
    VITE_SFU_PROXY: `http://127.0.0.1:${sfuPort}`,
    SFU_BASE_URL: `http://127.0.0.1:${sfuPort}`,
  };

  const jar = path.join(root, "backend/target/meeting-server-1.0.0.jar");
  const sfuBin = process.env.SFU_BIN || "/tmp/flow-sfu-duo";
  fs.writeFileSync(path.join(evidence, "ports.json"), JSON.stringify({ springPort, sfuPort, vitePort, origin }, null, 2));

  start("spring", "java", ["-jar", jar, "--server.address=127.0.0.1", `--server.port=${springPort}`], env, root);
  start("sfu", sfuBin, [], env, path.join(root, "sfu"));
  start("vite", process.execPath, [path.join(root, "frontend/node_modules/vite/bin/vite.js"), "--host", "127.0.0.1", "--port", String(vitePort), "--strictPort"], env, path.join(root, "frontend"));

  await waitOk(`http://127.0.0.1:${springPort}/api/health`, 90000);
  await waitOk(`http://127.0.0.1:${sfuPort}/health`, 20000);
  await waitOk(origin, 20000);

  const test = spawn(process.execPath, [path.join(__dirname, "verify-duo.js")], {
    env: { ...env, APP_ORIGIN: origin, SFU_BASE: `http://127.0.0.1:${sfuPort}` },
    stdio: "inherit",
  });
  const code = await new Promise((resolve) => test.on("exit", resolve));
  stopChildren();
  await new Promise((resolve) => setTimeout(resolve, 500));
  process.exit(code == null ? 1 : code);
}

process.on("SIGINT", () => {
  stopChildren();
  process.exit(130);
});
process.on("SIGTERM", () => {
  stopChildren();
  process.exit(143);
});

main().catch((error) => {
  console.error(error);
  stopChildren();
  process.exit(1);
});
