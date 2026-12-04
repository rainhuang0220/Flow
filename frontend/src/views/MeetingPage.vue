<template>
  <div class="mp grain">
    <!-- 私密会议密码门：未过门前不 join、不连 SFU -->
    <div v-if="pwGate" class="gate">
      <form class="gate-card" @submit.prevent="submitPw">
        <div class="onair-line"><span class="onair-dot"></span><span class="onair-text">PRIVATE</span></div>
        <h1 class="gate-title">私密会议</h1>
        <p class="gate-sub">{{ room?.roomName || '会议' }} · {{ formatRoomId(roomId) }}</p>
        <span class="pw-wrap">
          <input
            ref="pwInputRef"
            v-model="pwInput"
            :type="pwShow ? 'text' : 'password'"
            class="fi has-eye"
            :class="{ invalid: pwError }"
            placeholder="请输入会议密码"
            autocomplete="off"
            @input="pwError = ''"
          />
          <button
            type="button"
            class="eye"
            :aria-label="pwShow ? '隐藏密码' : '显示密码'"
            @click="pwShow = !pwShow"
          >
            <el-icon><View v-if="!pwShow" /><Hide v-else /></el-icon>
          </button>
        </span>
        <p v-if="pwError" class="gate-err" role="alert">{{ pwError }}</p>
        <button type="submit" class="btn btn-primary" :disabled="pwJoining || !pwInput">
          <span v-if="pwJoining" class="spinner"></span>{{ pwJoining ? '加入中…' : '加入会议' }}
        </button>
        <button type="button" class="gate-back" @click="router.push('/')">返回首页</button>
      </form>
    </div>

    <!-- 顶栏 -->
    <header class="topbar">
      <div class="tb-left">
        <span v-if="joined" class="onair-dot"></span>
        <span class="room-name">{{ room?.roomName || '会议' }}</span>
        <button class="room-chip" title="点击复制会议号" aria-label="复制会议号" @click="copyRoomId">
          <span class="rc-label">会议号</span>
          <span class="rc-value">{{ formatRoomId(roomId) }}</span>
        </button>
      </div>
      <div class="tb-right">
        <button
          v-if="transcriptionUi"
          class="text-btn"
          :class="{ recording: isRecording }"
          @click="toggleRecording"
        >
          {{ isRecording ? '停止转录' : '开始转录' }}
        </button>
        <button class="text-btn" @click="toggleDrawer('participants')">
          参与者 {{ participants.length + 1 }}
        </button>
        <button class="text-btn" @click="toggleDrawer('test')">测试</button>
      </div>
    </header>

    <!-- 状态横幅：重连中 -->
    <div v-if="connState === 'reconnecting'" class="banner banner-amber">
      <span class="onair-dot amber"></span>
      连接中断，正在第 {{ reconnectAttempt }} 次重连…
    </div>

    <!-- 麦克风权限被拒 -->
    <div v-if="micDenied" class="banner banner-signal">
      {{ micHint }}
      <button class="banner-btn" @click="retryMic">重试</button>
    </div>

    <div v-if="passiveHint" class="banner banner-amber">
      {{ passiveHint.title }}。{{ passiveHint.detail }}
    </div>

    <!-- 视频区 -->
    <main class="stage" :class="{ dimmed: connState === 'reconnecting' }">
      <div class="grid" :class="gridClass">
        <!-- 本地（无摄像头——部署无 HTTPS，设计文档 §1 决策；始终音频态头像） -->
        <div class="tile" :class="{ speaking: !isMuted && micLevel > 0.12 }" role="figure" :aria-label="`${displayName}（我）`">
          <div class="fallback">
            <span class="avatar">{{ avatarChar(displayName) }}</span>
          </div>
          <div class="tag">
            <span class="tag-name">{{ displayName }}（我）</span>
            <el-icon v-if="isMuted" class="tag-ico"><Mute /></el-icon>
            <LevelBars v-else :level="micLevel" />
          </div>
        </div>

        <!-- 远端 -->
        <div
          v-for="(stream, uid) in visibleRemoteStreams"
          :key="uid"
          class="tile"
          :class="{ screen: stream[0] === sharingPeerId, speaking: (remoteLevels[stream[0]] || 0) > 0.12 }"
          role="figure"
          :aria-label="`${getParticipantName(stream[0])}的共享画面`"
        >
          <video v-if="hasVideo(stream[1])" :ref="el => setVideoRef(stream[0], el)" autoplay playsinline></video>
          <div v-else class="fallback">
            <span class="avatar">{{ avatarChar(getParticipantName(stream[0])) }}</span>
          </div>
          <!-- 远端共享磁贴：批注层 -->
          <AnnotationLayer
            v-if="stream[0] === sharingPeerId"
            :ref="setAnnoRemote"
            :active="annoEnabled"
            :broadcast="broadcastAnno"
            :owner-id="sfuPeerId"
            @done="annoEnabled = false"
          />
          <span v-if="stream[0] === sharingPeerId" class="share-badge">共享中</span>
          <div class="tag">
            <span class="tag-name">{{ getParticipantName(stream[0]) }}</span>
            <LevelBars :level="remoteLevels[stream[0]] || 0" />
          </div>
        </div>

        <!-- 10+ 人：+N 角标磁贴 -->
        <div
          v-if="hiddenRemoteCount > 0"
          class="tile more-tile"
          role="button"
          tabindex="0"
          :aria-label="`还有 ${hiddenRemoteCount} 人，查看全部参与者`"
          @click="openDrawer('participants')"
          @keydown.enter="openDrawer('participants')"
        >
          <span class="more-num">+{{ hiddenRemoteCount }}</span>
          <span class="more-text">查看全部</span>
        </div>

        <!-- 屏幕共享 -->
        <div v-if="currentScreenShare" class="tile screen">
          <video ref="screenVideoRef" autoplay playsinline></video>
          <AnnotationLayer
            ref="annoLocalRef"
            :active="annoEnabled"
            :broadcast="broadcastAnno"
            :owner-id="sfuPeerId"
            @done="annoEnabled = false"
          />
          <span class="share-badge">共享中</span>
          <div class="tag"><span class="tag-name">我的屏幕共享</span></div>
        </div>
      </div>

      <!-- 空房引导卡 -->
      <div v-if="isAlone && connState === 'connected'" class="guide">
        <p class="guide-title">你已接入频道</p>
        <p class="guide-sub">把邀请发给伙伴，会议马上开始</p>
        <button class="btn-copy" @click="copyInvite">
          <el-icon v-if="inviteCopied" class="ok"><Check /></el-icon>
          {{ inviteCopied ? '已复制' : '复制邀请' }}
        </button>
        <div class="mic-test" v-if="!micDenied">
          <span class="mic-test-label">麦克风测试</span>
          <div class="meter"><div class="meter-fill" :style="{ width: (micLevel * 100).toFixed(1) + '%' }"></div></div>
          <span class="mic-test-hint">说句话试试</span>
        </div>
      </div>

      <!-- 连接中骨架 -->
      <div v-if="connState === 'connecting'" class="connecting">
        <span class="onair-dot"></span>
        <p class="connecting-text">正在接入频道…</p>
        <div class="skeleton-tile"></div>
      </div>

      <!-- 重连失败 -->
      <div v-if="connState === 'failed'" class="failed">
        <p class="failed-title">{{ failureTitle }}</p>
        <p class="failed-sub">{{ failureDetail }}</p>
        <div class="failed-actions">
          <button class="btn-primary" @click="reloadPage">重新连接</button>
          <button class="btn-ghost" @click="router.push('/')">返回首页</button>
        </div>
      </div>
    </main>

    <!-- 侧栏抽屉：参与者 / 转录 Tab 二合一（设计文档 5.2） -->
    <aside class="drawer" :class="{ open: drawerOpen }">
      <div class="drawer-head">
        <div class="drawer-tabs">
          <button
            class="dtab"
            :class="{ active: drawerTab === 'participants' }"
            @click="drawerTab = 'participants'"
          >参与者 {{ participants.length + 1 }}</button>
          <button
            v-if="transcriptionUi"
            class="dtab"
            :class="{ active: drawerTab === 'transcription' }"
            @click="drawerTab = 'transcription'"
          >转录</button>
          <button
            class="dtab"
            :class="{ active: drawerTab === 'test' }"
            @click="drawerTab = 'test'"
          >测试</button>
        </div>
        <el-icon class="drawer-close" @click="drawerOpen = false"><Close /></el-icon>
      </div>

      <!-- 参与者 -->
      <div v-show="drawerTab === 'participants'" class="drawer-list">
        <div class="p-row me">
          <span class="p-avatar">{{ avatarChar(displayName) }}</span>
          <span class="p-name">{{ displayName }}（我）</span>
          <el-icon v-if="isMuted" class="p-ico off"><Mute /></el-icon>
          <el-icon v-else class="p-ico on"><Microphone /></el-icon>
        </div>
        <div v-for="p in participants" :key="p.userId" class="p-row">
          <span class="p-avatar">{{ avatarChar(p.displayName) }}</span>
          <span class="p-name">{{ p.displayName }}</span>
        </div>
      </div>

      <!-- 转录 -->
      <div v-show="drawerTab === 'transcription'" class="drawer-list" ref="transcriptionListRef">
        <div v-for="(item, index) in transcriptions" :key="index" class="t-item">
          <div class="t-head">
            <span class="t-speaker">{{ item.speaker }}</span>
            <span class="t-time">{{ item.timestamp }}</span>
          </div>
          <div class="t-text">{{ item.text }}</div>
        </div>
        <div v-if="transcriptions.length === 0" class="t-empty">暂无转录内容</div>
      </div>

      <!-- 设备测试：麦克风能不能用、扬声器能不能听，开会前自助确诊 -->
      <div v-show="drawerTab === 'test'" class="drawer-list">
        <div class="test-sec">
          <div class="test-title">麦克风</div>
          <select class="dev-select" v-model="selectedMicId" @change="switchMic">
            <option v-for="d in micDevices" :key="d.deviceId" :value="d.deviceId">{{ d.label }}</option>
          </select>
          <div class="meter big"><div class="meter-fill" :style="{ width: (micLevel * 100).toFixed(1) + '%' }"></div></div>
          <p class="test-status" :class="{ ok: micOk }">{{ micStatusText }}</p>
          <p class="test-diag">引擎 {{ diagCtx }} · 轨道 {{ diagTrack }}<template v-if="diagDevice"> · {{ diagDevice }}</template></p>
        </div>
        <div class="test-sec">
          <div class="test-title">扬声器</div>
          <p class="test-hint">播放三声递增测试音，确认你能听到声音</p>
          <button class="test-btn" @click="playTestTone">播放测试音</button>
        </div>
      </div>
    </aside>

    <!-- 控制坞 -->
    <footer class="dock-wrap">
      <div class="dock" role="toolbar" aria-label="会议控制">
        <button
          class="dock-btn"
          :class="{ off: isMuted }"
          :title="isMuted ? '取消静音' : '静音'"
          :aria-pressed="!isMuted"
          aria-label="麦克风"
          @click="toggleMute"
        >
          <el-icon :size="20"><Mute v-if="isMuted" /><Microphone v-else /></el-icon>
        </button>
        <button
          class="dock-btn"
          :class="{ warn: isScreenSharing }"
          title="屏幕共享"
          :aria-pressed="isScreenSharing"
          aria-label="屏幕共享"
          @click="toggleScreenShare"
        >
          <el-icon :size="20"><Monitor /></el-icon>
        </button>
        <button
          v-if="currentScreenShare || sharingPeerId"
          class="dock-btn"
          :class="{ on: annoEnabled }"
          title="互动批注"
          :aria-pressed="annoEnabled"
          aria-label="互动批注"
          @click="annoEnabled = !annoEnabled"
        >
          <el-icon :size="20"><Brush /></el-icon>
        </button>
        <button
          v-if="transcriptionUi"
          class="dock-btn"
          :class="{ on: drawerOpen && drawerTab === 'transcription' }"
          title="会议转录"
          :aria-pressed="drawerOpen && drawerTab === 'transcription'"
          aria-label="会议转录"
          @click="toggleDrawer('transcription')"
        >
          <el-icon :size="20"><Document /></el-icon>
        </button>
        <span class="dock-sep"></span>
        <button class="leave-btn" @click="leaveMeeting">离开</button>
        <button v-if="isHost" class="leave-btn solid" @click="endMeeting">结束会议</button>
      </div>
    </footer>
  </div>
