<template>
  <div class="home grain">
    <canvas ref="waveRef" class="wave" aria-hidden="true"></canvas>

    <header class="topbar rise rise-1">
      <div class="wordmark">FLOW<span class="wordmark-dot">·</span><span class="wordmark-sub">会议</span></div>
      <router-link to="/login" class="login-link">登录<span class="login-hint">（可选，解锁转写与存档）</span></router-link>
    </header>

    <main class="stage">
      <!-- 左：品牌与氛围 -->
      <section class="left rise rise-1">
        <div class="onair-line"><span class="onair-dot"></span><span class="onair-text">READY</span></div>
        <h1 class="display">FLOW<span class="display-dot">.</span></h1>
        <p class="tagline">让想法流动起来</p>
        <p class="subline">打开浏览器就开会 —— 免登录，输入会议号即可加入</p>
        <div v-if="stats" class="stats">
          <span class="stat"><i class="dot dot-live"></i><span class="stat-num">{{ stats.rooms }}</span>个房间进行中</span>
          <span class="stat-sep"></span>
          <span class="stat"><i class="dot dot-peer"></i><span class="stat-num">{{ stats.peers }}</span>人在线</span>
        </div>
      </section>

      <!-- 右：进会面板 -->
      <section class="right rise rise-2">
        <div class="panel">
          <label class="field">
            <span class="field-label">会议号</span>
            <input
              v-model="joinForm.roomId"
              class="fi fi-mono"
              placeholder="请输入会议号"
              @keyup.enter="quickJoin"
            />
          </label>
          <label class="field">
            <span class="field-label">你的称呼</span>
            <input
              v-model="joinForm.displayName"
              class="fi"
              placeholder="请输入您的名称"
              @keyup.enter="quickJoin"
            />
          </label>
          <div class="actions">
            <button class="btn btn-primary" :disabled="!joinForm.roomId.trim() || joining" @click="quickJoin">
              <span v-if="joining" class="spinner"></span>{{ joining ? '接入中…' : '加入会议' }}
            </button>
            <button class="btn btn-ghost" :disabled="creating || joining" @click="quickCreate">
              创建新会议
            </button>
          </div>
        </div>
        <p class="panel-foot">无需下载，无需账号</p>
        <p v-if="stats === null" class="sfu-down">
          未检测到会议服务器（SFU）。请先启动：<code>cd sfu && go run ./cmd/server</code>
        </p>

        <div v-if="recentRooms.length > 0" class="recent">
          <h2 class="recent-title">最近的会议</h2>
          <div
            v-for="r in recentRooms"
            :key="r.roomId"
            class="recent-row"
            :class="{ dead: r.status !== 1 }"
            @click="r.status === 1 && joinById(r.roomId)"
          >
            <span class="recent-id">{{ r.roomId }}</span>
            <span class="recent-name">{{ r.roomName }}</span>
            <span class="recent-status" :class="r.status === 1 ? 'live' : 'off'">
              {{ r.status === 1 ? '进行中' : '已结束' }}
            </span>
          </div>
        </div>
      </section>
    </main>

    <footer class="foot rise rise-3">声音与想法，即点即通</footer>

    <!-- 登录用户的创建会议对话框（带密码/人数） -->
    <el-dialog v-model="showCreateDialog" title="创建会议" width="400px">
      <el-form :model="createForm" label-width="80px">
        <el-form-item label="会议名称">
          <el-input v-model="createForm.roomName" placeholder="请输入会议名称" />
        </el-form-item>
        <el-form-item label="会议密码">
          <el-input v-model="createForm.password" type="password" placeholder="可选" show-password />
        </el-form-item>
        <el-form-item label="最大人数">
          <el-input-number v-model="createForm.maxParticipants" :min="2" :max="200" :step="10" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="showCreateDialog = false">取消</el-button>
        <el-button type="primary" @click="createMeetingBackend" :loading="creating">创建</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup>
import { ref, onMounted, onUnmounted } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import { useMeetingStore } from '@/stores/meeting'
import { useAuthStore } from '@/stores/auth'

const router = useRouter()
const meetingStore = useMeetingStore()
const authStore = useAuthStore()

const showCreateDialog = ref(false)
const creating = ref(false)
const joining = ref(false)
const recentRooms = ref([])
const stats = ref(null)
const waveRef = ref(null)

