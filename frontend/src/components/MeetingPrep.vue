<template>
  <div
    class="prep-overlay"
    role="presentation"
    @click.self="onCancel"
  >
    <div
      ref="cardRef"
      class="mp-card"
      role="dialog"
      aria-modal="true"
      aria-labelledby="mp-title"
      aria-describedby="mp-desc"
      tabindex="-1"
    >
      <header class="mp-head">
        <h2 id="mp-title">会议准备</h2>
        <p class="mp-room">{{ roomTitle }}</p>
        <p id="mp-desc" class="mp-meta">
          <time :datetime="roomIso">{{ whenText }}</time>
          <span v-if="statusText" class="mp-dot" aria-hidden="true">·</span>
          <span v-if="statusText">{{ statusText }}</span>
        </p>
        <p class="mp-who">当前身份：{{ who }}</p>
      </header>

      <label class="mp-check">
        <input v-model="companion" type="checkbox">
        <span>
          <strong>同屋参会，仅看共享</strong>
          <small>与他人同处一室时勾选。不测试本机麦克风与扬声器，入会后只收看共享画面{{ shareAudioNote }}</small>
        </span>
      </label>

      <p class="mp-note">入会后默认关闭麦克风，需发言时再在会中打开。</p>

      <div class="mp-health">
        <div class="mp-row">
          <span class="mp-label" id="mp-health-label">连接检查</span>
          <button type="button" class="mp-btn mp-btn-ghost" :disabled="healthBusy" @click="checkHealth">
            {{ healthBusy ? '检查中…' : '检查' }}
          </button>
        </div>
        <p class="mp-health-out" role="status" aria-live="polite" aria-labelledby="mp-health-label">
          {{ healthText }}
        </p>
      </div>

      <fieldset class="mp-io" :disabled="companion">
        <legend>本机音频</legend>
        <p v-if="!canEnumerate" class="mp-warn">当前环境没有音频设备接口，无法选择或试听设备。</p>

        <label class="mp-field">
          <span class="mp-label" for="mp-mic">麦克风</span>
          <select id="mp-mic" :value="micSelectValue" :disabled="!canEnumerate" @change="onMicChange">
            <option :value="FOLLOW_DEFAULT_ID">跟随系统默认</option>
            <option v-for="(d, i) in micOptions" :key="d.deviceId" :value="d.deviceId">
              {{ micLabel(d, i) }}
            </option>
          </select>
        </label>

        <div class="mp-tools">
          <button
            type="button"
            class="mp-btn"
            :disabled="!canMicTest || recording"
            @click="startMicTest"
          >测试麦克风（最多 5 秒）</button>
          <button
            type="button"
            class="mp-btn mp-btn-ghost"
            :disabled="!recording"
            @click="stopMicTest"
          >停止</button>
        </div>
        <p v-if="recording" class="mp-live" role="status" aria-live="polite">正在试听 {{ remain }} 秒，不会自动播放回放。</p>
        <p v-if="micMsg" class="mp-warn" role="alert">{{ micMsg }}</p>
        <audio
          v-if="replayUrl"
          :key="replayUrl"
          ref="replayRef"
          class="mp-replay"
          :controls="replayReady"
          preload="metadata"
          :src="replayUrl"
        >麦克风试听回放</audio>

        <label class="mp-field">
          <span class="mp-label" for="mp-out">扬声器</span>
          <select
            id="mp-out"
            :value="outputId || FOLLOW_DEFAULT_ID"
            :disabled="!canSelectOutput"
            @change="onOutputChange"
          >
            <option :value="FOLLOW_DEFAULT_ID">跟随系统默认</option>
            <option v-for="(d, i) in outOptions" :key="d.deviceId" :value="d.deviceId">
              {{ outLabel(d, i) }}
            </option>
          </select>
        </label>
        <p v-if="!canSelectOutput && canEnumerate" class="mp-hint">此浏览器不能指定输出设备，将使用系统默认扬声器。</p>
        <div class="mp-tools">
          <button type="button" class="mp-btn" :disabled="!canTone" @click="playTone('left')">左声道轻音</button>
          <button type="button" class="mp-btn" :disabled="!canTone" @click="playTone('right')">右声道轻音</button>
        </div>
        <p v-if="outMsg" class="mp-warn" role="alert">{{ outMsg }}</p>

        <fieldset class="mp-profile" :disabled="companion">
          <legend class="mp-label">收音</legend>
          <label><input v-model="audioProfile" type="radio" value="standard"> 标准</label>
          <label><input v-model="audioProfile" type="radio" value="denoise"> 增强降噪</label>
        </fieldset>
      </fieldset>

      <footer class="mp-foot">
        <button type="button" class="mp-btn mp-btn-ghost" @click="onCancel">取消</button>
        <button
          type="button"
          class="mp-btn mp-btn-primary"
          :disabled="!canEnter"
          @click="onEnter"
        >{{ enterLabel }}</button>
      </footer>
      <p v-if="!due" class="mp-hint">未到入会时间，暂不能进入。</p>
      <p v-else-if="busy" class="mp-hint">正在处理，请稍候。</p>
    </div>
  </div>
