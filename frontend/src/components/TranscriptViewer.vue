<template>
  <dialog ref="dialog" class="transcript" aria-labelledby="transcript-title" @close="close">
    <header>
      <div><h2 id="transcript-title">会议逐字稿</h2><small>{{ doc.name }} · {{ new Date(doc.started).toLocaleString() }}</small></div>
      <button @click="dialog.close()">关闭</button>
    </header>
    <p v-if="pending" role="status">正在整理逐字稿，完成前请保持页面打开。</p>
    <p v-else-if="!doc.complete">上次转录被中断，仅显示已保存的发言。</p>
    <p v-if="doc.warning" role="alert">{{ doc.warning }}</p>
    <p v-if="temporary(doc.key)" role="alert">浏览器无法保存，请在关闭页面前导出。</p>
    <div class="actions">
      <button class="primary" @click="save(false)" :disabled="!speech.length">导出逐字稿</button>
      <button @click="json" :disabled="!speech.length">导出 JSON</button>
      <button v-if="!pending && speech.length" @click="edit" :disabled="working">{{ editing ? '保存校对' : '校对原文' }}</button>
      <button v-if="!pending && !editing && speech.length" @click="translate" :disabled="working">{{ bilingual ? '导出双语 TXT' : '生成双语稿' }}</button>
      <button v-if="!pending && speech.length && !editing" @click="minutes">导出会议摘录</button>
      <button v-if="!pending" @click="remove" :disabled="working">删除逐字稿</button>
    </div>
    <small v-if="!bilingual && !pending && speech.length">按需生成双语稿时会在本机加载翻译模型。</small>
    <p v-if="message" role="status">{{ message }}</p>
    <div v-if="!speech.length && !pending" class="empty">没有识别到可用的发言。</div>
    <label v-if="rows.length !== speech.length"><input v-model="gaps" type="checkbox"> 显示静音或未转写时段</label>
    <article v-for="r in (gaps ? rows : speech)" :key="r.id">
      <div><b>{{ r.speaker || '未覆盖' }}</b> <time>{{ captionTime(r.startMs) }} – {{ captionTime(r.endMs) }}</time></div>
      <textarea v-if="editing && r.kind === 'segment'" v-model="edits[r.id]" maxlength="4096" :aria-label="'校对 '+r.speaker"></textarea>
      <p v-else>{{ r.correction || r.text }}</p>
      <small v-if="r.correction">识别原文 · {{ r.text }}</small>
      <p v-if="r.translation?.text" class="translated">{{ r.translation.text }}</p>
      <p v-if="r.correctedTranslation?.text" class="translated">校对稿译文 · {{ r.correctedTranslation.text }}</p>
    </article>
  </dialog>
