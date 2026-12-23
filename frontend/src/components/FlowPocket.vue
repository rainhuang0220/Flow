<template>
  <button ref="trigger" type="button" class="user-name" title="打开个人空间" aria-haspopup="dialog"
    :aria-expanded="opened" data-testid="flow-pocket" @click="open">
    <svg width="14" height="14" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" aria-hidden="true">
      <path d="M5 2.5h10a2.5 2.5 0 0 1 2.5 2.5v7L12 17.5H5A2.5 2.5 0 0 1 2.5 15V5A2.5 2.5 0 0 1 5 2.5Z"/><path d="M12 17.5V12h5.5M6 7h8M6 10h4"/>
    </svg>
    <slot /><span class="space-label">，打开个人空间</span>
  </button>
  <Teleport to="body">
    <dialog ref="dialog" class="pocket" aria-label="个人空间" @close="closed" @click.self="close">
      <div class="pocket-body">
        <header>
          <h2><span class="blue-dot"></span> 我的空间</h2>
          <div class="tools">
            <button type="button" class="new-note" aria-label="添加便签" data-testid="pocket-add" :disabled="cards.length >= 200 || !writable" @click="add">＋</button>
            <button class="close" type="button" aria-label="关闭个人空间" @click="close">×</button>
          </div>
        </header>
        <div ref="board" class="board" :style="{ '--board-height': boardHeight + 'px' }" @dblclick.self="add">
          <div v-if="!cards.length" class="empty">
            <button type="button" :disabled="!writable" @click="add">＋</button>
            <span>随手放下一张便签</span>
          </div>
          <article v-for="card in cards" :key="card.id" class="note"
            :class="'tone-' + card.tone" :style="{ '--x': card.x, '--y': card.y + 'px' }" :data-id="card.id">
            <div class="note-head">
              <button type="button" class="grip" aria-label="移动便签（方向键）" title="拖动便签" @pointerdown="startDrag($event, card)" @pointermove="moveDrag" @pointerup="finishDrag" @pointercancel="finishDrag" @lostpointercapture="finishDrag" @keydown="moveKey($event, card)">⠿</button>
              <button type="button" class="remove" aria-label="移除便签" @click="remove(card)">×</button>
            </div>
            <textarea v-model="card.text" aria-label="便签内容" placeholder="写点什么…" maxlength="20000" @input="save"></textarea>
            <a v-if="safeLink(card.text)" :href="safeLink(card.text)" target="_blank" rel="noopener noreferrer" class="open-link">打开链接 ↗</a>
          </article>
        </div>
        <footer>
          <span>仅此浏览器 · 退出后仍保留 · 自动保存</span>
          <button v-if="removed" type="button" class="undo" @click="undo">撤销移除</button>
          <span v-if="error" role="alert" class="error">{{ error }}</span>
        </footer>
      </div>
    </dialog>
  </Teleport>
