<template>
  <section class="whiteboard" aria-label="共享白板" @keydown.esc.stop="escape">
    <div class="toolbar" role="group" aria-label="白板工具">
      <div class="tools">
        <button type="button" :aria-pressed="tool === 'pen'" @click="choose('pen')" aria-label="画笔">
          <svg viewBox="0 0 24 24"><path d="m15 5 4 4M4 20l5-1L21 7a2 2 0 0 0 0-3l-1-1a2 2 0 0 0-3 0L5 15zM5 15l4 4"/></svg>画笔
        </button>
        <button type="button" :aria-pressed="tool === 'text'" @click="choose('text')" aria-label="插入文字" title="插入文字">
          <b aria-hidden="true">T</b> 文字
        </button>
      </div>
      <div class="style-tools">
        <label v-if="tool === 'text'">字号
          <select v-model.number="fontSize" aria-label="字号">
            <option v-for="size in [16, 20, 24, 28, 32, 36, 40, 48, 56, 64, 72, 96]" :key="size">{{ size }}</option>
          </select>
        </label>
        <label v-else>粗细
          <select v-model.number="penSize" aria-label="画笔粗细">
            <option v-for="size in [2, 4, 6, 8, 12, 16]" :key="size" :value="size">{{ size }} px</option>
          </select>
        </label>
        <div class="swatches" role="group" :aria-label="colorLabel">
          <button v-for="[name, hex] in palette" :key="hex" type="button" class="swatch" :title="name"
            :aria-label="colorLabel + ' ' + name" :aria-pressed="color === hex" @click="color = hex">
            <i :style="{ background: hex }"></i>
          </button>
          <label class="custom" title="自定义颜色">
            <input v-model="color" type="color" :aria-label="'自定义' + colorLabel" />
            <i :style="{ background: color }"></i>
          </label>
        </div>
      </div>
      <div class="tools actions">
        <button type="button" :disabled="!ready || !mine || !!draft" aria-label="撤销我的上一笔" title="撤销我的上一笔" @click="undo">
          <svg viewBox="0 0 24 24"><path d="m9 5-6 6 6 6M3 11h12a6 6 0 0 1 6 6v2"/></svg>
        </button>
        <button type="button" :disabled="!ready || !items.length || !!draft" aria-label="清空白板" title="清空白板" @click="clearAll">
          <svg viewBox="0 0 24 24"><path d="M3 6h18M9 6V3h6v3m-10 0 1 15h12l1-15M10 10v7m4-7v7"/></svg>
        </button>
        <button type="button" aria-label="收起白板" title="收起白板" @click="emit('close')">
          <svg viewBox="0 0 24 24"><path d="m6 6 12 12M18 6 6 18"/></svg>
        </button>
      </div>
    </div>
    <form v-if="draft" class="editor" @submit.prevent="saveText">
      <textarea ref="input" v-model="draft.text" rows="1" maxlength="240" placeholder="输入文字，Shift + Enter 换行"
        aria-label="文字内容" @keydown.enter.exact="enter" />
      <button type="button" @click="draft = null">取消</button>
      <button type="submit" class="primary" :disabled="!ready || !draft.text.trim() || preview.overflow">{{ draft.id ? '保存' : '插入' }}</button>
    </form>
    <div class="paper-wrap">
      <svg ref="paper" class="paper" :class="{ typing: tool === 'text' }" viewBox="0 0 1200 750" aria-label="白板画布"
        tabindex="0" @keydown.enter.prevent="placeCenter" @pointerdown="down" @pointermove="move" @pointerup="up"
        @pointercancel="cancelStroke" @lostpointercapture="cancelStroke">
        <defs>
          <pattern id="page-dots" width="24" height="24" x="12" y="12" patternUnits="userSpaceOnUse">
            <circle cx="1" cy="1" r="1" fill="#dce2eb"/>
          </pattern>
        </defs>
        <rect width="1200" height="750" fill="url(#page-dots)" />
        <template v-for="item in displayed" :key="item.id">
          <text v-if="item.text" :data-id="item.id" :fill="item.color" :font-size="item.size"
            :class="{ editable: tool === 'text' && item.owner === owner }" xml:space="preserve">
            <tspan v-for="(line, i) in item.lines" :key="i" :x="item.left" :y="item.top + item.size * (1 + 1.25 * i)">{{ line }}</tspan>
          </text>
          <circle v-else-if="item.points.length === 2" :cx="item.points[0]" :cy="item.points[1]" :r="item.size / 2" :fill="item.color" />
          <polyline v-else :points="item.points.join(' ')" :stroke="item.color" :stroke-width="item.size" />
        </template>
        <g v-if="preview" pointer-events="none">
          <rect :x="preview.left - 5" :y="preview.top - 3" :width="preview.width + 10" :height="preview.height + 6" rx="5"
            fill="#2563eb0a" stroke="#2563eb" stroke-width="2" stroke-dasharray="5 4" />
          <text :fill="color" :font-size="fontSize" xml:space="preserve">
            <tspan v-for="(line, i) in preview.lines" :key="i" :x="preview.left" :y="preview.top + fontSize * (1 + 1.25 * i)">{{ line }}</tspan>
          </text>
        </g>
        <polyline v-for="item in previews" :key="item.owner" class="preview" :points="item.points.join(' ')" :stroke="item.color" :stroke-width="item.size" />
        <polyline v-if="stroke" :points="stroke.points.join(' ')" :stroke="stroke.color" :stroke-width="stroke.size" />
      </svg>
    </div>
    <div class="hint" role="status">
      <span v-if="!ready">正在同步白板…</span>
      <span v-else-if="preview?.overflow" class="error">文字超出白板，请缩小字号或减少内容</span>
      <span v-else-if="draft">点击白板可以移动文字，确认后与大家共享</span>
      <span v-else-if="tool === 'text'">点击空白处插入文字，点击自己的文字可修改</span>
      <span v-else>所有参会者都能在这里画画和写字，会议结束后清空</span>
    </div>
  </section>