</template>

<script setup>
import { ref, computed, onMounted, onUnmounted, watch, nextTick } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { toast, confirmBox } from '@/utils/feedback'
import { useMeetingStore } from '@/stores/meeting'
import { useAuthStore } from '@/stores/auth'
import { SFUClient } from '@/utils/sfu-client'
import { classifyApiError } from '@/utils/connection-diagnostics'
import { inviteUrl, loadPublicConfig } from '@/utils/public-config'
import AnnotationLayer from '@/components/AnnotationLayer.vue'
import LevelBars from '@/components/LevelBars.vue'
import { formatRoomId } from '@/utils/roomId'

const route = useRoute()
const router = useRouter()
const meetingStore = useMeetingStore()
const authStore = useAuthStore()

const roomId = ref(route.params.roomId)
const room = ref(null)
const displayName = ref('')
// Experimental speech-to-text. The source stays, but it is not a supported feature:
// no model is bundled, and transcripts are not a product guarantee.
const transcriptionUi = false
const joinToken = ref('')
const participantId = ref(null)
const isHost = ref(false)
// 登录前置由路由守卫保证（router/index.js），进到此页必有 token

// ---- 私密会议密码门（hasPassword 时先过门再 join，不过门不占参会名额）----
const pwGate = ref(false)
const pwInput = ref('')
const pwShow = ref(false)
const pwError = ref('')
const pwJoining = ref(false)
const pwInputRef = ref(null)

const participants = ref([])
const remoteStreams = ref({})
const videoRefs = ref({})

const isMuted = ref(false)
const isScreenSharing = ref(false)
const currentScreenShare = ref(null)
const screenStream = ref(null)

// 抽屉状态由 drawerOpen/drawerTab 承担（见下），勿再引入独立抽屉态
const transcriptions = ref([])
const isRecording = ref(false)

const joined = ref(false)
// ---- P2：侧栏抽屉（参与者/转录 Tab 二合一，任一时刻最多开一个）----
const drawerOpen = ref(false)
const drawerTab = ref('participants') // participants | transcription
function openDrawer(tab) {
  drawerTab.value = tab
  drawerOpen.value = true
}
function toggleDrawer(tab) {
  if (drawerOpen.value && drawerTab.value === tab) {
    drawerOpen.value = false
  } else {
    openDrawer(tab)
  }
}

// 打开测试面板即枚举输入设备（设备可能热插拔，每次打开都刷新）
watch([drawerOpen, drawerTab], ([open, tab]) => {
  if (open && tab === 'test') loadMicDevices()
})

// ---- P2：远端屏幕共享跟踪（replaceVideoTrack 模型下，共享内容走共享者本人磁贴）----
const sharingPeerId = ref(null)

// ---- 互动批注（设计文档 §5.5）----
const annoEnabled = ref(false)
const annoLocalRef = ref(null)
const annoRemoteRef = ref(null)
const sfuPeerId = ref('me')
function setAnnoRemote(el) {
  if (el) annoRemoteRef.value = el
}
function broadcastAnno(type, payload) {
  sfuClient?.broadcast(type, payload)
}
// 远端批注路由到"当前主讲"磁贴的层：本地共享优先，其次远端共享
function routeAnno(data) {
  const target = currentScreenShare.value ? annoLocalRef.value : annoRemoteRef.value
  target?.handleRemote(data)
}

