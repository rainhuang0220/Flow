<template>
  <Teleport to="body">
    <dialog ref="dialog" class="arcade" aria-label="Arcade" data-testid="flow-arcade" @cancel.prevent="leave" @keydown="onKey">
      <div ref="wash" class="wash" aria-hidden="true"></div>
      <main ref="scene" class="scene" :class="{ revealed }" :inert="!revealed">
        <header class="hud">
          <div><span>HP</span><strong data-testid="arcade-hp">{{ stats.hp }}</strong></div>
          <div><span>SCORE</span><strong data-testid="arcade-score">{{ stats.score }}</strong></div>
          <div><span>STAGE</span><strong>{{ stats.stage }}</strong></div>
          <button ref="exitButton" class="exit" type="button" aria-label="Exit game" @click="leave">×</button>
        </header>
        <div class="board" @pointerdown="startSwipe" @pointerup="endSwipe" @pointercancel="swipe = null">
          <canvas ref="canvas" :width="columns * tile * 2" :height="rows * tile * 2" aria-label="Maze board" tabindex="-1"></canvas>
          <div v-if="stats.status === 'over'" class="result" aria-live="polite">
            <strong>GAME OVER</strong><button type="button" @click="retry">RETRY</button>
          </div>
          <div v-else-if="stats.status === 'clear'" class="stage-next" role="status">STAGE {{ stats.stage + 1 }}</div>
        </div>
        <nav class="directions" aria-label="Move">
          <button v-for="move in moves" :key="move.key" :class="move.key" type="button" :aria-label="move.key"
            @click="steer(move.key)">{{ arrows[move.key] }}</button>
        </nav>
      </main>
      <div ref="flight" class="flight" aria-hidden="true"></div>
    </dialog>
  </Teleport>
</template>

<script setup>
import { onBeforeUnmount, ref } from 'vue'
import { advance, columns, loadStage, moves, newRun, rows, stepMs } from './flowArcade.js'

const emit = defineEmits(['closed'])
const dialog = ref(null)
const scene = ref(null)
const wash = ref(null)
const canvas = ref(null)
const flight = ref(null)
const exitButton = ref(null)
const revealed = ref(false)
const stats = ref({ hp: 3, score: 0, stage: 1, status: 'ready' })
const tile = 28
const playerRadius = 9
const arrows = { up: '↑', left: '←', down: '↓', right: '→' }
const keyMap = { ArrowUp: 'up', ArrowLeft: 'left', ArrowDown: 'down', ArrowRight: 'right', w: 'up', a: 'left', s: 'down', d: 'right' }
const sentryColors = ['#b55842', '#8352a6', '#a67b34', '#336b78', '#a54a75']
const signal = '#2563eb'
let run, frame, lastStep, progress = 1, stageTimer, origin, swipe
let phase = 'closed'
let animations = []
let wallsPath
let movingDot = false

function syncStats() {
  stats.value = { hp: run.hp, score: run.score, stage: run.stage, status: run.status }
}

function prepareBoard() {
  wallsPath = new Path2D()
  run.walls.forEach((row, y) => row.forEach((wall, x) => {
    if (!wall) return
    const left = x * tile, top = y * tile
    const right = left + tile, bottom = top + tile
    if (run.walls[y - 1]?.[x] === false) { wallsPath.moveTo(left, top); wallsPath.lineTo(right, top) }
    if (run.walls[y + 1]?.[x] === false) { wallsPath.moveTo(left, bottom); wallsPath.lineTo(right, bottom) }
    if (row[x - 1] === false) { wallsPath.moveTo(left, top); wallsPath.lineTo(left, bottom) }
    if (row[x + 1] === false) { wallsPath.moveTo(right, top); wallsPath.lineTo(right, bottom) }
  }))
  progress = 1
  syncStats()
  draw()
}

function restart() {
  stop()
  run = newRun()
  prepareBoard()
}

function retry() {
  restart()
  // The Retry button disappears on reset. Keep focus inside the game.
  canvas.value?.focus({ preventScroll: true })
}

function steer(key) {
  if (phase !== 'open' || !['ready', 'hit', 'playing'].includes(run.status)) return
  run.queued = moves.find(move => move.key === key)
  if (run.status === 'playing') return
  run.status = 'playing'
  lastStep = performance.now() - stepMs(run.stage)
  frame = requestAnimationFrame(loop)
}

function onKey(event) {
  const key = keyMap[event.key] || keyMap[event.key.toLowerCase()]
  if (!key || event.ctrlKey || event.metaKey || event.altKey || phase !== 'open') return
  event.preventDefault()
  steer(key)
}

function startSwipe(event) {
  if (event.pointerType === 'mouse' || event.target.closest('button')) return
  swipe = { id: event.pointerId, x: event.clientX, y: event.clientY }
  event.currentTarget.setPointerCapture(event.pointerId)
}
function endSwipe(event) {
  if (swipe?.id !== event.pointerId) return
  const dx = event.clientX - swipe.x
  const dy = event.clientY - swipe.y
  swipe = null
  if (Math.hypot(dx, dy) < 15) return
  steer(Math.abs(dx) > Math.abs(dy) ? (dx < 0 ? 'left' : 'right') : (dy < 0 ? 'up' : 'down'))
}

