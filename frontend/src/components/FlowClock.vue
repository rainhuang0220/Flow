<template>
  <span class="clock-letter" aria-hidden="true">
    <span class="clock-fallback">O</span><svg viewBox="0 0 104 104" class="clock-ink">
      <defs><path id="flow-clock-orbit" d="M52 20 a32 32 0 1 1 0 64 a32 32 0 1 1 0 -64"/></defs>
      <g class="clock-orbit">
        <text><textPath href="#flow-clock-orbit" textLength="201.06" lengthAdjust="spacingAndGlyphs">{{ time }}</textPath></text>
      </g>
    </svg>
  </span>
</template>
<script setup>
import { ref, onMounted, onUnmounted } from 'vue'
const time = ref('')
let timer
function update() {
  const now = new Date()
  const pad = n => String(n).padStart(2, '0')
  time.value = `${now.getFullYear()}.${pad(now.getMonth() + 1)}.${pad(now.getDate())} · ${pad(now.getHours())}:${pad(now.getMinutes())} · `
}
update()
onMounted(() => { timer = setInterval(update, 1000) })
onUnmounted(() => clearInterval(timer))
</script>
<style scoped>
.clock-letter { position: relative; display: inline-block; letter-spacing: inherit; }
.clock-fallback { visibility: hidden; }
.clock-ink { position: absolute; width: 86%; height: 82%; left: 7%; top: 5%; pointer-events: none; overflow: visible; }
.clock-ink text { font: 900 26px "Arial Black", var(--font-display); letter-spacing: 0; fill: currentColor; }
.clock-orbit { transform-origin: 52px 52px; animation: clock-flow 100s linear infinite; }
@keyframes clock-flow { to { transform: rotate(360deg); } }
@media (max-width: 900px) { .clock-ink { display: none; } .clock-fallback { visibility: visible; } }
@media (prefers-reduced-motion: reduce) { .clock-orbit { animation: none; } }
</style>
