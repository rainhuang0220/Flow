<template>
  <!-- 设备自检面板（从 MeetingPage 抽出）：麦克风能不能用、扬声器能不能听，开会前自助确诊 -->
  <div class="device-test">
    <div class="test-sec">
      <div class="test-title">音质</div>
      <div class="audio-modes" role="group" aria-label="通话音质">
        <button type="button" class="test-btn" :class="{ on: profile === 'standard' }" :aria-pressed="profile === 'standard'" @click="$emit('set-profile', 'standard')">标准通话</button>
        <button type="button" class="test-btn" :class="{ on: profile === 'denoise' }" :aria-pressed="profile === 'denoise'" @click="$emit('set-profile', 'denoise')">增强降噪</button>
      </div>
      <p class="test-hint">标准通话保留回声消除，并关闭自动增益。增强降噪在本机再处理一次，加载失败就自动回到原来的声音。</p>
    </div>
    <div class="test-sec">
      <div class="test-title">播放</div>
      <div class="audio-modes" role="group" aria-label="播放开关">
        <button type="button" class="test-btn" :class="{ on: speakerMuted }" :aria-pressed="speakerMuted" @click="$emit('toggle-speaker')">{{ speakerMuted ? '打开扬声器' : '扬声器静音' }}</button>
        <button type="button" class="test-btn" :class="{ on: watchMode }" :aria-pressed="watchMode" @click="$emit('toggle-watch')">{{ watchMode ? '退出仅观看' : '仅观看' }}</button>
      </div>
      <p class="test-hint">扬声器静音只关掉别人的声音。仅观看同时停止本机采集。</p>
    </div>
    <div class="test-sec">
      <div class="test-title">麦克风</div>
      <select class="dev-select" v-model="selectedMicId" aria-label="选择麦克风" @change="switchMic">
        <option v-for="d in selectOptions" :key="d.deviceId" :value="d.deviceId">{{ d.label }}</option>
      </select>

      <div class="meter big"><div class="meter-fill" :style="{ width: ((micTesting ? localLevel : micLevel) * 100).toFixed(1) + '%' }"></div></div>
      <p class="test-status" :class="{ ok: micTesting ? localPeak > .035 : micOk }">{{ micTesting ? (localPeak > .035 ? '检测到声音 · 仅本机测试' : '请说句话 · 不会发送到会议') : (localNote || micStatusText) }}</p>
      <button v-if="isMuted || micTesting" type="button" class="test-btn" :disabled="testPending || watchMode" @click="micTesting ? stopMicTest() : startMicTest()">{{ testPending ? '正在申请权限…' : micTesting ? '停止测试' : '测试麦克风' }}</button>
      <details class="technical"><summary>高级音频信息</summary><p v-if="deviceLine" class="test-diag">{{ deviceLine }}</p><p class="test-diag">{{ processingText }}</p><p class="test-diag">引擎 {{ diagCtx }} · 轨道 {{ diagTrack }}<template v-if="diagDevice"> · {{ diagDevice }}</template></p></details>
      <button v-if="micDenied && !watchMode" class="test-btn retry" @click="$emit('retry-mic')">重试麦克风</button>
    </div>
    <div class="test-sec">
      <div class="test-title">扬声器</div>
      <p class="test-hint">{{ customOutput ? "已指定输出，请在会前检查中试听该设备" : "通过系统默认输出播放三声低音量测试音" }}</p>
      <button class="test-btn" :disabled="watchMode || speakerMuted || customOutput" @click="playTestTone">播放测试音</button>
    </div>
  </div>
</template>

<script setup>
import { ref, computed, watch, onMounted, onUnmounted } from 'vue'
import { toast } from '@/utils/feedback'
import {
  FOLLOW_DEFAULT_ID,
  audioCaptureConstraints,
  describeProcessing,
  micOptions,
  selectedMicId as selectedFromPreference
} from '@/utils/mic-preference'

const PROCESSING_LABELS = {
  echoCancellation: '回声消除',
  noiseSuppression: '浏览器降噪',
  autoGainControl: '自动增益'
}

const props = defineProps({
  sfu: { type: Object, default: null },
  active: { type: Boolean, default: false },
  micLevel: { type: Number, default: 0 },
  micPeak: { type: Number, default: 0 },
  diagCtx: { type: String, default: '未启动' },
  diagTrack: { type: String, default: '无' },
  diagDevice: { type: String, default: '' },
  isMuted: { type: Boolean, default: false },
  micDenied: { type: Boolean, default: false },
  deviceLine: { type: String, default: '' },
  profile: { type: String, default: 'standard' },
  speakerMuted: { type: Boolean, default: false },
  customOutput: Boolean,
  watchMode: { type: Boolean, default: false },
  getAudioCtx: { type: Function, required: true }
})
const emit = defineEmits(['mic-switched', 'retry-mic', 'set-profile', 'toggle-speaker', 'toggle-watch'])

const micDevices = ref([])
const selectedMicId = ref(FOLLOW_DEFAULT_ID)