// ---- P1 状态系统（设计文档 5.2 状态表）----
const connState = ref('connecting') // connecting | connected | reconnecting | failed
const reconnectAttempt = ref(0)
const micDenied = ref(false)
const failureTitle = ref('连接已断开')
const failureDetail = ref('多次重连未成功，请检查网络后重试')
const connHint = ref(null)
const passiveHint = computed(() => {
  const code = connHint.value?.code
  if (code === 'insecure_context' || code === 'media_silent' || code === 'ice_config' || code === 'websocket_dropped') {
    return connHint.value
  }
  return null
})
const micHint = computed(() => {
  const code = connHint.value?.code
  if (code === 'permission_denied' || code === 'device_missing' || code === 'device_busy' || code === 'device_failed') {
    return `${connHint.value.title}。${connHint.value.detail}`
  }
  return '无法使用麦克风：请在浏览器地址栏允许权限后重试'
})

// 网格布局算法（设计文档 5.2 布局表）
const tileCount = computed(
  () => 1 + Object.keys(remoteStreams.value).length + (currentScreenShare.value ? 1 : 0)
)
const gridClass = computed(() => {
  // 本地或远端任一共享激活 → 主讲视图（共享磁贴占主区）
  if (currentScreenShare.value || sharingPeerId.value) return 'layout-presenter'
  const n = tileCount.value
  if (n <= 1) return 'layout-1'
  if (n === 2) return 'layout-2'
  if (n <= 4) return 'layout-4'
  if (n <= 9) return 'layout-9'
  return 'layout-many'
})
// 10+ 人时只渲染前 9 个远端，其余进 +N 角标
const visibleRemoteStreams = computed(() => {
  const entries = Object.entries(remoteStreams.value)
  if (gridClass.value !== 'layout-many') return entries
  return entries.slice(0, 9)
})
const hiddenRemoteCount = computed(
  () => Object.keys(remoteStreams.value).length - visibleRemoteStreams.value.length
)
const isAlone = computed(
  () => Object.keys(remoteStreams.value).length === 0 && !currentScreenShare.value
)

const screenVideoRef = ref(null)
const transcriptionListRef = ref(null)

let sfuClient = null
let audioContext = null
let transcriptionAudioChunks = []

// macOS 5000 被 AirPlay 占用，flask-service 统一走 5100（见 flask-service/README）
const FLASK_SERVICE_URL = 'http://localhost:5100'

onMounted(async () => {
  authStore.initAuth()
  window.addEventListener('keydown', onKeydown)
  window.addEventListener('pagehide', onPageHide)
  window.addEventListener('pointerdown', resumeLevelCtx) // autoplay 策略唤醒电平引擎
  window.addEventListener('keydown', resumeLevelCtx)
  await initMeeting()
})

onUnmounted(() => {
  window.removeEventListener('keydown', onKeydown)
  window.removeEventListener('pagehide', onPageHide)
  window.removeEventListener('pointerdown', resumeLevelCtx)
  window.removeEventListener('keydown', resumeLevelCtx)
  stopLevelEngine()
  cleanup()
})

// 关标签页/刷新兜底：sendBeacon 登记离开（正常离开走 cleanup 里的 API 调用，
// 两条路幂等——后端 leaveMeeting 重复执行无副作用）
function onPageHide() {
  if (!participantId.value) return
  const token = localStorage.getItem('token')
  fetch('/api/meeting/leave', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {})
    },
    body: JSON.stringify({ participantId: participantId.value }),
    keepalive: true
  }).catch(() => {})
}

async function initMeeting() {
  try {
    // 获取会议室信息（已结束的房间直接拒入——主持人主动结束的会议号即失效）
    room.value = await meetingStore.getRoom(roomId.value)
    if (room.value?.status !== 1) {
      toast.error('会议已结束')
      router.push('/')
      return
    }
    // userId 从 localStorage 恢复是字符串，hostId 是数字——统一转 Number 再比
    isHost.value = Number(authStore.userId) === Number(room.value?.hostId)
    displayName.value = authStore.displayName || '参会者'

    // 私密会议：先过密码门，过了才 join（不过门不占参会名额）；主持人本人免密（后端同样放行）
    if (room.value?.hasPassword && !isHost.value) {
      pwGate.value = true
      nextTick(() => pwInputRef.value?.focus())
      return
    }
    await joinAndConnect(null)
  } catch (e) {
    toast.error(joinErrorText(e))
    router.push('/')
  }
}

async function submitPw() {
  if (!pwInput.value || pwJoining.value) return
  pwJoining.value = true
  pwError.value = ''
  try {
    await joinAndConnect(pwInput.value)
    pwGate.value = false
  } catch (e) {
    pwError.value = joinErrorText(e)
  } finally {
    pwJoining.value = false
  }
}

async function joinAndConnect(password) {
  // 加入会议（私密会议带密码）
  const joinResult = await meetingStore.joinRoom(roomId.value, displayName.value, password)
  joinToken.value = joinResult.joinToken
  participantId.value = joinResult.participantId
  if (joinResult.displayName) {
    displayName.value = joinResult.displayName
  }

  // 初始化 SFU Client
  await initSFUClient()

  if (transcriptionUi && room.value?.isRecording) {
    await loadTranscriptions()
  }
}

