<template>
  <section class="book" aria-label="本机随记" @keydown="saveKey">
    <div class="file-actions" role="group" aria-label="随记文件">
      <input ref="fileInput" hidden type="file" accept=".md,.markdown,text/markdown,text/plain" @change="readFile">
      <button :disabled="!ready || importing" title="打开本地 Markdown 文件，编辑副本" @click="fileInput.click()">
        <FolderOpened aria-hidden="true"/>打开 MD
      </button>
      <button :disabled="!ready || unavailable" title="保存到本机随记 (⌘ / Ctrl + S)" aria-keyshortcuts="Meta+S Control+S" @click="saveNow">
        <DocumentChecked aria-hidden="true"/>保存
      </button>
      <button :disabled="!ready || !doc.body || exporting" aria-haspopup="dialog" @click="chooseExport">
        <Download aria-hidden="true"/>{{ exporting ? '生成中…' : '导出文件' }}
      </button>
    </div>
    <div class="note-bar file-state">
      <small role="status">{{ state }}</small>
      <button v-if="ready" @click="preview = !preview">{{ preview ? '继续编辑' : '预览' }}</button>
    </div>
    <div v-if="ready" class="actions">
      <button v-if="live" class="main" :disabled="taking" title="Alt + X" @click="snap">截图</button>
      <button v-if="live" :class="{ loud: voice }" :title="tabKeys ? '长按 Shift + Tab 或按 Alt + V' : 'Alt + V'" @click="toggleVoice()">{{ finish ? '结束听写' : voice ? '取消' : '听写' }}</button>
      <button title="插入当前时间" @click="insert('[' + stamp(Date.now()) + '] ')">时间</button>
      <button title="插入待办" @click="insert('- [ ] ',true)">待办</button>
      <button title="把选中的文字整理成一项任务" @click="prepare()">建任务</button>
    </div>
    <div v-if="voice" class="listening" role="status">{{ voice }} <button v-if="finish" @click="cancel">丢弃</button></div>
    <small v-if="notice" role="alert">{{ notice }}</small>
    <template v-if="ready">
      <div class="styles" v-show="!preview">
        <select aria-label="标题级别" @change="applyStyle(Number($event.target.value));$event.target.value=''">
          <option value="" disabled selected>标题</option>
          <option v-for="(h,i) of headings" :key="i" :value="i">{{ h }}</option>
        </select>
        <button v-for="([key,label,title]) in formats" :key="key" :title="title" :aria-label="title"
          @mousedown.prevent @click="applyStyle(key)" :class="key">{{ label }}</button>
      </div>
      <textarea v-show="!preview" @keydown="editorKey" ref="editor" aria-label="Markdown 随记" :value="doc.body" @input="edit" @paste="paste"
        placeholder="用 Markdown 记录想法…&#10;也可以粘贴图片，或给截图添加待办。" />
      <article v-if="preview" class="reading">
        <p v-if="!doc.body">随记还是空的</p>
        <template v-for="b of rendered" :key="b.index">
          <img v-if="b.shot" :src="urls[b.shot.id]" :alt="b.alt">
          <component v-else :is="b.heading ? 'h'+b.heading : b.task ? 'label' : b.quote ? 'blockquote' : 'p'">
            <input v-if="b.task" type="checkbox" :checked="b.checked" @change="checkLine(b.index)">
            <span v-if="b.bullet">• </span>
            <span v-for="(r,i) in b.runs" :key="i" :class="{bold:r.bold,italic:r.italic,strike:r.strike,code:r.code}">{{ r.text || ' ' }}</span>
          </component>
        </template>
      </article>
      <small v-if="live">{{ tabKeys ? 'Tab 随记 · 长按 Shift + Tab 听写' : 'Alt + N 随记 · Alt + V 听写' }} · Alt + X 截图</small>
      <details><summary>快捷键与本机保存</summary><small>
        ⌘ / Ctrl + S 保存到本机随记。编辑时也会自动保存。打开 MD 后编辑的是副本，导出文件可另存为 MD、DOC 或 PDF。<br>
        ⌘ / Ctrl + B 加粗，I 斜体，K 链接，E 代码，Shift + X 删除线。数字 1–6 设标题，0 恢复正文。浏览器占用时加 Shift 或使用标题菜单。<br>
        {{ live ? '设置 → 通用可更改 Tab 快捷键。请确认有权保存画面与发言。' : '' }}
      </small></details>
      <div v-if="doc.shots.length" class="gallery" v-show="!preview">
        <div v-for="shot in [...doc.shots].reverse()" :key="shot.id" class="shot">
          <button class="thumb" @click="zoom = shot"><img :src="urls[shot.id]" :alt="shot.label + '，点击放大'"></button>
          <div class="note-bar">
            <time>{{ shot.time || stamp(shot.at) }}</time>
            <button @click="insert(reference(shot), true)">插入</button>
            <button @click="prepare(shot)">用图建任务</button>
            <button @click="drop(shot)">删除</button>
          </div>
        </div>
      </div>
      <small v-if="live">共享时截取当前画面和可见批注。没有共享时可选窗口。听写需闭麦，首次约 165 MiB，最长 30 秒。</small>
      <small>会后从「我的会议」继续编辑。导出会内嵌正文引用的完整图片。</small>
      <button v-if="!live" class="danger" @click="remove">删除本机随记</button>
    </template>
    <dialog ref="modal" aria-labelledby="note-dialog-title" :class="{ 'export-options':choosing }" @close="zoom = null; draft = null; choosing = false">
      <div class="note-bar"><strong id="note-dialog-title">{{ choosing ? '导出随记' : draft ? '整理任务' : '截图' }}</strong><button @click="modal.close()">关闭</button></div>
      <template v-if="choosing">
        <small>包含正文和引用的图片。请选择文件格式。</small>
        <button v-for="[ext,label] in fileTypes" :key="ext" :data-format="ext"
          @click="modal.close(); exportText(doc.body, '随记', ext)">{{ label }} <span>.{{ ext }}</span></button>
      </template>
      <TaskImage v-if="zoom && draft" ref="taskImage" :shot="zoom" @ready="taskImageReady=$event" />
      <img v-else-if="zoom" :src="urls[zoom.id]" :alt="zoom.label">
      <template v-if="draft">
        <small>只导出这项任务{{ draft.shot ? '、上面的截图' : '' }}和你选中的发言，其他随记留在本机。</small>
        <label v-if="draft.shot">修改位置<input v-model="draft.where" aria-label="修改位置" placeholder="例如第 2 页 · 图二纵轴"></label>
        <label>最后决定做什么<textarea v-model="draft.what" rows="3" placeholder="例如只给图 2 补单位，不改数值"/></label>
        <label>负责人<input v-model="draft.who" placeholder="待定"></label>
        <label>截止时间<input v-model="draft.due" placeholder="待定"></label>
        <label>如何验收<input v-model="draft.check" aria-label="如何验收" placeholder="例如纵轴有 ms，图一和数值不变"></label>
        <label v-if="quotes.length">附上当时的发言（可选，前后 1 分钟）
          <select v-model="draft.quote">
            <option :value="null">不引用</option>
            <option v-for="(q,i) in quotes" :key="i" :value="q">{{ stamp(q.at) }} {{ q.speaker }} · {{ q.correction || q.text }}</option>
          </select>
        </label>
        <label v-if="draft.quote && later.length">后来改过主意？可再附一句
          <select v-model="draft.revision"><option :value="null">没有补充</option>
            <option v-for="(q,i) in later" :key="i" :value="q">{{ stamp(q.at) }} {{ q.speaker }} · {{ q.correction || q.text }}</option>
          </select>
        </label>
        <p v-if="flags.length" class="review" role="status">复核提醒 · {{ flags.join(' · ') }}</p>
        <pre>{{ handoff(draft) }}</pre>
        <small v-if="draft.shot && (!draft.where.trim() || !draft.check.trim())">导出前请补齐修改位置和验收要求。</small>
        <label>任务导出格式<select aria-label="任务导出格式" v-model="format"><option value="md">MD</option><option value="doc">DOC</option><option value="pdf">PDF</option></select></label>
        <div class="note-bar">
          <button :disabled="!draft.what.trim() || !taskImageReady || exporting" @click="insertTask">写入随记</button>
          <button class="main" :disabled="!draft.what.trim() || (draft.shot && (!draft.where.trim() || !draft.check.trim())) || !taskImageReady || exporting" @click="exportText(handoff(draft),'任务',format)">{{ exporting ? '生成中…' : '导出这项任务' }}</button>
        </div>
        <small role="alert">{{ notice }}</small>
      </template>
    </dialog>
  </section>