const joinForm = ref({
  roomId: '',
  displayName: authStore.displayName || localStorage.getItem('guestName') || ''
})

const createForm = ref({
  roomName: '',
  password: '',
  maxParticipants: 50
})

let waveRaf = null
let waveResize = null

onMounted(async () => {
  authStore.initAuth()
  startWave()
  fetchStats()
  if (authStore.isLoggedIn) {
    try {
      recentRooms.value = await meetingStore.getRecentRooms()
    } catch (e) {
      console.error('Failed to load recent rooms:', e)
    }
  }
})

onUnmounted(() => {
  if (waveRaf) cancelAnimationFrame(waveRaf)
  if (waveResize) window.removeEventListener('resize', waveResize)
})

// SFU 实时数据（mono 读数，让首页"活"起来；静默失败不显示）
async function fetchStats() {
  try {
    const res = await fetch('/sfu/health', { signal: AbortSignal.timeout(3000) })
    if (res.ok) {
      const data = await res.json()
      stats.value = { rooms: data.rooms ?? 0, peers: data.peers ?? 0 }
    }
  } catch (_) {
    stats.value = null
  }
}

// 「声音的流动」声纹：三层不同速度/振幅/频率的正弦波，信号色系低透明度
function startWave() {
  const cv = waveRef.value
  if (!cv) return
  const ctx = cv.getContext('2d')
  const dpr = window.devicePixelRatio || 1

  const resize = () => {
    cv.width = cv.clientWidth * dpr
    cv.height = cv.clientHeight * dpr
  }
  resize()
  waveResize = resize
  window.addEventListener('resize', resize)

  const layers = [
    { color: 'rgba(37, 99, 235, 0.15)', amp: 46, freq: 0.0038, speed: 0.55, phase: 0 },
    { color: 'rgba(48, 209, 88, 0.08)', amp: 30, freq: 0.006, speed: -0.38, phase: 2.1 },
    { color: 'rgba(17, 20, 24, 0.07)', amp: 20, freq: 0.0085, speed: 0.26, phase: 4.4 }
  ]
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
  let t = 0

  const draw = () => {
    const w = cv.width
    const h = cv.height
    ctx.clearRect(0, 0, w, h)
    for (const L of layers) {
      ctx.beginPath()
      const cy = h * 0.64
      const breathe = 0.72 + 0.28 * Math.sin(t * 0.45 + L.phase)
      for (let x = 0; x <= w; x += 3 * dpr) {
        const y = cy + Math.sin((x / dpr) * L.freq + t * L.speed + L.phase) * L.amp * dpr * breathe
        x === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)
      }
      ctx.strokeStyle = L.color
      ctx.lineWidth = 1.6 * dpr
      ctx.stroke()
    }
    t += 0.016
    if (!reduced) waveRaf = requestAnimationFrame(draw)
  }
  draw()
}

// 主通路：未登录 → 免登录直连 SFU；已登录 → backend 校验后进入
async function quickJoin() {
  const id = joinForm.value.roomId.trim()
  if (!id) {
    ElMessage.warning('请输入会议号')
    return
  }
  const name = joinForm.value.displayName.trim() || displayNameOrDefault()
  localStorage.setItem('guestName', name)

  joining.value = true
  try {
    if (!authStore.isLoggedIn) {
      router.push(`/meeting/${id}?guest=1&name=${encodeURIComponent(name)}`)
      return
    }
    const room = await meetingStore.getRoom(id)
    if (room.status !== 1) {
      ElMessage.error('会议已结束')
      return
    }
    router.push(`/meeting/${id}`)
  } catch (e) {
    ElMessage.error(e.message || '加入会议失败')
  } finally {
    joining.value = false
  }
}

function quickCreate() {
  localStorage.setItem('guestName', joinForm.value.displayName.trim() || displayNameOrDefault())
  if (!authStore.isLoggedIn) {
    const id = genRoomId()
    const name = joinForm.value.displayName.trim() || displayNameOrDefault()
    navigator.clipboard?.writeText(id).catch(() => {})
    router.push(`/meeting/${id}?guest=1&name=${encodeURIComponent(name)}`)
    ElMessage.success('已创建会议，会议号已复制，发给伙伴即可加入')
    return
  }
  showCreateDialog.value = true
}

