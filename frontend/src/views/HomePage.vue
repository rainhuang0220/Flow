<template>
  <div class="home">
    <header class="topbar">
      <div class="wordmark">Flow<span class="wordmark-sub">会议</span></div>
      <div v-if="authStore.isLoggedIn" class="user-box">
        <span class="user-name">{{ authStore.displayName || authStore.username }}</span>
        <router-link to="/history" class="login-link">我的会议</router-link>
        <router-link v-if="authStore.role === 'ADMIN'" to="/admin" class="login-link">管理</router-link>
        <button class="login-link as-btn" @click="logout">退出</button>
      </div>
      <router-link v-else to="/login" class="login-link">登录<span class="login-hint">（开会需要账号）</span></router-link>
    </header>

    <main class="stage">
      <section class="intent">
        <form class="panel" @submit.prevent="quickJoin">
          <h1 class="intent-title">加入会议</h1>
          <p class="intent-copy">输入九位会议号。可以从剪贴板直接粘贴，空格会自动分组。</p>
          <label class="field">
            <span class="field-label">会议号</span>
            <input
              v-model="joinForm.roomId"
              class="fi fi-mono"
              :class="{ invalid: roomError }"
              placeholder="123 456 789"
              inputmode="numeric"
              autocomplete="off"
              data-testid="room-id-input"
              @input="onRoomInput"
            />
          </label>
          <p v-if="roomError" class="room-error" role="alert" data-testid="room-id-error">{{ roomError }}</p>
          <button class="btn btn-primary" type="submit" :disabled="joining">
            <span v-if="joining" class="spinner"></span>{{ joining ? '接入中…' : '加入会议' }}
          </button>
        </form>

        <div class="panel create-entry">
          <h2 class="intent-title">创建会议</h2>
          <p class="intent-copy">生成一个九位会议号。可以选自由讨论或主持会议，密码可以留空。</p>
          <button class="btn btn-ghost" type="button" data-testid="create-meeting" :disabled="creating || joining" @click="quickCreate">
            创建新会议
          </button>
        </div>
      </section>

      <p v-if="!authStore.isLoggedIn" class="panel-foot">
        需要账号才能开会 —— <router-link to="/login" class="foot-link">去登录 / 注册</router-link>
      </p>
      <p v-if="stats" class="service-line" data-testid="service-status">服务在线 · {{ stats.rooms }} 个房间 · {{ stats.peers }} 人</p>
      <p v-else-if="stats === null" class="sfu-down" data-testid="service-status">
        会议服务暂时不可用。请稍后再试，或联系部署这台 Flow 的人。
      </p>

        <!-- PWA 安装（可选、轻量）：仍是浏览器内核，不是应用商店下载，与"无需下载"定位一致 -->
        <div v-if="showInstall" class="pwa-install">
          <button v-if="pwaState.canInstall" class="pwa-btn" @click="onInstall">安装到桌面</button>
          <span class="pwa-note">
            <template v-if="pwaState.canInstall">像应用一样打开，仍是浏览器内核</template>
            <template v-else>点 Safari <b>分享</b> → <b>添加到主屏幕</b>，像应用一样打开</template>
          </span>
          <button class="pwa-x" aria-label="关闭安装提示" @click="dismissInstall">✕</button>
        </div>

        <div v-if="recentRooms.length > 0" class="recent">
          <h2 class="recent-title">我的会议</h2>
          <div
            v-for="r in recentRooms"
            :key="r.roomId"
            class="recent-row"
            :class="{ dead: r.status !== 1 }"
            @click="r.status === 1 && joinById(r.roomId)"
          >
            <span class="recent-id">{{ formatRoomId(r.roomId) }}</span>
            <span class="recent-name">{{ r.roomName }}</span>
            <span class="recent-status" :class="r.status === 1 ? 'live' : 'off'">
              {{ r.status === 1 ? '进行中' : '已结束' }}
            </span>
          </div>
        </div>
    </main>

    <div v-if="showCreateDialog" class="overlay" @click.self="cancelCreate">
      <form class="create-card" role="dialog" aria-modal="true" aria-label="创建会议" @submit.prevent="createMeetingBackend">
        <h2 class="create-title">创建会议</h2>
        <p class="create-sub">会议号会随机生成，不用填写名称。自由讨论上限 20 人，主持会议上限 50 人。</p>
        <div class="field">
          <span class="field-label">会议模式</span>
          <div class="mode-pick" role="radiogroup" aria-label="会议模式">
            <button
              ref="openModeRef"
              type="button"
              class="mode-card"
              :class="{ on: createForm.mode === 'open' }"
              role="radio"
              :aria-checked="createForm.mode === 'open'"
              @click="createForm.mode = 'open'"
            >
              <span class="mc-name">自由讨论</span>
              <span class="mc-desc">多人自由发言</span>
            </button>
            <button
              type="button"
              class="mode-card"
              :class="{ on: createForm.mode === 'hosted' }"
              role="radio"
              :aria-checked="createForm.mode === 'hosted'"
              @click="createForm.mode = 'hosted'"
            >
              <span class="mc-name">主持会议</span>
              <span class="mc-desc">按发言权组织</span>
            </button>
          </div>
        </div>
        <label class="field">
          <span class="field-label">会议密码（可选）</span>
          <span class="pw-wrap">
            <input
              v-model="createForm.password"
              :type="showCreatePw ? 'text' : 'password'"
              class="fi has-eye"
              placeholder="留空为公开会议"
              autocomplete="off"
            />
            <button
              type="button"
              class="eye"
              :aria-label="showCreatePw ? '隐藏密码' : '显示密码'"
              @click="showCreatePw = !showCreatePw"
            >
              <el-icon><View v-if="!showCreatePw" /><Hide v-else /></el-icon>
            </button>
          </span>
        </label>
        <p class="create-hint">设置密码后为私密会议，凭密码才能加入</p>
        <div class="create-actions">
          <button type="button" class="btn btn-ghost" @click="cancelCreate">取消</button>
          <button type="submit" class="btn btn-primary" :disabled="creating">
            <span v-if="creating" class="spinner"></span>{{ creating ? '创建中…' : '创建' }}
          </button>
        </div>
      </form>
    </div>
  </div>
