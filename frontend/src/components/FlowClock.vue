<template>
  <span class="clock-letter" aria-hidden="true">O<svg viewBox="0 0 100 100" class="clock-ink">
    <defs><path id="flow-clock-orbit" d="M50 50 m-36 0 a36 36 0 1 1 72 0 a36 36 0 1 1 -72 0"/></defs>
    <g class="clock-orbit">
      <text><textPath href="#flow-clock-orbit" startOffset="25%" text-anchor="middle">{{ time }}</textPath></text>
      <text><textPath href="#flow-clock-orbit" startOffset="75%" text-anchor="middle">{{ time }}</textPath></text>
    </g>
  </svg></span>
</template>
<script setup>
import { ref, onMounted, onUnmounted } from 'vue'
const time = ref('')
let timer
function update() {
  const now = new Date()
  time.value = [now.getHours(), now.getMinutes()].map(n => String(n).padStart(2, '0')).join(':')
}
onMounted(() => { update(); timer = setInterval(update, 1000) })
onUnmounted(() => clearInterval(timer))
</script>
<style scoped>
.clock-letter { position: relative; display: inline-block; letter-spacing: inherit; }
.clock-ink { position: absolute; width: 92%; height: 82%; left: 1%; top: 4%; pointer-events: none; overflow: hidden; }
.clock-ink text { font: 700 9px var(--font-mono); letter-spacing: .2px; fill: #fff; opacity: .73; }
.clock-orbit { transform-origin: 50% 50%; animation: clock-flow 100s linear infinite; }
@keyframes clock-flow { to { transform: rotate(360deg); } }
@media (max-width: 900px) { .clock-ink { display: none; } }
@media (prefers-reduced-motion: reduce) { .clock-orbit { animation: none; } }
</style>