async function initSFUClient() {
  sfuClient = new SFUClient({
    roomId: roomId.value,
    name: displayName.value,
    ticket: joinToken.value,
    refreshTicket: async () => {
      const view = await meetingStore.reissueTicket(roomId.value)
      joinToken.value = view.joinToken
      return view.joinToken
    },
    // sfuUrl 缺省走同源 /sfu/ws（vite 代理到 SFU）

    onJoined: async (data) => {
      console.log('Joined SFU room:', data)
      meetingStore.isConnected = true
      joined.value = true
      connState.value = 'connected'

      // 重连场景：以服务端名单为准重建，避免重复/残留
      participants.value = []
      remoteStreams.value = {}
      sfuPeerId.value = sfuClient.localPeerId || 'me'

      // 初始化本地流并通过唯一 PC 发布（重连时本地流仍在，直接重发）
      try {
        if (!sfuClient.localStream) {
          await sfuClient.initLocalStream(false, true)
        }
        await sfuClient.publish()

        // 本地电平常驻：空房时是引导卡的麦克风测试，有人时是磁贴上的说话电平柱
        attachLocalMeter(sfuClient.localStream)

        if (transcriptionUi && room.value?.isRecording) {
          startAudioRecording(sfuClient.localStream)
        }
      } catch (e) {
        console.error('Failed to get local stream:', e)
        micDenied.value = true
        if (e.diagnostic) connHint.value = e.diagnostic
      }

      // 记录现有参与者（订阅由 SFU 通过重协商推送，无需逐 peer 建连）
      if (data.participants) {
        for (const p of data.participants) {
          if (p.id !== sfuClient.localPeerId) {
            participants.value.push({
              userId: p.id,
              displayName: p.name
            })
          }
        }
      }
    },

    onPeerJoined: async (data) => {
      console.log('Peer joined:', data)
      if (!participants.value.some(p => p.userId === data.id)) {
        participants.value.push({ userId: data.id, displayName: data.name })
      }
      toast.info(`${data.name} 加入了会议`)
      // 迟到者同步共享态：本地正在共享则补发一次 start（broadcast 无持久态）
      if (isScreenSharing.value) {
        sfuClient?.broadcast('screen-share-start', {})
      }
    },

    onPeerLeft: (peerId) => {
      console.log('Peer left:', peerId)
      const p = participants.value.find(p => p.userId === peerId)
      if (p) {
        toast.info(`${p.displayName} 离开了会议`)
      }
      participants.value = participants.value.filter(p => p.userId !== peerId)
      delete remoteStreams.value[peerId]
      detachRemoteMeter(peerId)
      if (sharingPeerId.value === peerId) sharingPeerId.value = null
      // 主持人顺延感知：离开的可能是主持人（后端会把 host 顺延给最早在会者），
      // 延迟 800ms 再拉房间信息，给对端 leave API 落库留出时间
      setTimeout(async () => {
        try {
          room.value = await meetingStore.getRoom(roomId.value)
          isHost.value = Number(authStore.userId) === Number(room.value?.hostId)
        } catch (_) { /* 刷新失败下次有人离开时再试 */ }
      }, 800)
    },

    onRemoteStream: (peerId, stream) => {
      console.log('Remote stream from:', peerId)
      remoteStreams.value[peerId] = stream
      attachRemoteMeter(peerId, stream) // 远端说话电平柱
      nextTick(() => {
        const videoEl = videoRefs.value[peerId]
        if (videoEl) {
          videoEl.srcObject = stream
        }
      })
    },

    onMessage: (from, data) => {
      if (data.type === 'chat') {
        toast.info(`${from}: ${data.message}`)
      } else if (data.type === 'screen-share-start') {
        // 远端开始共享：其磁贴切入主讲视图（contain + amber 角标）
        sharingPeerId.value = from
      } else if (data.type === 'screen-share-stop') {
        if (sharingPeerId.value === from) {
          sharingPeerId.value = null
          annoEnabled.value = false // 共享结束，批注随之退出
        }
      } else if (data.type === 'meeting-ended') {
        // 主持人结束了会议：先停掉重连，再拆连接。否则服务端关插座会触发重连。
        sfuClient?.suppressReconnect()
        toast.info('主持人已结束会议')
        cleanup()
        router.push('/')
      } else if (data.type?.startsWith('anno-')) {
        routeAnno(data)
      }
    },

    onError: (error) => {
      console.error('SFU Error:', error)
      const found = error.diagnostic
      if (found) {
        failureTitle.value = found.title
        failureDetail.value = found.detail
        if (found.fatal) connState.value = 'failed'
        toast.error(found.title)
        return
      }
      toast.error(error.message || '连接错误')
    },

    onDiagnostic: (found) => {
      if (found) connHint.value = found
    },

    onLeft: () => {
      console.log('Left SFU room')
      meetingStore.isConnected = false
      joined.value = false
    },

    onReconnecting: (attempt) => {
      connState.value = 'reconnecting'
      reconnectAttempt.value = attempt
    },

    onReconnected: () => {
      connState.value = 'connected'
      joined.value = true
      toast.success('已重新连接')
    },

    onReconnectFailed: () => {
      failureTitle.value = '信令重连没有成功'
      failureDetail.value = '多次重连未成功。请检查 WebSocket 地址、证书和网络后再试。'
      connState.value = 'failed'
    }
  })

  await sfuClient.connect()
  window.__sfu = sfuClient // 测试/调试钩子（e2e 断言用）
}

function updateParticipant(userId, data) {
  const index = participants.value.findIndex(p => p.userId === userId)
  if (index !== -1) {
    participants.value[index] = { ...participants.value[index], ...data }
  }
}

function getParticipantName(userId) {
  const participant = participants.value.find(p => p.userId === userId)
  return participant?.displayName || '未知'
}

function setVideoRef(userId, el) {
  if (el) {
    videoRefs.value[userId] = el
    const stream = remoteStreams.value[userId]
    if (stream) {
      el.srcObject = stream
    }
  }
}

function toggleMute() {
  isMuted.value = !isMuted.value
  sfuClient?.toggleMute(isMuted.value)
  sfuClient?.broadcast(isMuted.value ? 'mute' : 'unmute', {})
}

function copyRoomId() {
  navigator.clipboard?.writeText(String(roomId.value)).then(
    () => toast.success('会议号已复制'),
    () => toast.info(`会议号：${roomId.value}`)
  )
}

function reloadPage() {
  location.reload()
}

function avatarChar(name) {
  return (name || '游').trim().charAt(0).toUpperCase()
}

// 远端流是否含视频轨（纯音频发布者渲染头像占位，而非黑屏）
function hasVideo(stream) {
  return !!stream && stream.getVideoTracks().length > 0
}

// ---- P1：空态引导卡（复制邀请 + 麦克风测试音柱）----
const inviteCopied = ref(false)
function joinErrorText(error) {
  if (error?.diagnostic?.title) return error.diagnostic.title
  if (!error?.response) {
    const found = classifyApiError(error)
    if (found.code === 'api_unreachable' || found.code === 'api_timeout') return found.title
  }
  return error?.message || '加入会议失败'
}

async function copyInvite() {
  const cfg = await loadPublicConfig()
  const link = inviteUrl(roomId.value, cfg)
  navigator.clipboard?.writeText(link).then(
    () => {
      inviteCopied.value = true
      setTimeout(() => (inviteCopied.value = false), 1500)
      toast.success('邀请链接已复制')
    },
    () => toast.info(`邀请链接：${link}`)
  )
}

const micLevel = ref(0)
const remoteLevels = ref({})
// 测试面板的诊断读数（电平问题的现场证据，别再靠猜）
const micPeak = ref(0)
const diagCtx = ref('未启动')
const diagTrack = ref('无')
const diagDevice = ref('')
const micDevices = ref([])
const selectedMicId = ref('')
let levelCtx = null
let levelTimer = null
let localSource = null
let localAnalyser = null
let diagCounter = 0
const remoteNodes = {} // peerId -> { source, analyser }

// 电平引擎：本地麦克风 + 全部远端流共享一个 AudioContext，单 setInterval 循环采样 RMS
// （不用 rAF：后台标签页 rAF 停摆，电平会假死）。
// 用途有三：空房引导卡的麦克风测试音柱、自己磁贴的说话电平柱、远端磁贴的说话电平柱。
function ensureLevelCtx() {
  if (!levelCtx) levelCtx = new (window.AudioContext || window.webkitAudioContext)()
  if (levelCtx.state === 'suspended') levelCtx.resume().catch(() => {})
  return levelCtx
}

// 真实浏览器里 AudioContext 可能因 autoplay 策略停在 suspended（无头测试带特权旗标
// 不会触发，真人会）：任何一次真实点击/按键都尝试唤醒；采样循环里再每秒兜底重试一次。
function resumeLevelCtx() {
  if (levelCtx && levelCtx.state === 'suspended') levelCtx.resume().catch(() => {})
}

function rmsOf(analyser, buf) {
  analyser.getByteTimeDomainData(buf)
  let sum = 0
  for (let i = 0; i < buf.length; i++) {
    const v = (buf[i] - 128) / 128
    sum += v * v
  }
  // 增益 6.0：测试蜂鸣是纯音（RMS 高），真人语音 RMS 只有 0.02-0.1，
  // 3.2 增益下 12px 电平柱只动 2-3px，肉眼几乎不可见——按真实语音标定
  return Math.min(1, Math.sqrt(sum / buf.length) * 6.0)
}

function startLevelLoop() {
  if (levelTimer) return
  const buf = new Uint8Array(256) // fftSize=256，时域数据长度同为 256
  let resumeTriedAt = 0
  // 用 setInterval 而非 rAF：后台标签页 rAF 直接停摆（电平柱假死、诊断不刷新），
  // 定时器在后台只降到 1Hz 但仍在走——会中切去别的窗口是常态
  levelTimer = setInterval(() => {
    if (levelCtx && levelCtx.state === 'suspended') {
      const now = performance.now()
      if (now - resumeTriedAt > 1000) {
        resumeTriedAt = now
        resumeLevelCtx()
      }
    }
    if (localAnalyser) micLevel.value = rmsOf(localAnalyser, buf)
    micPeak.value = Math.max(micLevel.value, micPeak.value * 0.9) // 峰值缓降，状态文案不抖动
    if (++diagCounter % 10 === 0) updateDiag()
    for (const [pid, n] of Object.entries(remoteNodes)) {
      remoteLevels.value[pid] = rmsOf(n.analyser, buf)
    }
  }, 50) // 20fps 足够顺滑；后台被钳到 1Hz 也仍有更新
}

