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
      @pointerleave="onUp"
    ></canvas>
    <div v-if="active" class="anno-tools">
      <button
        v-for="c in COLORS"
        :key="c"
        class="anno-color"
        :class="{ sel: color === c }"
        :style="{ background: c }"
        :aria-label="`笔色 ${c}`"
        @click="color = c"
      ></button>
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
let ro = null

const strokes = [] // 已完成笔画 {color, points:[[nx,ny]…]}
const activeStrokes = new Map() // 进行中（含远端）id -> stroke
let drawing = null // 本地进行中的 stroke
let seq = 0
let pending = [] // 待广播点
let flushTimer = null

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
  redraw()
}

function drawStroke(s, fromIdx = 1) {
  if (!ctx || s.points.length < 2) return
  ctx.strokeStyle = s.color
  ctx.lineWidth = 3
  ctx.beginPath()
  const start = Math.max(1, fromIdx)
  ctx.moveTo(s.points[start - 1][0] * cssW, s.points[start - 1][1] * cssH)
  for (let i = start; i < s.points.length; i++) {
    ctx.lineTo(s.points[i][0] * cssW, s.points[i][1] * cssH)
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
  return [
    Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)),
    Math.min(1, Math.max(0, (e.clientY - r.top) / r.height))
  ]
}

function onDown(e) {
  if (!props.active || drawing) return
  cvRef.value.setPointerCapture(e.pointerId)
  const id = `${props.ownerId}-${++seq}`
  drawing = { id, color: color.value, points: [norm(e)] }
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
  if (!drawing) return
  const p = norm(e)
  drawing.points.push(p)
  pending.push(p)
  drawStroke(drawing, drawing.points.length - 1)
}

function onUp() {
  if (!drawing) return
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
  resize()
  ro = new ResizeObserver(resize)
  ro.observe(cvRef.value)
})

onUnmounted(() => {
  if (flushTimer) clearInterval(flushTimer)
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
  gap: 8px;
  background: rgba(255, 255, 255, 0.94);
  backdrop-filter: blur(10px);
  border: 1px solid var(--line);
  border-radius: 999px;
  padding: 6px 10px;
  box-shadow: 0 8px 24px rgba(15, 23, 42, 0.14);
}
.anno-color {
  width: 18px; height: 18px;
  border-radius: 50%;
  border: 2px solid transparent;
  cursor: pointer;
  padding: 0;
}
.anno-color.sel { border-color: var(--text-1); }
.anno-sep { width: 1px; height: 16px; background: var(--line); }
.anno-tool {
  background: transparent;
  border: none;
  font-size: 12px;
  color: var(--text-2);
  cursor: pointer;
  padding: 4px 6px;
  border-radius: 6px;
}
.anno-tool:hover { color: var(--text-1); background: var(--ink-3); }
.anno-tool.strong { color: var(--signal); font-weight: 600; }
</style>
