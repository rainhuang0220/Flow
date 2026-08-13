<template>
  <div class="meeting-page">
    <!-- 顶部栏 -->
    <div class="meeting-header">
      <div class="meeting-info">
        <span class="room-name">{{ room?.roomName }}</span>
        <span class="room-id">会议号: {{ roomId }}</span>
      </div>
      <div class="meeting-actions">
        <el-button
          :type="isRecording ? 'danger' : 'default'"
          @click="toggleRecording"
          size="small"
        >
          {{ isRecording ? '停止转录' : '开始转录' }}
        </el-button>
        <el-tag v-if="participants.length > 0" size="large">
          {{ participants.length + 1 }} 人在线
        </el-tag>
      </div>
    </div>

    <!-- 主内容区 -->
    <div class="meeting-content">
      <!-- 左侧：参与者列表 -->
      <div class="participants-panel">
        <div class="panel-header">
          <span>参与者 ({{ participants.length + 1 }})</span>
        </div>
        <div class="participants-list">
          <!-- 本地用户 -->
          <div class="participant-item local">
            <div class="avatar">
              <el-icon :size="24"><User /></el-icon>
            </div>
            <div class="info">
              <span class="name">{{ displayName }} (我)</span>
              <span class="status">
                <el-icon v-if="isMuted"><Mute /></el-icon>
                <el-icon v-else><Microphone /></el-icon>
                <el-icon v-if="isScreenSharing"><Monitor /></el-icon>
              </span>
            </div>
          </div>
          <!-- 远程用户 -->
          <div
            v-for="p in participants"
            :key="p.userId"
            class="participant-item"
          >
            <div class="avatar">
              <el-icon :size="24"><User /></el-icon>
            </div>
            <div class="info">
              <span class="name">{{ p.displayName }}</span>
              <span class="status">
                <el-icon v-if="p.isMuted"><Mute /></el-icon>
                <el-icon v-else><Microphone /></el-icon>
                <el-icon v-if="p.isScreenSharing"><Monitor /></el-icon>
              </span>
            </div>
          </div>
        </div>
      </div>

      <!-- 中间：共享屏幕/视频区域 -->
      <div class="main-content">
        <!-- 屏幕共享区域 -->
        <div class="screen-share-area" v-if="currentScreenShare">
          <div class="screen-preview">
            <span class="share-label">正在共享屏幕</span>
            <video ref="screenVideoRef" autoplay playsinline></video>
          </div>
        </div>

        <!-- 远程视频/音频显示 -->
        <div class="remote-streams">
          <div
            v-for="(stream, userId) in remoteStreams"
            :key="userId"
            class="remote-stream-item"
          >
            <video
              :ref="el => setVideoRef(userId, el)"
              autoplay
              playsinline
            ></video>
            <div class="remote-info">
              <span>{{ getParticipantName(userId) }}</span>
            </div>
          </div>
        </div>

        <!-- 空状态 -->
        <div class="empty-state" v-if="Object.keys(remoteStreams).length === 0 && !currentScreenShare">
          <el-icon :size="64"><Microphone /></el-icon>
          <p>等待其他人加入...</p>
          <p class="hint">会议号: {{ roomId }}</p>
        </div>
      </div>

      <!-- 右侧：转录面板 -->
      <div class="transcription-panel" v-if="showTranscription">
        <div class="panel-header">
          <span>会议转录</span>
          <el-button size="small" @click="showTranscription = false">
            <el-icon><Close /></el-icon>
          </el-button>
        </div>
        <div class="transcription-list" ref="transcriptionListRef">
          <div
            v-for="(item, index) in transcriptions"
            :key="index"
            class="transcription-item"
          >
            <div class="transcription-header">
              <span class="speaker">{{ item.speaker }}</span>
              <span class="time">{{ item.timestamp }}</span>
            </div>
            <div class="transcription-content">{{ item.text }}</div>
          </div>
          <div v-if="transcriptions.length === 0" class="empty-transcription">
            暂无转录内容
          </div>
        </div>
      </div>
    </div>

    <!-- 底部控制栏 -->
    <div class="meeting-controls">
      <div class="control-group">
        <el-tooltip :content="isMuted ? '取消静音' : '静音'">
          <el-button
            :type="isMuted ? 'danger' : 'default'"
            circle
            size="large"
            @click="toggleMute"
          >
            <el-icon v-if="isMuted" :size="24"><Mute /></el-icon>
            <el-icon v-else :size="24"><Microphone /></el-icon>
          </el-button>
        </el-tooltip>

        <el-tooltip content="屏幕共享">
          <el-button
            :type="isScreenSharing ? 'warning' : 'default'"
            circle
            size="large"
            @click="toggleScreenShare"
            :disabled="isScreenSharing"
          >
            <el-icon :size="24"><Monitor /></el-icon>
          </el-button>
        </el-tooltip>

        <el-tooltip content="查看转录">
          <el-button
            :type="showTranscription ? 'primary' : 'default'"
            circle
            size="large"
            @click="showTranscription = !showTranscription"
          >
            <el-icon :size="24"><Document /></el-icon>
          </el-button>
        </el-tooltip>
      </div>

      <div class="control-group">
        <el-button type="danger" @click="leaveMeeting">
          离开会议
        </el-button>
        <el-button
          v-if="isHost"
          type="danger"
          @click="endMeeting"
        >
          结束会议
        </el-button>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, onMounted, onUnmounted, watch, nextTick } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import { useMeetingStore } from '@/stores/meeting'