function stop() {
  cancelAnimationFrame(frame)
  clearTimeout(stageTimer)
  swipe = null
}

function loop(now) {
  const duration = stepMs(run.stage)
  if (now - lastStep >= duration) {
    advance(run)
    syncStats()
    lastStep = now
  }
  progress = run.status === 'playing' ? (now - lastStep) / duration : 1
  draw()
  if (run.status === 'playing') frame = requestAnimationFrame(loop)
  if (run.status === 'clear') {
    stageTimer = setTimeout(() => {
      loadStage(run, run.stage + 1)
      prepareBoard()
    }, 760)
  }
}

function center(actor) {
  return {
    x: (actor.from.x + (actor.x - actor.from.x) * progress + .5) * tile,
    y: (actor.from.y + (actor.y - actor.from.y) * progress + .5) * tile
  }
}

function draw() {
  const context = canvas.value?.getContext('2d')
  if (!context || !run) return
  context.setTransform(2, 0, 0, 2, 0, 0)
  const disk = (x, y, radius, color) => {
    context.beginPath()
    context.arc(x, y, radius, 0, 2 * Math.PI)
    context.fillStyle = color
    context.fill()
  }
  context.fillStyle = '#fffcf6'
  context.fillRect(0, 0, columns * tile, rows * tile)
  context.fillStyle = '#dce5f2'
  run.walls.forEach((row, y) => row.forEach((wall, x) => {
    if (wall) context.fillRect(x * tile, y * tile, tile, tile)
  }))
  context.strokeStyle = '#39577d'
  context.lineWidth = 2
  context.lineJoin = context.lineCap = 'round'
  context.stroke(wallsPath)
  for (const [id, kind] of run.pellets) {
    const x = (id % columns + .5) * tile
    const y = (Math.floor(id / columns) + .5) * tile
    if (kind === 2) disk(x, y, 7.5, '#f7e4c5')
    disk(x, y, kind === 2 ? 4.6 : 2, kind === 2 ? '#ad653e' : '#ba8952')
  }
  run.sentries.forEach((sentry, i) => {
    const { x, y } = center(sentry)
    const color = run.power || sentry.wait ? '#9ea9b9' : sentryColors[i]
    context.save()
    context.translate(x, y)
    context.rotate(Math.PI / 4)
    context.fillStyle = color
    context.beginPath()
    context.roundRect(-6, -6, 12, 12, 2.1)
    context.fill()
    context.restore()
    disk(x, y, 2, '#fff5e7')
  })
  if (movingDot) return
  const { x, y } = center(run.player)
  if (run.power) disk(x, y, 12, '#b5d0ff')
  disk(x, y, playerRadius, signal)
  disk(x + Math.cos(run.player.angle) * 4, y + Math.sin(run.player.angle) * 4, 1.7, '#fff')
}

function playerPoint() {
  const rect = canvas.value.getBoundingClientRect()
  const { x, y } = center(run.player)
  const scale = rect.width / (columns * tile)
  return { x: rect.left + x * scale, y: rect.top + y * scale, radius: playerRadius * scale }
}

function homePoint() {
  const rect = origin()
  return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, radius: rect.width / 2 }
}

function flightFrames(from, to) {
  const dx = to.x - from.x, dy = to.y - from.y
  const bow = Math.min(56, Math.hypot(dx, dy) * .18)
  const cx = from.x + dx * .66 + bow
  const cy = from.y + dy * .3 - bow
  return Array.from({ length: 25 }, (_, i) => {
    const t = i / 24, rest = 1 - t
    const x = rest * rest * from.x + 2 * rest * t * cx + t * t * to.x
    const y = rest * rest * from.y + 2 * rest * t * cy + t * t * to.y
    const scale = (from.radius * rest + to.radius * t) / 10
    return { transform: `translate(${x}px, ${y}px) scale(${scale})` }
  })
}

function cancelAnimations() {
  animations.forEach(animation => animation.cancel())
  animations = []
}

async function transition(from, to, opening, washOpacity = 0, sceneOpacity = 0) {
  cancelAnimations()
  if (matchMedia('(prefers-reduced-motion: reduce)').matches || !flight.value.animate) return
  const duration = opening ? 740 : 560
  flight.value.style.visibility = 'visible'
  animations = [
    flight.value.animate(flightFrames(from, to), { duration, fill: 'both', easing: 'cubic-bezier(.3,.1,.2,1)' }),
    wash.value.animate([{ opacity: washOpacity }, { opacity: opening ? 1 : 0 }], {
      duration: opening ? 560 : 510, delay: opening ? 40 : 50, fill: 'both', easing: 'cubic-bezier(.25,.1,.25,1)'
    }),
    scene.value.animate([{ opacity: sceneOpacity }, { opacity: opening ? 1 : 0 }], {
      duration: opening ? 440 : 225, delay: opening ? 165 : 0, fill: 'both', easing: 'ease-out'
    })
  ]
  await Promise.all(animations.map(animation => animation.finished.catch(() => {})))
}