</template>

<script setup>
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'

import { FOLLOW_DEFAULT_ID, SCREEN_SHARE_AUDIO, audioCaptureConstraints, createMicGeneration, isExplicitDevice, loadAudioProfile, loadMicPreference, memoryStorage, micSwitchFailure, saveAudioProfile, saveMicPreference, settingsDeviceId } from '@/utils/mic-preference.js'

const props = defineProps({
  room: { type: Object, default: () => ({}) },
  displayName: { type: String, default: '' },
  due: { type: Boolean, default: true },
  busy: { type: Boolean, default: false },
  initialCompanion: Boolean
})

const emit = defineEmits(['enter', 'cancel'])

function stopTrack(track) {
  try { track?.stop?.() } catch { /* already stopped */ }
}

const storage = typeof localStorage !== 'undefined' ? localStorage : memoryStorage()
const micGen = createMicGeneration()
const healthGen = createMicGeneration()
const toneGen = createMicGeneration()
const sinkGen = createMicGeneration()

const cardRef = ref(null)
const replayRef = ref(null)
const companion = ref(props.initialCompanion)
const pref = ref(loadMicPreference(storage))
const audioProfile = ref(loadAudioProfile(storage))
const mics = ref([])
const outs = ref([])
const outputId = ref('')
const recording = ref(false)
const remain = ref(5)
const replayUrl = ref('')
const replayReady = ref(false)
let sinkQueue = Promise.resolve()
const micMsg = ref('')
const outMsg = ref('')
const healthText = ref('尚未检查。这里只测试会议服务是否响应。')
const healthBusy = ref(false)

let liveStream = null
let recorder = null
let recTimer = 0
let tickTimer = 0
let healthAbort = null
let toneCtx = null
let toneOsc = null
let replayObjectUrl = ''

const canEnumerate = typeof navigator !== 'undefined' && !!navigator.mediaDevices?.enumerateDevices
const canGetUserMedia = typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia
const canRecord = typeof MediaRecorder !== 'undefined'
const AudioCtx = typeof window !== 'undefined' && (window.AudioContext || window.webkitAudioContext)
const canSink = typeof HTMLMediaElement !== 'undefined' && typeof HTMLMediaElement.prototype.setSinkId === 'function'

