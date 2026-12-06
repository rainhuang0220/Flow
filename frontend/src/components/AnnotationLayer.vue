<template>
  <!-- 互动批注层（设计文档 §5.5）：覆盖共享磁贴的 canvas + 批注工具条 -->
  <div class="anno" :class="{ active }">
    <canvas
      ref="cvRef"
      class="anno-cv"
      :style="{ pointerEvents: active ? 'auto' : 'none', cursor: active ? 'crosshair' : 'default' }"
      @pointerdown="onDown"
      @pointermove="onMove"
      @pointerup="onUp"
      @pointercancel="onUp"
      @pointerleave="onUp"
    ></canvas>
    <div v-if="active" class="anno-tools">
      <button
        v-for="c in COLORS"
        :key="c"
        class="anno-color"
        :class="{ sel: color === c }"
        :aria-label="`笔色 ${c}`"
        :aria-pressed="color === c"
        @click="color = c"
      ><span class="anno-dot" :style="{ background: c }"></span></button>
      <span class="anno-sep"></span>
      <button class="anno-tool" @click="clearAll">清除</button>
      <button class="anno-tool strong" @click="$emit('done')">完成</button>
    </div>
  </div>
</template>

<script setup>
import { ref, onMounted, onUnmounted, watch } from 'vue'

const props = defineProps({
  active: { type: Boolean, default: false },
  // (type, payload) => void —— 走 SFU broadcast（anno-start/points/end/clear）
  broadcast: { type: Function, required: true },
  // 本地笔画 id 前缀（peerId），多人同画时区分笔画归属
  ownerId: { type: String, default: 'me' }
})
defineEmits(['done'])

const COLORS = ['#2563eb', '#d97706', '#16a34a']
const FLUSH_MS = 120 // 笔画流式同步批量间隔（设计文档 §5.5）

const cvRef = ref(null)
const color = ref(COLORS[0])

let ctx = null
let cssW = 0
let cssH = 0
// 视频以 object-fit:contain 呈现，画面内容只占磁贴的一部分（留黑边）。批注必须
// 映射到「视频内容矩形」而非整个磁贴，否则不同长宽比（桌面/移动/全屏）下同一笔
// 会落在不同内容位置。content 由 resize 时按视频固有长宽比算出。
let content = { ox: 0, oy: 0, w: 0, h: 0 }
let ro = null
let videoEl = null

const strokes = [] // 已完成笔画 {color, points:[[nx,ny]…]}
const activeStrokes = new Map() // 进行中（含远端）id -> stroke
let drawing = null // 本地进行中的 stroke
let seq = 0
let pending = [] // 待广播点
let flushTimer = null

function computeContent() {
  const vw = videoEl?.videoWidth || 0
  const vh = videoEl?.videoHeight || 0
  if (!vw || !vh || !cssW || !cssH) {
    content = { ox: 0, oy: 0, w: cssW, h: cssH }
    return
  }
  const scale = Math.min(cssW / vw, cssH / vh)
  const w = vw * scale
  const h = vh * scale
  content = { ox: (cssW - w) / 2, oy: (cssH - h) / 2, w, h }
}

function resize() {
  const cv = cvRef.value
  if (!cv) return
  const dpr = window.devicePixelRatio || 1
  cssW = cv.clientWidth
  cssH = cv.clientHeight
  cv.width = Math.max(1, cssW * dpr)
  cv.height = Math.max(1, cssH * dpr)
  ctx = cv.getContext('2d')
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  computeContent()
  redraw()
}

function drawStroke(s, fromIdx = 1) {
  if (!ctx || s.points.length < 2) return
  ctx.strokeStyle = s.color
  ctx.lineWidth = 3
  ctx.beginPath()
  const start = Math.max(1, fromIdx)
  const px = (p) => content.ox + p[0] * content.w
  const py = (p) => content.oy + p[1] * content.h
  ctx.moveTo(px(s.points[start - 1]), py(s.points[start - 1]))
  for (let i = start; i < s.points.length; i++) {
    ctx.lineTo(px(s.points[i]), py(s.points[i]))
  }
  ctx.stroke()
}

function redraw() {
  if (!ctx) return
  ctx.clearRect(0, 0, cssW, cssH)
  for (const s of strokes) drawStroke(s)
  for (const s of activeStrokes.values()) drawStroke(s)
}

function norm(e) {
  const r = cvRef.value.getBoundingClientRect()
  const w = content.w || r.width
  const h = content.h || r.height
  return [
    Math.min(1, Math.max(0, (e.clientX - r.left - content.ox) / w)),
    Math.min(1, Math.max(0, (e.clientY - r.top - content.oy) / h))
  ]
}

function onDown(e) {
  if (!props.active || drawing) return
  if (e.isPrimary === false) return // 多指触控只认主指针，第二根手指不另起笔画
  if (e.pointerType === 'mouse' && e.button !== 0) return
  cvRef.value.setPointerCapture(e.pointerId)
  const id = `${props.ownerId}-${++seq}`
  drawing = { id, pointerId: e.pointerId, color: color.value, points: [norm(e)] }
  activeStrokes.set(id, drawing)
  props.broadcast('anno-start', { id, color: color.value })
  pending = []
  flushTimer = setInterval(() => {
    if (drawing && pending.length) {
      props.broadcast('anno-points', { id: drawing.id, points: pending.splice(0) })
    }
  }, FLUSH_MS)
}