</template>

<script setup>
import { computed, nextTick, onUnmounted, ref, shallowRef, watch } from 'vue'
import { confirmBox, toast } from '@/utils/feedback'

const props = defineProps({ owner: Number, connected: Boolean, send: { type: Function, required: true } })
const emit = defineEmits(['close'])
const palette = [['黑色', '#1e293b'], ['蓝色', '#2563eb'], ['绿色', '#078253'], ['橙色', '#db6b05'], ['红色', '#dc3545'], ['紫色', '#8346c8']]
const tool = ref('pen')
const penSize = ref(4)
const fontSize = ref(36)
const penColor = ref(palette[1][1])
const textColor = ref(palette[0][1])
const activeColor = () => tool.value === 'text' ? textColor : penColor
const color = computed({ get: () => activeColor().value, set: value => { activeColor().value = value } })
const colorLabel = computed(() => tool.value === 'text' ? '文字颜色' : '画笔颜色')
const paper = ref(null)
const input = ref(null)
const draft = ref(null)
const stroke = shallowRef(null)
const items = shallowRef([])
const pending = shallowRef([])
const previews = shallowRef({})
const previewTimers = new Map()
let lastPreview = 0

function dropPreview(owner) {
  clearTimeout(previewTimers.get(owner))
  previewTimers.delete(owner)
  const next = { ...previews.value }
  delete next[owner]
  previews.value = next
}
function resetPreviews() {
  for (const timer of previewTimers.values()) clearTimeout(timer)
  previewTimers.clear()
  previews.value = {}
}
const displayed = computed(() => [...items.value.filter(item => item.id !== draft.value?.id), ...pending.value])
const mine = computed(() => items.value.findLast(item => item.owner === props.owner))
const ready = ref(false)
let revision = 0
let retry
let localId = 0
let pointer = null

// Ask for an authoritative snapshot on open, reconnect or a missing revision.
function sync() {
  clearTimeout(retry)
  ready.value = false
  resetPreviews()
  pending.value = []
  stroke.value = null
  if (!props.connected) return
  props.send({ op: 'sync' })
  retry = setTimeout(sync, 3000)
}
watch(() => props.connected, sync, { immediate: true })
onUnmounted(() => {
  clearTimeout(retry)
  resetPreviews()
})

function receive(data) {
  if (data.op === 'error') {
    const reason = { full: '白板已满，请撤销部分内容或清空白板', missing: '这项内容已经被移除', busy: '操作太快，请稍后重试' }
    if (!ready.value && data.reason === 'busy') {
      clearTimeout(retry)
      retry = setTimeout(sync, 550)
    }
    if (ready.value) {
      toast.warning(reason[data.reason] || '白板更新失败')
      sync()
    }
    return
  }
  if (data.op === 'sync') {
    clearTimeout(retry)
    items.value = (data.items || []).map(layout)
    revision = data.revision
    ready.value = true
    return
  }
  if (!ready.value) return
  if (data.op === 'preview') {
    const { owner } = data.item
    previews.value = { ...previews.value, [owner]: data.item }
    clearTimeout(previewTimers.get(owner))
    previewTimers.set(owner, setTimeout(() => dropPreview(owner), 1800))
    return
  }
  if (data.revision !== revision + 1) return sync()
  revision = data.revision
  const item = data.item
  if (data.op === 'add') {
    if (item.points && previews.value[item.owner]) dropPreview(item.owner)
    if (item.owner === props.owner && item.points) pending.value = pending.value.slice(1)
    items.value = [...items.value, layout(item)]
  } else if (data.op === 'edit') {
    items.value = items.value.map(old => old.id === item.id ? layout(item) : old)
  } else if (data.op === 'remove') {
    items.value = items.value.filter(old => old.id !== item.id)
  } else if (data.op === 'clear') {
    resetPreviews()
    items.value = []
    if (draft.value?.id) draft.value = { ...draft.value, id: undefined }
  }
}
defineExpose({ receive })