const roomTitle = computed(() => props.room?.roomName || '未命名会议室')
const who = computed(() => (props.displayName || '').trim() || '未登录')
const due = computed(() => props.due !== false)
const canEnter = computed(() => due.value && !props.busy)
const canSelectOutput = computed(() => canEnumerate && canSink && !companion.value)
const canMicTest = computed(() => canGetUserMedia && canRecord && !companion.value)
const canTone = computed(() => !!AudioCtx && !companion.value)
const micSelectValue = computed(() => (
  pref.value.mode === 'explicit' && isExplicitDevice(pref.value.deviceId)
    ? pref.value.deviceId
    : FOLLOW_DEFAULT_ID
))
const micOptions = computed(() => withMissing(mics.value, pref.value.mode === 'explicit' ? pref.value : null, 'audioinput'))
const outOptions = computed(() => withMissing(outs.value, isExplicitDevice(outputId.value) ? { deviceId: outputId.value, label: '' } : null, 'audiooutput'))
const shareAudioNote = computed(() => (SCREEN_SHARE_AUDIO ? '' : '；共享声音不会从本机采集。'))
const enterLabel = computed(() => {
  if (props.busy) return '请稍候'
  return companion.value ? '进入（仅看共享）' : '进入会议室'
})
const whenText = computed(() => {
  const t = Number(props.room?.scheduledAt)
  if (!Number.isFinite(t) || t <= 0) return '即时会议'
  try {
    return new Intl.DateTimeFormat('zh-CN', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    }).format(new Date(t))
  } catch {
    return '即时会议'
  }
})
const roomIso = computed(() => {
  const t = Number(props.room?.scheduledAt)
  if (!Number.isFinite(t) || t <= 0) return ''
  try { return new Date(t).toISOString() } catch { return '' }
})
const statusText = computed(() => {
  const s = String(props.room?.status || '').trim()
  const map = { 0:'已结束', 1:'进行中', 2:'已预定', scheduled: '已排期', live: '进行中', open: '进行中', ended: '已结束', closed: '已结束', cancelled: '已取消' }
  return map[s] || s
})

watch(audioProfile, (v) => {
  audioProfile.value = saveAudioProfile(storage, v)
})

watch(companion, (on) => {
  if (on) releaseMedia()
})

function withMissing(list, wanted, kind) {
  const rows = list.filter((d) => isExplicitDevice(d.deviceId) && d.kind === kind)
  if (wanted?.deviceId && isExplicitDevice(wanted.deviceId) && !rows.some((d) => d.deviceId === wanted.deviceId)) {
    return [{ deviceId: wanted.deviceId, label: wanted.label || (kind === 'audioinput' ? '上次选择的麦克风' : '上次选择的扬声器'), kind }, ...rows]
  }
  return rows
}

function micLabel(d, i) {
  return d.label || `麦克风 ${i + 1}`
}

function outLabel(d, i) {
  return d.label || `扬声器 ${i + 1}`
}

function recorderMime() {
  const types = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg']
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') return ''
  return types.find((t) => MediaRecorder.isTypeSupported(t)) || ''
}

function describeMicError(err) {
  const name = err?.name || ''
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') return '请在地址栏的网站权限中允许使用麦克风，再点测试。也可以直接闭麦入会。'
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') return '未检测到麦克风'
  if (name === 'NotReadableError' || name === 'TrackStartError') return '请关闭占用麦克风的应用或选择其他设备，也可以直接闭麦入会。'
  if (name === 'OverconstrainedError' || name === 'ConstraintNotSatisfiedError') return '无法打开所选麦克风'
  if (name === 'SecurityError' || name === 'NotSupportedError') return '当前页面无法使用麦克风'
  if (err?.code === 'mic_mismatch') return err.message
  if (name === 'AbortError') return ''
  return err?.message ? `麦克风不可用：${err.message}` : '麦克风不可用'
}

async function listDevices() {
  if (!canEnumerate) return
  try {
    const all = await navigator.mediaDevices.enumerateDevices()
    mics.value = all.filter((d) => d.kind === 'audioinput' && d.deviceId)
    outs.value = all.filter((d) => d.kind === 'audiooutput' && d.deviceId)
  } catch {
    mics.value = []
    outs.value = []
  }
}

function onMicChange(e) {
  releaseMedia()
  const id = e.target.value
  const hit = micOptions.value.find((d) => d.deviceId === id)
  if (isExplicitDevice(id)) {
    pref.value = saveMicPreference(storage, { mode: 'explicit', deviceId: id, label: hit?.label || '' })
  } else {
    pref.value = saveMicPreference(storage, { mode: 'default', deviceId: '', label: '' })
  }
}