</template>

<script setup>
import { computed, ref, shallowRef, onBeforeUnmount, onMounted, nextTick, watch } from 'vue'
import { FolderOpened, DocumentChecked, Download } from '@element-plus/icons-vue'
import { blank, readBook, saveBook, removeBook, stamp, reference, nearestRows, handoff, reviewFlags } from './book'
import { blocks, editRange, readMarkdown } from './editor'
import { exportFile } from './export'
import TaskImage from './TaskImage.vue'
import { frame, pickFrame, pasteImage } from './capture'
import { dictate, speechSession } from './dictation'
import { getTranscripts } from '../captions/archive'
const props = defineProps({ account:[String,Number], room:String, name:String, live:Boolean, visible:Boolean,
  video:Function, canDictate:Function, tabKeys:Boolean })
const emit = defineEmits(['deleted','busy','saved','failed'])
const doc = shallowRef(blank(props.account, props.room, props.name))
const state = ref('正在读取…'), ready = ref(false), notice = ref(''), editor = ref(null), modal = ref(null)
const urls = ref({}), zoom = ref(null), draft = ref(null), quotes = ref([])
const voice = ref(''), finish = shallowRef(null), taking = ref(false)
const speech = speechSession()
const lifetime = new AbortController()
const preview = ref(false)
const formats=[['bold','B','加粗'],['italic','I','斜体'],['strike','S','删除线'],['code','<>','行内代码'],['quote','“','引用'],['bullet','•','列表']]
const later=computed(()=>quotes.value.slice(quotes.value.indexOf(draft.value?.quote)+1))
const flags=computed(()=>draft.value ? reviewFlags(draft.value,later.value) : [])
watch(()=>draft.value?.quote,()=>{if(draft.value) draft.value.revision=null})
function checkLine(i) {
  const lines = doc.value.body.split('\n')
  const line = lines[i]
  lines[i] = (line[3] === ' ' ? '- [x]' : '- [ ]') + line.slice(5)
  update({body:lines.join('\n')})
}
let session, heldSession, write = 0, consent = false
const loaded = readBook(doc.value).then(result => {
  if (lifetime.signal.aborted) return
  doc.value = result
  for (const s of result.shots) urls.value[s.id] = URL.createObjectURL(s.blob)
  state.value = result.updated ? '本机已保存' : '仅自己可见'
  ready.value = true
}).catch(() => {
  state.value = '本机存储不可用，请及时导出'
  ready.value = true
  unavailable.value = true
})
const unavailable = ref(false)
function update(changes, manual=false) {
  doc.value = { ...doc.value, ...changes }
  if (unavailable.value) return Promise.resolve(false)
  const seq = ++write
  state.value = '保存中…'
  return saveBook(doc.value).then(() => {
    if (write === seq) state.value = manual ? '已保存到本机 · ' + stamp(Date.now()) : '本机已保存'
    return true
  }, () => {
    unavailable.value = true
    state.value = '存储已满或有冲突，请立即导出'
    return false
  })
}
function saveNow() {
  if (ready.value && !unavailable.value) return update({},true)
}
function saveKey(e) {
  if (e.isComposing || e.altKey || e.shiftKey || !(e.metaKey || e.ctrlKey) || e.code !== 'KeyS') return
  if (!props.visible || modal.value?.open) return
  e.preventDefault()
  e.stopPropagation()
  if (!e.repeat) saveNow()
}
function edit(e) { update({ body:e.target.value }) }
function focus() {
  if (!ready.value) { loaded.then(()=>{ if(props.visible) nextTick(()=>editor.value?.focus()) }); return }
  if (preview.value) { preview.value=false; nextTick(()=>editor.value?.focus()) }
  else editor.value?.focus()
}
function insert(text, block=false, shots=doc.value.shots) {
  const body = doc.value.body
  const at = props.visible && !preview.value && editor.value ? editor.value.selectionStart : body.length
  const value = (block && at && body[at-1] !== '\n' ? '\n' : '') + text + (block ? '\n' : '')
  preview.value = false
  const saved = update({ body: body.slice(0,at) + value + body.slice(at), shots })
  nextTick(() => {
    if (props.visible) focus()
    editor.value?.setSelectionRange(at + value.length, at + value.length)
  })
  return saved
}
async function capture(source, label) {
  if (taking.value) return
  taking.value = true
  notice.value = ''
  try {
    const at = Date.now()
    const [blob] = await Promise.all([source(),loaded])
    if (lifetime.signal.aborted) return
    const shot = { at, time:stamp(at), label, blob, id: crypto.randomUUID().slice(0,8) }
    urls.value[shot.id] = URL.createObjectURL(blob)
    if (!await insert(reference(shot),true,[...doc.value.shots,shot])) {
      emit('failed','仅临时保留，请打开随记导出')
      return
    }
    emit('saved')
  } catch(e) {
    notice.value = e.name === 'NotAllowedError' ? '已取消或无权截图' : e.message
    emit('failed',notice.value)
  } finally { taking.value = false }
}
function snap() {
  const video = props.video()
  return capture(() => video === null ? pickFrame(lifetime.signal) : frame(video), video === null ? '窗口' : '共享')
}
function paste(e) {
  const image = Array.from(e.clipboardData.files).find(f => f.type.startsWith('image/'))
  if (image) { e.preventDefault(); capture(() => pasteImage(image),'粘贴') }
}
function drop(shot) {
  if (!confirm('删除这张截图及其在随记中的引用？')) return
  URL.revokeObjectURL(urls.value[shot.id])
  delete urls.value[shot.id]
  update({ body:doc.value.body.replaceAll(reference(shot),''), shots:doc.value.shots.filter(s => s.id !== shot.id) })
}
async function remove() {
  if (!confirm('删除这份随记和所有本机配图？已导出的文件会保留。')) return
  try { await removeBook(doc.value); emit('deleted') } catch { notice.value = '无法删除，请刷新后重试' }
}
const taskImage=ref(null), taskImageReady=ref(false)
async function insertTask() {
  const task=draft.value
  try {
    if (task.shot) {
      const blob=await taskImage.value.snapshot()
      if (draft.value!==task || lifetime.signal.aborted) return
      const shot={...task.shot,id:crypto.randomUUID().slice(0,8),blob}
      urls.value[shot.id]=URL.createObjectURL(blob)
      insert(handoff({...task,shot}),true,[...doc.value.shots,shot])
    } else insert(handoff(task),true)
    modal.value.close()
  } catch (e) { notice.value=e.message }
}
async function prepare(shot=null) {
  taskImageReady.value=!shot
  cancel()
  zoom.value = shot
  const el = editor.value
  // 截图建任务不继承编辑器中残留的选区，避免把私人笔记一起带出。
  draft.value = { what:shot ? '' : doc.value.body.slice(el.selectionStart,el.selectionEnd), where:'', who:'', due:'', check:'', quote:null, revision:null, shot }
  quotes.value = []
  modal.value.showModal()
  const current = draft.value
  const list = await getTranscripts(props.account)
  if (draft.value === current) quotes.value = nearestRows(list, props.room, shot?.at || Date.now())
}
const fileInput=ref(null), format=ref('md'), exporting=ref(false), importing=ref(false), choosing=ref(false)
const fileTypes=[['md','Markdown'],['doc','Word'],['pdf','PDF']]
function chooseExport() {
  choosing.value=true
  modal.value.showModal()
}
const rendered=computed(()=>blocks(doc.value.body,doc.value.shots))
const headings=['正文','H1','H2','H3','H4','H5','H6']
function applyStyle(action) {
  const el=editor.value
  if(!el || preview.value) return
  const [a,b,value,start,end]=editRange(el.value,el.selectionStart,el.selectionEnd,action)
  el.focus()
  el.setSelectionRange(a,b)
  if(!document.execCommand?.('insertText',false,value)) {
    el.setRangeText(value,a,b)
    update({body:el.value})
  }
  el.setSelectionRange(a+start,a+end)
}
function editorKey(e) {
  if(e.isComposing || !(e.metaKey||e.ctrlKey)) return
  let action = !e.altKey && !e.shiftKey && ({KeyB:'bold',KeyI:'italic',KeyK:'link',KeyE:'code'})[e.code]
  if (/^Digit[0-6]$/.test(e.code)) action=Number(e.code.slice(-1))
  if(e.shiftKey && e.code==='KeyX') action='strike'
  if(action===false || action==null) return
  e.preventDefault()
  e.stopPropagation()
  applyStyle(action)
}
async function readFile(e) {
  const file=e.target.files?.[0]
  e.target.value=''
  if(!file || importing.value) return
  importing.value=true
  notice.value=''
  try {
    const incoming=await readMarkdown(file)
    if(lifetime.signal.aborted) return
    if(doc.value.body && !confirm('将文件追加到当前随记末尾，保留已有内容。继续吗？')) return
    for(const shot of incoming.shots) urls.value[shot.id]=URL.createObjectURL(shot.blob)
    preview.value=false
    const body=(doc.value.body ? doc.value.body+'\n\n':'')+incoming.body
    const saved=update({body,shots:[...doc.value.shots,...incoming.shots]})
    await nextTick()
    focus()
    editor.value?.setSelectionRange(body.length,body.length)
    if(await saved) notice.value='已打开副本。保存到本机随记，原文件保持不变。'
  } catch(err){notice.value=err.message||'无法打开文件'}
  finally {importing.value=false}
}
async function exportText(body,suffix,ext) {
  if(exporting.value || !body) return
  exporting.value=true
  notice.value=''
  try {
    const shot = suffix==='任务' ? draft.value.shot : null
    const allowed = suffix!=='任务' ? doc.value.shots : shot ? [{...shot,blob:await taskImage.value.snapshot()}] : []
    await exportFile(body,allowed,ext,props.room,suffix,lifetime.signal)
  } catch(err) {
    notice.value='导出失败，请检查下载权限和可用内存。'+(err.message || '')
  } finally {exporting.value=false}
}
function cancel() {
  session?.abort()
  session = heldSession = null
  voice.value = ''
  finish.value = null
  emit('busy',false)
}
function endHold(discard=false) {
  if (!session || session!==heldSession) return
  heldSession=null
  if (discard || !finish.value) cancel()
  else toggleVoice()
}
async function toggleVoice(hold=null) {
  if (finish.value) {
    const end = finish.value, current = session
    heldSession=null
    voice.value = '正在本机识别…'
    finish.value = null
    try {
      const text = await end()
      if (session === current) {
        insert(text)
        notice.value = '已插入，请复核数字、单位与否定词。'
      }
    } catch(e) { if (session === current) notice.value = e.message }
    finally { if (session === current) cancel() }
    return
  }
  if (session) return cancel()
  await loaded
  if (hold?.aborted || !props.visible || lifetime.signal.aborted || session || document.hidden) return
  if (!props.canDictate()) { notice.value = '请先关闭会议麦克风，并等待连接稳定。'; return }
  if (!consent && !confirm('仅在本机听写，需使用麦克风。请佩戴耳机，避免收进外放和旁人声音。首次加载原文模型约 165 MiB。继续吗？')) return
  if (hold?.aborted || !props.canDictate() || document.hidden) return
  consent = true
  notice.value = ''
  const current = session = new AbortController()
  if(hold) heldSession=current
  voice.value = '准备中…'
  emit('busy',true)
  try {
    const stop = await dictate(speech, current.signal, msg => { if (current === session) voice.value = msg }, () => {
      if (session === current && finish.value) toggleVoice()
    })
    if (current !== session) return
    finish.value = stop
    voice.value = hold ? '正在听写 · 松开插入，最长 30 秒' : '正在听写 · 最长 30 秒，再按 Alt + V 插入'
  } catch(e) {
    if (current === session) {
      notice.value = e.name === 'NotAllowedError' ? '未取得麦克风权限' : e.message
      cancel()
    }
  }
}
function hidden() { if (document.hidden) { cancel(); speech.close() } }
watch(() => props.visible, value => { if (!value) { cancel(); modal.value?.close() } })
onMounted(() => document.addEventListener('visibilitychange',hidden))
onBeforeUnmount(() => {
  cancel()
  speech.close()
  lifetime.abort()
  document.removeEventListener('visibilitychange',hidden)
  Object.values(urls.value).forEach(url => URL.revokeObjectURL(url))
})
defineExpose({ snap, toggleVoice, endHold, cancel, focus, modal })
</script>