</template>

<script setup>
import { ref, computed, onMounted, onUnmounted, nextTick } from 'vue'
import { useRouter } from 'vue-router'
import { toast } from '@/utils/feedback'
import { formatRoomId, inspectRoomId } from '@/utils/roomId'
import { joinErrorInfo } from '@/utils/mediaErrors'
import { useMeetingStore } from '@/stores/meeting'
import { useAuthStore } from '@/stores/auth'
import { pwaState, promptInstall, dismissInstall } from '@/utils/pwa'

const router = useRouter()
const meetingStore = useMeetingStore()
const authStore = useAuthStore()

// PWA 安装提示：未安装、未关闭、且平台支持（Chromium 可一键安装 / iOS 走指引）才出现
const showInstall = computed(() =>
  !pwaState.isStandalone && !pwaState.installDismissed && (pwaState.canInstall || pwaState.isIosSafari)
)
async function onInstall() {
  const accepted = await promptInstall()
  if (accepted) toast.success('已安装到桌面')
}

const showCreateDialog = ref(false)
const showCreatePw = ref(false)
const openModeRef = ref(null)
const creating = ref(false)
const joining = ref(false)
const recentRooms = ref([])
const stats = ref(undefined)
const roomError = ref('')
let createEpoch = 0

const joinForm = ref({ roomId: '' })

// 创建只问两件事：会议模式（自由讨论/主持会议）与要不要密码。房名自动生成。
// 自由讨论的人数是已验证的 20。主持会议用配置上限 50，不是本机 200 人测量。
const createForm = ref({ password: '', mode: 'open' })

onMounted(async () => {
  authStore.initAuth()
  fetchStats()
  window.addEventListener('keydown', onGlobalKeydown)
  if (authStore.isLoggedIn) {
    try {
      const page = await meetingStore.getMyMeetings(1, 8)
      recentRooms.value = page.items || []
    } catch (e) {
      console.error('Failed to load recent rooms:', e)
    }
  }
})

onUnmounted(() => {
  window.removeEventListener('keydown', onGlobalKeydown)
})

function onGlobalKeydown(e) {
  if (e.key === 'Escape' && showCreateDialog.value) cancelCreate()
}

function roomMessage(found) {
  if (found.code === 'short') return '会议号是 9 位数字'
  if (found.code === 'long') return '会议号只能是 9 位，多出来的数字不会被当成另一个会议'
  if (found.code === 'invalid') return '会议号只能包含数字'
  return ''
}

function onRoomInput(e) {
  const raw = String(e.target.value ?? '')
  const compact = raw.replace(/[\s-]/g, '')
  if (/[^\d\s-]/.test(raw)) joinForm.value.roomId = raw
  else if (compact.length > 9) joinForm.value.roomId = compact.replace(/(\d{3})(?=\d)/g, '$1 ')
  else joinForm.value.roomId = formatRoomId(raw)
  roomError.value = roomMessage(inspectRoomId(joinForm.value.roomId))
}