// Keep fixed paper coordinates on every device. Wrap large type and move the
// bounding box inward at the edges instead of clipping the last characters.
const measure = document.createElement('canvas').getContext('2d')
function layout(item) {
  if (!item.text) return item
  measure.font = item.size + 'px ' + getComputedStyle(document.body).fontFamily
  const lines = []
  let width = 0
  for (const row of item.text.split('\n')) {
    let line = ''
    let length = 0
    for (const char of row) {
      const advance = measure.measureText(char).width
      if (length + advance > 1176) {
        lines.push(line)
        line = ''
        length = 0
      }
      line += char
      length += advance
      width = Math.max(width, length)
    }
    lines.push(line)
  }
  const height = lines.length * item.size * 1.25
  const left = Math.max(8, Math.min(item.x, 1192 - width))
  const top = Math.max(8, Math.min(item.y, 742 - height))
  return { ...item, left, top, width, height, lines, overflow: height > 734 }
}
const preview = computed(() => draft.value && layout({ ...draft.value, text: draft.value.text || '文字', size: fontSize.value }))

function choose(next) {
  if (next === tool.value) return
  draft.value = null
  tool.value = next
}
function escape() {
  if (draft.value) draft.value = null
  else emit('close')
}
function placeCenter() {
  if (ready.value && tool.value === 'text') beginText(520, 340)
}
function beginText(x, y, old) {
  if (draft.value) {
    Object.assign(draft.value, { x, y })
  } else if (old) {
    fontSize.value = old.size
    textColor.value = old.color
    draft.value = { id: old.id, x: old.x, y: old.y, text: old.text }
  } else {
    draft.value = { x, y, text: '' }
  }
  nextTick(() => input.value?.focus())
}
function enter(e) {
  if (e.isComposing) return
  e.preventDefault()
  saveText()
}
function saveText() {
  if (!ready.value || !draft.value?.text.trim() || preview.value.overflow) return
  props.send({ op: draft.value.id ? 'edit' : 'add', ...draft.value, color: color.value, size: fontSize.value })
  draft.value = null
}

function point(e) {
  const rect = paper.value.getBoundingClientRect()
  const value = (n, size) => Math.round(Math.max(0, Math.min(1, n)) * size)
  return [value((e.clientX - rect.left) / rect.width, 1200), value((e.clientY - rect.top) / rect.height, 750)]
}
function down(e) {
  if (!ready.value || !e.isPrimary || e.button !== 0 || stroke.value) return
  const [x, y] = point(e)
  if (tool.value === 'text') {
    const id = Number(e.target.closest('text')?.dataset.id)
    beginText(x, y, items.value.find(item => item.id === id && item.owner === props.owner))
    return
  }
  pointer = e.pointerId
  lastPreview = performance.now()
  paper.value.setPointerCapture(pointer)
  stroke.value = { points: [x, y], color: color.value, size: penSize.value }
}
function move(e) {
  if (!stroke.value || pointer !== e.pointerId) return
  let pts = stroke.value.points
  const samples = e.getCoalescedEvents?.()
  for (const sample of samples?.length ? samples : [e]) {
    const [x, y] = point(sample)
    if (x === pts.at(-2) && y === pts.at(-1)) continue
    // Thin long strokes in pairs, preserving both axes and the starting point.
    if (pts.length >= 2048) pts = pts.filter((_, index) => index % 4 < 2)
    pts.push(x, y)
  }
  stroke.value = { ...stroke.value, points: pts }
  if (e.type === 'pointermove' && performance.now() - lastPreview >= 120) {
    lastPreview = performance.now()
    const stride = Math.ceil(pts.length / 256) * 2
    const points = pts.filter((_, i) => i % stride < 2)
    props.send({ op: 'preview', ...stroke.value, points })
  }
}
function up(e) {
  if (!stroke.value || pointer !== e.pointerId) return
  move(e)
  const item = stroke.value
  pending.value = [...pending.value, { ...item, id: --localId }]
  props.send({ op: 'add', ...item })
  stroke.value = null
}
function cancelStroke(e) {
  if (pointer === e.pointerId) stroke.value = null
}
function undo() {
  if (mine.value && ready.value) props.send({ op: 'remove', id: mine.value.id })
}
async function clearAll() {
  try {
    await confirmBox({ title: '清空白板？', message: '所有人的画笔和文字都会被清除，无法恢复。', confirmText: '清空', danger: true })
  } catch { return }
  if (ready.value && paper.value) props.send({ op: 'clear' })
}
</script>