function updateDiag() {
  diagCtx.value = levelCtx ? levelCtx.state : '未启动'
  const track = sfuClient?.localStream?.getAudioTracks?.()[0]
  diagTrack.value = track
    ? `${track.readyState}${track.muted ? '·muted' : ''}${track.enabled ? '' : '·disabled'}`
    : '无'
  diagDevice.value = track?.label || ''
}

// 打开测试面板时枚举输入设备（此时麦克风权限已授予，label 拿得到）。
// enumerateDevices 在某些环境会挂起（无头假设备实测：刚 join 完即调用永不 resolve），
// 所以 3s 超时兜底 + 至少展示当前轨道（track.label 不依赖枚举）
async function loadMicDevices() {
  let devs = []
  try {
    devs = await Promise.race([
      navigator.mediaDevices.enumerateDevices(),
      new Promise((_, reject) => setTimeout(() => reject(new Error('enumerateDevices 超时')), 3000))
    ])
  } catch (e) {
    console.error('enumerateDevices failed:', e)
  }
  micDevices.value = devs
    .filter(d => d.kind === 'audioinput')
    .map((d, i) => ({ deviceId: d.deviceId, label: d.label || `输入设备 ${i + 1}` }))
  if (!micDevices.value.length) {
    const track = sfuClient?.localStream?.getAudioTracks?.()[0]
    if (track) {
      micDevices.value = [{ deviceId: track.getSettings?.().deviceId || '', label: track.label || '当前输入设备' }]
    }
  }
  const current = sfuClient?.localStream?.getAudioTracks?.()[0]?.getSettings?.().deviceId
  selectedMicId.value = current || micDevices.value[0]?.deviceId || ''
}

// 切换输入设备：replaceTrack 不断线，电平引擎重挂新流
async function switchMic() {
  if (!selectedMicId.value || !sfuClient) return
  try {
    const stream = await sfuClient.switchMic(selectedMicId.value)
    attachLocalMeter(stream)
    micPeak.value = 0
    toast.success('已切换麦克风')
  } catch (e) {
    toast.error('切换麦克风失败：' + (e.message || '设备不可用'))
  }
}

// 设备测试状态文案
const micOk = computed(() => micPeak.value > 0.05 && !isMuted.value && !micDenied.value)
const micStatusText = computed(() => {
  if (micDenied.value) return '麦克风未授权或被占用——点上方错误条的重试'
  if (isMuted.value) return '已静音：取消静音后说话即可看到电平'
  if (micPeak.value > 0.05) return '正常：正在接收你的声音'
  return '检测不到声音——说句话试试；若一直无变化，在上方换个输入设备，或检查系统麦克风权限'
})

// 扬声器测试：三声递增蜂鸣（点击即手势，AudioContext 必被允许运行）
function playTestTone() {
  const ctx = ensureLevelCtx()
  resumeLevelCtx()
  const t0 = ctx.currentTime + 0.05
  for (let i = 0; i < 3; i++) {
    const osc = ctx.createOscillator()
    const g = ctx.createGain()
    osc.type = 'sine'
    osc.frequency.value = 440 + i * 220
    g.gain.setValueAtTime(0.0001, t0 + i * 0.35)
    g.gain.exponentialRampToValueAtTime(0.25, t0 + i * 0.35 + 0.03)
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + i * 0.35 + 0.25)
    osc.connect(g).connect(ctx.destination)
    osc.start(t0 + i * 0.35)
    osc.stop(t0 + i * 0.35 + 0.3)
  }
}

function attachLocalMeter(stream) {
  if (!stream || !stream.getAudioTracks().length) return
  const ctx = ensureLevelCtx()
  if (localSource) localSource.disconnect()
  localSource = ctx.createMediaStreamSource(stream)
  localAnalyser = ctx.createAnalyser()
  localAnalyser.fftSize = 256
  localSource.connect(localAnalyser)
  startLevelLoop()
}

function attachRemoteMeter(peerId, stream) {
  detachRemoteMeter(peerId)
  if (!stream || !stream.getAudioTracks().length) return
  const ctx = ensureLevelCtx()
  const source = ctx.createMediaStreamSource(stream)
  const analyser = ctx.createAnalyser()
  analyser.fftSize = 256
  source.connect(analyser)
  remoteNodes[peerId] = { source, analyser }
  startLevelLoop()
}

function detachRemoteMeter(peerId) {
  const n = remoteNodes[peerId]
  if (n) {
    n.source.disconnect()
    delete remoteNodes[peerId]
  }
  delete remoteLevels.value[peerId]
}

function stopLevelEngine() {
  if (levelTimer) clearInterval(levelTimer)
  levelTimer = null
  localSource = null
  localAnalyser = null
  for (const pid of Object.keys(remoteNodes)) detachRemoteMeter(pid)
  if (levelCtx) levelCtx.close().catch(() => {})
  levelCtx = null
  micLevel.value = 0
  micPeak.value = 0
  remoteLevels.value = {}
}

// 麦克风权限被拒后的重试
async function retryMic() {
  try {
    await sfuClient.initLocalStream(false, true)
    micDenied.value = false
    await sfuClient.publish()
    attachLocalMeter(sfuClient.localStream)
  } catch (e) {
    toast.warning('仍无法获取麦克风，请检查浏览器权限设置')
  }
}

// ---- P1：快捷键（M/V/S/P/Esc，输入框聚焦时不触发）----
function onKeydown(e) {
  if (e.repeat || e.target?.matches?.('input, textarea, [contenteditable]')) return
  switch (e.key.toLowerCase()) {
    case 'm':
      toggleMute()
      break
    case 's':
      toggleScreenShare()
      break
    case 'p':
      toggleDrawer('participants')
      break
    case 'escape':
      if (annoEnabled.value) {
        annoEnabled.value = false
      } else {
        drawerOpen.value = false
      }
      break
  }
}

async function toggleScreenShare() {
  if (isScreenSharing.value) {
    await stopScreenShare()
  } else {
    await startScreenShare()
  }
}

async function startScreenShare() {
  try {
    screenStream.value = await sfuClient.startScreenShare()

    // 通知其他人开始屏幕共享
    sfuClient?.broadcast('screen-share-start', {})

    // 本地显示屏幕共享
    if (screenVideoRef.value) {
      screenVideoRef.value.srcObject = screenStream.value
    }
    currentScreenShare.value = screenStream.value
    isScreenSharing.value = true

    // 监听用户停止共享
    screenStream.value.getVideoTracks()[0].onended = () => {
      stopScreenShare()
    }
  } catch (e) {
    console.error('Screen share failed:', e)
    toast.error('屏幕共享失败')
  }
}

async function stopScreenShare() {
  if (screenStream.value) {
    screenStream.value.getTracks().forEach(track => track.stop())
  }
  screenStream.value = null
  currentScreenShare.value = null
  isScreenSharing.value = false
  annoEnabled.value = false // 共享结束，批注随之退出

  // 通知其他人停止屏幕共享
  sfuClient?.broadcast('screen-share-stop', {})

  // 无摄像头（§1 决策）：共享结束即回到无视频发布状态
  try {
    await sfuClient.stopScreenShare(false)
  } catch (e) {
    console.error('Failed to stop screen share:', e)
  }
}

async function toggleRecording() {
  if (isRecording.value) {
    stopRecording()
  } else {
    await startRecording()
  }
}

async function startRecording() {
  isRecording.value = true
  room.value.isRecording = 1
  toast.success('开始转录')
}

function stopRecording() {
  isRecording.value = false
  room.value.isRecording = 0
  toast.success('停止转录')
}

