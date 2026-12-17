<template>
  <section class="set-sec notes" data-testid="local-notes">
    <h3 class="set-title">实时转录与翻译 <small>仅本机</small></h3>
    <template v-if="phase === 'idle'">
      <p>全员同意后，字幕只显示在主持人设备。音频只在本机内存中处理，停止后可保存原文或生成纪要。离会前请保存。</p>
      <details>
        <summary>首次使用 · 下载并连接本机助手</summary>
        <p>主持人需使用 Apple 芯片的 Mac 和 macOS 14 或更新版本。参会者无需安装。</p>
        <a href="/Flow-Live-Mac.zip" download>下载 Flow 双语助手 · Mac</a>
        <p>解压后在终端运行文件夹里的 Flow.command。首次需联网下载约 4.8 GB 模型，建议会前完成。</p>
        <p v-if="origin !== 'https://flow.plainlist.space'">自建站点启动时追加 <code>--origin {{ origin }}</code></p>
        <p>保持终端打开，粘贴本次配对码。浏览器若询问能否访问本机应用或本地网络，请核对站点为 {{ origin }} 后允许。不要分享配对码。</p>
      </details>
      <label class="mode">字幕
        <select v-model="target" aria-label="字幕模式" @change="consent = false">
          <option value="">只转录原文</option>
          <option value="auto">原文 + 中英互译</option>
          <option value="zh">原文 + 中文</option>
          <option value="en">原文 + English</option>
        </select>
      </label>
      <p v-if="target">机器翻译会随发言更新。金额、日期和决定请核对原文。</p>
      <input v-model="code" aria-label="本机配对码" type="password" autocomplete="off" placeholder="本机配对码" />
      <label><input v-model="consent" type="checkbox" />我同意本机转写{{ target ? '、翻译' : '' }}和生成文字纪要，并向其他成员征求同意</label>
      <label><input v-model="saveLocal" type="checkbox" />生成纪要时在本机助手的目录中保存副本</label>
      <p v-if="!connected">正在等待会议连接恢复。</p>
      <button type="button" class="primary" :disabled="!connected || !consent || !code.trim()" @click="begin">请求全员同意</button>
    </template>
    <p v-if="phase === 'pairing'" role="status">正在连接本机模型…</p>
    <p v-if="phase === 'waiting'" role="status">等待全体成员同意，尚未开始转写。</p>
    <p v-if="phase === 'starting'" role="status">正在启动本地转写…</p>
    <p v-if="phase === 'closing'" role="status">正在核对最终授权…</p>
    <template v-if="phase === 'recording'">
      <LiveCaptions v-if="captions.length" :rows="captions" class="inline-captions" />
      <small>{{ engine }} · 待处理 {{ backlog.count }} 段，约 {{ backlog.seconds }} 秒</small>
      <p v-if="backlog.seconds >= 60 || backlog.count >= 96" role="alert">本机处理较慢。待处理超过 90 秒或 128 段将出现缺段，可提前停止并校对。</p>
      <p role="status">{{ status }} · 成员变化或断线将丢弃本次转写。</p>
      <button type="button" class="primary" @click="finish">停止并校对逐字稿</button>
    </template>
    <p v-if="phase === 'preparing'" role="status">{{ backlog.count ? `本机还有 ${backlog.count} 段待转写` : '正在本机整理文字和核对疑点' }}，请暂时保留会议页面。</p>
    <p v-if="phase === 'processing'" role="status">正在根据校对稿提取要点。可关闭面板，请暂时保留会议页面。{{ saveLocal ? '副本将在本机生成。' : '离会将丢失结果。' }}</p>
    <p v-if="backlog.lostSeconds" role="alert">约 {{ backlog.lostSeconds }} 秒音频未转写，请核对缺段。</p>
    <p v-if="message" role="alert">{{ message }}</p>
    <template v-if="phase === 'proof'">
      <h4>校对逐字稿 · {{ speechCount }} 句发言，{{ gaps }} 处未覆盖</h4>
      <p>请核对数字、姓名和否定词。编辑不覆盖识别原文。时间对应音频片段，未覆盖处可能是停顿或漏记。</p>
      <label><input type="checkbox" v-model="hideGaps" />只看发言，导出仍保留未覆盖时段</label>
      <button v-if="target && (translationFailures || retrying)" type="button"
        :disabled="!!translating && !retrying" @click="retrying ? stopRetry() : retryMissing()">
        {{ retrying ? '停止补译 · ' + retrying : '补译未译出的 ' + translationFailures + ' 句原文' }}
      </button>
      <ol class="proof-list">
        <li v-for="r in proofRows" :key="r.id" :class="{gap:r.kind === 'gap'}">
          <small>{{ time(r.startMs) }} – {{ time(r.endMs) }} {{ r.speaker }}</small>
          <template v-if="r.kind === 'segment'">
            <small v-if="r.check">{{ r.check }}</small>
            <textarea v-model="edits[r.id]" rows="2" maxlength="4096" :aria-label="'校对 ' + time(r.startMs) + ' ' + r.speaker" />
            <p v-if="r.translation" class="translation">{{ translationLine(r.translation) }}</p>
            <p v-if="revisionFor(r)" class="translation revised">{{ translationLine(revisionFor(r), true) }}</p>
            <button v-if="target && (r.translation?.failed || edits[r.id] !== (r.reading || r.text))"
              type="button" :disabled="!!translating || !edits[r.id].trim() || !!revisionFor(r)"
              @click="retranslate(r)">{{ translating === r.id ? '正在重译…' : edits[r.id] === (r.reading || r.text) ? '重试翻译' : '按校对稿重译' }}</button>
            <details><summary>识别原文</summary>{{ r.text }}</details>
          </template>
          <template v-else>{{ r.text }}</template>
        </li>
      </ol>

      <button type="button" class="primary" :disabled="invalidEdit || !speechCount || !!translating" @click="generate">用校对稿生成纪要</button>
    </template>
    <template v-if="result && phase === 'done'">
      <p v-if="result.saved" role="status">本机已保存 {{ result.saved }}。清空页面不会删除这个文件。</p>
      <p v-else-if="saveLocal" role="alert">本机副本保存失败，请在离会前下载。</p>
      <h4 v-if="result.draft">AI 概述 · 草稿</h4>
      <p v-if="result.draft">{{ result.draft }}</p>
      <template v-if="result.summary === 'review'">
        <h4>有更正或疑点，请核对上下文</h4>
        <p>为避免误引旧说法，本次只标出需要复核的位置。</p>
        <button v-for="r in revisions" :key="r.id" type="button" class="quote" @click="jump(r.id)">
          {{ time(r.startMs) }} · {{ r.speaker }} · 查看原文 ↘
        </button>
      </template>
      <h4 v-else>AI 摘录 · 点击核对原文</h4>
      <p v-if="!result.highlights.length && !revisions.length">未生成可引用的要点，逐字稿仍可查看。</p>
      <button v-for="r in selected" :key="r.id" type="button" class="quote" @click="jump(r.id)">
        <small>{{ time(r.startMs) }} · {{ r.speaker }} ↘</small>{{ r.reading || r.text }}
      </button>
      <details v-for="group in groups" :key="group.title">
        <summary>{{ group.title }} · {{ group.rows.length }}</summary>
        <button v-for="r in group.rows" :key="r.id" class="quote" type="button" @click="jump(r.id)">
          <small>{{ time(r.startMs) }} · {{ r.speaker }} ↘</small>{{ r.reading || r.text }}
        </button>
      </details>
      <h4>逐字稿 · {{ gaps }} 处未覆盖</h4>
      <p>姓名对应音轨所属参会者。共用麦克风时，无法区分设备旁的不同人。离会前请保存。</p>
      <ol ref="list">
        <li v-for="r in result.rows" :key="r.id" :data-row="r.id" :class="{gap:r.kind === 'gap'}" tabindex="-1">
          <small>{{ time(r.startMs) }} – {{ time(r.endMs) }} {{ r.speaker }}</small>{{ r.reading || r.text }}
          <p v-if="r.translation" class="translation">{{ translationLine(r.translation) }}</p>
          <p v-if="r.correctedTranslation" class="translation revised">{{ translationLine(r.correctedTranslation, true) }}</p>
          <small v-if="r.check" class="note-check">{{ r.check }}</small>
          <details v-if="r.reading && r.reading !== r.text"><summary>识别原文</summary>{{ r.text }}</details>
        </li>
      </ol>
      <button type="button" class="primary" @click="save">保存纪要和逐字稿</button>
    </template>
    <template v-if="['proof','processing','done'].includes(phase)">
      <p v-if="target">原文和原译保留，校对后可另行重译。{{ translationFailures ? translationFailures + ' 句未译出。' : '' }}</p>
      <div class="save-text">
        <button type="button" @click="saveText(false)">保存原文 TXT</button>
        <button v-if="target" type="button" @click="saveText(true)">保存双语 TXT</button>
      </div>
      <button type="button" :disabled="invalidEdit" @click="downloadTranscript">保存逐字稿 JSON</button>
    </template>
    <button v-if="phase !== 'idle'" type="button" @click="clear()">{{ phase === 'done' || phase === 'proof' ? '清空页面内容' : phase === 'processing' ? (saveLocal ? '关闭面板结果（本机仍会保存）' : '放弃结果（本机推理可能继续）') : '取消并丢弃' }}</button>
  </section>
