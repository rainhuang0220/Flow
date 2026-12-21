<template>
  <!-- 连接诊断（mandate §5）：把 WebRTC 底层读数翻译成用户能懂的质量判断 + 可复制快照。
       克制密度：等宽技术读数 + 一枚质量药丸，不做花哨仪表盘。仅在面板可见时采样。 -->
  <div class="diag-sec">
    <div class="diag-head">
      <span class="test-title">连接诊断</span>
      <span class="diag-pill" :class="tone">{{ pill }}</span>
    </div>

    <div class="diag-grid">
      <div class="diag-row"><span class="diag-k">状态</span><span class="diag-v">{{ connText }}</span></div>
      <div class="diag-row"><span class="diag-k">通路</span><span class="diag-v">{{ pathText }}</span></div>
      <div class="diag-row"><span class="diag-k">往返时延</span><span class="diag-v">{{ rttText }}</span></div>
      <div class="diag-row"><span class="diag-k">丢包</span><span class="diag-v">{{ lossText }}</span></div>
      <div class="diag-row"><span class="diag-k">抖动</span><span class="diag-v">{{ jitterText }}</span></div>
      <div class="diag-row"><span class="diag-k">音频下行</span><span class="diag-v">{{ audioText }}</span></div>
      <div class="diag-row" v-if="videoText"><span class="diag-k">视频下行</span><span class="diag-v">{{ videoText }}</span></div>
      <div class="diag-row" v-for="row in shareRows" :key="row.title"><span class="diag-k">{{ row.title }}</span><span class="diag-v">{{ row.value }}</span></div>
      <div class="diag-row" v-if="worstText"><span class="diag-k">最差音频</span><span class="diag-v">{{ worstText }}</span></div>
    </div>

    <p v-if="explain" class="diag-note">{{ explain }}</p>
    <p v-if="notice" class="diag-note">{{ notice.title }}。{{ notice.detail }}</p>
    <p v-if="readError" class="diag-note">无法读取连接统计——连接可能已断开。</p>
    <button class="test-btn diag-copy" @click="copyDiag">复制诊断快照</button>
  </div>
</template>

<script setup>
import { ref, computed, watch, onMounted, onUnmounted } from 'vue'
import { toast } from '@/utils/feedback'
import { emptyNetworkBook, foldNetworkSample } from '@/utils/network-sample'

const props = defineProps({
  sfu: { type: Object, default: null },
  active: { type: Boolean, default: false },
  live: { type: Boolean, default: false },
  linkState: { type: String, default: '' },
  playbackBlocked: { type: Boolean, default: false },
  roomId: { type: [String, Number], default: '' },
  notice: { type: Object, default: null }
})
const emit = defineEmits(['reading'])

const connState = ref('')
const iceState = ref('')
const pathType = ref('')
const pathProto = ref('')
const rttMs = ref(null)
const lossPct = ref(null)
const jitterMs = ref(null)
const audioKbps = ref(null)
const videoKbps = ref(null)
const shareRows = ref([])
const audioCodec = ref('')
const readError = ref(false)
const pill = ref('测量中')
const tone = ref('idle')
const explain = ref('')
const worst = ref(null)

let timer = null
let sampling = false
let book = emptyNetworkBook()

const CONN_MAP = {
  connected: '已连接', connecting: '连接中', disconnected: '已断开',
  failed: '连接失败', closed: '已关闭', new: '未建立'
}
const PATH_MAP = {
  host: '局域网直连', srflx: '公网映射', prflx: '公网映射', relay: '中继转发'
}

const connText = computed(() => {
  if (!connState.value) return '未建立'
  const base = CONN_MAP[connState.value] || connState.value
  return iceState.value && iceState.value !== connState.value
    ? `${base}（ICE ${CONN_MAP[iceState.value] || iceState.value}）`
    : base
})
const pathText = computed(() => {
  if (!pathType.value) return '—'
  const t = PATH_MAP[pathType.value] || pathType.value
  return pathProto.value ? `${t} · ${pathProto.value.toUpperCase()}` : t
})
const rttText = computed(() => (rttMs.value == null ? '—' : `${Math.round(rttMs.value)} ms`))
const lossText = computed(() => (lossPct.value == null ? '—' : `${lossPct.value.toFixed(1)}%`))
const jitterText = computed(() => (jitterMs.value == null ? '—' : `${Math.round(jitterMs.value)} ms`))
const audioText = computed(() => {
  if (audioKbps.value == null) return '—'
  const codec = audioCodec.value ? ` · ${audioCodec.value}` : ''
  return `${Math.round(audioKbps.value)} kbps${codec}`
})
const videoText = computed(() => {
  if (videoKbps.value == null) return ''
  return videoKbps.value >= 1000 ? `${(videoKbps.value / 1000).toFixed(1)} Mbps` : `${Math.round(videoKbps.value)} kbps`
})

const worstText = computed(() => {
  const row = worst.value
  if (!row) return ''
  const loss = row.lossPct == null ? '—' : `${row.lossPct.toFixed(1)}%`
  return `${row.id} · ${loss}`
})