async function onOutputChange(e) {
  stopTone()
  replayRef.value?.pause()
  const id = e.target.value
  outputId.value = isExplicitDevice(id) ? id : ''
  outMsg.value = ''
  await applySink(replayRef.value, outputId.value)
}

function applySink(el, id) {
  if (!el) return
  const token = sinkGen.issue()
  const current = () => sinkGen.current(token) && el === replayRef.value
  // setSinkId cannot be cancelled. A late resolve changes the physical
  // route, so serialize calls and only unlock playback after the last one.
  replayReady.value = false
  el.muted = true
  sinkQueue = sinkQueue.then(async () => {
    if (!current()) return
    try {
      if (typeof el.setSinkId === 'function') await el.setSinkId(isExplicitDevice(id) ? id : '')
      else if (isExplicitDevice(id)) throw new Error('Unsupported output')
      if (!current()) return
      el.muted = false
      replayReady.value = true
    } catch {
      if (current()) outMsg.value = '无法切换到所选扬声器'
    }
  })
  return sinkQueue
}

function clearReplay() {
  sinkGen.issue()
  sinkQueue = Promise.resolve()
  replayReady.value = false
  const el = replayRef.value
  if (el) {
    try { el.pause() } catch { /* ignore */ }
    el.removeAttribute('src')
    try { el.load() } catch { /* ignore */ }
  }
  if (replayObjectUrl) {
    try { URL.revokeObjectURL(replayObjectUrl) } catch { /* ignore */ }
    replayObjectUrl = ''
  }
  replayUrl.value = ''
}

function stopLiveTracks() {
  if (!liveStream) return
  liveStream.getTracks().forEach(stopTrack)
  liveStream = null
}

function stopRecorder() {
  if (recTimer) {
    clearTimeout(recTimer)
    recTimer = 0
  }
  if (tickTimer) {
    clearInterval(tickTimer)
    tickTimer = 0
  }
  recording.value = false
  if (recorder && recorder.state !== 'inactive') {
    try { recorder.stop() } catch { /* ignore */ }
  }
  recorder = null
}

function stopTone() {
  toneGen.issue()
  if (toneOsc) {
    try { toneOsc.stop() } catch { /* ignore */ }
    toneOsc = null
  }
  if (toneCtx) {
    const ctx = toneCtx
    toneCtx = null
    ctx.close?.().catch(() => {})
  }
}

function releaseMedia() {
  micGen.issue()
  stopRecorder()
  stopLiveTracks()
  stopTone()
  clearReplay()
}

function releaseAll() {
  if (healthAbort) {
    try { healthAbort.abort() } catch { /* ignore */ }
    healthAbort = null
  }
  healthGen.issue()
  healthBusy.value = false
  releaseMedia()
}