</template>

<script setup>
import { computed, ref, watch, onBeforeUnmount } from 'vue'
import { pairing, recorder, transcriptionQueue, fingerprint } from '@/utils/local-notes'

import LiveCaptions from './LiveCaptions.vue'
import { translateCaption, retryMissingTranslations, liveCaptions, captionTime as time, transcriptText } from '@/utils/live-captions'

const props = defineProps({ approval: Object, command: Function, read: Function, membership: String, connected: Boolean, peer: String })
const emit = defineEmits(['recording','captions','phase'])
const origin = location.origin
const phase = ref('idle')
watch(phase, value => emit('phase', value), { flush: 'sync' })
const target = ref('')
const captions = ref([])
const translating = ref('')
const retrying = ref('')
const revised = ref({})
const translationFailures = computed(() => result.value?.rows.filter(r => r.kind === 'segment' && !r.translation?.text).length)
function showCaptions(rows) {
  captions.value = rows
  emit('captions', rows)
}
const saveLocal = ref(false)
const activeSource = ref(false)
const engine = ref('')
const backlog = ref({ seconds: 0, count: 0, lostSeconds: 0 })
const status = computed(() => activeSource.value ? '正在本机转写' : '等待可核对的音轨')
const consent = ref(false)
const code = ref('')
const message = ref('')
const result = ref(null)
const list = ref(null)
const edits = ref({})
const hideGaps = ref(false)
const proofRows = computed(() => hideGaps.value ? result.value.rows.filter(r => r.kind === 'segment') : result.value.rows)
const speechCount = computed(() => result.value?.rows.filter(r => r.kind === 'segment').length)
const invalidEdit = computed(() => Object.values(edits.value).some(x => !x.trim()))
const groups = computed(() => [
  ['actions','任务相关原话'], ['decisions','决议相关原话'], ['questions','问题与待确认事项']
].map(([key,title]) => ({ title, rows: result.value.rows.filter(r => result.value.index?.[key]?.includes(r.id)) }))
  .filter(g => g.rows.length))