// SFU 实时数据（mono 读数，让首页"活"起来；静默失败不显示）
async function fetchStats() {
  try {
    const res = await fetch('/sfu/health', { signal: AbortSignal.timeout(3000) })
    if (!res.ok) {
      stats.value = null
      return
    }
    const data = await res.json()
    stats.value = { rooms: data.rooms ?? 0, peers: data.peers ?? 0 }
  } catch (_) {
    stats.value = null
  }
}

async function quickJoin() {
  if (joining.value) return
  const found = inspectRoomId(joinForm.value.roomId)
  if (!found.ok) {
    roomError.value = found.code === 'empty' ? '请输入会议号' : roomMessage(found)
    return
  }
  roomError.value = ''
  if (!authStore.isLoggedIn) {
    router.push({ path: '/login', query: { redirect: `/meeting/${found.id}` } })
    return
  }

  joining.value = true
  try {
    const room = await meetingStore.getRoom(found.id)
    if (room.status !== 1) {
      roomError.value = '会议已结束'
      return
    }
    router.push(`/meeting/${found.id}`)
  } catch (e) {
    const info = joinErrorInfo(e)
    roomError.value = info.action ? `${info.title}。${info.action}` : info.title
  } finally {
    joining.value = false
  }
}

function quickCreate() {
  if (!authStore.isLoggedIn) {
    router.push('/login')
    return
  }
  createForm.value.password = ''
  createForm.value.mode = 'open'
  showCreateDialog.value = true
  nextTick(() => openModeRef.value?.focus())
}

function cancelCreate() {
  createEpoch += 1
  creating.value = false
  showCreateDialog.value = false
}

function logout() {
  authStore.logout()
  recentRooms.value = []
  toast.info('已退出登录')
}

async function createMeetingBackend() {
  if (creating.value) return
  const epoch = ++createEpoch
  creating.value = true
  try {
    const mode = createForm.value.mode // open=自由讨论 / hosted=主持会议
    const room = await meetingStore.createRoom(
      `${authStore.displayName || authStore.username} 的会议`,
      createForm.value.password.trim() || null, // 留空 = 公开会议
      mode === 'hosted' ? 50 : 20,
      mode
    )
    if (epoch !== createEpoch) return
    toast.success(`会议已创建：${formatRoomId(room.roomId)}`)
    showCreateDialog.value = false
    router.push(`/meeting/${room.roomId}`)
  } catch (e) {
    if (epoch !== createEpoch) return
    toast.error(joinErrorInfo(e).title)
  } finally {
    if (epoch === createEpoch) creating.value = false
  }
}

function joinById(roomId) {
  router.push(`/meeting/${roomId}`)
}
</script>

<style scoped>
.home {
  min-height: 100vh;
  background: var(--ink-1);
  display: flex;
  flex-direction: column;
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
  font-size: 18px;
  letter-spacing: 0.02em;
  white-space: nowrap;
}
.wordmark-dot { color: var(--signal); margin: 0 2px; }
.wordmark-sub {
  font-size: 13px;
  letter-spacing: 0.04em;
  margin-left: 8px;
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
.user-box { display: flex; align-items: center; gap: 12px; }
.user-name { font-size: 13px; color: var(--text-1); font-weight: 600; }
.login-link.as-btn {
  background: transparent;
  border: 1px solid var(--line);
  border-radius: var(--radius-s);
  padding: 5px 12px;
  cursor: pointer;
}
.login-link.as-btn:hover { border-color: var(--text-3); }

.stage {
  flex: 1;
  width: 100%;
  max-width: 880px;
  margin: 0 auto;
  padding: 28px 24px 48px;
}
.intent {
  display: grid;
  grid-template-columns: 1.2fr 0.8fr;
  gap: 16px;
  align-items: stretch;
}
.intent-title { margin: 0 0 6px; font-size: 22px; font-weight: 650; letter-spacing: 0; }
.create-entry .intent-title { font-size: 22px; }
.intent-copy { margin: 0 0 16px; color: var(--text-2); font-size: 14px; line-height: 1.5; }
.room-error { margin: -8px 0 12px; color: var(--signal); font-size: 13px; line-height: 1.45; }
.fi.invalid { border-color: var(--signal); }
.service-line { margin: 14px 0 0; font-size: 13px; color: var(--text-2); }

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
  background: var(--ink-2);
  border: 1px solid var(--line);
  border-radius: 12px;
  padding: 22px 22px 20px;
}

.field { display: block; margin-bottom: 18px; }
.field-label {
  display: block;
  font-size: 12px;
  color: var(--text-3);
  margin-bottom: 8px;
  letter-spacing: 0.08em;
}

