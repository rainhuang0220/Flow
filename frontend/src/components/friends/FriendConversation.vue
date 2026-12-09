<template>
  <section class="conversation" data-testid="friend-conversation">
    <div ref="log" class="log" role="log" aria-label="私聊消息">
      <button v-if="more" class="older" @click="loadOlder" :disabled="loading">查看更早消息</button>
      <p v-if="loading && !messages.length" class="quiet">读取消息中…</p>
      <p v-else-if="!messages.length && !error" class="quiet">发条消息，开始聊天</p>
      <div v-for="m in messages" :key="m.id" :class="['message', { self: m.self }]">
        <span class="bubble">{{ m.text }}</span>
        <time>{{ timeLabel(m.at) }}</time>
      </div>
    </div>
    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <form class="compose" @submit.prevent="send">
      <textarea v-model="draft" rows="2" maxlength="2000" placeholder="输入消息" aria-label="私聊消息" data-testid="friend-chat-draft" @keydown.enter.exact="onEnter" />
      <button type="submit" class="send" :disabled="sending || !draft.trim() || forbidden" data-testid="friend-chat-send">{{ sending ? '发送中' : '发送' }}</button>
    </form>
  </section>
</template>
<script setup>
import { nextTick, onMounted, onUnmounted, ref } from 'vue'
import { api } from '@/stores/auth'
import { newClientRequestId } from '@/utils/friends-api'
const props = defineProps({ person: { type: Object, required: true } })
const emit = defineEmits(['read'])
const path = '/friends/' + props.person.friendshipId + '/messages'
const messages = ref([])
const draft = ref('')
const loading = ref(true)
const sending = ref(false)
const error = ref('')
const forbidden = ref(false)
const more = ref(false)
const log = ref(null)
let timer, disposed = false, polling = false, retry = null, lastRead = 0
function merge(items) {
  const byId = new Map(messages.value.map(m => [m.id, m]))
  for (const m of items) byId.set(m.id, m)
  messages.value = [...byId.values()].sort((a,b) => a.id - b.id)
}
function fail(e) {
  forbidden.value = e?.response?.status === 404
  error.value = forbidden.value ? '好友关系已变更，无法继续聊天' : e.message || '连接失败，请重试'
}
async function scrollEnd() { await nextTick(); if (log.value) log.value.scrollTop = log.value.scrollHeight }
async function refresh(initial = false) {
  if (polling || disposed || forbidden.value) return
  polling = true
  try {
    const last = messages.value.at(-1)?.id
    const { data } = await api.get(path, { params: initial || !last ? {} : { after: last } })
    if (disposed) return
    const nearEnd = !log.value || log.value.scrollHeight - log.value.scrollTop - log.value.clientHeight < 48
    merge(data.data.items)
    if (initial || !last) more.value = data.data.hasMore
    error.value = ''
    if (initial || nearEnd) await scrollEnd()
    const through = messages.value.at(-1)?.id || 0
    if (!document.hidden && (initial || nearEnd) && through > lastRead) {
      try { await api.post(path + '/read', { through }); lastRead = through; emit('read') } catch {}
    }
  } catch (e) { if (!disposed) fail(e) } finally { loading.value = false; polling = false }
}
async function loadOlder() {
  if (polling || loading.value || !messages.value.length) return
  loading.value = true; polling = true
  try {
    const height = log.value?.scrollHeight || 0
    const { data } = await api.get(path, { params: { before: messages.value[0].id } })
    if (disposed) return
    merge(data.data.items); more.value = data.data.hasMore
    await nextTick(); if (log.value) log.value.scrollTop += log.value.scrollHeight - height
  } catch(e) { if (!disposed) fail(e) } finally { loading.value = false; polling = false }
}
async function send() {
  const text = draft.value.trim()
  if (!text || sending.value || forbidden.value) return
  sending.value = true
  if (retry?.text !== text) retry = { text, clientId: newClientRequestId() }
  try {
    const { data } = await api.post(path, retry)
    if (disposed) return
    // Fetch from the prior cursor so a concurrent incoming message cannot be skipped.
    if (draft.value.trim() === text) draft.value = ''
    retry = null
    error.value = ''
    await refresh(!messages.value.length)
    await scrollEnd()
  } catch(e) { if (!disposed) fail(e) } finally { sending.value = false }
}
function onEnter(e) { if (e.isComposing || e.keyCode === 229) return; e.preventDefault(); send() }
function timeLabel(at) { const d = new Date(at); return Number.isNaN(+d) ? '' : new Intl.DateTimeFormat('zh-CN', { month:'numeric', day:'numeric', hour:'2-digit', minute:'2-digit' }).format(d) }
onMounted(() => { refresh(true); timer = setInterval(() => { if (!document.hidden) refresh() }, 2500) })
onUnmounted(() => { disposed = true; clearInterval(timer) })
</script>
<style scoped>
.conversation { min-height: 0; height: 370px; max-height: 100%; display: flex; flex-direction: column; padding: 0 12px 12px; gap: 8px; }
.log { flex: 1; min-height: 0; overflow: auto; display: flex; flex-direction: column; gap: 10px; padding: 8px 4px; border-top: 1px solid var(--line-soft); }
.message { display: flex; flex-direction: column; align-items: flex-start; gap: 3px; }
.message.self { align-items: flex-end; }
.bubble { max-width: 85%; padding: 9px 12px; border-radius: 11px 11px 11px 4px; background: var(--ink-3); color: var(--text-1); font-size: 14px; white-space: pre-wrap; overflow-wrap: anywhere; }
.self .bubble { background: var(--signal-soft); color: var(--text-1); border-radius: 11px 11px 4px 11px; }
time { color: var(--text-3); font-size: 10px; }
.quiet, .error { font-size: 12px; text-align: center; color: var(--text-3); margin: 8px; }
.error { color: #b42318; }
.older { border: 0; background: none; color: var(--signal); font: inherit; font-size: 12px; cursor: pointer; }
.compose { display: flex; align-items: end; gap: 8px; }
textarea { min-width: 0; flex: 1; resize: none; padding: 8px 10px; border: 1px solid var(--line); border-radius: 8px; background: var(--ink-3); color: var(--text-1); font: inherit; font-size: 14px; }
.send { min-height: 38px; padding: 0 13px; border: 0; border-radius: 8px; background: var(--signal); color: white; font: inherit; font-size: 13px; cursor: pointer; }
.send:disabled { opacity: .5; }
@media(max-width:900px) { textarea { font-size:16px; } .send { min-height:44px; } }
</style>