const selected = computed(() => result.value.rows.filter(r => result.value.highlights.includes(r.id)))
const revisions = computed(() => result.value.rows.filter(r => result.value.reviewIds?.includes(r.id)))
const gaps = computed(() => result.value.rows.filter(r => r.kind === 'gap').length)
let session

function clear(reason = '') {
  const old = session
  session = null
  clearTimeout(old?.timeout)
  if (old?.id && !old.finished) props.command('cancel', old.id)
  if (!(old?.archive && old?.sent)) old?.controller.abort()
  old?.capture?.close()
  phase.value = 'idle'
  backlog.value = { seconds: 0, count: 0, lostSeconds: 0 }
  saveLocal.value = false
  activeSource.value = false
  emit('recording', false)
  consent.value = false
  code.value = ''
  showCaptions([])
  result.value = null
  edits.value = {}
  translating.value = retrying.value = ''
  revised.value = {}
  hideGaps.value = false
  message.value = reason
}

function invalidate() {
  if (session && !session.finished) clear('授权、连接或成员发生变化，已丢弃本次转写。请重新征得同意。')
  consent.value = false
}
watch(() => [props.membership, props.connected, props.peer], invalidate, { flush: 'sync' })
// Downloading a file is optional and cannot be verified by the page.
// Warn while this tab still owns a recording or the only copy of its text.
function confirmExit(event) {
  event.preventDefault()
  event.returnValue = true
}
watch(phase, value => {
  if (['recording', 'closing', 'preparing', 'proof', 'processing', 'done'].includes(value)) {
    window.addEventListener('beforeunload', confirmExit)
  } else {
    window.removeEventListener('beforeunload', confirmExit)
  }
}, { flush: 'sync' })
window.addEventListener('pagehide', invalidate)
onBeforeUnmount(() => {
  window.removeEventListener('beforeunload', confirmExit)
  window.removeEventListener('pagehide', invalidate)
  clear()
})

