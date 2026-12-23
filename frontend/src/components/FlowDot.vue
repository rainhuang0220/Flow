<template>
  <button ref="trigger" type="button" class="pocket-dot" :aria-label="label" :title="label"
    :aria-description="playable ? '长按或 Shift 加 Enter 进入游戏' : undefined"
    aria-haspopup="dialog" :aria-expanded="opened || arcadeOpen" data-testid="flow-install"
    @click="tap" @pointerdown="beginPress" @pointermove="movePress" @pointerup="finishPress"
    @pointercancel="cancelPress" @lostpointercapture="finishPress" @contextmenu.prevent @keydown.shift.enter.prevent="launch">
    <span class="dot-letter" aria-hidden="true">.</span><span ref="dot" class="dot-core" :class="{ holding, flying: arcadeOpen }" aria-hidden="true">
      <svg v-if="!bundled" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <path d="M10 3v10m-4-4 4 4 4-4M4 16.5h12"/>
      </svg>
    </span>
  </button>
  <InstallDialog v-if="opened" @closed="closeInstall" />
  <FlowArcade v-if="playable" ref="arcade" @closed="returnToDot" />
</template>
<script setup>
import { ref, onUnmounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import FlowArcade from './FlowArcade.vue'
import InstallDialog from './InstallDialog.vue'

const props = defineProps({ playable: Boolean })
const emit = defineEmits(['pocket'])
// The bundled Android WebView already has the client installed and cannot download files.
const bundled = import.meta.env.VITE_PACKAGED === '1'
const label = bundled ? '打开个人空间' : '安装 Flow'
const route = useRoute()
const router = useRouter()
const opened = ref(!bundled && route.query.install === '1')
const trigger = ref(null)
const dot = ref(null)
const arcade = ref(null)
const arcadeOpen = ref(false)
const holding = ref(false)
let press
let pressTimer
let suppressClick = false

function beginPress(event) {
  if (!event.isPrimary || event.button !== 0 || arcadeOpen.value) return
  suppressClick = false
  holding.value = props.playable
  press = { id: event.pointerId, x: event.clientX, y: event.clientY }
  event.currentTarget.setPointerCapture(event.pointerId)
  if (props.playable) pressTimer = setTimeout(launch, 440)
}
function movePress(event) {
  if (press?.id !== event.pointerId || Math.hypot(event.clientX - press.x, event.clientY - press.y) < 12) return
  cancelPress()
}
function finishPress(event) {
  if (press?.id === event.pointerId) clearPress()
}
function cancelPress() { suppressClick = true; clearPress() }
function clearPress() {
  clearTimeout(pressTimer)
  press = null
  holding.value = false
}
function tap(event) {
  if (arcadeOpen.value || (suppressClick && event.detail > 0)) return
  if (bundled) emit('pocket')
  else opened.value = true
}
function closeInstall() {
  opened.value = false
  if (route.query.install === '1') {
    const query = { ...route.query }
    delete query.install
    router.replace({ query, hash: route.hash })
  }
  trigger.value?.focus({ preventScroll: true })
}
function launch() {
  if (!props.playable || arcadeOpen.value || opened.value || !dot.value) return
  suppressClick = true
  clearPress()
  arcadeOpen.value = true
  arcade.value.show(() => dot.value.getBoundingClientRect())
}
function returnToDot() {
  arcadeOpen.value = false
  trigger.value?.focus({ preventScroll: true })
}
onUnmounted(clearPress)
</script>
<style scoped>
.pocket-dot { position: relative; display: inline-block; touch-action: manipulation; user-select: none; -webkit-touch-callout: none; background: none; padding: 0; margin: 0; border: 0; font: inherit; letter-spacing: inherit; line-height: inherit; color: var(--signal); cursor: pointer; }
.dot-letter { color: transparent; }
.dot-core {
  position: absolute; width: .20em; height: .20em; left: calc(50% - .025em); bottom: .15em;
  border-radius: 50%; background: var(--signal); transform: translateX(-50%);
  transition: transform 180ms cubic-bezier(.22,.75,.25,1); pointer-events: none;
}
.dot-core.flying { visibility: hidden; }
.dot-core.holding { transform: translateX(-50%) scale(1.14); }
@media (prefers-reduced-motion: reduce) { .dot-core { transition: none; } }
/* Keep keyboard focus visible on the dot, not the full-height typographic box. */
.pocket-dot:focus-visible { outline: none; }
.pocket-dot:focus-visible .dot-core { outline: 2px solid var(--signal); outline-offset: 3px; }
/* Enlarge the hit target without moving the wordmark or its baseline. */
.pocket-dot::before {
  content: ''; position: absolute; width: max(44px, .32em); height: max(44px, .32em);
  left: calc(50% - .025em); bottom: .25em; transform: translate(-50%, 50%);
}
.dot-core svg {
  position: absolute; inset: 12%; width: 76%; height: 76%; color: white;
  opacity: 0; transform: translateY(-12%); transition: opacity .16s, transform .2s;
}
@media (hover: hover) {
  .pocket-dot:hover .dot-core:not(.holding) { transform: translateX(-50%) scale(1.16); }
  .pocket-dot:hover .dot-core:not(.holding) svg { opacity: 1; transform: none; }
}
.pocket-dot:focus-visible .dot-core svg { opacity: 1; transform: none; }
@media (max-width: 900px) {
  .dot-core { width: max(.2em, 11px); height: max(.2em, 11px); }
  .dot-core svg { display: none; }
}
@media (prefers-reduced-motion: reduce) { .dot-core svg { transition: none; } }
</style>