function startAudioRecording(localStream) {
  try {
    const audioTrack = localStream.getAudioTracks()[0]
    if (!audioTrack) return

    audioContext = new AudioContext()
    const source = audioContext.createMediaStreamSource(localStream)
    const processor = audioContext.createScriptProcessor(4096, 1, 1)

    processor.onaudioprocess = async (event) => {
      if (!isRecording.value) return

      const inputData = event.inputBuffer.getChannelData(0)
      transcriptionAudioChunks.push(new Float32Array(inputData))

      // 每5秒发送一次进行转写
      if (transcriptionAudioChunks.length > 50) { // ~5秒
        await sendForTranscription()
      }
    }

    source.connect(processor)
    processor.connect(audioContext.destination)
  } catch (e) {
    console.error('Audio recording failed:', e)
  }
}

async function sendForTranscription() {
  if (transcriptionAudioChunks.length === 0) return

  try {
    const combined = new Float32Array(transcriptionAudioChunks.length * 4096)
    let offset = 0
    for (const chunk of transcriptionAudioChunks) {
      combined.set(chunk, offset)
      offset += chunk.length
    }

    // 转换为 WAV
    const wavBlob = audioToWav(combined, audioContext.sampleRate)
    const reader = new FileReader()
    reader.onload = async () => {
      const base64 = reader.result.split(',')[1]

      try {
        const response = await fetch(`${FLASK_SERVICE_URL}/transcribe`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            audio: base64,
            format: 'wav',
            language: 'auto'
          })
        })

        const result = await response.json()
        if (result.text && result.text.trim()) {
          addTranscription(result.text, displayName.value)
        }
      } catch (e) {
        console.error('Transcription request failed:', e)
      }
    }
    reader.readAsDataURL(wavBlob)

    transcriptionAudioChunks = []
  } catch (e) {
    console.error('Transcription error:', e)
  }
}

function audioToWav(samples, sampleRate) {
  const buffer = new ArrayBuffer(44 + samples.length * 2)
  const view = new DataView(buffer)

  // WAV header
  const writeString = (offset, string) => {
    for (let i = 0; i < string.length; i++) {
      view.setUint8(offset + i, string.charCodeAt(i))
    }
  }

  writeString(0, 'RIFF')
  view.setUint32(4, 36 + samples.length * 2, true)
  writeString(8, 'WAVE')
  writeString(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  writeString(36, 'data')
  view.setUint32(40, samples.length * 2, true)

  // Convert float samples to 16-bit integers
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]))
    view.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7FFF, true)
  }

  return new Blob([buffer], { type: 'audio/wav' })
}

async function loadTranscriptions() {
  try {
    const list = await meetingStore.getTranscriptions(room.value.id)
    transcriptions.value = list.map(t => ({
      text: t.content,
      speaker: t.participantName,
      timestamp: new Date(t.startTime).toLocaleTimeString()
    }))
  } catch (e) {
    console.error('Failed to load transcriptions:', e)
  }
}

function addTranscription(text, speaker) {
  transcriptions.value.push({
    text,
    speaker,
    timestamp: new Date().toLocaleTimeString()
  })

  // 滚动到底部
  nextTick(() => {
    if (transcriptionListRef.value) {
      transcriptionListRef.value.scrollTop = transcriptionListRef.value.scrollHeight
    }
  })
}

async function leaveMeeting() {
  try {
    await confirmBox({
      title: '离开会议',
      message: '确定要离开会议吗？',
      confirmText: '离开',
      cancelText: '取消'
    })
  } catch {
    return
  }

  cleanup()
  router.push('/')
}

async function endMeeting() {
  try {
    await confirmBox({
      title: '结束会议',
      message: '结束后所有人将被请出会议。',
      confirmText: '结束会议',
      cancelText: '取消',
      danger: true
    })
  } catch {
    return
  }

  try {
    sfuClient?.suppressReconnect()
    await meetingStore.endMeeting(roomId.value)
    toast.success('会议已结束')
  } catch (e) {
    console.error('End meeting failed:', e)
  }

  cleanup()
  router.push('/')
}

function cleanup() {
  if (audioContext) {
    audioContext.close()
    audioContext = null
  }

  // 登记离开：后端在最后一人离开时自动结束会议（防幽灵会议）。
  // 不 await——cleanup 也可能跑在卸载路径上，失败静默（对账由后端读时 reconcile 兜底）
  if (participantId.value) {
    meetingStore.leaveMeeting(participantId.value).catch(() => {})
    participantId.value = null
  }

  sfuClient?.disconnect()
  meetingStore.reset()
}
</script>

<style scoped>
.mp {
  width: 100%;
  height: 100vh;
  display: flex;
  flex-direction: column;
  background:
    radial-gradient(900px 420px at 85% -10%, rgba(37, 99, 235, 0.05), transparent 60%),
    var(--ink-1);
  color: var(--text-1);
  overflow: hidden;
}

