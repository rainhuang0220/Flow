/**
 * e2e 共享助手：登录前置链路（设计文档 §1 决策）下的测试基建。
 * - 后端必须在跑（默认 8080），否则明确报错退出（不静默降级）
 * - makeUser 走真实 register/login API；seedAuth 在页面脚本前种 localStorage
 * - makeRoom 走真实创建接口，返回 roomId
 * 端口可用 XPLAT_BACKEND_URL 覆盖：xplat 会话栈（lib/stack.js）会注入自己的隔离端口，
 * 主工程 e2e 不设此变量时仍默认 8080，互不影响。
 */
const BACKEND = process.env.XPLAT_BACKEND_URL || "http://localhost:8080";

async function ensureBackend() {
  try {
    const r = await fetch(BACKEND + "/api/health", { signal: AbortSignal.timeout(3000) });
    if (r.ok) return;
  } catch (_) {}
  console.error(`[e2e] backend 未就绪 (${BACKEND})：请先启动对应 Spring 后端（主工程默认库 flow_capstone；xplat 隔离会话见 frontend/test/xplat/start-backend.sh）。`);
  process.exit(3);
}

async function api(method, p, body, token) {
  const r = await fetch(BACKEND + p, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = await r.json();
  if (j.code !== 200) throw new Error(`${p} -> ${j.code} ${j.message}`);
  return j.data;
}

async function makeUser(tag) {
  const username = (tag + "-" + Math.random().toString(36).slice(2, 6)).slice(0, 20);
  await api("POST", "/api/auth/register", {
    username,
    password: "e2e-pass-1234",
    displayName: username,
  });
  const data = await api("POST", "/api/auth/login", { username, password: "e2e-pass-1234" });
  return { username, token: data.token, userId: data.userId, displayName: data.displayName };
}

async function makeRoom(token, name, mode) {
  const body = { roomName: name, maxParticipants: mode === "hosted" ? 50 : 20 };
  if (mode) body.mode = mode;
  const data = await api("POST", "/api/meeting/create", body, token);
  return data.roomId;
}

// 在页面任何脚本执行前种入登录态（等价于登录后的 localStorage）
async function seedAuth(page, user) {
  await page.evaluateOnNewDocument((u) => {
    localStorage.setItem("token", u.token);
    localStorage.setItem("userId", String(u.userId));
    localStorage.setItem("username", u.username);
    localStorage.setItem("displayName", u.displayName);
    if (u.role) localStorage.setItem("role", u.role);
  }, user);
}

module.exports = { ensureBackend, makeUser, makeRoom, seedAuth };
