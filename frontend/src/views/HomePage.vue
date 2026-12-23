<template>
  <div class="home grain">
    <canvas ref="waveRef" class="wave" aria-hidden="true"></canvas>

    <header class="topbar">
      <div class="wordmark">FLOW<span class="wordmark-dot">·</span><span class="wordmark-sub">会议</span></div>
      <div v-if="authStore.isLoggedIn" class="user-box">
        <FlowPocket v-if="authStore.userId" ref="pocket" :key="authStore.userId" :account="authStore.userId">{{ authStore.displayName || authStore.username || '我的空间' }}</FlowPocket>
        <span v-else class="user-name">{{ authStore.displayName || authStore.username }}</span>
        <button type="button" class="login-link" data-testid="open-friends" :aria-pressed="friendsOpen" @click="toggleFriends">好友<span v-if="Object.keys(friendUnread).length" class="friend-unread-dot" aria-label="有未读私聊"></span></button>
        <router-link to="/history" class="login-link">我的会议</router-link>
        <router-link v-if="authStore.role === 'ADMIN'" to="/admin" class="login-link">管理</router-link>
        <button class="login-link as-btn" @click="logout">退出</button>
      </div>
      <router-link v-else to="/login" class="login-link">登录<span class="login-hint">（开会需要账号）</span></router-link>
    </header>

    <main class="stage">
      <!-- 左：品牌与氛围 -->
      <section class="left">
        <div class="onair-line" :data-testid="stats ? 'service-status' : undefined"><span class="onair-dot"></span><span class="onair-text">READY</span></div>
        <h1 class="display" aria-label="Flow">FL<FlowClock />W<FlowDot v-if="!bundled || hasPocket" :playable="hasPocket" @pocket="pocket?.open()" /><span v-else class="display-dot">.</span></h1>
        <p class="tagline">让想法流动起来</p>
        <p class="subline">打开浏览器就开会 —— 输入会议号即可加入</p>
      </section>

      <section class="right">
        <form class="panel" @submit.prevent="quickJoin">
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
          <label class="join-check"><input type="checkbox" v-model="prepareFirst"> 入会前检测设备或选择同屋模式</label>
          <p v-if="roomError" class="room-error" role="alert" data-testid="room-id-error">{{ roomError }}</p>
          <div class="actions">
            <button class="btn btn-primary" type="submit" data-testid="join-meeting" :disabled="!joinForm.roomId.trim() || joining">
              <span v-if="joining" class="spinner"></span>{{ joining ? '接入中…' : '加入会议' }}
            </button>
            <button class="btn btn-ghost" type="button" data-testid="create-meeting" :disabled="creating || joining" @click="quickCreate">
              创建新会议
            </button>
          </div>
        </form>
        <p v-if="authStore.isLoggedIn && authStore.role !== 'GUEST'" class="panel-foot">
          已在另一台设备参会？<router-link to="/meeting/companion" class="foot-link">连接设备</router-link>
        </p>
        <p v-if="!authStore.isLoggedIn" class="panel-foot">
          需要账号才能开会 —— <router-link to="/login" class="foot-link">去登录 / 注册</router-link>
        </p>
        <CaptionPreparation v-else-if="!bundled" class="panel-foot" />
        <p v-if="stats === null" class="sfu-down" data-testid="service-status">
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

        <InvitePushToggle v-if="authStore.isLoggedIn && !bundled" :key="authStore.userId" />

        <div v-if="recentRooms.length > 0" class="recent">
          <div class="recent-head">
            <h2 class="recent-title">我的会议</h2>
            <router-link to="/history" class="recent-more" data-testid="view-all-meetings">查看全部</router-link>
          </div>
          <div class="recent-list" tabindex="0" role="region" aria-label="最近会议记录" data-testid="recent-list">
            <div
              v-for="r in recentRooms"
              :key="r.roomId"
              class="recent-row"
              :class="{ dead: r.status === 0 }"
              :role="r.status ? 'button' : undefined" :tabindex="r.status ? 0 : undefined"
              @keydown.enter="r.status && joinById(r.roomId)"
              @click="r.status && joinById(r.roomId)"
            >
              <span class="recent-id">{{ formatRoomId(r.roomId) }}</span>
              <span class="recent-name">{{ r.roomName }}<small v-if="r.status === 2">{{ formatSchedule(r.scheduledAt) }}</small></span>
              <span class="recent-status" :class="r.status === 2 ? 'scheduled' : r.status === 1 ? 'live' : 'off'">
                {{ meetingStatus(r, now) }}
              </span>
            </div>
          </div>
        </div>
      </section>
    </main>

    <Transition name="friends-drawer">
      <FriendsPanel v-if="friendsOpen" @close="closeFriends" @invite="createWithFriends" :unread="friendUnread" @read="fetchFriendUnread" />
    </Transition>

    <div v-if="showCreateDialog" class="overlay" @click.self="cancelCreate">
      <form class="create-card" role="dialog" aria-modal="true" aria-label="创建会议" @submit.prevent="createMeetingBackend">
        <h2 class="create-title">创建会议</h2>
        <p class="create-sub">会议号自动生成，可邀请好友或分享链接。</p>
        <div :inert="creating" class="create-options">
          <div class="when" role="group" aria-label="开始方式">
            <button type="button" :aria-pressed="!scheduled" @click="scheduled = false">立即开会</button>
            <button type="button" :aria-pressed="scheduled" data-testid="schedule-meeting" @click="scheduled = true">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="3"/><path d="M7 3v4m10-4v4M3 10h18m-13 5h3"/></svg>
              预定会议
            </button>
          </div>
          <label v-if="scheduled" class="field">
            <span class="field-label">开始时间（本地时间）</span>
            <input type="datetime-local" v-model="startInput" class="fi" :min="localMinute(now + 60000)" required data-testid="scheduled-at" />
          </label>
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
                <span class="mc-desc">自由发言 · 20 人</span>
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
                <span class="mc-desc">按序发言 · 50 人</span>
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
          <label class="create-hint"><input type="checkbox" v-model="waitingRoom" data-testid="waiting-room" /> 开启等候室，由主持人批准后加入</label>
          <button type="button" class="pick-friends" :aria-expanded="picking" @click="togglePicker">
            <span>{{ inviteOnCreate.length ? '将邀请 ' + inviteOnCreate.length + ' 位好友' : '邀请好友' }}</span>
            <span aria-hidden="true">{{ picking ? '收起' : '＋' }}</span>
          </button>
          <div v-if="picking" ref="picker" class="picker">
            <InviteComposer pick-only v-model="inviteOnCreate" :friends="friends" :disabled="friendsLoading"
              :max="createForm.mode === 'hosted' ? 49 : 19" />
            <button v-if="friendsCursor || friendsError" type="button" class="load-friends" :disabled="friendsLoading"
              @click="loadFriends">{{ friendsError ? '加载失败，重试' : '更多好友' }}</button>
          </div>
          <p v-else-if="inviteOnCreate.length" class="picked">{{ selectedNames }}</p>
        </div>
        <div class="create-actions">
          <button type="button" class="btn btn-ghost" :disabled="creating && (scheduled || inviteOnCreate.length > 0)" @click="cancelCreate">取消</button>
          <button type="submit" class="btn btn-primary" :disabled="creating || friendsLoading">
            <span v-if="creating" class="spinner"></span>{{ creating ? '创建中…' : scheduled ? '确认预定' : '创建' }}
          </button>
        </div>
      </form>
    </div>
  </div>