/* ---- 顶栏 ---- */
.topbar {
  height: 58px;
  padding: 0 20px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  border-bottom: 1px solid var(--line-soft);
  position: relative;
  z-index: 5;
}
.tb-left { display: flex; align-items: center; gap: 12px; min-width: 0; }
.room-name {
  font-family: var(--font-display);
  font-weight: 600;
  font-size: 15px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.room-chip {
  display: flex;
  align-items: center;
  gap: 8px;
  background: var(--ink-2);
  border: 1px solid var(--line);
  border-radius: 999px;
  padding: 5px 12px;
  cursor: pointer;
  transition: border-color 0.2s;
  white-space: nowrap;
  flex-shrink: 0;
}
.room-chip:hover { border-color: var(--text-3); }
.rc-label { font-size: 11px; color: var(--text-3); }
.rc-value {
  font-family: var(--font-mono);
  font-size: 13px;
  color: var(--text-1);
  letter-spacing: 0.08em;
}
.tb-right { display: flex; align-items: center; gap: 10px; }
.text-btn {
  background: transparent;
  border: 1px solid var(--line);
  color: var(--text-2);
  border-radius: var(--radius-s);
  padding: 7px 13px;
  font-size: 13px;
  cursor: pointer;
  transition: color 0.2s, border-color 0.2s;
  white-space: nowrap;
  flex-shrink: 0;
}
.text-btn:hover { color: var(--text-1); border-color: var(--text-3); }
.text-btn.recording { color: var(--signal); border-color: var(--signal); }

/* ---- 视频区 ---- */
.stage {
  flex: 1;
  position: relative;
  padding: 18px 20px 96px; /* 底部留出控制坞悬浮空间 */
  overflow-y: auto;
  z-index: 1;
  transition: filter 0.25s, opacity 0.25s;
}
.stage.dimmed .grid {
  filter: grayscale(0.5);
  opacity: 0.55;
}
.grid {
  display: grid;
  gap: 14px;
  max-width: 1400px;
  margin: 0 auto;
  justify-content: center;
}
/* 布局算法档位（设计文档 5.2） */
.layout-1 { grid-template-columns: minmax(320px, 720px); }
.layout-2 { grid-template-columns: repeat(2, minmax(320px, 640px)); }
.layout-4 { grid-template-columns: repeat(2, minmax(280px, 480px)); }
.layout-9 { grid-template-columns: repeat(3, minmax(240px, 400px)); }
.layout-many { grid-template-columns: repeat(4, minmax(200px, 320px)); }
.layout-presenter {
  grid-template-columns: 2.6fr 1fr;
  grid-auto-rows: minmax(120px, auto);
  max-width: 1400px;
}
.layout-presenter .tile.screen {
  /* 显式占主列：远端共享者磁贴 DOM 序在本地磁贴之后，靠显式定位保证它进 2.6fr 主区 */
  grid-column: 1;
  grid-row: 1 / span 3;
  aspect-ratio: auto;
}
@media (max-width: 900px) {
  .layout-2, .layout-4, .layout-9, .layout-many { grid-template-columns: 1fr; }
  .layout-presenter { grid-template-columns: 1fr; }
  .layout-presenter .tile.screen { grid-row: auto; }
}
.tile {
  position: relative;
  aspect-ratio: 16 / 10;
  background: var(--ink-0);
  border: 1px solid var(--line-soft);
  border-radius: var(--radius-m);
  overflow: hidden;
}
.tile video { width: 100%; height: 100%; object-fit: cover; }
.tile.screen video { object-fit: contain; background: #000; }
.fallback {
  position: absolute; inset: 0;
  display: flex; align-items: center; justify-content: center;
  background:
    radial-gradient(300px 200px at 50% 40%, rgba(37, 99, 235, 0.08), transparent 70%),
    var(--ink-2);
}
.avatar {
  width: 76px; height: 76px;
  border-radius: 50%;
  background: var(--ink-4);
  border: 1px solid var(--line);
  display: flex; align-items: center; justify-content: center;
  font-size: 30px;
  font-family: var(--font-display);
  font-weight: 600;
  color: var(--text-2);
}
.tag {
  position: absolute;
  left: 10px; bottom: 10px;
  display: flex; align-items: center; gap: 6px;
  background: rgba(6, 8, 11, 0.62);
  backdrop-filter: blur(8px);
  border-radius: 7px;
  padding: 4px 10px;
  font-size: 12px;
  color: var(--text-1);
}
.tag-ico { color: var(--signal); font-size: 13px; }

/* 屏幕共享角标（amber，右上） */
.share-badge {
  position: absolute;
  top: 10px; right: 10px;
  background: var(--amber);
  color: #1a1405;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.06em;
  border-radius: 6px;
  padding: 3px 8px;
  z-index: 2;
}

/* ---- 状态横幅 ---- */
.banner {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 8px 16px;
  font-size: 13px;
  z-index: 15;
  position: relative;
}
.banner-amber {
  background: var(--amber);
  color: #1a1405;
}
.banner-amber .onair-dot { background: #1a1405; animation: none; }
.banner-signal {
  background: var(--signal);
  color: #fff;
}
.banner-btn {
  margin-left: 10px;
  background: rgba(255, 255, 255, 0.18);
  border: 1px solid rgba(255, 255, 255, 0.5);
  color: #fff;
  border-radius: 6px;
  padding: 3px 12px;
  font-size: 12px;
  cursor: pointer;
}
.banner-btn:hover { background: rgba(255, 255, 255, 0.3); }

/* ---- 空房引导卡 ---- */
.guide {
  position: absolute;
  left: 50%;
  bottom: 110px;
  transform: translateX(-50%);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  background: rgba(255, 255, 255, 0.92);
  backdrop-filter: blur(14px);
  border: 1px solid var(--line);
  border-radius: var(--radius-l);
  padding: 22px 30px 18px;
  z-index: 10;
  box-shadow: 0 16px 44px rgba(15, 23, 42, 0.12);
  animation: rise-in 0.5s cubic-bezier(0.22, 1, 0.36, 1) both;
}
.guide-title { font-size: 15px; font-weight: 600; }
.guide-sub { font-size: 12.5px; color: var(--text-2); margin-bottom: 6px; }
.btn-copy {
  display: flex;
  align-items: center;
  gap: 6px;
  background: var(--signal);
  border: none;
  color: #fff;
  border-radius: var(--radius-s);
  padding: 10px 22px;
  font-size: 14px;
  font-weight: 600;
  cursor: pointer;
  transition: background 0.2s, transform 0.15s;
}
.btn-copy:hover { background: #3b74f0; transform: translateY(-1px); }
.btn-copy .ok { color: #b6ffce; }
.mic-test {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-top: 10px;
}
.mic-test-label { font-size: 11px; color: var(--text-3); letter-spacing: 0.08em; }
.meter {
  width: 140px;
  height: 6px;
  background: var(--ink-1);
  border-radius: 3px;
  overflow: hidden;
}
.meter-fill {
  height: 100%;
  background: var(--green);
  border-radius: 3px;
  transition: width 0.08s linear;
}
.mic-test-hint { font-size: 11px; color: var(--text-3); }

/* ---- 连接中骨架 ---- */
.connecting {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 14px;
  z-index: 8;
}
.connecting-text { font-size: 14px; color: var(--text-2); letter-spacing: 0.05em; }
.skeleton-tile {
  width: min(56vw, 720px);
  aspect-ratio: 16 / 10;
  border-radius: var(--radius-m);
  background: linear-gradient(100deg, var(--ink-2) 40%, var(--ink-3) 50%, var(--ink-2) 60%);
  background-size: 200% 100%;
  animation: shimmer 1.4s infinite;
}
@keyframes shimmer {
  from { background-position: 120% 0; }
  to { background-position: -80% 0; }
}

/* ---- 重连失败 ---- */
.failed {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  background: var(--ink-1);
  z-index: 12;
}
.failed-title { font-size: 20px; font-weight: 600; font-family: var(--font-display); }
.failed-sub { font-size: 13px; color: var(--text-2); }
.failed-actions { display: flex; gap: 12px; margin-top: 14px; }
.btn-primary {
  background: var(--signal);
  border: none;
  color: #fff;
  border-radius: var(--radius-s);
  padding: 11px 26px;
  font-size: 14px;
  font-weight: 600;
  cursor: pointer;
  transition: background 0.2s;
}
.btn-primary:hover { background: #3b74f0; }
.btn-ghost {
  background: transparent;
  border: 1px solid var(--line);
  color: var(--text-2);
  border-radius: var(--radius-s);
  padding: 11px 26px;
  font-size: 14px;
  cursor: pointer;
  transition: color 0.2s, border-color 0.2s;
}
.btn-ghost:hover { color: var(--text-1); border-color: var(--text-3); }

/* ---- +N 角标磁贴 ---- */
.more-tile {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  cursor: pointer;
  background: var(--ink-2);
  transition: background 0.2s;
}
.more-tile:hover { background: var(--ink-3); }
.more-num {
  font-family: var(--font-display);
  font-size: 28px;
  font-weight: 700;
  color: var(--text-2);
}
.more-text { font-size: 12px; color: var(--text-3); }

/* ---- 抽屉（参与者/转录共用） ---- */
.drawer {
  position: fixed;
  top: 58px; right: 0; bottom: 0;
  width: 300px;
  background: var(--ink-2);
  border-left: 1px solid var(--line);
  transform: translateX(100%);
  transition: transform 0.25s cubic-bezier(0.22, 1, 0.36, 1); /* 设计文档：面板进出 ≤250ms */
  z-index: 20;
  display: flex;
  flex-direction: column;
}
.drawer.open { transform: translateX(0); }
.drawer-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 16px;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-2);
  border-bottom: 1px solid var(--line-soft);
  letter-spacing: 0.05em;
}
/* Tab 化（参与者/转录二合一） */
.drawer-tabs { display: flex; gap: 4px; }
.dtab {
  background: transparent;
  border: none;
  border-radius: 6px;
  padding: 6px 12px;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-3);
  cursor: pointer;
  transition: background 0.15s, color 0.15s;
}
.dtab:hover { color: var(--text-1); }
.dtab.active { background: var(--signal-soft); color: var(--signal); }
.drawer-close { cursor: pointer; color: var(--text-3); }
.drawer-close:hover { color: var(--text-1); }
.drawer-list { flex: 1; overflow-y: auto; padding: 10px; }
.p-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 9px 10px;
  border-radius: var(--radius-s);
}
.p-row:hover { background: var(--ink-3); }
.p-row.me { background: var(--signal-soft); }
.p-avatar {
  width: 30px; height: 30px;
  border-radius: 50%;
  background: var(--ink-4);
  display: flex; align-items: center; justify-content: center;
  font-size: 13px;
  color: var(--text-2);
  flex-shrink: 0;
}
.p-name { flex: 1; font-size: 13.5px; }
.p-ico.on { color: var(--green); }
.p-ico.off { color: var(--signal); }
.t-item { padding: 10px; border-bottom: 1px solid var(--line-soft); }
.t-head { display: flex; justify-content: space-between; margin-bottom: 4px; }
.t-speaker { font-size: 12.5px; font-weight: 600; color: var(--signal); }
.t-time { font-size: 11.5px; color: var(--text-3); font-family: var(--font-mono); }
.t-text { font-size: 13.5px; line-height: 1.6; color: var(--text-2); }
.t-empty { text-align: center; color: var(--text-3); padding: 40px 0; font-size: 13px; }

/* ---- 控制坞 ---- */
.dock-wrap {
  position: fixed;
  left: 0; right: 0; bottom: 22px;
  display: flex;
  justify-content: center;
  z-index: 30;
  pointer-events: none;
}
.dock {
  pointer-events: auto;
  display: flex;
  align-items: center;
  gap: 10px;
  background: rgba(255, 255, 255, 0.88);
  backdrop-filter: blur(16px);
  border: 1px solid var(--line);
  border-radius: 999px;
  padding: 10px 14px;
  box-shadow: var(--dock-shadow);
}
.dock-btn {
  width: 46px; height: 46px;
  border-radius: 50%;
  border: none;
  background: var(--ink-4);
  color: var(--text-1);
  display: flex; align-items: center; justify-content: center;
  cursor: pointer;
  transition: background 0.2s, transform 0.15s, color 0.2s;
}
.dock-btn:hover { background: var(--ink-3); transform: translateY(-2px); }
.dock-btn.off { background: var(--signal); color: #fff; }
.dock-btn.warn { background: var(--amber); color: #1a1405; }
.dock-btn.on { background: var(--signal-soft); color: var(--signal); border: 1px solid var(--signal); }
.dock-sep { width: 1px; height: 26px; background: var(--line); margin: 0 4px; }
.leave-btn {
  border: 1px solid var(--signal);
  background: transparent;
  color: var(--signal);
  border-radius: 999px;
  padding: 11px 20px;
  font-size: 14px;
  font-weight: 600;
  cursor: pointer;
  transition: background 0.2s, color 0.2s;
}
.leave-btn:hover { background: var(--signal-soft); }
.leave-btn.solid { background: var(--signal); color: #fff; }
.leave-btn.solid:hover { background: #3b74f0; }

/* ---- 说话高亮：谁在说话，磁贴描边给出答案 ---- */
.tile.speaking { box-shadow: 0 0 0 2px var(--green); }

/* ---- 私密会议密码门（与登录页同一语言） ---- */
.gate {
  position: fixed;
  inset: 0;
  z-index: 60;
  display: flex;
  align-items: center;
  justify-content: center;
  background:
    radial-gradient(1100px 520px at 78% -12%, rgba(37, 99, 235, 0.08), transparent 60%),
    var(--ink-1);
  padding: 20px;
}
.gate-card {
  width: 360px;
  max-width: 100%;
  background: rgba(255, 255, 255, 0.82);
  border: 1px solid var(--line);
  border-radius: var(--radius-l);
  padding: 28px 28px 22px;
  backdrop-filter: blur(14px);
  box-shadow: 0 24px 60px rgba(15, 23, 42, 0.12);
  animation: rise-in 0.25s cubic-bezier(0.22, 1, 0.36, 1) both;
}
.gate .onair-text {
  font-family: var(--font-mono);
  font-size: 11px;
  letter-spacing: 0.3em;
  color: var(--signal);
}
.gate-title {
  margin: 0;
  font-family: var(--font-display);
  font-size: 26px;
  font-weight: 700;
  letter-spacing: 0.04em;
}
.gate-sub {
  margin: 8px 0 20px;
  color: var(--text-2);
  font-size: 13px;
}
.gate-err {
  margin: 10px 0 12px;
  padding: 10px 12px;
  border-radius: var(--radius-s);
  background: var(--signal-soft);
  color: var(--signal);
  font-size: 13px;
}
.gate-back {
  display: block;
  margin: 14px auto 0;
  background: none;
  border: none;
  padding: 0;
  font-size: 13px;
  color: var(--text-3);
  cursor: pointer;
}
.gate-back:hover { color: var(--text-1); }

.gate .fi {
  width: 100%;
  background: var(--ink-1);
  border: 1px solid var(--line);
  border-radius: var(--radius-s);
  color: var(--text-1);
  padding: 13px 15px;
  font-size: 15px;
  font-family: var(--font-body);
  outline: none;
  transition: border-color 0.2s, box-shadow 0.2s;
}
.gate .fi::placeholder { color: var(--text-3); }
.gate .fi:focus {
  border-color: var(--signal);
  box-shadow: 0 0 0 3px var(--signal-soft);
}
.gate .fi.invalid { border-color: var(--signal); }
.gate .pw-wrap { position: relative; display: block; margin-bottom: 16px; }
.gate .fi.has-eye { padding-right: 46px; }
.gate .eye {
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
.gate .eye:hover { color: var(--text-1); background: var(--ink-3); }
.gate .btn {
  width: 100%;
  border: none;
  border-radius: var(--radius-s);
  padding: 13px 0;
  font-size: 15px;
  font-weight: 600;
  font-family: var(--font-body);
  cursor: pointer;
  transition: transform 0.15s, box-shadow 0.2s, background 0.2s;
}
.gate .btn:disabled { opacity: 0.4; cursor: not-allowed; }
.gate .btn-primary { background: var(--signal); color: #fff; }
.gate .btn-primary:not(:disabled):hover {
  background: #3b74f0;
  box-shadow: 0 10px 26px rgba(37, 99, 235, 0.3);
  transform: translateY(-1px);
}
.gate .spinner {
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
@keyframes spin { to { transform: rotate(360deg); } }

/* ---- 设备测试面板 ---- */
.test-sec { padding: 16px 18px; border-bottom: 1px solid var(--line-soft); }
.test-title { font-size: 13px; font-weight: 600; margin-bottom: 12px; letter-spacing: 0.04em; }
.meter.big { height: 10px; border-radius: 5px; }
.test-status { margin: 10px 0 6px; font-size: 12.5px; color: var(--amber); }
.test-status.ok { color: var(--green); }
.test-diag { font-family: var(--font-mono); font-size: 11px; color: var(--text-3); margin: 0; word-break: break-all; }
.dev-select {
  width: 100%;
  margin-bottom: 12px;
  background: var(--ink-1);
  border: 1px solid var(--line);
  border-radius: var(--radius-s);
  color: var(--text-1);
  padding: 9px 11px;
  font-size: 13px;
  font-family: var(--font-body);
  outline: none;
  cursor: pointer;
  transition: border-color 0.2s, box-shadow 0.2s;
}
.dev-select:focus { border-color: var(--signal); box-shadow: 0 0 0 3px var(--signal-soft); }
.test-hint { font-size: 12px; color: var(--text-3); margin: 0 0 10px; }
.test-btn {
  width: 100%;
  border: 1px solid var(--line);
  border-radius: var(--radius-s);
  padding: 10px 0;
  font-size: 13px;
  font-weight: 600;
  font-family: var(--font-body);
  color: var(--text-2);
  background: transparent;
  cursor: pointer;
  transition: color 0.2s, border-color 0.2s;
}
.test-btn:hover { color: var(--text-1); border-color: var(--text-3); }

/* 设计文档 §6：<1200 抽屉改底部上拉；<768 坞按钮 42px、房号 chip 只留 Mono 值 */
@media (max-width: 1199px) {
  .drawer {
    top: auto; left: 0; right: 0; bottom: 0;
    width: 100%;
    height: min(46vh, 420px);
    border-left: none;
    border-top: 1px solid var(--line);
    border-radius: var(--radius-m) var(--radius-m) 0 0;
    transform: translateY(100%);
    transition: transform 0.25s cubic-bezier(0.22, 1, 0.36, 1);
  }
  .drawer.open { transform: translateY(0); }
}

@media (max-width: 768px) {
  .dock { gap: 6px; padding: 8px 10px; }
  .dock-btn { width: 42px; height: 42px; }
  .room-chip .rc-label { display: none; }
}
</style>
