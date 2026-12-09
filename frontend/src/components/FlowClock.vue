<template>
  <span class="clock-letter" aria-hidden="true" :class="{ 'clock-ready': ready }">
    <span class="clock-fallback">O</span><canvas ref="ink" width="512" height="512" class="clock-ink clock-orbit" :data-time="time"></canvas>
  </span>
</template>
<script setup>
import { ref, onMounted, onUnmounted } from 'vue'

const ink = ref(null)
const time = ref('')
const ready = ref(false)
let timer
let desktop
let previous = ''
const TAU = Math.PI * 2

// Compose the date as a dense, heavy typographic ribbon first. Its letterforms
// are subsequently curved into the annulus, rather than merely rotated.
function drawRibbon(label, color) {
  const strip = document.createElement('canvas')
  strip.width = 2048
  strip.height = 240
  const ctx = strip.getContext('2d', { willReadFrequently: true })
  if (!ctx) return null
  const glyphs = [...label.replace(/\s/g, '')]
  const weight = char => char === '1' ? .77 : /[.·:]/.test(char) ? .22 : 1
  const cell = strip.width / glyphs.reduce((sum, char) => sum + weight(char), 0)
  ctx.font = '900 210px "Arial Black", "Avenir Next", Arial, sans-serif'
  ctx.fillStyle = color
  ctx.strokeStyle = color
  ctx.lineJoin = 'round'
  let left = 0
  for (const char of glyphs) {
    const width = cell * weight(char)
    if (/[.·:]/.test(char)) {
      // Compact punctuation keeps the contour continuous without a fake O.
      const dot = y => {
        ctx.beginPath()
        ctx.ellipse(left + width / 2, y, width * .34, strip.height * (char === ':' ? .15 : .25), 0, 0, TAU)
        ctx.fill()
      }
      if (char === ':') { dot(strip.height * .28); dot(strip.height * .72) }
      else dot(strip.height * .5)
    } else {
      const metrics = ctx.measureText(char)
      const glyphWidth = metrics.actualBoundingBoxLeft + metrics.actualBoundingBoxRight
      const glyphHeight = metrics.actualBoundingBoxAscent + metrics.actualBoundingBoxDescent
      const gap = width * .018
      ctx.save()
      ctx.translate(left + gap, 5)
      ctx.scale((width - gap * 2) / (glyphWidth + 16), (strip.height - 10) / (glyphHeight + 16))
      // Modestly expand the font's stems; keep its counters and curves.
      ctx.lineWidth = 16
      const x = metrics.actualBoundingBoxLeft + 8
      const y = metrics.actualBoundingBoxAscent + 8
      ctx.strokeText(char, x, y)
      ctx.fillText(char, x, y)
      ctx.restore()
    }
    left += width
  }
  return ctx.getImageData(0, 0, strip.width, strip.height)
}

function paint(label) {
  const canvas = ink.value
  if (!canvas) return false
  const ctx = canvas.getContext('2d')
  const ribbon = drawRibbon(label, getComputedStyle(canvas).color)
  if (!ctx || !ribbon) return false
  const size = canvas.width
  const result = ctx.createImageData(size, size)
  const center = size / 2
  const outer = center * .96
  const inner = center * .44
  const w = ribbon.width
  const h = ribbon.height
  const data = ribbon.data
  const out = result.data
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = x + .5 - center
      const dy = y + .5 - center
      const angle = Math.atan2(dx, -dy)
      const radius = Math.hypot(dx, dy)
      // A restrained wave in the baseline and a slight tangential shear
      // make each glyph bend along the flow of the ring.
      const wave = Math.sin(angle * 3) * size * .0015
      const radial = (outer + wave - radius) / (outer - inner)
      if (radial < 0 || radial > 1) continue
      const phase = ((angle - (radial - .5) * .075) / TAU + 1) % 1
      const sx = phase * w
      const sy = radial * (h - 1)
      const x0 = Math.floor(sx) % w
      const x1 = (x0 + 1) % w
      const y0 = Math.floor(sy)
      const y1 = Math.min(h - 1, y0 + 1)
      const tx = sx - Math.floor(sx)
      const ty = sy - y0
      const a = (y0 * w + x0) * 4, b = (y0 * w + x1) * 4
      const c = (y1 * w + x0) * 4, d = (y1 * w + x1) * 4
      const dest = (y * size + x) * 4
      // Bilinear resampling preserves the smooth curved edges of the glyphs.
      const alpha = (data[a + 3] * (1 - tx) + data[b + 3] * tx) * (1 - ty) +
        (data[c + 3] * (1 - tx) + data[d + 3] * tx) * ty
      if (alpha < 1) continue
      const source = data[a + 3] ? a : data[b + 3] ? b : data[c + 3] ? c : d
      out[dest] = data[source]
      out[dest + 1] = data[source + 1]
      out[dest + 2] = data[source + 2]
      out[dest + 3] = alpha
    }
  }
  ctx.putImageData(result, 0, 0)
  return true
}

function update() {
  const now = new Date()
  const pad = n => String(n).padStart(2, '0')
  time.value = `${now.getFullYear()}.${pad(now.getMonth() + 1)}.${pad(now.getDate())} · ${pad(now.getHours())}:${pad(now.getMinutes())} ·`
  if (!desktop?.matches || previous === time.value) return
  try {
    if (paint(time.value)) { previous = time.value; ready.value = true }
  } catch { ready.value = false }
}
onMounted(() => {
  desktop = window.matchMedia('(min-width: 901px)')
  desktop.addEventListener('change', update)
  update()
  timer = setInterval(update, 1000)
})
onUnmounted(() => {
  clearInterval(timer)
  desktop?.removeEventListener('change', update)
})
</script>
<style scoped>
.clock-letter { position: relative; display: inline-block; letter-spacing: inherit; }
.clock-fallback { visibility: visible; }
.clock-ready .clock-fallback { visibility: hidden; }
.clock-ink { position: absolute; width: 90%; height: 84%; object-fit: contain; left: 5%; top: 4%; pointer-events: none; visibility: hidden; }
.clock-ready .clock-ink { visibility: visible; }
.clock-orbit { transform-origin: center; animation: clock-flow 100s linear infinite; }
@keyframes clock-flow { to { transform: rotate(360deg); } }
@media (max-width: 900px) { .clock-ink { display: none; } .clock-ready .clock-fallback { visibility: visible; } }
@media (prefers-reduced-motion: reduce) { .clock-orbit { animation: none; } }
</style>