import { useAuthStore } from '@/stores/auth'
import { SFUClient } from '@/utils/sfu-client'

const route = useRoute()
const router = useRouter()
const meetingStore = useMeetingStore()
const authStore = useAuthStore()

const roomId = ref(route.params.roomId)
const room = ref(null)
const displayName = ref('')
const joinToken = ref('')
const participantId = ref(null)
const isHost = ref(false)

// 免登录（游客）模式：/meeting/:roomId?guest=1&name=xxx
// 跳过 backend（房间信息/ joinToken），直连 SFU 协议 v1
const isGuest = route.query.guest === '1'
const guestName = typeof route.query.name === 'string' ? route.query.name.trim() : ''

const participants = ref([])
const remoteStreams = ref({})
const videoRefs = ref({})

const isMuted = ref(false)
const isScreenSharing = ref(false)
const currentScreenShare = ref(null)
const screenStream = ref(null)

const showTranscription = ref(false)
const transcriptions = ref([])
const isRecording = ref(false)

const screenVideoRef = ref(null)
const transcriptionListRef = ref(null)

let sfuClient = null
let audioContext = null
let transcriptionAudioChunks = []

const FLASK_SERVICE_URL = 'http://localhost:5000'

onMounted(async () => {
  authStore.initAuth()
  await initMeeting()
})

onUnmounted(() => {
  cleanup()
})

async function initMeeting() {
  try {
    if (isGuest) {
      // 免登录模式：不进 backend，房间由 SFU 按需自动创建
      displayName.value = guestName || '游客'
      room.value = { id: roomId.value, roomName: `会议 ${roomId.value}`, isRecording: 0 }
      await initSFUClient()
      return
    }

    // 获取会议室信息
    room.value = await meetingStore.getRoom(roomId.value)
    isHost.value = authStore.userId === room.value?.hostId
    displayName.value = authStore.displayName || '游客'

    // 加入会议
    const joinResult = await meetingStore.joinRoom(
      roomId.value,
      displayName.value
    )
    joinToken.value = joinResult.joinToken
    participantId.value = joinResult.participantId
    if (joinResult.displayName) {
      displayName.value = joinResult.displayName
    }

    // 初始化 SFU Client
    await initSFUClient()

    // 获取历史转录
    if (room.value?.isRecording) {
      await loadTranscriptions()
    }
  } catch (e) {
    ElMessage.error(e.message || '加入会议失败')
    router.push('/')
  }
}

