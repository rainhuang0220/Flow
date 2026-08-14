/**
 * e2e 共享助手：登录前置链路（设计文档 §1 决策）下的测试基建。
 * - 后端必须在跑（8080），否则明确报错退出（不静默降级）
 * - makeUser 走真实 register/login API；seedAuth 在页面脚本前种 localStorage
 * - makeRoom 走真实创建接口，返回 roomId
 */
const BACKEND = "http://localhost:8080";

async function ensureBackend() {
  try {
    const r = await fetch(BACKEND + "/api/health", { signal: AbortSignal.timeout(3000) });
    if (r.ok) return;
  } catch (_) {}
  console.error("[e2e] backend 未就绪：请先启动（cd backend && mvn spring-boot:run，MySQL 需已执行 sql/init.sql）");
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
  const username = (tag + "-" + Math.random().toString(36).slice(2, 6)).slice(0, 24);
  await api("POST", "/api/auth/register", {
    username,
    password: "e2e-pass-1234",
    displayName: username,
  });
  const data = await api("POST", "/api/auth/login", { username, password: "e2e-pass-1234" });
  return { username, token: data.token, userId: data.userId, displayName: data.displayName };
}

async function makeRoom(token, name) {
  const data = await api("POST", "/api/meeting/create", { roomName: name, maxParticipants: 50 }, token);
  return data.roomId;
}

// 在页面任何脚本执行前种入登录态（等价于登录后的 localStorage）
async function seedAuth(page, user) {
  await page.evaluateOnNewDocument((u) => {
    localStorage.setItem("token", u.token);
    localStorage.setItem("userId", String(u.userId));
    localStorage.setItem("username", u.username);
    localStorage.setItem("displayName", u.displayName);
  }, user);
}

module.exports = { ensureBackend, makeUser, makeRoom, seedAuth };