async function startMicTest() {
  if (!canMicTest.value || recording.value) return
  const token = micGen.issue()
  stopRecorder()
  stopLiveTracks()
  clearReplay()
  micMsg.value = ''
  remain.value = 5

  if (!canGetUserMedia) {
    micMsg.value = '当前环境不支持打开麦克风'
    return
  }
  if (!canRecord) {
    micMsg.value = '当前浏览器不支持麦克风试听'
    return
  }

  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: audioCaptureConstraints(pref.value, audioProfile.value),
      video: false
    })
    if (!micGen.current(token)) {
      stream.getTracks().forEach(stopTrack)
      return
    }
    liveStream = stream
    await listDevices()
    if (!micGen.current(token)) return

    const track = stream.getAudioTracks()[0]
    if (!track) {
      throw Object.assign(new Error('未检测到麦克风'), { name: 'NotFoundError' })
    }
    if (pref.value.mode === 'explicit' && isExplicitDevice(pref.value.deviceId)) {
      const opened = settingsDeviceId(track)
      if (opened !== pref.value.deviceId) {
        const current = mics.value.find((d) => d.deviceId === opened)
        throw Object.assign(new Error(micSwitchFailure(pref.value.label, current?.label || track.label)), { code: 'mic_mismatch' })
      }
    }

    const mime = recorderMime()
    const rec = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream)
    const chunks = []
    recorder = rec
    rec.ondataavailable = (ev) => {
      if (ev.data && ev.data.size) chunks.push(ev.data)
    }
    rec.onerror = () => {
      if (!micGen.current(token)) return
      micMsg.value = '试听录音失败'
      stopRecorder()
      stopLiveTracks()
    }
    rec.onstop = () => {
      if (!micGen.current(token)) return
      stopLiveTracks()
      recording.value = false
      if (recTimer) {
        clearTimeout(recTimer)
        recTimer = 0
      }
      if (tickTimer) {
        clearInterval(tickTimer)
        tickTimer = 0
      }
      if (!micGen.current(token)) return
      const blob = new Blob(chunks, { type: rec.mimeType || mime || 'audio/webm' })
      if (!blob.size) {
        micMsg.value = '没有录到声音'
        return
      }
      clearReplay()
      replayObjectUrl = URL.createObjectURL(blob)
      replayUrl.value = replayObjectUrl
      nextTick(() => applySink(replayRef.value, outputId.value))
    }
    rec.start(250)
    recording.value = true
    recTimer = window.setTimeout(() => {
      if (micGen.current(token)) stopMicTest()
    }, 5000)
    tickTimer = window.setInterval(() => {
      if (!micGen.current(token)) return
      remain.value = Math.max(0, remain.value - 1)
    }, 1000)
  } catch (err) {
    if (!micGen.current(token)) return
    stopLiveTracks()
    recording.value = false
    if (!micGen.current(token)) return
    micMsg.value = describeMicError(err)
  }
}

function stopMicTest() {
  if (recorder && recorder.state === 'recording') {
    try { recorder.requestData?.() } catch { /* ignore */ }
    try { recorder.stop() } catch { /* ignore */ }
  } else {
    stopRecorder()
    stopLiveTracks()
  }
}

async function playTone(side) {
  if (!canTone.value) {
    outMsg.value = '当前环境不支持试音'
    return
  }
  stopTone()
  const token = toneGen.issue()
  outMsg.value = ''
  const ctx = new AudioCtx()
  toneCtx = ctx
  try {
    if (ctx.state === 'suspended') await ctx.resume()
    if (!toneGen.current(token)) {
      ctx.close?.().catch(() => {})
      return
    }
    const sink = isExplicitDevice(outputId.value) ? outputId.value : ''
    if (sink && typeof ctx.setSinkId !== 'function') {
      outMsg.value = '此浏览器不能把测试音送到所选设备，已取消试音'
      stopTone()
      return
    }
    if (sink) {
      try {
        await ctx.setSinkId(sink)
      } catch {
        if (!toneGen.current(token)) return
        outMsg.value = '无法切换到所选扬声器'
        stopTone()
        return
      }
    }
    if (!toneGen.current(token)) {
      ctx.close?.().catch(() => {})
      return
    }
    const osc = ctx.createOscillator()
    const gain = ctx.createGain()
    const pan = ctx.createStereoPanner ? ctx.createStereoPanner() : null
    osc.type = 'sine'
    osc.frequency.value = side === 'left' ? 392 : 523.25
    gain.gain.value = 0.035
    if (!pan || ctx.destination.maxChannelCount < 2) outMsg.value = '当前设备可能只支持单声道'
    if (pan) pan.pan.value = side === 'left' ? -1 : 1
    osc.connect(gain)
    if (pan) gain.connect(pan).connect(ctx.destination)
    else gain.connect(ctx.destination)
    toneOsc = osc
    const done = () => {
      if (!toneGen.current(token)) return
      toneOsc = null
      if (toneCtx === ctx) {
        toneCtx = null
        ctx.close?.().catch(() => {})
      }
    }
    osc.onended = done
    osc.start()
    osc.stop(ctx.currentTime + 0.55)
  } catch {
    if (!toneGen.current(token)) return
    outMsg.value = '无法播放试音'
    ctx.close?.().catch(() => {})
    if (toneCtx === ctx) toneCtx = null
  }
}