<style scoped>
.book { color:var(--text-1); font-size:14px; display:flex; flex-direction:column; gap:12px; padding:4px 0; line-height:1.55 }
.book button { color:var(--signal); font:inherit; font-size:13px; cursor:pointer; background:none; border:0; min-height:34px; padding:4px 6px; border-radius:9px }
.book button:hover { background:var(--signal-soft) }
.book button:disabled { color:var(--text-3); cursor:default }
.note-bar, .actions { display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:4px }
.actions { background:var(--ink-2); padding:4px; border-radius:12px }
.actions button { color:var(--text-1); font-weight:600; flex:1; white-space:nowrap }
.book .main { background:var(--signal); color:white; padding-inline:10px }
.book .loud, .book .danger { color:#ad2414; background:#fff0ec }
.listening { background:var(--signal-soft); padding:8px; border-radius:10px; font-size:13px }
.book small, time { color:var(--text-2); font-size:12px; display:block }
.book small[role=alert] { color:#a33912 }
.book textarea,.book input,.book select { padding:11px; background:white; border:1px solid var(--line); width:100%; border-radius:10px; font:inherit; color:inherit; box-sizing:border-box }
.book > textarea { font:15px/1.8 var(--font-mono),monospace; min-height:clamp(150px,27dvh,350px); resize:vertical; background:repeating-linear-gradient(to bottom,white 0 26px,var(--line-soft) 26px 27px) 0 11px; background-attachment:local }
.book :focus-visible { outline:2px solid var(--signal); outline-offset:1px }
.shot { border-bottom:1px solid var(--line); margin-bottom:10px }
.book .thumb { display:block; width:100%; padding:0; cursor:zoom-in }
.book img { width:100%; max-height:65dvh; object-fit:contain; display:block; border-radius:8px }
.thumb img { max-height:210px; background:var(--ink-2) }
.book dialog { width:min(94vw,850px); margin:auto; max-height:90dvh; border:0; padding:16px; border-radius:16px; color:inherit; overflow:auto }
.book dialog::backdrop { background:#131d4077 }
.book label { display:block; margin:10px 0; font-size:13px }
.reading { padding:12px; border-radius:10px; min-height:160px; background:white; overflow-wrap:anywhere; white-space:pre-wrap }
.reading p, .reading h3, .reading blockquote { margin:4px 0 }
.reading blockquote { border-left:2px solid var(--signal); padding-left:9px; color:var(--text-2) }
.reading input[type=checkbox] { width:auto; margin-right:8px }
.book pre { white-space:pre-wrap; overflow-wrap:anywhere; padding:12px; background:var(--ink-2) }
@media(max-width:768px) { .book button { min-height:42px } .book > textarea { font-size:16px } }
.file-actions { display:grid; grid-template-columns:1.1fr .85fr 1.15fr; gap:6px }
.book .file-actions button { display:flex; align-items:center; justify-content:center; gap:5px; padding:6px 3px; border:1px solid var(--line); background:white; font-weight:600; white-space:nowrap; color:var(--text-1) }
.file-actions svg { width:17px; height:17px; flex:none }
.book .file-actions button:last-child { background:var(--signal-soft); color:var(--signal); border-color:transparent }
.book .file-actions button:hover:not(:disabled) { border-color:var(--signal); color:var(--signal) }
.book .file-actions button:disabled { opacity:.6 }
.book .file-state { margin:-9px 0 }
.book .export-options { width:min(90vw,360px); box-sizing:border-box; padding:18px }
.book .export-options > button { width:100%; display:flex; justify-content:space-between; color:var(--text-1); border:1px solid var(--line); margin-top:10px; padding:11px 14px; font-size:15px }
.export-options span { color:var(--text-2) }
.styles { display:flex; align-items:center; gap:3px; flex-wrap:wrap }
.book .styles { border-bottom:1px solid var(--line); justify-content:space-between; margin-bottom:-8px }
.book .styles select { width:auto; padding:4px; font-size:13px }
.styles button { min-width:30px; color:var(--text-1); font-size:15px }
.book .bold { font-weight:750 }
.book .italic { font-style:italic }
.book .strike { text-decoration:line-through }
.book .code { font-family:monospace; background:var(--ink-2) }
.book details { font-size:13px; color:var(--text-2) }
.book summary { cursor:pointer }
.book .review { color:#804207; background:#fff5df; padding:8px; border-radius:8px }
.book .reading :is(h1,h2,h3,h4,h5,h6) { margin:8px 0; line-height:1.4 }
</style>