function applySample(view) {
  book = view.book
  rttMs.value = view.rttMs
  lossPct.value = view.lossPct
  jitterMs.value = view.jitterMs
  audioKbps.value = view.audioKbps
  videoKbps.value = view.videoKbps
  shareRows.value = []
  for (const [side,title] of [['sent','共享发送'],['received','共享解码']]) {
    const rate = view.share?.[side]
    if (rate) shareRows.value.push({ title, value: rate.width + '×' + rate.height + ' · ' + rate.fps.toFixed(1) + ' fps' })
  }
  audioCodec.value = view.audioCodec
  pathType.value = view.pathType
  pathProto.value = view.pathProto
  pill.value = view.pill
  tone.value = view.tone
  explain.value = view.explain
  worst.value = view.worst
  emit('reading', {
    label: view.label,
    phase: view.phase,
    explain: view.explain,
    grade: view.grade,
    pill: view.pill,
    rttMs: view.rttMs,
    lossPct: view.lossPct,
    jitterMs: view.jitterMs,
    audioKbps: view.audioKbps,
    shareRows: shareRows.value
  })
}

async function sample() {
  if (sampling) return
  sampling = true
  const pc = props.sfu?.pc
  const hidden = typeof document !== 'undefined' && document.hidden
  try {
    let rows = []
    let connection = props.linkState || ''
    let ice = ''
    if (pc) {
      const stats = await pc.getStats()
      readError.value = false
      connection = pc.connectionState || connection
      ice = pc.iceConnectionState || ''
      connState.value = connection
      iceState.value = ice
      stats.forEach((row, id) => {
        rows.push({ ...row, id: row.id || id })
      })
    } else {
      connState.value = connection
      iceState.value = ''
      readError.value = false
    }
    applySample(foldNetworkSample(rows, book, {
      now: performance.now(),
      connectionState: connection,
      iceState: ice,
      hidden,
      playbackBlocked: props.playbackBlocked
    }))
  } catch (e) {
    readError.value = true
    shareRows.value = []
    emit('reading', { phase: 'measuring' })
  } finally {
    sampling = false
  }
}

function start() {
  stop()
  book = emptyNetworkBook()
  sample()
  timer = setInterval(sample, 1000)
}
function stop() {
  if (timer) clearInterval(timer)
  timer = null
}

function snapshot() {
  const lines = [
    `Flow 连接诊断 · ${new Date().toISOString()}`,
    `房间 ${props.roomId}`,
    `状态 ${connText.value}`,
    `通路 ${pathText.value}`,
    `往返时延 ${rttText.value}`,
    `丢包 ${lossText.value}`,
    `抖动 ${jitterText.value}`,
    `音频下行 ${audioText.value}`
  ]
  if (videoText.value) lines.push(`视频下行 ${videoText.value}`)
  for (const row of shareRows.value) lines.push(row.title + ' ' + row.value)
  lines.push(`质量 ${pill.value}`)
  if (worstText.value) lines.push(`最差音频 ${worstText.value}`)
  if (explain.value) lines.push(explain.value)
  return lines.join('\n')
}

function copyDiag() {
  const text = snapshot()
  navigator.clipboard?.writeText(text).then(
    () => toast.success('诊断快照已复制'),
    () => toast.info('复制失败，请手动选择读数')
  )
}

watch(() => props.live || props.active, (v) => { if (v) start(); else stop() })
onMounted(() => { if (props.live || props.active) start() })
onUnmounted(stop)
</script>

<style scoped>
.diag-sec { padding: 16px 18px; border-top: 1px solid var(--line-soft); }
.diag-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 12px; }
.diag-head .test-title { font-size: 13px; font-weight: 600; letter-spacing: 0.04em; margin: 0; }
.diag-pill {
  font-size: 11px; font-weight: 600; padding: 3px 9px; border-radius: 999px;
  font-family: var(--font-body); letter-spacing: 0.02em;
}
.diag-pill.good { background: rgba(22, 163, 74, 0.12); color: var(--green); }
.diag-pill.fair { background: rgba(217, 119, 6, 0.12); color: var(--amber); }
.diag-pill.poor { background: var(--signal-soft); color: var(--signal); }
.diag-pill.idle { background: var(--ink-1); color: var(--text-3); }
.diag-grid { display: flex; flex-direction: column; gap: 7px; }
.diag-row { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; }
.diag-k { font-size: 12px; color: var(--text-3); flex: none; }
.diag-v {
  font-family: var(--font-mono); font-size: 12px; color: var(--text-1);
  text-align: right; word-break: break-all;
}
.diag-note { font-size: 11.5px; color: var(--amber); margin: 10px 0 0; }
.diag-copy { margin-top: 14px; }
.test-btn {
  width: 100%; min-height: 44px; border: 1px solid var(--line); border-radius: var(--radius-s);
  display: flex; align-items: center; justify-content: center; padding: 0 12px;
  font-size: 13px; font-weight: 600; font-family: var(--font-body);
  color: var(--text-2); background: transparent; cursor: pointer;
  transition: color 0.2s, border-color 0.2s;
}
.test-btn:hover { color: var(--text-1); border-color: var(--text-3); }
</style>