async function createMeetingBackend() {
  if (!createForm.value.roomName.trim()) {
    ElMessage.warning('请输入会议名称')
    return
  }
  creating.value = true
  try {
    const room = await meetingStore.createRoom(
      createForm.value.roomName,
      createForm.value.password,
      createForm.value.maxParticipants
    )
    ElMessage.success('会议创建成功')
    showCreateDialog.value = false
    router.push(`/meeting/${room.roomId}`)
  } catch (e) {
    ElMessage.error(e.message || '创建会议失败')
  } finally {
    creating.value = false
  }
}

function joinById(roomId) {
  router.push(`/meeting/${roomId}`)
}

function genRoomId() {
  return Math.random().toString(36).slice(2, 10)
}

function displayNameOrDefault() {
  return authStore.displayName || `用户${Math.floor(Math.random() * 1000)}`
}
</script>

<style scoped>
.home {
  min-height: 100vh;
  background:
    radial-gradient(1100px 520px at 78% -12%, rgba(37, 99, 235, 0.08), transparent 60%),
    radial-gradient(700px 420px at 8% 108%, rgba(48, 209, 88, 0.05), transparent 60%),
    var(--ink-1);
  display: flex;
  flex-direction: column;
  position: relative;
  overflow: hidden;
}

.wave {
  position: fixed;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
  z-index: 0;
}

.topbar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 22px 34px;
  position: relative;
  z-index: 2;
}

.wordmark {
  font-family: var(--font-display);
  font-weight: 700;
  font-size: 20px;
  letter-spacing: 0.22em;
  white-space: nowrap;
}
.wordmark-dot { color: var(--signal); margin: 0 2px; }
.wordmark-sub {
  font-size: 13px;
  letter-spacing: 0.35em;
  color: var(--text-2);
  font-weight: 500;
}

.login-link {
  font-size: 13px;
  color: var(--text-2);
  text-decoration: none;
  transition: color 0.2s;
}
.login-link:hover { color: var(--text-1); }
.login-hint { color: var(--text-3); }

.stage {
  flex: 1;
  display: grid;
  grid-template-columns: 1.15fr 0.85fr;
  gap: 48px;
  align-items: center;
  max-width: 1240px;
  width: 100%;
  margin: 0 auto;
  padding: 0 40px;
  position: relative;
  z-index: 1;
}

/* ---- 左：品牌 ---- */
.onair-line {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 22px;
}
.onair-text {
  font-family: var(--font-mono);
  font-size: 11px;
  letter-spacing: 0.3em;
  color: var(--signal);
}

.display {
  font-family: var(--font-display);
  font-size: clamp(84px, 11vw, 152px);
  font-weight: 700;
  letter-spacing: 0.04em;
  line-height: 0.95;
}
.display-dot { color: var(--signal); }

.tagline {
  margin-top: 18px;
  font-size: 26px;
  font-weight: 600;
  font-family: var(--font-display);
  letter-spacing: 0.04em;
}

.subline {
  margin-top: 10px;
  color: var(--text-2);
  font-size: 14.5px;
}

.stats {
  display: flex;
  align-items: center;
  gap: 14px;
  margin-top: 34px;
  font-family: var(--font-mono);
  font-size: 12px;
  color: var(--text-3);
}
.stat { display: flex; align-items: center; gap: 7px; }
.stat-num { color: var(--text-1); font-size: 13px; }
.dot {
  width: 7px; height: 7px; border-radius: 50%;
  display: inline-block;
}
.dot-live { background: var(--green); box-shadow: 0 0 6px rgba(48, 209, 88, 0.7); }
.dot-peer { background: var(--signal); box-shadow: 0 0 6px rgba(37, 99, 235, 0.6); }
.stat-sep { width: 1px; height: 12px; background: var(--line); }

/* ---- 右：面板 ---- */
.panel {
  background: rgba(255, 255, 255, 0.82);
  border: 1px solid var(--line);
  border-radius: var(--radius-l);
  padding: 28px 28px 24px;
  backdrop-filter: blur(14px);
  box-shadow: 0 24px 60px rgba(15, 23, 42, 0.12);
}