async function show(getOrigin) {
  if (phase !== 'closed') return
  phase = 'opening'
  origin = getOrigin
  movingDot = true
  flight.value.style.visibility = 'hidden'
  dialog.value.showModal()
  restart()
  await transition(homePoint(), playerPoint(), true)
  if (phase !== 'opening') return
  phase = 'open'
  movingDot = false
  draw()
  flight.value.style.visibility = 'hidden'
  revealed.value = true
  wash.value.style.opacity = '1'
  scene.value.style.opacity = '1'
  cancelAnimations()
  requestAnimationFrame(() => { if (phase === 'open') exitButton.value?.focus({ preventScroll: true }) })
}

async function leave() {
  if (phase === 'closed' || phase === 'closing') return
  let from = playerPoint()
  if (phase === 'opening' && flight.value.style.visibility === 'visible') {
    const transform = new DOMMatrixReadOnly(getComputedStyle(flight.value).transform)
    from = { x: transform.e, y: transform.f, radius: transform.a * 10 }
  }
  const washOpacity = getComputedStyle(wash.value).opacity
  const sceneOpacity = getComputedStyle(scene.value).opacity
  phase = 'closing'
  revealed.value = false
  stop()
  movingDot = true
  draw()
  await transition(from, homePoint(), false, washOpacity, sceneOpacity)
  if (!dialog.value) return
  dialog.value.close()
  cancelAnimations()
  wash.value.style.opacity = '0'
  scene.value.style.opacity = '0'
  phase = 'closed'
  emit('closed')
}

defineExpose({ show })
onBeforeUnmount(() => { phase = 'closed'; cancelAnimations(); stop() })
</script>

<style scoped>
.arcade {
  position: fixed; inset: 0; margin: 0; border: 0; padding: 0; width: 100%; height: 100%;
  max-width: none; max-height: none; overflow: auto; overscroll-behavior: contain;
  background: transparent; color: #24354b;
}
.arcade::backdrop { background: transparent; }
.wash { position: fixed; inset: 0; opacity: 0; background: #f5f5f0; pointer-events: none; }
.scene {
  position: relative; width: min(100%, 660px); min-height: 100%; margin-inline: auto;
  padding: 28px 18px 24px; opacity: 0;
  display: flex; flex-direction: column; align-items: center; justify-content: center;
  --board-width: min(100%, max(270px, calc((100dvh - 190px) * 17 / 13)));
}
.hud {
  position: relative; width: var(--board-width); display: grid;
  grid-template-columns: auto 1fr auto auto; gap: clamp(10px, 4vw, 26px); align-items: center;
  margin-bottom: 12px; font: 600 11px var(--font-mono, monospace); letter-spacing: .09em;
}
.hud > div { display: flex; gap: 7px; align-items: baseline; }
.hud strong { color: #13263d; font-size: 15px; letter-spacing: 0; font-variant-numeric: tabular-nums; }
.board {
  width: var(--board-width); position: relative; overflow: hidden; border-radius: 12px;
  border: 1px solid #69819c; box-shadow: 0 10px 36px #233a5720; touch-action: none;
}
canvas { display: block; width: 100%; height: auto; }
.exit, .result button, .directions button {
  color: #2a4262; background: #fffaf2; border: 1px solid #bdc7d2; border-radius: 8px;
  font: inherit; cursor: pointer; touch-action: manipulation;
}
.exit { width: 36px; height: 36px; font-size: 23px; line-height: 1; }
button:focus-visible { outline: 2px solid #2563eb; outline-offset: 3px; }
.result, .stage-next {
  position: absolute; inset: 0; display: grid; place-content: center; justify-items: center; gap: 12px;
  background: #f5f5f0ec; color: #13263d; font: 700 22px var(--font-display); letter-spacing: .11em;
}
.result button { font: 700 12px var(--font-mono, monospace); padding: 10px 16px; letter-spacing: .08em; }
.directions { display: grid; grid-template-columns: repeat(3, 44px); gap: 4px; margin-top: 16px; }
.directions .up { grid-column: 2; }
.directions .left { grid-column: 1; grid-row: 2; }
.directions .down { grid-column: 2; grid-row: 2; }
.directions .right { grid-column: 3; grid-row: 2; }
.directions button { height: 42px; font-size: 18px; }
.flight {
  position: fixed; z-index: 1; top: -10px; left: -10px; width: 20px; height: 20px;
  background: var(--signal); border-radius: 50%; visibility: hidden; pointer-events: none;
}
@media (max-width: 480px) {
  .scene { padding-inline: 12px; }
  .hud { gap: 10px; }
}
</style>