</template>

<script setup>
import { usePageFailure } from '@/utils/failure'
import { ref, computed, onMounted, onUnmounted, nextTick, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { toast } from '@/utils/feedback'
import { formatRoomId, inspectRoomId } from '@/utils/roomId'
import { joinErrorInfo } from '@/utils/mediaErrors'
import { useMeetingStore } from '@/stores/meeting'
import { api, useAuthStore } from '@/stores/auth'
import { localMinute, scheduleTime, formatSchedule, meetingStatus } from '@/utils/schedule'
import InviteComposer from '@/components/friends/InviteComposer.vue'
import { sendInvitations, newClientRequestId, PAGE_LIMIT } from '@/utils/friends-api'
import CaptionPreparation from '@/components/CaptionPreparation.vue'
import InvitePushToggle from '@/components/friends/InvitePushToggle.vue'
import FlowClock from '@/components/FlowClock.vue'
import FlowDot from '@/components/FlowDot.vue'
import FlowPocket from '@/components/FlowPocket.vue'
import FriendsPanel from '@/components/friends/FriendsPanel.vue'
import { pwaState, promptInstall, dismissInstall } from '@/utils/pwa'

const showFailure = usePageFailure()
const bundled = import.meta.env.VITE_PACKAGED === '1'
const router = useRouter()
const route = useRoute()
const meetingStore = useMeetingStore()
const authStore = useAuthStore()
const pocket = ref(null)
const hasPocket = computed(() => Boolean(authStore.isLoggedIn && authStore.userId))
const friendUnread = ref({})
let unreadTimer
async function fetchFriendUnread() {
  if (!authStore.isLoggedIn) { friendUnread.value = {}; return }
  const account = authStore.userId
  try {
    const { data } = await api.get('/friends/messages/unread')
    if (authStore.userId !== account || !authStore.isLoggedIn) return
    friendUnread.value = Object.fromEntries((Array.isArray(data.data) ? data.data : []).filter(row => row.count > 0).map(row => [row.friendshipId, row.count]))
  } catch {}
}
onMounted(() => { fetchFriendUnread(); unreadTimer = setInterval(() => { now.value = Date.now(); if (!document.hidden) fetchFriendUnread() }, 10000) })
onUnmounted(() => clearInterval(unreadTimer))
const friendsOpen = computed(() => route.query.friends === '1' && authStore.isLoggedIn)

function toggleFriends() {
  fetchFriendUnread()
  if (friendsOpen.value) closeFriends()
  else router.replace({ path: '/', query: { ...route.query, friends: '1' } })
}

function closeFriends() {
  const query = { ...route.query }
  delete query.friends
  router.replace({ path: '/', query })
}

watch(() => route.query.friends, (value) => {
  if (value === '1' && !authStore.isLoggedIn) {
    router.replace({ name: 'Login', query: { redirect: '/?friends=1' } })
  }
}, { immediate: true })

// PWA 安装提示：未安装、未关闭、且平台支持（Chromium 可一键安装 / iOS 走指引）才出现
const showInstall = computed(() =>
  !pwaState.isStandalone && !pwaState.installDismissed && (pwaState.canInstall || pwaState.isIosSafari)
)
async function onInstall() {
  const accepted = await promptInstall()
  if (accepted) toast.success('已安装到桌面')
}

const showCreateDialog = ref(false)
const inviteOnCreate = ref([])
function createWithFriends(people) {
  closeFriends()
  quickCreate()
  friends.value = people
  inviteOnCreate.value = people.map(p => p.username)
}

const now = ref(Date.now())
const scheduled = ref(false)
const waitingRoom = ref(false)
const startInput = ref('')
const picking = ref(false)
const picker = ref(null)
const friends = ref([])
const friendsCursor = ref(null)
const friendsLoading = ref(false)
const friendsError = ref(false)
let friendsLoaded = false
const selectedNames = computed(() => friends.value.filter(p => inviteOnCreate.value.includes(p.username))
  .map(p => p.displayName || p.username).join('、'))

function togglePicker() {
  picking.value = !picking.value
  if (picking.value && !friendsLoaded) loadFriends()
  if (picking.value) nextTick(() => picker.value?.scrollIntoView({ block: 'nearest' }))
}

async function loadFriends() {
  if (friendsLoading.value) return
  const epoch = createEpoch
  friendsLoading.value = true
  friendsError.value = false
  try {
    const { data } = await api.get('/friends', { params: { limit: PAGE_LIMIT, cursor: friendsCursor.value } })
    if (epoch !== createEpoch) return
    const byName = new Map([...friends.value, ...data.data.items].map(person => [person.username, person]))
    friends.value = [...byName.values()]
    friendsCursor.value = data.data.nextCursor
    friendsLoaded = true
    nextTick(() => picker.value?.scrollIntoView({ block: 'nearest' }))
  } catch {
    if (epoch === createEpoch) friendsError.value = true
  } finally {
    if (epoch === createEpoch) friendsLoading.value = false
  }
}
const showCreatePw = ref(false)
const openModeRef = ref(null)
const creating = ref(false)
const joining = ref(false)
const prepareFirst = ref(false)
const recentRooms = ref([])
const stats = ref(undefined)
const waveRef = ref(null)
let waveRaf = null
let waveResize = null
const roomError = ref('')
let createEpoch = 0

const joinForm = ref({ roomId: '' })

// 自由讨论的人数是已验证的 20。主持会议用配置上限 50，不是本机 200 人测量。
const createForm = ref({ password: '', mode: 'open' })

onMounted(async () => {
  authStore.initAuth()
  startWave()
  fetchStats()
  window.addEventListener('keydown', onGlobalKeydown)
  window.addEventListener('flow-schedule-accepted', loadRecent)
  await loadRecent()
})

async function loadRecent() {
  if (!authStore.isLoggedIn) return
  const account = authStore.userId
  try {
    const page = await meetingStore.getMyMeetings(1, 8)
    if (account === authStore.userId) recentRooms.value = page.items || []
  } catch (e) {
    console.error('Failed to load recent rooms:', e)
  }
}

onUnmounted(() => {
  if (waveRaf) cancelAnimationFrame(waveRaf)
  if (waveResize) window.removeEventListener('resize', waveResize)
  window.removeEventListener('keydown', onGlobalKeydown)
  window.removeEventListener('flow-schedule-accepted', loadRecent)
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

// 保留服务健康检测，仅在异常时提示，不展示全站人数。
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

async function quickJoin() {
  if (joining.value) return
  const found = inspectRoomId(joinForm.value.roomId)
  if (!found.ok) {
    roomError.value = found.code === 'empty' ? '请输入会议号' : roomMessage(found)
    return
  }
  roomError.value = ''
  if (!authStore.isLoggedIn) {
    router.push({ path: '/login', query: { redirect: `/meeting/${found.id}${prepareFirst.value ? '?prepare=1' : ''}` } })
    return
  }

  joining.value = true
  try {
    const room = await meetingStore.getRoom(found.id)
    if (room.status !== 1 && room.status !== 2) {
      roomError.value = '会议已结束'
      return
    }
    router.push(`/meeting/${found.id}${prepareFirst.value ? '?prepare=1' : ''}`)
  } catch (e) {
    if (e.response?.status >= 500 && showFailure(e)) return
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
  inviteOnCreate.value = []
  now.value = Date.now()
  scheduled.value = false
  waitingRoom.value = false
  startInput.value = localMinute(Math.ceil((now.value + 15 * 60000) / 1800000) * 1800000)
  picking.value = false
  friendsLoaded = false
  friendsLoading.value = false
  friendsError.value = false
  friends.value = []
  friendsCursor.value = null
  showCreatePw.value = false
  createForm.value.password = ''
  createForm.value.mode = 'open'
  showCreateDialog.value = true
  nextTick(() => openModeRef.value?.focus())
}

function cancelCreate() {
  if (creating.value && (scheduled.value || inviteOnCreate.value.length)) return
  createEpoch += 1
  creating.value = false
  showCreateDialog.value = false
}

async function logout() {
  await authStore.logout()
  friendUnread.value = {}
  recentRooms.value = []
  toast.info('已退出登录')
}

async function createMeetingBackend() {
  if (creating.value || friendsLoading.value) return
  const scheduledAt = scheduled.value ? scheduleTime(startInput.value) : null
  if (scheduled.value && (!scheduledAt || scheduledAt <= Date.now())) {
    toast.error('请选择晚于当前时间的开始时间')
    return
  }
  if (createForm.value.mode === 'open' && inviteOnCreate.value.length > 19) {
    toast.error('自由讨论最多邀请 19 位好友，请减少人数或改为主持会议')
    return
  }
  const epoch = ++createEpoch
  creating.value = true
  try {
    const mode = createForm.value.mode // open=自由讨论 / hosted=主持会议
    const room = await meetingStore.createRoom(
      `${authStore.displayName || authStore.username} 的会议`,
      createForm.value.password.trim() || null, // 留空 = 公开会议
      mode === 'hosted' ? 50 : 20,
      mode,
      scheduledAt,
      waitingRoom.value
    )
    if (epoch !== createEpoch) {
      // An immediate meeting was cancelled while the create request was in flight.
      await meetingStore.endMeeting(room.roomId)
      return
    }
    toast.success(`会议已${scheduledAt ? "预定" : "创建"}：${formatRoomId(room.roomId)}`)
    const { sent, failures: failed } = await sendInvitations(api, inviteOnCreate.value.map(username => ({
      roomId: room.roomId, username, clientRequestId: newClientRequestId()
    })))
    if (sent) toast.success(`已邀请 ${sent} 位好友`)
    if (failed.length) toast.error(`未能邀请：${failed.join('、')}，可点「邀请好友」重试`)
    inviteOnCreate.value = []
    showCreateDialog.value = false
    router.push(`/meeting/${room.roomId}`)
  } catch (e) {
    if (epoch !== createEpoch) return
    if (e.response?.status >= 500 && showFailure(e)) return
    toast.error(e.response?.data?.message || joinErrorInfo(e).title)
  } finally {
    if (epoch === createEpoch) creating.value = false
  }
}

function joinById(roomId) {
  router.push(`/meeting/${roomId}`)
}
</script>

<style scoped>
.join-check { display:flex; gap:6px; align-items:center; margin:8px 0; font-size:13px; color:var(--text-2); cursor:pointer }
.friend-unread-dot { display: inline-block; width: 6px; height: 6px; background: var(--signal); border-radius: 50%; margin-left: 4px; vertical-align: top; }
.home {
  min-height: 100vh;
  min-height: 100dvh;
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
button.login-link {
  border: 0;
  padding: 0;
  background: none;
  font: inherit;
  font-size: 13px;
  cursor: pointer;
}
button.login-link[aria-pressed="true"] { color: var(--signal); }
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
  display: grid;
  grid-template-columns: minmax(0, 1.15fr) minmax(0, 0.85fr);
  gap: 48px;
  align-items: center;
  max-width: 1240px;
  width: 100%;
  margin: 0 auto;
  padding: 24px 40px 32px;
  position: relative;
  z-index: 1;
}

.room-error { margin: -8px 0 12px; color: var(--signal); font-size: 13px; line-height: 1.45; }
.fi.invalid { border-color: var(--signal); }
.left, .right { min-width: 0; }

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
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.6);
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
.recent { margin-top: 20px; min-width: 0; }
.recent-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 10px; }
.recent-more {
  display: inline-flex;
  align-items: center;
  min-height: 24px;
  padding: 2px 0;
  font-size: 12px;
  color: var(--text-2);
  text-decoration: none;
}
.recent-more:hover { color: var(--signal); }
.recent-list { max-height: clamp(100px, 26vh, 240px); max-height: clamp(100px, 26dvh, 240px); overflow-y: auto; overscroll-behavior-y: contain; scrollbar-gutter: stable; padding: 6px; border: 1px solid var(--line-soft); border-radius: var(--radius-m); background: rgba(255, 255, 255, 0.35); }
.recent-list .recent-row:last-child { margin-bottom: 0; }
.recent-title {
  font-size: 12px;
  color: var(--text-3);
  font-weight: 500;
  letter-spacing: 0.1em;
  margin: 0;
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
.recent-name { flex: 1; min-width: 0; font-size: 14px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.recent-id, .recent-status { flex-shrink: 0; }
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
  z-index: 130;
  padding: 20px;
}

.create-card {
  width: 408px;
  display: flex;
  flex-direction: column;
  max-width: 100%;
  max-height: 100%;
  overflow: hidden;
  overscroll-behavior: contain;
  background: var(--ink-2);
  border: 1px solid var(--line);
  border-radius: var(--radius-l);
  padding: 26px 26px 22px;
  box-shadow: 0 24px 60px rgba(15, 23, 42, 0.18);
  animation: rise-in 0.25s cubic-bezier(0.22, 1, 0.36, 1) both;
}

.create-options {
  min-width: 0; min-height: 0; border: 0; overflow-y: auto; overscroll-behavior: contain;
  padding: 4px; margin: -4px;
}
.create-options .field-label, .create-options .mc-desc { color: var(--text-2); }
.when { display: flex; padding: 4px; gap: 4px; background: var(--ink-3); border-radius: 12px; margin-bottom: 18px; }
.when button, .pick-friends, .load-friends {
  display: flex; justify-content: center; align-items: center; gap: 6px; flex: 1;
  border: none; background: transparent; color: var(--text-2); border-radius: 9px;
  font: inherit; font-size: 14px; min-height: 38px; cursor: pointer;
}
.when button[aria-pressed="true"] { color: var(--signal); background: var(--ink-2); font-weight: 650; box-shadow: 0 1px 5px #1d356522; }
.pick-friends { justify-content: space-between; width: 100%; color: var(--signal); font-weight: 600; margin-top: -8px; }
.picker { padding: 4px 0; }
.load-friends, .picked { font-size: 12px; color: var(--text-2); overflow-wrap: anywhere; }

.recent-name small { display: block; color: var(--text-2); margin-top: 4px; font-size: 12px; }
.recent-status.scheduled { color: var(--signal); }
@media (max-width: 410px) {
  .create-card { padding: 20px 16px; }
  .mode-card { padding: 10px 8px; }
  .mc-desc { font-size: 11px; text-wrap: balance; }
  .create-card .create-sub { display: none; }
  .create-card .create-title { font-size: 20px; margin-bottom: 14px; }
  .create-card .field { margin-bottom: 12px; }
  .create-card .fi { padding-block: 10px; }
  .create-card .create-hint { display: none; }
  .create-card .pick-friends { margin-top: 0; }
  .recent-row:has(.scheduled) { display: grid; grid-template-columns: 1fr auto; gap: 5px; }
  .recent-row:has(.scheduled) .recent-name { grid-row: 2; grid-column: 1 / -1; }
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
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 40px;
  cursor: pointer;
  margin: -6px 0 8px;
  font-size: 12px;
  color: var(--text-2);
}

.create-actions {
  padding-top: 14px;
  flex-shrink: 0;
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

@media (min-width: 901px) and (max-height: 820px) {
  /* Keep room for the device options and the independently scrollable history. */
  .stage { padding-block: 8px 16px; }
  .panel .actions { flex-direction: row; }
  .panel-foot { margin-top: 10px; }
}
@media (max-width: 900px) {
  /* 常见手机高度：整页锁在视口内，历史列表吃掉剩余高度并独自滚动。
     文档不再被记录条数撑高。放得下时不出现页面滚动条。 */
  .home {
    height: 100dvh;
    max-height: 100dvh;
    min-height: 0;
    overflow-x: hidden;
    overflow-y: auto;
  }
  .topbar { flex: none; padding: 12px 16px; }
  .stage {
    flex: 1 1 auto;
    min-height: 0;
    overflow: hidden;
    display: flex;
    flex-direction: column;
    grid-template-columns: minmax(0, 1fr);
    gap: 8px;
    padding: 2px 16px 12px;
    align-items: stretch;
    align-content: stretch;
  }
  .left { flex: none; }
  .onair-line { margin-bottom: 8px; }
  .display { font-size: clamp(40px, 11vw, 72px); }
  .tagline { margin-top: 6px; font-size: 18px; }
  .subline { margin-top: 4px; font-size: 13px; }
  .right {
    flex: 1 1 auto;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }
  .panel { flex: none; padding: 16px 16px 14px; }
  .field { margin-bottom: 10px; }
  .panel-foot { margin-top: 8px; }
  .recent {
    flex: 1 1 auto;
    min-height: 0;
    margin-top: 8px;
    display: flex;
    flex-direction: column;
  }
  .recent-head { flex: none; margin-bottom: 0; }
  .recent-more { min-height: 44px; padding: 0 4px; }
  .recent-list {
    flex: 1 1 auto;
    min-height: 0;
    max-height: none;
  }
  .login-hint { display: none; }
}
@media (max-width: 900px) and (max-height: 680px) {
  /* 极短视口和软键盘：不再锁死视口，页面本身可滚，创建/加入/查看全部仍能到达。 */
  .home {
    height: auto;
    max-height: none;
    min-height: 100dvh;
    overflow: visible;
  }
  .stage, .right, .recent { overflow: visible; flex: none; }
  .subline { display: none; }
  .display { font-size: 36px; }
  .onair-line { margin-bottom: 4px; }
  .recent-list { flex: none; max-height: 140px; min-height: 72px; }
}
@media (max-width: 420px) {
  .topbar { padding: 10px 12px; flex-wrap: wrap; gap: 6px; }
  .user-box { flex-wrap: wrap; gap: 8px; }
  .wordmark { font-size: 16px; letter-spacing: 0.08em; }
  .stage { padding: 0 12px 8px; }
  .panel { padding: 14px 14px 12px; }
  .subline { display: none; }
  .recent-row { gap: 7px; padding: 9px 7px; }
  .recent-id, .recent-status { font-size: 11px; }
}
</style>