async function initSFUClient() {
  sfuClient = new SFUClient({
    roomId: roomId.value,
    name: displayName.value,
    // sfuUrl 缺省走同源 /sfu/ws（vite 代理到 SFU）

    onJoined: async (data) => {
      console.log('Joined SFU room:', data)
      meetingStore.isConnected = true

      // 初始化本地流并通过唯一 PC 发布
      try {
        await sfuClient.initLocalStream(false, true)
        await sfuClient.publish()

        // 开始音频录制用于转录
        if (room.value?.isRecording) {
          startAudioRecording(sfuClient.localStream)
        }
      } catch (e) {
        console.error('Failed to get local stream:', e)
        ElMessage.warning('无法获取麦克风，请检查权限设置')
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
      ElMessage.info(`${data.name} 加入了会议`)
    },

    onPeerLeft: (peerId) => {
      console.log('Peer left:', peerId)
      const p = participants.value.find(p => p.userId === peerId)
      if (p) {
        ElMessage.info(`${p.displayName} 离开了会议`)
      }
      participants.value = participants.value.filter(p => p.userId !== peerId)
      delete remoteStreams.value[peerId]
    },

    onRemoteStream: (peerId, stream) => {
      console.log('Remote stream from:', peerId)
      remoteStreams.value[peerId] = stream
      nextTick(() => {
        const videoEl = videoRefs.value[peerId]
        if (videoEl) {
          videoEl.srcObject = stream
        }
      })
    },

    onMessage: (from, data) => {
      if (data.type === 'chat') {
        ElMessage.info(`${from}: ${data.message}`)
      }
    },

    onError: (error) => {
      console.error('SFU Error:', error)
      ElMessage.error('连接错误')
    },

    onLeft: () => {
      console.log('Left SFU room')
      meetingStore.isConnected = false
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
    ElMessage.error('屏幕共享失败')
  }
}

async function stopScreenShare() {
  if (screenStream.value) {
    screenStream.value.getTracks().forEach(track => track.stop())
  }
  screenStream.value = null
  currentScreenShare.value = null
  isScreenSharing.value = false

  // 通知其他人停止屏幕共享
  sfuClient?.broadcast('screen-share-stop', {})

  // 恢复摄像头
  try {
    await sfuClient.stopScreenShare()
  } catch (e) {
    console.error('Failed to stop screen share:', e)
  }
}

async function toggleRecording() {
  if (isGuest) {
    ElMessage.info('免登录模式暂不支持转录（需启动后端服务）')
    return
  }
  if (isRecording.value) {
    stopRecording()
  } else {
    await startRecording()
  }
}

async function startRecording() {
  isRecording.value = true
  room.value.isRecording = 1
  ElMessage.success('开始转录')
}

function stopRecording() {
  isRecording.value = false
  room.value.isRecording = 0
  ElMessage.success('停止转录')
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
    await ElMessageBox.confirm('确定要离开会议吗？', '提示', {
      confirmButtonText: '确定',
      cancelButtonText: '取消',
      type: 'warning'
    })
  } catch {
    return
  }

  cleanup()
  router.push('/')
}

async function endMeeting() {
  try {
    await ElMessageBox.confirm('确定要结束会议吗？所有人将被踢出。', '警告', {
      confirmButtonText: '确定结束',
      cancelButtonText: '取消',
      type: 'error'
    })
  } catch {
    return
  }

  try {
    await meetingStore.endMeeting(roomId.value)
    ElMessage.success('会议已结束')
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

  sfuClient?.disconnect()
  meetingStore.reset()
}
</script>

<style scoped>
.meeting-page {
  width: 100%;
  height: 100vh;
  display: flex;
  flex-direction: column;
  background: #1a1a2e;
  color: white;
}

.meeting-header {
  height: 60px;
  padding: 0 20px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  background: #16213e;
  border-bottom: 1px solid #0f3460;
}

.meeting-info {
  display: flex;
  align-items: center;
  gap: 16px;
}

.room-name {
  font-size: 18px;
  font-weight: 600;
}

.room-id {
  font-size: 14px;
  color: #888;
}

.meeting-actions {
  display: flex;
  align-items: center;
  gap: 12px;
}

.meeting-content {
  flex: 1;
  display: flex;
  overflow: hidden;
}

.participants-panel {
  width: 240px;
  background: #16213e;
  border-right: 1px solid #0f3460;
  display: flex;
  flex-direction: column;
}

.panel-header {
  padding: 16px;
  font-weight: 600;
  border-bottom: 1px solid #0f3460;
}

.participants-list {
  flex: 1;
  overflow-y: auto;
  padding: 8px;
}

.participant-item {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px;
  border-radius: 8px;
  margin-bottom: 4px;
}

.participant-item:hover {
  background: rgba(255, 255, 255, 0.05);
}

.participant-item.local {
  background: rgba(102, 126, 234, 0.2);
}

.avatar {
  width: 40px;
  height: 40px;
  border-radius: 50%;
  background: #0f3460;
  display: flex;
  align-items: center;
  justify-content: center;
}

.participant-item .info {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.participant-item .name {
  font-size: 14px;
}

.participant-item .status {
  display: flex;
  gap: 8px;
  font-size: 12px;
  color: #888;
}

.main-content {
  flex: 1;
  padding: 20px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.screen-share-area {
  position: relative;
  background: #0a0a0a;
  border-radius: 12px;
  overflow: hidden;
}

.screen-preview {
  position: relative;
}

.screen-preview video {
  width: 100%;
  max-height: 400px;
  object-fit: contain;
}

.share-label {
  position: absolute;
  top: 12px;
  left: 12px;
  background: rgba(255, 69, 58, 0.9);
  padding: 4px 12px;
  border-radius: 4px;
  font-size: 12px;
  z-index: 10;
}

.remote-streams {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(300px, 1fr));
  gap: 16px;
}

.remote-stream-item {
  position: relative;
  background: #16213e;
  border-radius: 12px;
  overflow: hidden;
  aspect-ratio: 16/9;
}

.remote-stream-item video {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.remote-info {
  position: absolute;
  bottom: 0;
  left: 0;
  right: 0;
  padding: 8px 12px;
  background: linear-gradient(transparent, rgba(0, 0, 0, 0.8));
  font-size: 12px;
}

.empty-state {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  color: #666;
}

.empty-state p {
  margin-top: 16px;
}

.empty-state .hint {
  font-size: 14px;
  margin-top: 8px;
}

.transcription-panel {
  width: 320px;
  background: #16213e;
  border-left: 1px solid #0f3460;
  display: flex;
  flex-direction: column;
}

.transcription-panel .panel-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
}

.transcription-list {
  flex: 1;
  overflow-y: auto;
  padding: 12px;
}

.transcription-item {
  margin-bottom: 16px;
  padding-bottom: 16px;
  border-bottom: 1px solid #0f3460;
}

.transcription-item:last-child {
  border-bottom: none;
}

.transcription-header {
  display: flex;
  justify-content: space-between;
  margin-bottom: 4px;
}

.transcription-header .speaker {
  font-weight: 600;
  color: #667eea;
}

.transcription-header .time {
  font-size: 12px;
  color: #666;
}

.transcription-content {
  font-size: 14px;
  line-height: 1.6;
  color: #ccc;
}

.empty-transcription {
  text-align: center;
  color: #666;
  padding: 40px 0;
}

.meeting-controls {
  height: 80px;
  padding: 0 20px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  background: #16213e;
  border-top: 1px solid #0f3460;
}

.control-group {
  display: flex;
  gap: 12px;
  align-items: center;
}
</style>