async function checkHealth() {
  const token = healthGen.issue()
  if (healthAbort) {
    try { healthAbort.abort() } catch { /* ignore */ }
  }
  healthAbort = typeof AbortController !== 'undefined' ? new AbortController() : null
  const abort = healthAbort
  const timeout = setTimeout(() => abort?.abort(), 5000)
  healthBusy.value = true
  healthText.value = '正在检查…'
  try {
    const res = await fetch('/sfu/health', {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      signal: healthAbort?.signal
    })
    if (!healthGen.current(token)) return
    healthText.value = `服务响应 ${res.status}。这不表示麦克风或扬声器可用。`
  } catch (err) {
    if (!healthGen.current(token)) return
    if (err?.name === 'AbortError') { healthText.value = '会议服务响应超时，请重试'; return }
    healthText.value = '连接检查失败（网络错误）。这不表示本机音频状态。'
  } finally {
    clearTimeout(timeout)
    if (healthGen.current(token)) healthBusy.value = false
  }
}

function enterPayload() {
  return {
    companion: !!companion.value,
    outputId: companion.value ? '' : (isExplicitDevice(outputId.value) ? outputId.value : '')
  }
}

function onEnter() {
  if (!canEnter.value) return
  releaseAll()
  emit('enter', enterPayload())
}

function onCancel() {
  releaseAll()
  emit('cancel')
}

function onKey(e) {
  if (e.key === 'Escape') {
    e.preventDefault()
    onCancel()
  }
}

function onVis() {
  if (typeof document !== 'undefined' && document.hidden) releaseMedia()
}

async function onDeviceChange() {
  await listDevices()
  if (outputId.value && !outs.value.some(d => d.deviceId === outputId.value)) {
    stopTone()
    clearReplay()
    outMsg.value = '所选扬声器已断开，请重选后再试听'
  }
}

onMounted(() => {
  pref.value = loadMicPreference(storage)
  audioProfile.value = loadAudioProfile(storage)
  listDevices()
  document.addEventListener('visibilitychange', onVis)
  window.addEventListener('pagehide', releaseMedia)
  window.addEventListener('keydown', onKey)
  navigator.mediaDevices?.addEventListener?.('devicechange', onDeviceChange)
  cardRef.value?.focus()
})

onUnmounted(() => {
  document.removeEventListener('visibilitychange', onVis)
  window.removeEventListener('pagehide', releaseMedia)
  window.removeEventListener('keydown', onKey)
  navigator.mediaDevices?.removeEventListener?.('devicechange', onDeviceChange)
  releaseAll()
})
</script>

