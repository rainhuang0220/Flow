<template>
  <!-- 互动批注层（设计文档 §5.5）：覆盖共享磁贴的 canvas + 批注工具条 -->
  <div class="anno" :class="{ active }">
    <div class="anno-plane" :style="planeStyle">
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
    <div v-if="mark" :class="mark.type === 'anno-focus' ? 'focus-box' : 'laser'" :style="markStyle"></div>
    </div>
    <div v-if="active" class="anno-tools" @pointerdown.stop>
      <button
        v-for="c in COLORS"
        :key="c"
        class="anno-color"
        :class="{ sel: color === c }"
        :aria-label="`笔色 ${c}`"
        :aria-pressed="color === c"
        @click="color = c; tool = 'pen'"
      ><span class="anno-dot" :style="{ background: c }"></span></button>
      <span class="anno-sep"></span>
      <button v-if="allowClear" class="anno-tool" @click="clearAll">清除</button>
      <button v-if="allowUndo" class="anno-tool" @click="undo" :disabled="!canUndo">撤销</button>
      <button v-if="hasPinned" class="anno-tool" @click="session.restore()">显示固定前笔迹</button>
      <template v-if="presenter">
        <button v-for="[mode,label] in [['laser','激光笔'],['focus','聚焦框']]" :key="mode" class="anno-tool"
          :aria-pressed="tool===mode" @click="tool = tool===mode ? 'pen' : mode">{{ label }}</button>
      </template>
      <select v-if="owners.length" class="anno-tool" aria-label="按人显隐笔迹" @change="visibility">
        <option value="">笔迹显隐</option>
        <option v-for="id in owners" :key="id" :value="id">{{ session.hidden.has(id) ? '显示' : '隐藏' }} · {{ id === ownerId ? '我' : nameFor(id) }}</option>
      </select>
      <button class="anno-tool strong" @click="$emit('done')">完成</button>
    </div>
  </div>
</template>

<script setup>
import { ref, computed, onMounted, onBeforeUnmount, watch } from 'vue'

const props = defineProps({
  session: { type: Object, required: true },
  active: { type: Boolean, default: false },
  // (type, payload) => void —— 走 SFU broadcast（anno-start/points/end/clear）
  broadcast: { type: Function, required: true },
  // 本地笔画 id 前缀（peerId），多人同画时区分笔画归属
  allowClear: Boolean,
  allowUndo: Boolean,
  presenter: Boolean,
  planeStyle: Object,
  fixed: Object,
  nameFor: { type: Function, default: id => id },
  ownerId: { type: String, default: 'me' }
})
defineEmits(['done'])

const COLORS = ['#2563eb', '#d97706', '#16a34a']
const FLUSH_MS = 120 // 笔画流式同步批量间隔（设计文档 §5.5）

const cvRef = ref(null)
const color = ref(COLORS[0])

const tool = ref('pen')
const mark = ref(null)
const geom = ref({})
const markStyle = computed(() => {
  const { x, y, w, h } = mark.value
  const g = geom.value
  return { left:g.ox+x*g.w+'px', top:g.oy+y*g.h+'px',
    ...(w && h ? {width:w*g.w+'px',height:h*g.h+'px'} : {}) }
})
let markTimer
let aim
let sentAt = -Infinity
function pointer(data) {
  mark.value = data
  clearTimeout(markTimer)
  markTimer = setTimeout(() => { mark.value = null }, data.type === 'anno-laser' ? 900 : 2900)
}
function point(e, force = false) {
  const [x,y] = norm(e)
  const [x0,y0] = aim.origin
  const rect = aim.tool === 'focus'
  const payload = rect ? {x:Math.min(x,x0),y:Math.min(y,y0),w:Math.abs(x-x0),h:Math.abs(y-y0)} : {x,y}
  if (rect && (!payload.w || !payload.h)) return
  const type = 'anno-' + aim.tool
  pointer({type,...payload})
  if (force || performance.now() - sentAt > 65) {
    sentAt = performance.now()
    props.broadcast(type,payload)
  }
}
const owners = ref([])
const canUndo = ref(false)
const hasPinned = ref(false)
function refresh() {
  hasPinned.value = props.session.pinned.size > 0
  owners.value = [...new Set(props.session.strokes.filter(s=>!props.session.pinned.has(s.id)).map(s => s.owner))]
  canUndo.value = owners.value.includes(props.ownerId)
}
function visibility(event) {
  const id = event.target.value
  if (!id) return
  const hidden = props.session.hidden
  if (hidden.has(id)) hidden.delete(id)
  else hidden.add(id)
  event.target.value = ''
  props.session.redraw()
}
function undo() {
  const id = props.session.undo(props.ownerId)
  if (id) props.broadcast('anno-undo', { id })
}
let ctx = null
let cssW = 0
let cssH = 0
// 视频以 object-fit:contain 呈现，画面内容只占磁贴的一部分（留黑边）。批注必须
// 映射到「视频内容矩形」而非整个磁贴，否则不同长宽比（桌面/移动/全屏）下同一笔
// 会落在不同内容位置。content 由 resize 时按视频固有长宽比算出。
let content = { ox: 0, oy: 0, w: 0, h: 0 }
let ro = null
let videoEl = null
let videoObserver

function bindVideo(container) {
  const next = container.querySelector('video')
  if (videoEl === next) return
  if (videoEl) {
    videoEl.removeEventListener('loadedmetadata', resize)
    videoEl.removeEventListener('resize', resize)
    ro.unobserve(videoEl)
  }
  videoEl = next
  videoEl?.addEventListener('loadedmetadata', resize)
  videoEl?.addEventListener('resize', resize)
  if (videoEl) ro.observe(videoEl)
  resize()
}