function timeout(current) {
  clearTimeout(current.timeout)
  current.timeout = setTimeout(() => {
    if (session === current) clear('未收到授权确认，已取消本次转写。')
  }, 12000)
}

async function begin() {
  if (session || !consent.value || !props.connected) return
  message.value = ''
  const current = session = { controller: new AbortController(), localPeer: props.peer, archive: saveLocal.value }
  phase.value = 'pairing'
  try {
    current.send = pairing(code.value)
    current.timeout = setTimeout(() => {
      if (current === session) clear('本机连接超时，请重新配对。')
    }, 10000)
    code.value = ''
    const ready = await current.send('/ready', null, current.controller.signal)
    if (session !== current) return
    current.live = ready.format === 'flow-live-1' && ready.live === true
    if (!current.live && ready.format !== 'flow-text-2') throw Error('请更新本机转写程序')
    current.target = target.value
    if (current.target && !current.live) throw Error('本机程序未启用翻译，请使用 --live 启动或选择只转录原文。')
    if (current.archive && !ready.archive) throw Error('请指定本机保存目录，或取消保留副本。')
    engine.value = ready.engine || '本机识别器'
    current.nonce = crypto.randomUUID()
    phase.value = 'waiting'
    timeout(current)
    props.command(current.target ? 'request-bilingual' : 'request', current.nonce)
  } catch (err) {
    if (current === session) clear(err instanceof TypeError ? '未连上本机助手。请确认助手仍在运行，配对码与站点正确，并在浏览器的站点设置中允许访问本机应用或本地网络。' : err.message)
  }
}

watch(() => props.approval, async n => {
  const current = session
  if (!current || !current.nonce || current.finished) return
  if (!n || n.nonce !== current.nonce || !n.owner || (current.id && n.id !== current.id)) return invalidate()
  current.id = n.id
  if (Boolean(n.bilingual) !== Boolean(current.target)) return invalidate()
  if (n.state === 'cancelled') return invalidate()
  if (phase.value === 'closing') {
    if (n.state === 'finished') {
      current.finished = true
      clearTimeout(current.timeout)
      await processText(current)
    }
    return
  }
  if (phase.value === 'waiting') {
    if (n.state === 'pending') { timeout(current); return }
    if (n.state !== 'active') return invalidate()
    clearTimeout(current.timeout)
    phase.value = 'starting'
    try {
      if (current.live) {
        current.captions = liveCaptions(current.send, current.controller.signal, current.target, fingerprint, rows => {
          if (current === session && ['starting','recording'].includes(phase.value)) showCaptions(rows)
        })
      }
      current.queue = transcriptionQueue(current.send, current.localPeer, current.controller.signal, state => {
        if (current === session) backlog.value = state
      }, current.live ? 12000 : 90000, current.captions)
      current.capture = recorder(() => {
        const approval = props.approval
        if (current !== session || approval?.state !== 'active' || approval.id !== current.id ||
            performance.now() - approval.received >= 9000) return null
        return props.read()
      }, current.queue.append, invalidate, active => { activeSource.value = active }, current.live)
      await current.capture.begin()
      if (session !== current) return
      phase.value = 'recording'
      emit('recording', true)
    } catch {
      if (session === current) clear('本机音频处理不可用，已取消转写。')
    }
  }
}, { flush: 'sync' })

function finish() {
  if (phase.value !== 'recording') return
  const current = session
  phase.value = 'closing'
  showCaptions([])
  emit('recording', false)
  current.end = current.capture.finish()
  current.capture = null
  timeout(current)
  props.command('finish', current.id)
}