function currentPreference() {
  if (props.sfu?.preference) return props.sfu.preference()
  return { mode: 'default', deviceId: '', label: '' }
}

const selectOptions = computed(() => micOptions(micDevices.value, currentPreference()))

const processingText = computed(() => {
  void props.deviceLine
  void props.diagTrack
  const track = props.sfu?.captureTrack?.() || props.sfu?.localStream?.getAudioTracks?.().find((item) => item.readyState === 'live')
  const requested = audioCaptureConstraints(currentPreference(), props.profile)
  let settings = null
  let supported = null
  try { settings = track?.getSettings?.() || null } catch { settings = null }
  try { supported = navigator.mediaDevices?.getSupportedConstraints?.() || null } catch { supported = null }
  const report = describeProcessing({ requested, settings, supported })
  return Object.entries(PROCESSING_LABELS).map(([key, label]) => {
    const applied = report[key].applied
    const state = applied === true ? '已启用' : applied === false ? '关闭' : '未知'
    return `${label} ${state}`
  }).join(' · ')
})

// 打开测试面板即枚举输入设备（设备可能热插拔，每次打开都刷新）。
// enumerateDevices 在某些环境会挂起（无头假设备实测：刚 join 完即调用永不 resolve），
// 3s 超时兜底 + 至少展示当前轨道（track.label 不依赖枚举）
function syncSelection() {
  selectedMicId.value = selectedFromPreference(currentPreference())
}

async function loadMicDevices() {
  syncSelection()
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
    const track = props.sfu?.localStream?.getAudioTracks?.()[0]
    if (track) {
      micDevices.value = [{ deviceId: track.getSettings?.().deviceId || '', label: track.label || '当前输入设备' }]
    }
  }
  syncSelection()
}

// 切换输入设备：replaceTrack 不断线，父组件把新流重挂电平引擎
async function switchMic() {
  if (!props.sfu) return
  const id = selectedMicId.value
  const explicit = id && id !== FOLLOW_DEFAULT_ID
  const picked = selectOptions.value.find((d) => d.deviceId === id)
  const label = explicit ? (picked?.label || '').replace(/（未连接）$/, '') : ''
  try {
    const stream = await props.sfu.switchMic(explicit ? id : '', label)
    if (stream) {
      emit('mic-switched', stream)
      toast.success('已切换麦克风')
    } else {
      toast.success(explicit ? '已记住该麦克风，下次开麦使用' : '已改回跟随系统/浏览器默认')
    }
  } catch (e) {
    syncSelection()
    if (e?.code === 'mic_stale') return
    toast.error(e?.code === 'mic_mismatch' ? e.message : ('切换麦克风失败：' + (e.message || '设备不可用')))
    await loadMicDevices()
  }
}

const micOk = computed(() => props.micPeak > 0.05 && !props.isMuted && !props.micDenied)
const micStatusText = computed(() => {
  if (props.micDenied) return '麦克风未授权或被占用——点下方重试，或检查浏览器权限'
  if (props.isMuted) return '已静音。可在不向会议开麦的情况下测试。'
  if (props.micPeak > 0.05) return '正常：正在接收你的声音'
  return '检测不到声音——说句话试试；若一直无变化，在上方换个输入设备，或检查系统麦克风权限'
})

// Local-only capture; never attaches to SFU or an audible destination.
const micTesting = ref(false)
const testPending = ref(false)
const localLevel = ref(0)
const localPeak = ref(0)
const localNote = ref('')
let testStream, testCtx, testFrame, testTimeout, testEpoch = 0
function stopMicTest(finished = false) {
  testEpoch += 1
  clearTimeout(testTimeout)
  cancelAnimationFrame(testFrame)
  testStream?.getTracks().forEach(track => track.stop())
  testStream = null
  if (testCtx) testCtx.close().catch(() => {})
  testCtx = null
  if (finished) localNote.value = localPeak.value > .035 ? '测试完成：检测到声音，会议仍然静音。' : '测试完成：未检测到声音，请检查输入设备。'
  micTesting.value = false
  testPending.value = false
  localLevel.value = 0
}
async function startMicTest() {
  if (props.watchMode || testPending.value || micTesting.value || !props.active || !props.isMuted) return
  localNote.value = ''
  localPeak.value = 0
  testPending.value = true
  const epoch = ++testEpoch
  try {
    const chosen = selectedMicId.value
    const audio = { echoCancellation: true, ...(chosen && chosen !== FOLLOW_DEFAULT_ID ? { deviceId: { exact: chosen } } : {}) }
    const stream = await navigator.mediaDevices.getUserMedia({ audio, video: false })
    if (epoch !== testEpoch || !props.active || !props.isMuted) { stream.getTracks().forEach(track => track.stop()); return }
    testStream = stream
    testCtx = new (window.AudioContext || window.webkitAudioContext)()
    await testCtx.resume()
    if (epoch !== testEpoch) return
    const analyser = testCtx.createAnalyser()
    analyser.fftSize = 1024
    testCtx.createMediaStreamSource(stream).connect(analyser)
    const values = new Float32Array(analyser.fftSize)
    micTesting.value = true
    testPending.value = false
    function tick() {
      if (epoch !== testEpoch) return
      analyser.getFloatTimeDomainData(values)
      const rms = Math.sqrt(values.reduce((sum, x) => sum + x * x, 0) / values.length)
      localLevel.value = Math.min(1, rms * 4)
      localPeak.value = Math.max(localPeak.value, rms)
      testFrame = requestAnimationFrame(tick)
    }
    tick()
    testTimeout = setTimeout(() => stopMicTest(true), 10000)
  } catch {
    if (epoch !== testEpoch) return
    stopMicTest()
    localNote.value = '无法测试麦克风，请检查设备及浏览器权限。'
  }
}

