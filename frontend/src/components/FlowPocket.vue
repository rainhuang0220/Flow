<template>
  <button ref="trigger" type="button" class="pocket-dot" aria-label="打开个人收纳盒" aria-haspopup="dialog" :aria-expanded="opened" data-testid="flow-pocket" @click="open">.</button>
  <Teleport to="body">
    <dialog ref="dialog" class="pocket" aria-label="个人收纳盒" @close="closed" @click.self="close">
      <div class="pocket-body">
        <header><h2><span class="blue-dot"></span> 收纳盒</h2><button class="close" type="button" aria-label="关闭收纳盒" @click="close">×</button></header>
        <nav aria-label="收纳分类">
          <button v-for="item in tabs" :key="item.id" type="button" :aria-pressed="tab === item.id" @click="tab = item.id">{{ item.label }}</button>
        </nav>
        <p class="device-note">仅保存在此浏览器，退出登录后仍保留，不跨设备同步。</p>
        <section v-if="tab === 'notes'">
          <textarea v-model="notes" aria-label="个人纪要" placeholder="记下会议结论、想法…" maxlength="20000" data-testid="pocket-notes" @input="save"></textarea>
        </section>
        <section v-else>
          <form class="add" @submit.prevent="add">
            <input v-model.trim="draft" :placeholder="tab === 'tasks' ? '添加待办' : '粘贴资料链接'" :aria-label="tab === 'tasks' ? '添加待办' : '粘贴资料链接'" :type="tab === 'links' ? 'url' : 'text'" maxlength="2048" required />
            <button type="submit" :disabled="!draft">添加</button>
          </form>
          <ul class="entries">
            <li v-for="item in entries" :key="item.id">
              <input v-if="tab === 'tasks'" type="checkbox" v-model="item.done" :aria-label="item.text" @change="save" />
              <a v-if="tab === 'links'" :href="item.text" target="_blank" rel="noopener noreferrer">{{ item.text }}</a>
              <span v-else :class="{ done: item.done }">{{ item.text }}</span>
              <button type="button" :aria-label="'移除 ' + item.text" @click="remove(item.id)">×</button>
            </li>
          </ul>
        </section>
        <p v-if="error" role="alert" class="error">{{ error }}</p>
      </div>
    </dialog>
  </Teleport>
</template>
<script setup>
import { computed, ref, watch } from 'vue'
const props = defineProps({ account: { type: [String, Number], required: true } })
const key = 'flow.pocket.' + props.account
const notes = ref('')
const tasks = ref([])
const links = ref([])
const error = ref('')
try {
  const saved = JSON.parse(localStorage.getItem(key) || '{}')
  notes.value = typeof saved.notes === 'string' ? saved.notes : ''
  tasks.value = Array.isArray(saved.tasks) ? saved.tasks : []
  links.value = Array.isArray(saved.links) ? saved.links.filter(item => /^https?:\/\//i.test(item.text)) : []
} catch { error.value = '无法读取本机收纳内容' }
const tabs = [{ id: 'notes', label: '纪要' }, { id: 'tasks', label: '待办' }, { id: 'links', label: '收藏' }]
const tab = ref('notes')
const draft = ref('')
const entries = computed(() => tab.value === 'tasks' ? tasks.value : links.value)
watch(tab, () => { draft.value = ''; error.value = '' })
const trigger = ref(null)
const dialog = ref(null)
const opened = ref(false)
function open() { dialog.value.showModal(); opened.value = true }
function close() { dialog.value.close() }
function closed() { opened.value = false; trigger.value?.focus() }
function save() {
  try {
    localStorage.setItem(key, JSON.stringify({ notes: notes.value, tasks: tasks.value, links: links.value }))
    error.value = ''
  } catch { error.value = '本机存储失败，内容尚未保存' }
}
function add() {
  if (!draft.value) return
  if (tab.value === 'links') {
    try {
      const url = new URL(draft.value)
      if (!['http:', 'https:'].includes(url.protocol)) throw new Error()
    } catch { error.value = '请输入有效的 HTTP 或 HTTPS 链接'; return }
  }
  if (entries.value.length >= 200) { error.value = '已达到 200 条上限'; return }
  entries.value.push({ id: crypto.randomUUID?.() || String(Date.now()) + Math.random(), text: draft.value, done: false })
  draft.value = ''; save()
}
function remove(id) { const i = entries.value.findIndex(item => item.id === id); if (i >= 0) { entries.value.splice(i, 1); save() } }
</script>
<style scoped>
.pocket-dot { display: inline; background: none; padding: 0; margin: 0; border: 0; font: inherit; letter-spacing: inherit; line-height: inherit; color: var(--signal); cursor: pointer; }
.pocket-dot:focus-visible { outline: 2px solid var(--signal); outline-offset: 3px; border-radius: 6px; }
.pocket { position: fixed; inset: 0; margin: auto; width: min(420px, calc(100% - 24px)); max-height: min(580px, calc(100% - 28px)); border: 1px solid var(--line); border-radius: var(--radius-l); background: var(--ink-2); color: var(--text-1); box-shadow: 0 24px 60px #0f172a22; padding: 0; }
.pocket::backdrop { background: #0f172a20; }
.pocket-body { padding: 20px; font: 14px/1.5 var(--font-body, sans-serif); }
header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 14px; }
h2 { font-size: 19px; font-weight: 650; display: flex; align-items: center; gap: 6px; }
.blue-dot { width: 10px; height: 10px; border-radius: 50%; background: var(--signal); }
button { font: inherit; cursor: pointer; }
.close, .entries button { border: 0; background: transparent; color: var(--text-2); font-size: 22px; min-width: 30px; min-height: 32px; }
nav { display: flex; gap: 5px; border-bottom: 1px solid var(--line); }
nav button { flex: 1; padding: 8px; border: 0; background: transparent; color: var(--text-2); border-bottom: 2px solid transparent; }
nav button[aria-pressed="true"] { color: var(--signal); border-color: var(--signal); }
.device-note { font-size: 11px; color: var(--text-3); margin: 10px 0; }
textarea, .add input { width: 100%; min-width: 0; border: 1px solid var(--line); border-radius: 8px; padding: 10px; font: inherit; background: var(--ink-1); color: var(--text-1); }
textarea { min-height: 170px; resize: vertical; }
.add { display: flex; gap: 8px; }
.add button { flex: none; padding: 6px 10px; border: 0; border-radius: 8px; background: var(--signal); color: white; }
.add button:disabled { opacity: .5; }
.entries { list-style: none; padding: 0; margin-top: 8px; }
.entries li { display: flex; align-items: center; gap: 8px; min-height: 38px; border-bottom: 1px solid var(--line); }
.entries li span, .entries li a { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.entries li a { color: var(--signal); }
.done { text-decoration: line-through; color: var(--text-3); }
.error { color: #b42318; margin-top: 8px; }
</style>