async function processText(current) {
  phase.value = 'preparing'
  const rows = await current.queue.finish(current.end)
  const translations = await current.captions?.finish()
  if (current !== session) return
  if (!rows.length) return clear('没有可转写的内容。')
  let checked = rows
  try {
    const body = new TextEncoder().encode(JSON.stringify(rows))
    const digest = await fingerprint(body)
    if (session !== current) return
    const reply = await current.send('/proofread', body, AbortSignal.any([
      current.controller.signal, AbortSignal.timeout(8000)
    ]))
    if (session !== current) return
    if (reply.textSha256 !== digest || !sameTranscript(rows, reply.rows)) throw Error()
    checked = reply.rows
  } catch {
    if (session !== current) return
    message.value = '自动校对不可用，请核对识别原文。'
  }
  edits.value = Object.fromEntries(checked.filter(r => r.kind === 'segment').map(r => [r.id, r.reading || r.text]))
  hideGaps.value = Boolean(current.live && checked.some(r => r.kind === 'segment'))
  result.value = { rows: checked.map(r => translations?.has(r.id)
    ? { ...r, translation: translations.get(r.id) } : r), highlights: [] }
  phase.value = 'proof'
}

function sameTranscript(rows, received) {
  const fields = ['window','id','kind','text','speaker','startMs','endMs','firstFrame','endFrame','participantId','floorGen','trackId','peerId','correction']
  return Array.isArray(received) && received.length === rows.length &&
    rows.every((r, i) => fields.every(k => received[i]?.[k] === r[k]))
}
function revisionFor(row) {
  const entry = revised.value[row.id]
  return entry && entry.source === edits.value[row.id] ? entry.translation : null
}
function stopRetry() { session?.retry?.abort() }
async function retryMissing() {
  const current = session
  if (phase.value !== 'proof' || !current?.target || translating.value) return
  const retry = current.retry = new AbortController()
  const signal = AbortSignal.any([retry.signal, current.controller.signal])
  message.value = ''
  try {
    await retryMissingTranslations(result.value.rows, current.send, signal, current.target, fingerprint,
      (id, n, total) => {
        translating.value = id
        retrying.value = n + ' / ' + total
      })
  } finally {
    if (session === current) {
      current.retry = null
      translating.value = retrying.value = ''
      if (translationFailures.value) message.value = '仍有 ' + translationFailures.value + ' 句未译出，原文保留。'
    }
  }
}
async function retranslate(row) {
  const current = session
  const source = edits.value[row.id]
  if (phase.value !== 'proof' || !current?.target || translating.value || !source.trim()) return
  translating.value = row.id
  message.value = ''
  try {
    const signal = AbortSignal.any([current.controller.signal, AbortSignal.timeout(16000)])
    const translation = await translateCaption(current.send, signal, current.target, fingerprint, source === (row.reading || row.text) ? row.text : source.trim().replace(/[\r\n]+/g, ' '))
    if (session !== current || edits.value[row.id] !== source) return
    if (source === (row.reading || row.text)) row.translation = translation
    else revised.value[row.id] = { source, translation }
  } catch {
    if (session === current) message.value = '未能重译，请检查本机程序和文字长度。原文和校对稿仍可保存。'
  } finally {
    if (session === current) translating.value = ''
  }
}
function correctedRows() {
  return result.value.rows.map(r => {
    const edited = edits.value[r.id]
    if (edited == null || edited === (r.reading || r.text)) return r
    return { ...r, correction: edited, reading: edited, correctedTranslation: revisionFor(r) || undefined }
  })
}
function translationLine(tr, corrected = false) {
  if (tr.failed) return '未译出，已保留原文'
  return (corrected ? '校对稿译文 · ' : '原文机译 · ') + tr.text + (tr.alerts.length ? '（请复核 · ' + tr.alerts.join('、') + '）' : '')
}
function saveText(bilingual) {
  const text = transcriptText(correctedRows(), bilingual)
  download(new Blob([text], { type: 'text/plain;charset=utf-8' }), bilingual ? 'Flow-双语逐字稿.txt' : 'Flow-原文.txt')
}
function downloadTranscript() {
  const data = JSON.stringify({ rows: correctedRows() }, null, 2)
  download(new Blob([data], { type: 'application/json' }), 'Flow-逐字稿.json')
}
async function generate() {
  if (phase.value !== 'proof' || invalidEdit.value || translating.value) return
  const current = session
  const rows = correctedRows()
  phase.value = 'processing'
  const fallback = { rows, highlights: [], summary: 'unavailable' }
  try {
    const body = new TextEncoder().encode(JSON.stringify({ rows: current.archive ? rows : rows.map(({ translation, correctedTranslation, ...source }) => source), saveLocal: current.archive }))
    const digest = await fingerprint(body)
    if (session !== current) return
    current.sent = true
    const reply = await current.send('/minutes', body, AbortSignal.any([
      current.controller.signal, AbortSignal.timeout(620000)
    ]))
    if (session !== current) return
    if (reply.textSha256 !== digest || !Array.isArray(reply.rows) || !Array.isArray(reply.highlights) ||
        !sameTranscript(rows, reply.rows)) throw Error()
    result.value = { ...reply, rows: reply.rows.map((r, i) => ({ ...r, translation: rows[i].translation, correctedTranslation: rows[i].correctedTranslation })) }
  } catch {
    if (session !== current) return
    result.value = fallback
    message.value = '纪要未完成，已保留逐字稿。请在离会前保存。'
  }
  phase.value = 'done'
  session = null
  consent.value = false
}
function jump(id) {
  const row = Array.from(list.value.children).find(el => el.dataset.row === id)
  row?.focus()
  row?.scrollIntoView({ block: 'nearest' })
}