<style scoped>
.prep-overlay {
  position: fixed;
  inset: 0;
  z-index: 80;
  display: grid;
  place-items: center;
  grid-template-columns: minmax(0, 1fr);
  padding: max(0.6rem, env(safe-area-inset-top)) 0.65rem max(0.6rem, env(safe-area-inset-bottom));
  background: color-mix(in srgb, var(--mp-overlay, #1a1612) 46%, transparent);
  font-family: var(--font-sans, ui-sans-serif, system-ui, "PingFang SC", "Hiragino Sans GB", "Noto Sans SC", sans-serif);
  color: var(--text, #1a1612);
}
.mp-card {
  width: min(26.5rem, 100%);
  max-height: min(94dvh, 820px);
  overflow: auto;
  -webkit-overflow-scrolling: touch;
  box-sizing: border-box;
  padding: 1rem 1.05rem 0.95rem;
  border: 1px solid var(--border, #e4ddd3);
  border-radius: 14px;
  background: var(--surface, #fbfaf6);
  box-shadow: 0 18px 50px color-mix(in srgb, #1a1612 22%, transparent);
  outline: none;
}
.mp-head { margin-bottom: 0.7rem; }
.mp-head h2 {
  margin: 0;
  font-size: 1.05rem;
  font-weight: 650;
  letter-spacing: 0.01em;
}
.mp-room {
  margin: 0.28rem 0 0;
  font-size: 0.95rem;
  font-weight: 600;
}
.mp-meta, .mp-who, .mp-note, .mp-hint, .mp-health-out, .mp-live, .mp-warn {
  margin: 0.22rem 0 0;
  font-size: 0.78rem;
  line-height: 1.45;
  color: var(--muted, #5e574f);
}
.mp-check {
  display: flex;
  gap: 0.55rem;
  align-items: flex-start;
  margin: 0.15rem 0 0.55rem;
  padding: 0.55rem 0.6rem;
  border: 1px solid var(--border, #e4ddd3);
  border-radius: 10px;
  background: color-mix(in srgb, var(--surface, #fbfaf6) 88%, #d7efe8);
}
.mp-check input {
  margin: 0.2rem 0 0;
  inline-size: 1.05rem;
  block-size: 1.05rem;
  accent-color: var(--accent, #0e6b5c);
}
.mp-check strong { display: block; font-size: 0.86rem; }
.mp-check small {
  display: block;
  margin-top: 0.15rem;
  color: var(--muted, #5e574f);
  font-size: 0.74rem;
  line-height: 1.4;
}
.mp-health, .mp-io {
  margin: 0.55rem 0 0;
  padding: 0.55rem 0.6rem 0.65rem;
  border: 1px solid var(--border, #e4ddd3);
  border-radius: 10px;
}
.mp-io { min-width: 0; }
.mp-io legend, .mp-profile legend, .mp-label {
  font-size: 0.72rem;
  font-weight: 650;
  letter-spacing: 0.04em;
  text-transform: none;
  color: var(--muted, #5e574f);
}
.mp-row, .mp-tools, .mp-foot, .mp-profile {
  display: flex;
  gap: 0.45rem;
  align-items: center;
  flex-wrap: wrap;
}
.mp-row { justify-content: space-between; }
.mp-field {
  display: flex;
  flex-direction: column;
  gap: 0.28rem;
  margin: 0.5rem 0 0.35rem;
}
.mp-field select, .mp-replay {
  width: 100%;
  min-height: 2.25rem;
  border: 1px solid var(--border, #d9d1c7);
  border-radius: 8px;
  background: #fff;
  color: inherit;
  font: inherit;
  font-size: 0.86rem;
}
.mp-field select { padding: 0.35rem 0.45rem; }
.mp-replay { margin-top: 0.35rem; }
.mp-btn {
  min-height: 2.25rem;
  padding: 0.35rem 0.7rem;
  border: 1px solid var(--border, #d9d1c7);
  border-radius: 8px;
  background: #fff;
  color: inherit;
  font: inherit;
  font-size: 0.82rem;
  cursor: pointer;
}
.mp-btn-primary {
  border-color: var(--accent, #0e6b5c);
  background: var(--accent, #0e6b5c);
  color: #f7fffc;
  font-weight: 650;
}
.mp-btn-ghost { background: transparent; }
.mp-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.mp-btn:focus-visible, .mp-field select:focus-visible, .mp-check input:focus-visible, .mp-replay:focus-visible {
  outline: 2px solid var(--accent, #0e6b5c);
  outline-offset: 2px;
}
.mp-warn { color: var(--danger, #9b2c2c); }
.mp-live { color: var(--accent, #0e6b5c); }
.mp-profile {
  margin: 0.55rem 0 0;
  padding: 0;
  border: 0;
}
.mp-profile label {
  display: inline-flex;
  gap: 0.28rem;
  align-items: center;
  font-size: 0.8rem;
}
.mp-foot {
  margin-top: 0.8rem;
  justify-content: flex-end;
}
.mp-io:disabled {
  opacity: 0.55;
}
@media (min-width: 640px) {
  .mp-card {
    max-height: min(92dvh, 42rem);
    padding: 1.15rem 1.2rem 1.05rem;
  }
  .mp-head h2 { font-size: 1.15rem; }
}
@media (prefers-reduced-motion: reduce) {
  .mp-card { scroll-behavior: auto; }
}
.mp-card, fieldset, .mp-field, .mp-field select { min-width: 0; max-width: 100%; overflow-wrap: anywhere; }
</style>