// 扬声器测试：三声递增蜂鸣（点击即手势，AudioContext 必被允许运行）
const tones = new Set()
function stopTones() {
  for (const tone of tones) tone.disconnect()
  tones.clear()
}
function playTestTone() {
  stopTones()
  if (props.watchMode || props.speakerMuted || props.customOutput) return
  const ctx = props.getAudioCtx()
  if (!ctx) return
  if (ctx.state !== 'running') ctx.resume().catch(() => {})
  const t0 = ctx.currentTime + 0.05
  for (let i = 0; i < 3; i++) {
    const osc = ctx.createOscillator()
    const g = ctx.createGain()
    tones.add(osc)
    osc.onended = () => tones.delete(osc)
    osc.type = 'sine'
    osc.frequency.value = 440 + i * 220
    g.gain.setValueAtTime(0.0001, t0 + i * 0.35)
    g.gain.exponentialRampToValueAtTime(0.04, t0 + i * 0.35 + 0.03)
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + i * 0.35 + 0.25)
    osc.connect(g).connect(ctx.destination)
    osc.start(t0 + i * 0.35)
    osc.stop(t0 + i * 0.35 + 0.3)
  }
}

watch(() => props.watchMode, active => { if (active) stopMicTest() })
watch(() => props.watchMode || props.speakerMuted || !props.active || props.customOutput, off => { if (off) stopTones() })
watch(() => props.active, (v) => { if (v) loadMicDevices(); else stopMicTest() })
watch(() => props.isMuted, (muted) => { if (!muted) stopMicTest() })
watch(selectedMicId, () => { if (micTesting.value || testPending.value) stopMicTest() })
// 设备热插拔（USB 麦克风插拔、蓝牙耳机连断）→ 刷新输入设备列表。
// 面板常驻挂载（抽屉用 v-show），故整个会中都能感知 devicechange。
function onDeviceChange() { loadMicDevices() }
onMounted(() => {
  if (props.active) loadMicDevices()
  navigator.mediaDevices?.addEventListener?.('devicechange', onDeviceChange)
})
onUnmounted(() => {
  stopTones()
  stopMicTest()
  navigator.mediaDevices?.removeEventListener?.('devicechange', onDeviceChange)
})

defineExpose({ refresh: loadMicDevices })
</script>

<style scoped>
.technical { margin: 8px 0; font-size: 12px; color: var(--text-2); }
.technical summary { cursor: pointer; padding: 4px 0; }
.test-sec { padding: 14px 4px; border-bottom: 1px solid var(--line-soft); }
.audio-modes { display: flex; gap: 6px; margin-bottom: 8px; }
.audio-modes .test-btn { flex: 1; width: auto; min-width: 0; padding: 0 6px; }
.test-btn.on { background: var(--signal-soft); color: var(--signal); border: 1px solid var(--signal); }
.test-title { font-size: 13px; font-weight: 600; margin-bottom: 12px; letter-spacing: 0.04em; }
.meter {
  width: 100%;
  height: 6px;
  background: var(--ink-1);
  border-radius: 3px;
  overflow: hidden;
}
.meter.big { height: 10px; border-radius: 5px; }
.meter-fill {
  height: 100%;
  background: var(--green);
  border-radius: 3px;
  transition: width 0.08s linear;
}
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
.test-hint { font-size: 12px; color: var(--text-3); margin: 0 0 10px; overflow-wrap: anywhere; }
.test-btn {
  width: 100%;
  min-height: 44px;
  border: 1px solid var(--line);
  border-radius: var(--radius-s);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0 12px;
  font-size: 13px;
  font-weight: 600;
  font-family: var(--font-body);
  color: var(--text-2);
  background: transparent;
  cursor: pointer;
  transition: color 0.2s, border-color 0.2s;
}
.test-btn:hover { color: var(--text-1); border-color: var(--text-3); }
.test-btn.retry { margin-top: 10px; color: var(--signal); border-color: var(--signal); }

/* 移动端：选择器字号 ≥16px，防 iOS 聚焦放大 */
@media (max-width: 768px) {
  .dev-select { font-size: 16px; }
}
</style>