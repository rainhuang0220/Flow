<template>
  <section class="personal" data-testid="personal-captions">
    <p>仅你可见。随时开关，不会通知其他人，也不会保存为会议逐字稿。</p>
    <template v-if="!state">
      <label>翻译方向
        <select v-model="target" aria-label="翻译方向">
          <option value="auto">中英互译</option><option value="zh">译成中文</option><option value="en">译成英文</option>
        </select>
      </label>
      <button @click="start('')">开启原文字幕</button>
      <button class="primary" @click="start(target)">开启双语字幕</button>
      <small v-if="!bundled">首次按需加载，原文约 165 MB，中英互译约 319 MB。浏览器会缓存已加载的文件。</small>
      <a href="/captions-v1/credits.txt" target="_blank" rel="noopener">模型说明</a>
    </template>
    <template v-else>
      <p role="status">{{ state === 'loading' ? '正在准备个人字幕' : (mode ? '双语字幕已开启' : '原文字幕已开启') }}</p>
      <progress v-if="progress && state==='loading'" :value="progress.loaded" :max="progress.total" aria-label="字幕加载进度"></progress>
      <LiveCaptions v-if="lines.length" :rows="lines" />
      <button @click="stop()">{{ state==='loading' ? '取消加载' : '关闭字幕' }}</button>
    </template>
    <p v-if="error" role="alert">{{ error }}</p>
  </section>
</template>

<script setup>
import { ref, onBeforeUnmount, watch } from 'vue'
import { browserEngine } from '@/captions/browser'
import { recorder, transcriptionQueue, fingerprint } from '@/utils/local-notes'
import { liveCaptions } from '@/utils/live-captions'
import LiveCaptions from './LiveCaptions.vue'
const props = defineProps({ read: Function, peer: String, connected: Boolean, bundled: Boolean })
const emit = defineEmits(['rows','state','ready'])
const lines = ref([]), progress = ref(null), state = ref(''), target = ref('auto'), mode = ref(''), error = ref('')
let active
function show(rows) { lines.value = rows; emit('rows', rows) }
function setState(value) { state.value = value; emit('state', value) }
function stop(reason = '') {
  const old = active
  active = null
  old?.controller.abort()
  old?.capture?.close()
  progress.value = null
  show([])
  setState('')
  error.value = reason
}
async function start(direction) {
  if (active || !props.connected) return
  const current = active = { controller: new AbortController() }
  const { signal } = current.controller
  mode.value = direction
  error.value = ''
  setState('loading')
  try {
    const send = await browserEngine(direction, signal, info => { progress.value = info })
    if (active !== current) return
    const live = liveCaptions(send, signal, direction, fingerprint, show, 8000, true)
    const queue = transcriptionQueue(send, props.peer, signal, () => {}, 16000, live)
    current.capture = recorder(props.read, queue.append, () => stop('音频已中断，请重新开启字幕。'), undefined, true)
    await current.capture.begin()
    if (active === current) { setState('on'); emit('ready') }
  } catch (e) {
    if (active === current) stop(e.message || '无法开启个人字幕')
  }
}
watch(() => [props.peer,props.connected], () => stop())
onBeforeUnmount(() => stop())
</script>

<style scoped>
.personal { display:grid; gap:14px; line-height:1.65; font-size:14px; padding:16px; color:var(--text-1) }
.personal p { margin:0 }
.personal small { color:var(--text-2) }
.personal label { display:flex; align-items:center; justify-content:space-between }
.personal button, .personal select { border:1px solid var(--line); background:var(--ink-2); color:inherit; padding:10px 14px; border-radius:12px; min-height:44px; cursor:pointer; font:inherit }
.personal .primary { background:var(--signal); color:white }
.personal progress { width:100% }
.personal a { color:var(--signal) }
</style>