let detachView
let drawing = null // 本地进行中的 stroke
let pending = [] // 待广播点
let flushTimer = null

function computeContent() {
  const vw = props.fixed?.width || videoEl?.videoWidth || 0
  const vh = props.fixed?.height || videoEl?.videoHeight || 0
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
  geom.value = content
  redraw()
}

function drawStroke(s, fromIdx = 1) {
  if (!ctx || props.session.hidden.has(s.owner) || props.session.pinned.has(s.id) || s.points.length < 2) return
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
  for (const s of props.session.strokes) drawStroke(s)
  for (const s of props.session.active.values()) drawStroke(s)
}

function norm(e) {
  const r = cvRef.value.getBoundingClientRect()
  const w = content.w || r.width
  const h = content.h || r.height
  return [
    Math.min(1, Math.max(0, ((e.clientX - r.left) * cssW / r.width - content.ox) / w)),
    Math.min(1, Math.max(0, ((e.clientY - r.top) * cssH / r.height - content.oy) / h))
  ]
}

function onDown(e) {
  if (!props.active || drawing) return
  if (e.isPrimary === false) return // 多指触控只认主指针，第二根手指不另起笔画
  if (e.pointerType === 'mouse' && e.button !== 0) return
  cvRef.value.setPointerCapture(e.pointerId)
  if (props.presenter && tool.value !== 'pen') {
    aim = { origin:norm(e), tool:tool.value, pointerId:e.pointerId }
    point(e,true)
    return
  }
  drawing = props.session.begin(props.ownerId, color.value, norm(e))
  drawing.pointerId = e.pointerId
  props.broadcast('anno-start', { id: drawing.id, color: color.value })
  pending = [drawing.points[0]]
  flushTimer = setInterval(() => {
    if (drawing && pending.length) {
      props.broadcast('anno-points', { id: drawing.id, points: pending.splice(0) })
    }
  }, FLUSH_MS)
}

function onMove(e) {
  if (aim?.pointerId === e.pointerId) return point(e)
  if (!drawing || e.pointerId !== drawing.pointerId) return
  // 高刷触控屏一帧内合并多个采样点，全部取出才能画出平滑曲线（否则折线感明显）
  const events = e.getCoalescedEvents?.()
  const points = events?.length ? events.map(norm) : [norm(e)]
  pending.push(...points)
  while (pending.length >= 200) props.broadcast('anno-points', { id:drawing.id, points:pending.splice(0,200) })
  props.session.append(drawing, points)
}

function onUp(e) {
  if (aim && (!e || e.pointerId === aim.pointerId)) {
    if (e) point(e,true)
    aim = null
    return
  }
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
  props.session.finish(drawing)
  drawing = null
}

function reset() {
  clearInterval(flushTimer)
  drawing = null
  aim = null
  mark.value = null
  pending = []
  refresh()
  redraw()
}

function clearAll() {
  props.broadcast('anno-clear', {})
  props.session.clear()
}

watch(() => props.session, () => {
  detachView?.()
  reset()
  resize()
  detachView = props.session.attach({ drawStroke, reset, pointer, refresh, redraw })
})

watch(
  () => props.active,
  (v) => {
    if (!v && (drawing || aim)) onUp() // 退出批注模式时收尾未完成的笔画
  }
)

onMounted(() => {
  refresh()
  detachView = props.session.attach({ drawStroke, reset, pointer, refresh, redraw })
  ro = new ResizeObserver(resize)
  ro.observe(cvRef.value)
  // 迟到成员会先收到笔迹再挂视频，视频节点出现时重算黑边。
  const container = cvRef.value.closest('.anno').parentElement
  videoObserver = new MutationObserver(() => bindVideo(container))
  videoObserver.observe(container, {childList:true})
  bindVideo(container)
  if (!videoEl) resize()
})

onBeforeUnmount(() => {
  clearTimeout(markTimer)
  if (drawing) onUp()
  detachView?.()
  if (flushTimer) clearInterval(flushTimer)
  videoEl?.removeEventListener('loadedmetadata', resize)
  videoEl?.removeEventListener('resize', resize)
  videoObserver?.disconnect()
  ro?.disconnect()
})
</script>

<style scoped>
.anno { position: absolute; inset: 0; z-index: 3; }
.anno-plane { position:absolute; inset:0; pointer-events:none }
.laser,.focus-box { position:absolute; pointer-events:none; border:2px solid #f43f5e; box-shadow:0 0 0 1px #fff }
.laser { width:12px; height:12px; border-radius:50%; background:#f43f5e; transform:translate(-50%,-50%) }
.focus-box { box-sizing:border-box; border-radius:5px; background:rgba(244,63,94,.08) }
.anno-tool:disabled { opacity:.4 }
.anno-tool[aria-pressed=true] { background:#2563eb; color:white }
.anno-cv { width: 100%; height: 100%; display: block; touch-action: none; }
.anno-tools {
  max-width:calc(100% - 20px); overflow:auto; white-space:nowrap; box-sizing:border-box;
  touch-action:pan-x;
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
.anno-tools > * { flex-shrink:0 }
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
@media (pointer: coarse), (max-width:580px) {
  .anno-tools { gap: 2px; padding: 3px 8px; }
  .anno-color { width: 44px; height: 44px; }
  .anno-tool { min-height: 44px; padding: 8px 12px; font-size: 13px; }
}
</style>
