<template>
  <span class="clock-letter" aria-hidden="true">
    <span class="clock-fallback">O</span><svg viewBox="0 0 112 112" class="clock-ink" :data-time="time">
      <defs><path :id="orbitId" d="M56 16 a40 40 0 1 1 0 80 a40 40 0 1 1 0 -80"/></defs>
      <text class="clock-orbit" dominant-baseline="central">
        <textPath :href="'#' + orbitId" textLength="249" lengthAdjust="spacing">{{ time }}</textPath>
      </text>
    </svg>
  </span>
</template>
<script setup>
import { ref, useId, onMounted, onUnmounted } from 'vue'

const orbitId = useId()
const time = ref('')
let timer
function update() {
  const now = new Date()
  const pad = n => String(n).padStart(2, '0')
  time.value = `${now.getFullYear()}.${pad(now.getMonth() + 1)}.${pad(now.getDate())} · ${pad(now.getHours())}:${pad(now.getMinutes())} ·`
}

update()
onMounted(() => { timer = setInterval(update, 1000) })
onUnmounted(() => clearInterval(timer))
</script>
<style scoped>
.clock-letter { position: relative; display: inline-block; letter-spacing: inherit; }
.clock-fallback { visibility: hidden; }
.clock-ink { position: absolute; width: 90%; height: 86%; left: 5%; top: 4%; overflow: visible; pointer-events: none; }
.clock-orbit {
  fill: currentColor;
  font: 700 23px var(--font-display);
  font-variant-numeric: tabular-nums;
  letter-spacing: 0;
  transform-origin: 56px 56px;
  animation: clock-flow 100s linear infinite;
}
@keyframes clock-flow { to { transform: rotate(360deg); } }
@media (max-width: 900px) { .clock-ink { display: none; } .clock-fallback { visibility: visible; } }
@media (prefers-reduced-motion: reduce) { .clock-orbit { animation: none; } }
</style>