</template>
<script setup>
import { computed, nextTick, ref } from 'vue'
const props = defineProps({ account: { type: [String, Number], required: true } })
const legacyKey = 'flow.pocket.' + props.account
const key = legacyKey + '.space.v1'
const cards = ref([])
const error = ref('')
const writable = ref(true)
const removed = ref(null)
const trigger = ref(null)
const dialog = ref(null)
const board = ref(null)
const opened = ref(false)
const cardWidth = 214
const cardHeight = 164
const padding = 16
const stepY = 184
const boardHeight = computed(() => Math.max(360, ...cards.value.map(card => card.y + cardHeight + padding)))
function id() { return crypto.randomUUID?.() || String(Date.now()) + Math.random() }
function safeLink(text) {
  try {
    const trimmed = text.trim()
    if (!/^https?:\/\/\S+$/i.test(trimmed)) return ''
    const url = new URL(trimmed)
    return ['http:', 'https:'].includes(url.protocol) ? url.href : ''
  } catch { return '' }
}
function makeCard(text = '', index = cards.value.length) {
  return { id: id(), text, tone: index % 3, x: (index % 3) / 2, y: padding + Math.floor(index / 3) * stepY }
}
try {
  const raw = localStorage.getItem(key)
  if (raw !== null) {
    const saved = JSON.parse(raw)
    if (!Array.isArray(saved)) throw new Error('invalid cards')
    cards.value = saved.filter(card => card && typeof card.id === 'string' && typeof card.text === 'string').map(card => ({
      id: card.id, text: card.text, tone: [0, 1, 2].includes(card.tone) ? card.tone : 0,
      x: Math.max(0, Math.min(1, Number(card.x) || 0)), y: Math.max(padding, Math.min(40000, Number(card.y) || padding))
    }))
  } else {
    const legacy = JSON.parse(localStorage.getItem(legacyKey) || '{}')
    const text = []
    if (typeof legacy.notes === 'string' && legacy.notes.trim()) text.push(legacy.notes)
    if (Array.isArray(legacy.tasks)) for (const task of legacy.tasks) if (typeof task?.text === 'string') text.push((task.done ? '✓ ' : '☐ ') + task.text)
    if (Array.isArray(legacy.links)) for (const link of legacy.links) if (typeof link?.text === 'string') text.push(link.text)
    cards.value = text.map((value, index) => makeCard(value, index))
    // Keep the legacy record untouched; the first edit creates a separate versioned space.
  }
} catch {
  writable.value = false
  error.value = '无法读取本机空间，原有内容未被覆盖'
}
function save() {
  if (!writable.value) return
  try { localStorage.setItem(key, JSON.stringify(cards.value)); error.value = '' }
  catch { error.value = '本机存储失败，内容尚未保存' }
}
function open() { dialog.value.showModal(); opened.value = true }
defineExpose({ open })
function close() { dialog.value.close() }
function closed() { opened.value = false; trigger.value?.focus() }
function travel() { return Math.max(0, (board.value?.clientWidth || 740) - cardWidth - padding * 2) }
function add() {
  if (!writable.value || cards.value.length >= 200) return
  const card = makeCard()
  const span = travel()
  const cols = Math.max(1, Math.floor((span + cardWidth + 12) / (cardWidth + 12)))
  // Find an unoccupied place before extending the board; existing notes never jump.
  for (let i = 0; i < 800; i++) {
    const x = cols === 1 ? 0 : (i % cols) / (cols - 1)
    const y = padding + Math.floor(i / cols) * stepY
    const blocked = cards.value.some(other => Math.abs((other.x - x) * span) < cardWidth + 8 && Math.abs(other.y - y) < cardHeight + 8)
    if (!blocked) { card.x = x; card.y = y; break }
  }
  cards.value.push(card)
  save()
  nextTick(() => {
    const node = [...(board.value?.querySelectorAll('.note') || [])].find(n => n.dataset.id === card.id)
    node?.querySelector('textarea')?.focus()
    node?.scrollIntoView({ block: 'nearest' })
  })
}
function remove(card) {
  if (!writable.value) return
  const index = cards.value.findIndex(item => item.id === card.id)
  if (index < 0) return
  removed.value = { card, index }
  cards.value.splice(index, 1); save()
}
function undo() {
  if (!removed.value) return
  cards.value.splice(removed.value.index, 0, removed.value.card); removed.value = null; save()
}
let drag = null
function startDrag(event, card) {
  if (!writable.value || event.button !== 0 || travel() === 0) return
  drag = { card, pointer: event.pointerId, startX: event.clientX, startY: event.clientY, x: card.x, y: card.y }
  event.currentTarget.setPointerCapture(event.pointerId)
}
function place(card, px, py) {
  const span = travel()
  card.x = span ? Math.max(0, Math.min(1, px / span)) : 0
  card.y = Math.max(padding, Math.min(boardHeight.value - cardHeight - padding + stepY, py))
}
function moveDrag(event) {
  if (!drag || event.pointerId !== drag.pointer) return
  place(drag.card, drag.x * travel() + event.clientX - drag.startX, drag.y + event.clientY - drag.startY)
}
function finishDrag(event) {
  if (!drag || event.pointerId !== drag.pointer) return
  drag = null; save()
}
function moveKey(event, card) {
  const delta = { ArrowLeft: [-12, 0], ArrowRight: [12, 0], ArrowUp: [0, -12], ArrowDown: [0, 12] }[event.key]
  if (!delta || !writable.value) return
  event.preventDefault()
  place(card, card.x * travel() + delta[0], card.y + delta[1]); save()
}
</script>
<style scoped>
button.user-name { display: inline-flex; align-items: center; gap: 5px; border: 0; background: none; font: 600 13px var(--font-body); color: var(--text-1); }
.user-name svg { color: var(--text-2); }
.user-name:hover, .user-name:hover svg { color: var(--signal); }
.space-label { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
.pocket { position: fixed; inset: 0; margin: auto; width: min(800px, calc(100% - 28px)); max-height: calc(100% - 28px); border: 1px solid var(--line); border-radius: 18px; background: var(--ink-2); color: var(--text-1); box-shadow: 0 24px 80px #0f172a24; padding: 0; }
.pocket::backdrop { background: #0f172a20; }
.pocket-body { padding: 18px; font: 14px/1.5 var(--font-body, sans-serif); }
header, footer { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
header { margin-bottom: 14px; }
h2 { display: flex; align-items: center; gap: 8px; font-size: 18px; font-weight: 650; }
.blue-dot { width: 10px; height: 10px; border-radius: 50%; background: var(--signal); }
.tools { display: flex; align-items: center; gap: 8px; }
button { font: inherit; cursor: pointer; }
.new-note, .close { width: 34px; height: 34px; border: 0; border-radius: 9px; background: transparent; color: var(--text-2); font-size: 22px; }
.new-note { background: var(--signal); color: white; }
.new-note:disabled { opacity: .5; }
.board { position: relative; min-height: var(--board-height); border: 1px solid var(--line); border-radius: 12px; background-color: #f8fafc; background-image: radial-gradient(#cbd5e155 1px, transparent 1px); background-size: 18px 18px; }
.empty { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 9px; color: var(--text-3); }
.empty button { width: 48px; height: 48px; border: 1px dashed #aabbd3; border-radius: 13px; color: var(--signal); background: white; font-size: 25px; }
.note { position: absolute; left: calc(16px + (100% - 246px) * var(--x)); top: var(--y); width: 214px; height: 164px; display: flex; flex-direction: column; padding: 8px 12px; border: 1px solid #dfdfd8; border-radius: 10px; background: #fffef5; box-shadow: 0 5px 15px #0f172a0a; color: #283245; }
.note.tone-1 { background: #f0f5ff; border-color: #dce5f5; }
.note.tone-2 { background: #f3f8f3; border-color: #dbe8de; }
.note:focus-within { z-index: 2; outline: 1px solid #95b3ff; }
.note-head { display: flex; align-items: center; justify-content: space-between; }
.grip, .remove { background: transparent; border: 0; color: #7a8594; font-size: 18px; height: 24px; width: 28px; }
.grip { cursor: grab; touch-action: none; }
.grip:active { cursor: grabbing; }
.note textarea { flex: 1; min-height: 0; width: 100%; border: 0; resize: none; padding: 6px 0; font: inherit; line-height: 1.55; color: inherit; background: transparent; outline: none; }
.open-link { color: #2563eb; font-size: 11px; text-decoration: none; align-self: flex-start; }
footer { margin-top: 10px; flex-wrap: wrap; color: var(--text-3); font-size: 11px; }
.undo { background: none; color: var(--signal); border: 0; padding: 0; }
.error { color: #b42318; }
@media (max-width: 680px) {
  .pocket-body { padding: 12px; }
  .board { min-height: 280px; display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 180px), 1fr)); gap: 10px; padding: 10px; }
  .note { position: relative; left: auto; top: auto; width: auto; min-width: 0; height: 155px; }
  .grip { visibility: hidden; pointer-events: none; }
}
</style>