</template>
<script setup>
import { ref, computed, onMounted, onBeforeUnmount } from 'vue'
import { deleteTranscript, persist, temporary } from '@/captions/archive'
import { captionTime, transcriptText, translateCaption } from '@/utils/live-captions'
import { fingerprint } from '@/utils/local-notes'
import { extractMinutes } from '@/captions/text'
const props = defineProps({ doc: Object, pending: Boolean })
const emit = defineEmits(['close'])
const dialog = ref(null), gaps = ref(false), message = ref(''), editing = ref(false), edits = ref({}), working = ref(false)
const rows = computed(() => [...props.doc.rows].sort((a,b) => a.startMs - b.startMs))
const speech = computed(() => rows.value.filter(r => r.kind === 'segment'))
const bilingual = computed(() => speech.value.length && speech.value.every(r => r.translation?.text && (!r.correction || r.correctedTranslation?.text)))
let controller
onMounted(() => dialog.value.showModal())
onBeforeUnmount(() => controller?.abort())
function close() { controller?.abort(); emit('close') }
function download(text, suffix) {
  const a = document.createElement('a')
  a.download = 'Flow-' + props.doc.room + '-' + suffix
  if (import.meta.env.VITE_PACKAGED === '1' && navigator.userAgent.includes('FlowPack/1')) {
    window.prompt('FlowExport/' + a.download, text)
    return
  }
  a.href = URL.createObjectURL(new Blob([text], { type: suffix.endsWith('.json') ? 'application/json' : 'text/plain;charset=utf-8' }))
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 2000)
}
function save(dual) { download(transcriptText(gaps.value ? rows.value : speech.value, dual), dual ? '双语.txt' : '逐字稿.txt') }
function json() { download(JSON.stringify({ ...props.doc, rows: rows.value }, null, 2), '逐字稿.json') }
async function edit() {
  if (!editing.value) {
    edits.value = Object.fromEntries(speech.value.map(r => [r.id, r.correction || r.text]))
  } else {
    if (Object.values(edits.value).some(t => !t.trim())) { message.value = '请保留发言内容'; return }
    for (const r of speech.value) {
      const value = edits.value[r.id].trim()
      if (value !== (r.correction || r.text)) {
        r.correction = value === r.text ? undefined : value
        r.correctedTranslation = undefined
      }
    }
    await persist(props.doc)
    message.value = '已校对，识别原文仍保留。'
  }
  editing.value = !editing.value
}
async function translate() {
  if (bilingual.value) return save(true)
  working.value = true
  controller = new AbortController()
  const { signal } = controller
  try {
    message.value = '准备翻译模型…'
    const { browserEngine } = await import('@/captions/browser')
    const send = await browserEngine('auto', signal, ({ loaded,total }) => { message.value = '加载双语模型 · ' + Math.floor(100*loaded/total) + '%' })
    for (const [i,r] of speech.value.entries()) {
      signal.throwIfAborted()
      message.value = '翻译发言 · ' + (i+1) + ' / ' + speech.value.length
      for (const [text,key] of [[r.text,'translation'],[r.correction,'correctedTranslation']]) {
        if (!text || r[key]?.text) continue
        try { r[key] = await translateCaption(send, AbortSignal.any([signal,AbortSignal.timeout(30000)]), 'auto', fingerprint, text) }
        catch { signal.throwIfAborted(); r[key] = { failed:true } }
      }
    }
    await persist(props.doc)
    message.value = bilingual.value ? '双语稿已生成。' : '部分翻译失败，已保留原文。可以重试。'
  } catch { message.value = '翻译中断，请重试。' }
  finally { working.value = false; controller.abort() }
}
function minutes() {
  const data = extractMinutes(speech.value.map(r => ({ ...r, reading:r.correction })))
  const items = speech.value.filter(r => data.highlights.includes(r.id))
  download('会议摘录（候选原句，最多 12 条，请结合全文复核改口、否定和期限）\n' + transcriptText(items) + '\n逐字稿\n' + transcriptText(gaps.value ? rows.value : speech.value), '会议摘录.txt')
}
async function remove() {
  if (!window.confirm('删除这份本机逐字稿？已导出的文件会保留。')) return
  try { await deleteTranscript(props.doc.key); dialog.value.close() } catch { message.value='无法删除，请检查浏览器存储。' }
}
</script>
<style scoped>
.transcript { width:min(740px,94vw); max-height:86dvh; border:none; border-radius:20px; margin:auto; padding:22px; color:var(--text-1); background:var(--ink-2); text-align:left; line-height:1.6; overscroll-behavior:contain }
.transcript::backdrop { background:#11213c66 }
header, .actions { display:flex; align-items:center; gap:8px; flex-wrap:wrap; margin-bottom:12px }
header { justify-content:space-between }
h2 { font-size:21px }
button { min-height:42px; padding:8px 13px; background:var(--ink-1); border:1px solid var(--line); border-radius:12px; cursor:pointer; color:inherit }
.primary { background:var(--signal); color:#fff }
article { border-top:1px solid var(--line); padding:14px 0; overflow-wrap:anywhere }
time, small, label { font-size:13px; color:var(--text-2) }
time { margin-left:8px; font-variant-numeric:tabular-nums }
label,small { display:block; margin:8px 0 }
textarea { width:100%; padding:10px; font:inherit }
.translated { color:var(--signal) }
p, .empty { margin:6px 0; white-space:pre-wrap }
</style>