.field { display: block; margin-bottom: 18px; }
.field-label {
  display: block;
  font-size: 12px;
  color: var(--text-3);
  margin-bottom: 8px;
  letter-spacing: 0.08em;
}

.fi {
  width: 100%;
  background: var(--ink-1);
  border: 1px solid var(--line);
  border-radius: var(--radius-s);
  color: var(--text-1);
  padding: 14px 15px;
  font-size: 15px;
  font-family: var(--font-body);
  outline: none;
  transition: border-color 0.2s, box-shadow 0.2s;
}
.fi-mono { font-family: var(--font-mono); letter-spacing: 0.12em; font-size: 16px; }
.fi::placeholder { color: var(--text-3); }
.fi:focus {
  border-color: var(--signal);
  box-shadow: 0 0 0 3px var(--signal-soft);
}

.actions { display: flex; flex-direction: column; gap: 10px; margin-top: 6px; }

.btn {
  width: 100%;
  border: none;
  border-radius: var(--radius-s);
  padding: 14px 0;
  font-size: 15px;
  font-weight: 600;
  font-family: var(--font-body);
  cursor: pointer;
  transition: transform 0.15s, box-shadow 0.2s, background 0.2s, color 0.2s;
}
.btn:disabled { opacity: 0.4; cursor: not-allowed; }
.btn-primary {
  background: var(--signal);
  color: #fff;
}
.btn-primary:not(:disabled):hover {
  background: #3b74f0;
  box-shadow: 0 10px 26px rgba(37, 99, 235, 0.3);
  transform: translateY(-1px);
}
.btn-ghost {
  background: transparent;
  color: var(--text-2);
  border: 1px solid var(--line);
}
.btn-ghost:not(:disabled):hover {
  color: var(--text-1);
  border-color: var(--text-3);
}

.spinner {
  display: inline-block;
  width: 13px;
  height: 13px;
  margin-right: 7px;
  border: 2px solid rgba(255, 255, 255, 0.35);
  border-top-color: #fff;
  border-radius: 50%;
  vertical-align: -2px;
  animation: spin 0.7s linear infinite;
}
@keyframes spin {
  to { transform: rotate(360deg); }
}

.panel-foot {
  text-align: center;
  margin-top: 14px;
  font-size: 12px;
  color: var(--text-3);
  letter-spacing: 0.06em;
}

.sfu-down {
  margin-top: 10px;
  font-size: 12.5px;
  color: var(--amber);
  text-align: center;
}
.sfu-down code {
  font-family: var(--font-mono);
  background: var(--ink-3);
  border: 1px solid var(--line);
  border-radius: 5px;
  padding: 2px 7px;
  font-size: 11.5px;
  color: var(--text-1);
}

/* ---- 最近会议 ---- */
.recent { margin-top: 26px; }
.recent-title {
  font-size: 12px;
  color: var(--text-3);
  font-weight: 500;
  letter-spacing: 0.1em;
  margin-bottom: 10px;
}
.recent-row {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 11px 16px;
  border: 1px solid var(--line-soft);
  border-radius: var(--radius-m);
  margin-bottom: 8px;
  cursor: pointer;
  transition: background 0.2s, border-color 0.2s;
  background: rgba(255, 255, 255, 0.6);
}
.recent-row:hover { background: var(--ink-2); border-color: var(--line); }
.recent-row.dead { opacity: 0.45; cursor: default; }
.recent-id { font-family: var(--font-mono); color: var(--text-2); font-size: 13px; }
.recent-name { flex: 1; font-size: 14px; }
.recent-status { font-size: 12px; }
.recent-status.live { color: var(--green); }
.recent-status.off { color: var(--text-3); }

.foot {
  text-align: center;
  padding: 18px 0 22px;
  color: var(--text-3);
  font-size: 12px;
  letter-spacing: 0.12em;
  position: relative;
  z-index: 1;
}

@media (max-width: 900px) {
  .stage {
    grid-template-columns: 1fr;
    gap: 30px;
    padding: 20px 22px 40px;
    align-content: start;
  }
  .display { font-size: clamp(64px, 18vw, 96px); }
  .tagline { font-size: 20px; }
  .login-hint { display: none; } /* 窄屏顶栏只留"登录"本体，防换行 */
}
</style>
