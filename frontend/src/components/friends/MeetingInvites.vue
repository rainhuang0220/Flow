<template>
  <section v-if="items.length || note || ready" class="invites" data-testid="meeting-invites">
    <h2 class="title">会议邀请</h2>
    <p v-if="note" class="note" role="status">{{ note }}</p>
    <ul v-if="items.length" class="list">
      <li v-for="item in items" :key="item.id">
        <div class="who">
          <span class="name">{{ item.displayName }}</span>
          <span class="meta">邀请你加入 {{ item.roomName || '会议' }}</span>
        </div>
        <span class="actions">
          <button type="button" data-testid="inbox-accept" :disabled="busy" @click="accept(item)">接受</button>
          <button type="button" :disabled="busy" @click="reject(item)">拒绝</button>
        </span>
      </li>
    </ul>
    <p v-if="ready" class="enter">
      可以进入 {{ ready.roomName || '会议' }}。
      <button type="button" data-testid="invite-enter" @click="open">进入会议</button>
      <span v-if="ready.hasPassword">入会时仍要会议密码。</span>
    </p>
  </section>
</template>

<script setup>
import { onMounted, onUnmounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { api } from '@/stores/auth'
import { INBOX_POLL_MS, PAGE_LIMIT, joinPathOf } from '@/utils/friends-api'

const router = useRouter()
const items = ref([])
const ready = ref(null)
const note = ref('')
const busy = ref(false)
let timer = 0

async function load() {
  const response = await api.get('/inbox', { params: { limit: PAGE_LIMIT } })
  const page = response.data.data.items || []
  items.value = page.filter(item => item.kind === 'meeting_invite' && item.enterable)
}

async function accept(item) {
  busy.value = true
  note.value = ''
  try {
    const response = await api.post(`/invitations/${item.id}/accept`)
    const card = response.data.data
    const path = joinPathOf(card)
    ready.value = path
      ? { roomName: card.roomName, joinPath: path, hasPassword: card.hasPassword }
      : null
    if (!path) note.value = '这场会议已经不能进入'
    await load()
  } catch (err) {
    note.value = err?.message || '没有接受'
  } finally {
    busy.value = false
  }
}

async function reject(item) {
  busy.value = true
  note.value = ''
  try {
    await api.post(`/invitations/${item.id}/reject`)
    await load()
  } catch (err) {
    note.value = err?.message || '没有拒绝'
  } finally {
    busy.value = false
  }
}

function open() {
  const path = joinPathOf({ enterable: true, joinPath: ready.value?.joinPath })
  if (path) router.push(path)
}

function onVisible() {
  if (!document.hidden) load().catch(() => {})
}

onMounted(() => {
  load().catch(() => {})
  timer = window.setInterval(onVisible, INBOX_POLL_MS)
  document.addEventListener('visibilitychange', onVisible)
})

onUnmounted(() => {
  window.clearInterval(timer)
  document.removeEventListener('visibilitychange', onVisible)
})
</script>

<style scoped>
.invites { margin-top: 18px; }
.title {
  margin: 0 0 6px;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-2);
}
.list { list-style: none; margin: 0; padding: 0; }
li {
  display: flex;
  align-items: center;
  gap: 12px;
  min-height: 48px;
  border-top: 1px solid var(--line-soft);
}
.who { min-width: 0; flex: 1; }
.name { display: block; font-size: 14px; }
.meta, .note, .enter { color: var(--text-2); font-size: 13px; }
.actions { display: flex; gap: 8px; flex: none; }
button {
  border: 0;
  background: none;
  color: var(--signal);
  font: inherit;
  font-size: 13px;
  cursor: pointer;
  padding: 6px 0;
}
.actions button:last-child { color: var(--text-2); }
button:disabled { opacity: 0.45; }
.enter { margin: 8px 0 0; }
</style>