function onMove(e) {
  if (!drawing || e.pointerId !== drawing.pointerId) return
  // 高刷触控屏一帧内合并多个采样点，全部取出才能画出平滑曲线（否则折线感明显）
  const events = e.getCoalescedEvents?.() || [e]
  for (const ev of events) {
    const p = norm(ev)
    drawing.points.push(p)
    pending.push(p)
  }
  drawStroke(drawing, drawing.points.length - events.length)
}

function onUp(e) {
  if (!drawing) return
  if (e && e.pointerId !== undefined && e.pointerId !== drawing.pointerId) return
  if (cvRef.value.hasPointerCapture?.(drawing.pointerId)) {
    cvRef.value.releasePointerCapture(drawing.pointerId)
  }
  clearInterval(flushTimer)
  flushTimer = null
  if (pending.length) {
    props.broadcast('anno-points', { id: drawing.id, points: pending.splice(0) })
  }
  props.broadcast('anno-end', { id: drawing.id })
  strokes.push(drawing)
  activeStrokes.delete(drawing.id)
  drawing = null
}

function clearAll() {
  strokes.length = 0
  activeStrokes.clear()
  redraw()
  props.broadcast('anno-clear', {})
}

// 远端批注事件（由 MeetingPage 的 onMessage 路由进来）
function handleRemote(data) {
  switch (data.type) {
    case 'anno-start':
      activeStrokes.set(data.id, { color: data.color, points: [] })
      break
    case 'anno-points': {
      const s = activeStrokes.get(data.id)
      if (!s || !data.points?.length) return
      const from = s.points.length
      s.points.push(...data.points)
      drawStroke(s, from)
      break
    }
    case 'anno-end': {
      const s = activeStrokes.get(data.id)
      if (s) {
        activeStrokes.delete(data.id)
        strokes.push(s)
      }
      break
    }
    case 'anno-clear':
      strokes.length = 0
      activeStrokes.clear()
      redraw()
      break
  }
}

defineExpose({ handleRemote })

watch(
  () => props.active,
  (v) => {
    if (!v && drawing) onUp() // 退出批注模式时收尾未完成的笔画
  }
)

onMounted(() => {
  // 批注层覆盖在共享磁贴/全屏舞台内，视频是其容器的兄弟节点。
  videoEl = cvRef.value?.closest('.anno')?.parentElement?.querySelector('video') || null
  videoEl?.addEventListener('loadedmetadata', resize)
  videoEl?.addEventListener('resize', resize)
  resize()
  ro = new ResizeObserver(resize)
  ro.observe(cvRef.value)
  if (videoEl) ro.observe(videoEl)
})

onUnmounted(() => {
  if (flushTimer) clearInterval(flushTimer)
  videoEl?.removeEventListener('loadedmetadata', resize)
  videoEl?.removeEventListener('resize', resize)
  ro?.disconnect()
})
</script>

<style scoped>
.anno { position: absolute; inset: 0; z-index: 3; }
.anno-cv { width: 100%; height: 100%; display: block; touch-action: none; }
.anno-tools {
  position: absolute;
  top: 10px; left: 10px;
  display: flex;
  align-items: center;
  gap: 6px;
  background: rgba(255, 255, 255, 0.94);
  backdrop-filter: blur(10px);
  border: 1px solid var(--line);
  border-radius: 999px;
  padding: 5px 10px;
  box-shadow: 0 8px 24px rgba(15, 23, 42, 0.14);
}
/* 色板：视觉圆点 18px，外层按钮承担命中区（桌面 28，触控 44） */
.anno-color {
  width: 28px; height: 28px;
  display: grid; place-items: center;
  background: transparent; border: none; padding: 0;
  border-radius: 50%;
  cursor: pointer;
  touch-action: manipulation;
}
.anno-dot { width: 18px; height: 18px; border-radius: 50%; border: 2px solid transparent; }
.anno-color.sel .anno-dot { border-color: var(--text-1); }
.anno-sep { width: 1px; height: 16px; background: var(--line); }
.anno-tool {
  background: transparent;
  border: none;
  font-size: 12px;
  color: var(--text-2);
  cursor: pointer;
  padding: 6px 8px;
  min-height: 28px;
  border-radius: 6px;
  touch-action: manipulation;
}
.anno-tool:hover { color: var(--text-1); background: var(--ink-3); }
.anno-tool.strong { color: var(--signal); font-weight: 600; }

/* 触控设备（Android / iPhone / 触屏笔电）：命中区放大到 ≥44px，圆点视觉不变 */
@media (pointer: coarse) {
  .anno-tools { gap: 2px; padding: 3px 8px; }
  .anno-color { width: 44px; height: 44px; }
  .anno-tool { min-height: 44px; padding: 8px 12px; font-size: 13px; }
}
</style>