/* 会议模式选择（自由讨论 / 主持会议）：克制的双卡，沿用 ON AIR 信号蓝点睛 */
.mode-pick { display: flex; gap: 10px; }
.mode-card {
  flex: 1; display: flex; flex-direction: column; gap: 3px; align-items: flex-start;
  background: var(--ink-1); border: 1px solid var(--line); border-radius: var(--radius-s);
  padding: 12px 14px; cursor: pointer; text-align: left;
  transition: border-color 0.2s, background 0.2s, box-shadow 0.2s;
}
.mode-card:hover { border-color: var(--text-3); }
.mode-card.on { border-color: var(--signal); background: var(--signal-soft); }
.mc-name { font-size: 14.5px; font-weight: 600; color: var(--text-1); }
.mode-card.on .mc-name { color: var(--signal); }
.mc-desc { font-size: 12px; color: var(--text-3); }

.fi {
  width: 100%;
  background: var(--ink-1);
  border: 1px solid var(--line);
  border-radius: var(--radius-s);
  color: var(--text-1);
  padding: 14px 15px;
  font-size: 16px; /* ≥16px：防 iOS Safari 聚焦自动放大 */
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
.btn-primary:not(:disabled):hover { background: #1d4ed8; }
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
.foot-link { color: var(--signal); text-decoration: none; }
.foot-link:hover { text-decoration: underline; }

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

/* ---- PWA 安装提示（克制：浅色胶囊，可选、可关闭） ---- */
.pwa-install {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-top: 14px;
  padding: 8px 10px 8px 14px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--ink-2);
}
.pwa-btn {
  flex-shrink: 0;
  border: none;
  background: var(--signal-soft);
  color: var(--signal);
  border-radius: 999px;
  padding: 6px 14px;
  font-size: 12.5px;
  font-weight: 600;
  font-family: var(--font-body);
  cursor: pointer;
  white-space: nowrap;
  transition: background 0.2s;
}
.pwa-btn:hover { background: rgba(37, 99, 235, 0.18); }
.pwa-note { flex: 1; min-width: 0; font-size: 12px; color: var(--text-3); line-height: 1.4; }
.pwa-note b { color: var(--text-2); font-weight: 600; }
.pwa-x {
  flex-shrink: 0;
  border: none; background: transparent; color: var(--text-3);
  cursor: pointer; font-size: 12px; padding: 4px 6px; border-radius: 50%;
  transition: color 0.2s;
}
.pwa-x:hover { color: var(--text-1); }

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

/* ---- 创建会议弹窗（自研，与反馈层同一语言） ---- */
.overlay {
  position: fixed;
  inset: 0;
  background: rgba(15, 23, 42, 0.32);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 50;
  padding: 20px;
}

.create-card {
  width: 360px;
  max-width: 100%;
  background: var(--ink-2);
  border: 1px solid var(--line);
  border-radius: var(--radius-l);
  padding: 26px 26px 22px;
  box-shadow: 0 24px 60px rgba(15, 23, 42, 0.18);
  animation: rise-in 0.25s cubic-bezier(0.22, 1, 0.36, 1) both;
}

.create-title {
  margin: 0;
  font-family: var(--font-display);
  font-size: 22px;
  font-weight: 700;
  letter-spacing: 0.04em;
}

.create-sub {
  margin: 6px 0 20px;
  color: var(--text-2);
  font-size: 13px;
}

.create-hint {
  margin: -6px 0 18px;
  font-size: 12px;
  color: var(--text-3);
}

.create-actions {
  display: flex;
  gap: 10px;
}
.create-actions .btn { flex: 1; padding: 12px 0; font-size: 14px; }

.pw-wrap { position: relative; display: block; }
.fi.has-eye { padding-right: 46px; }
.eye {
  position: absolute;
  right: 6px;
  top: 50%;
  transform: translateY(-50%);
  width: 34px;
  height: 34px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: transparent;
  border: none;
  border-radius: var(--radius-s);
  color: var(--text-3);
  font-size: 17px;
  cursor: pointer;
  transition: color 0.2s, background 0.2s;
}
.eye:hover { color: var(--text-1); background: var(--ink-3); }

@media (max-width: 800px) {
  .intent { grid-template-columns: 1fr; }
  .stage { padding: 16px 16px 40px; }
  .login-hint { display: none; }
}
@media (max-width: 380px) {
  .topbar { padding: 16px; }
  .wordmark { font-size: 16px; letter-spacing: 0.08em; }
  .intent-title { font-size: 20px; }
}
</style>
