<template>
  <div class="preparation" role="status">
    <template v-if="busy">
      <span>{{ percent === 100 ? '正在检查字幕引擎' : '正在加载双语字幕 · ' + percent + '%' }}</span>
      <button type="button" @click="pause">暂停</button>
      <progress :value="percent" max="100" aria-label="双语字幕加载进度"></progress>
      <span>请保持本页打开。提前入会可在启动字幕时续传。</span>
    </template>
    <span v-else-if="cached">双语字幕已缓存 · 主持人可在会中开启</span>
    <template v-else>
      <button type="button" @click="prepare">{{ message ? '继续加载双语字幕' : '会前加载双语字幕' }}</button>
      <span> · {{ message || '仅主持人需要，首次约 319 MB' }}</span>
    </template>
  </div>
</template>

<script setup>
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { hasCaptionFiles } from '../captions/cache.js'

const cached = ref(false)
const percent = ref(0)
const busy = ref(false)
const message = ref('')
let active
onMounted(async () => {
  const available = await hasCaptionFiles().catch(() => false)
  if (!active && !message.value && available) cached.value = true
})

function pause() {
  active?.abort()
  active = undefined
  busy.value = false
  message.value = '已暂停'
}
onBeforeUnmount(pause)

async function prepare() {
  if (active) return
  const controller = new AbortController()
  active = controller
  busy.value = true
  percent.value = 0
  message.value = ''
  try {
    if (!globalThis.caches) throw Error()
    // Preflight uses only the model worker. No room, audio tracks or mic.
    const { browserEngine } = await import('../captions/browser.js')
    await browserEngine('auto', controller.signal, ({ loaded, total }) => {
      if (active === controller) percent.value = Math.floor(100 * loaded / total)
    })
    controller.abort()
    const available = await hasCaptionFiles()
    if (active !== controller) return
    cached.value = available
    if (!available) message.value = '浏览器未保留完整缓存，请检查可用空间'
  } catch {
    if (active === controller) message.value = '加载失败，请检查网络和浏览器存储空间'
  } finally {
    controller.abort()
    if (active === controller) {
      active = undefined
      busy.value = false
    }
  }
}
</script>

<style scoped>
.preparation { line-height: 1.65; letter-spacing: normal; }
button { color: var(--signal); background: none; border: 0; cursor: pointer; font: inherit; padding: 5px 3px; }
button:hover, button:focus-visible { text-decoration: underline; }
progress { display: block; width: 100%; accent-color: var(--signal); height: 6px; margin: 2px 0 6px; }
</style>