function save() {
  const line = r => `[${time(r.startMs)}–${time(r.endMs)}] ${r.speaker} ${r.reading || r.text} [${r.id}]` + (r.reading && r.reading !== r.text ? `（识别原文：${r.text}）` : '')
  const draft = result.value.draft ? ['AI 概述（草稿，请核对）', result.value.draft, ''] : []
  const highlights = revisions.value.length
    ? ['有更正或疑点，请核对上下文', ...revisions.value.map(r => time(r.startMs) + ' [' + r.id + ']')]
    : ['Flow · 本地 AI 摘录（请核对）', ...selected.value.map(line)]
  const passages = groups.value.flatMap(g => ['', g.title, ...g.rows.map(line)])
  const text = [...draft, ...highlights, ...passages, '', '逐字稿', transcriptText(result.value.rows, !!target.value)].join('\n')
  download(new Blob([text], { type: 'text/plain;charset=utf-8' }), 'Flow-会议纪要与逐字稿.txt')
}
function download(blob, name) {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
</script>

<style scoped>
.notes { display:grid; gap:12px; font-size:13px; line-height:1.6; overflow-wrap:anywhere }
.notes a { display:inline-block; color:var(--signal); font-weight:600; padding-block:6px }
.notes p,.notes h4,.notes ol { margin:0; padding:0 }
.notes p,.notes small,.gap { color:var(--text-2) }
.notes label { display:flex; align-items:flex-start; gap:8px }
.notes input[type=checkbox] { margin-top:4px }
.notes .mode { align-items:center; justify-content:space-between; font-weight:600 }
.mode select { flex:1; max-width:80% }
.notes .save-text { display:flex; flex-wrap:wrap; gap:8px }
.save-text button { flex:1 0 auto }
.notes .translation { margin:6px 0; padding:3px 8px; border-left:2px solid var(--signal) }
.notes .revised { border-left-color:#269c7a }
.inline-captions { border-block:1px solid var(--line); padding-block:10px }
.notes button,.notes select,.notes input[type=password] { min-width:0; font:inherit; color:inherit; border:1px solid var(--line); background:var(--ink-2); border-radius:9px; padding:10px }
.notes .proof-list { max-height:min(46dvh, 440px); overflow-y:auto; overscroll-behavior:contain; border-block:1px solid var(--line); padding-inline-end:4px }
.notes textarea { display:block; width:100%; box-sizing:border-box; font:inherit; color:inherit; padding:8px; background:var(--ink-2); border:1px solid var(--line); border-radius:8px; resize:vertical }
.notes details .quote { display:block; width:100%; margin-top:8px }
.notes button,.notes summary { cursor:pointer }
.notes button.primary { background:var(--signal); color:#fff; font-weight:600 }
.notes button:disabled { opacity:.5; cursor:default }
.notes .quote { text-align:left; border-left:3px solid var(--signal) }
.notes small { display:block; font-size:12px }
.notes h3 small { display:inline; margin-left:6px }
.notes li { list-style:none; padding:9px 4px; border-block-end:1px solid var(--line) }
.notes li:focus { outline:2px solid var(--signal); border-radius:6px }
</style>