<style scoped>
.whiteboard { display: flex; flex-direction: column; height: 100%; min-height: 260px; gap: 12px; align-items: center; }
.toolbar, .tools, .style-tools, .swatches, .editor, label, button { display: flex; align-items: center; justify-content: center; }
.toolbar, .editor { max-width: 100%; background: white; border: 1px solid var(--line); border-radius: 16px; box-shadow: 0 3px 12px #2134520a; padding: 5px; gap: 10px; }
.toolbar { flex-wrap: wrap; }
.tools { gap: 2px; }
button, select { border: 0; font: inherit; color: var(--text-2); cursor: pointer; border-radius: 10px; background: transparent; }
button { gap: 5px; height: 38px; padding: 0 10px; font-size: 14px; font-weight: 550; }
button svg { width: 18px; height: 18px; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
button b { font: 650 21px/1 var(--font-display); }
button:disabled { opacity: .38; cursor: default; }
button:hover:not(:disabled) { background: var(--ink-3); }
.tools button[aria-pressed=true] { color: var(--signal); background: var(--signal-soft); }
.actions button { width: 38px; }
.style-tools { gap: 8px; padding-inline: 12px; border-inline: 1px solid var(--line); }
label { gap: 6px; font-size: 13px; color: var(--text-2); }
select { min-height: 32px; padding: 0 5px; background: var(--ink-3); color: var(--text-1); font-variant-numeric: tabular-nums; }
.swatch, .custom { position: relative; width: 30px; height: 36px; padding: 0; }
i { display: block; width: 19px; height: 19px; border-radius: 50%; border: 1px solid #14233c15; }
.swatch[aria-pressed=true] i { outline: 1.5px solid var(--text-1); outline-offset: 2px; }
.custom::before { position: absolute; content: ''; width: 22px; height: 22px; border-radius: 50%; background: conic-gradient(#dd3737,#efa622,#13aa77,#23a4ed,#5a29dd,#dd3737); }
.custom i { position: relative; border: 2px solid white; width: 15px; height: 15px; }
.custom input { position: absolute; inset: 0; width: 100%; height: 100%; opacity: 0; z-index: 1; cursor: pointer; }
.custom:focus-within { outline: 2px solid var(--signal); }
.editor { width: min(100%, 560px); gap: 3px; }
textarea { flex: 1; min-width: 0; resize: vertical; padding: 8px 10px; font: inherit; font-size: 16px; border: 1px solid var(--line); border-radius: 10px; max-height: 96px; }
.editor .primary, .editor .primary:hover { color: white; background: var(--signal); }
.paper-wrap { flex: 1; min-height: 120px; width: 100%; display: grid; place-items: center; container-type: size; }
.paper { display: block; width: min(100cqw, 160cqh); aspect-ratio: 8 / 5; background: white; border-radius: 12px; outline: 1px solid #d7dfe9; box-shadow: 0 5px 18px #2736540a; cursor: crosshair; touch-action: none; user-select: none; -webkit-user-select: none; }
.paper:focus-visible { outline: 2px solid var(--signal); }
.paper.typing, .editable { cursor: text; }
.editable:hover { text-decoration: underline; }
polyline { stroke-linecap: round; stroke-linejoin: round; fill: none; pointer-events: none; }
.hint { font-size: 12px; line-height: 1.5; color: var(--text-2); text-align: center; }
.error { color: #ae2419; }
@media (max-width: 730px) {
  .whiteboard { gap: 10px; }
  .toolbar { width: min(100%, 380px); justify-content: space-between; gap: 3px; }
  .style-tools { order: 1; width: 100%; padding: 2px 0 0; border: none; border-top: 1px solid var(--line-soft); gap: 4px; justify-content: space-evenly; }
  .swatch, .custom { width: clamp(24px, 7.8vw, 32px); height: 38px; }
  i { width: 17px; height: 17px; }
  .tools button { padding-inline: 7px; height: 42px; }
  .actions button { width: 34px; }
  label { gap: 3px; }
  select { padding: 0 3px; }
  .paper-wrap { flex: none; aspect-ratio: 8 / 5; }
  .whiteboard { justify-content: center; }
  .hint { max-width: 94%; }
  .whiteboard { min-height: max(340px, calc(62.5vw + 200px)); }
}
</style>
