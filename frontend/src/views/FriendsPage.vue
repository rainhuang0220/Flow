<template>
  <div class="friends" data-testid="friends-page">
    <header class="top">
      <router-link to="/" class="mark">FLOW<span>·</span>好友</router-link>
      <span class="who">{{ auth.displayName || auth.username }}</span>
      <button type="button" class="text" @click="logout">退出</button>
    </header>

    <main class="grid">
      <section class="card">
        <h2>好友</h2>
        <FriendDirectory
          :friends="friends"
          :inbound="inbound"
          :outbound="outbound"
          :busy="busy"
          @request="onRequest"
          @accept="onFriend('accept', $event)"
          @reject="onFriend('reject', $event)"
          @cancel="onFriend('cancel', $event)"
          @remove="onRemove"
        />
      </section>

      <section class="card">
        <h2>收件箱</h2>
        <InboxList
          :items="inbox"
          :next-cursor="inboxCursor || ''"
          :loading="inboxLoading"
          @accept="onInboxAccept"
          @reject="onInboxReject"
          @open="onOpen"
          @load-more="loadInbox($event.cursor)"
        />
        <p v-if="ready" class="ready" data-testid="invite-ready">
          可以进入 {{ ready.roomName || '会议' }}。
          <button type="button" data-testid="invite-enter" @click="onOpen({ joinPath: ready.joinPath })">进入会议</button>
          <span v-if="ready.hasPassword">对方仍要输入会议密码。</span>
        </p>
      </section>

      <section class="card">
        <h2>已建好的房间</h2>
        <form class="stack" @submit.prevent="createRoom">
          <input v-model="roomName" class="fi" data-testid="new-room-name" placeholder="会议名称" />
          <input v-model="roomPassword" class="fi" type="password" autocomplete="off" placeholder="密码，可留空" />
          <button class="btn" type="submit" :disabled="busy || !roomName.trim()">创建房间</button>
        </form>
        <p v-if="roomId" class="meta" data-testid="created-room">会议号 {{ roomId }}</p>
        <InviteComposer
          :room-id="roomId"
          :friends="friends"
          :sending="busy"
          @send="onInvite"
        />
      </section>

      <section class="card">
        <h2>会后再约</h2>
        <HistoryContacts
          :meetings="ended"
          :contacts="contacts"
          :source-room-id="sourceRoomId"
          :creating="busy"
          @select-meeting="onSelectMeeting"
          @create="onHistory"
        />
      </section>
    </main>
    <p v-if="error" class="err" role="alert" data-testid="friends-error">{{ error }}</p>
  </div>
</template>

<script setup>
import { onMounted, onUnmounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { api, useAuthStore } from '@/stores/auth'
import { INBOX_POLL_MS, PAGE_LIMIT, friendRequestBody, historyMeetingBody, invitationBody, joinPathOf } from '@/utils/friends-api'
import FriendDirectory from '@/components/friends/FriendDirectory.vue'
import InboxList from '@/components/friends/InboxList.vue'
import InviteComposer from '@/components/friends/InviteComposer.vue'
import HistoryContacts from '@/components/friends/HistoryContacts.vue'

const auth = useAuthStore()
const router = useRouter()
const friends = ref([])
const inbound = ref([])
const outbound = ref([])
const inbox = ref([])
const inboxCursor = ref(null)
const inboxLoading = ref(false)
const ended = ref([])
const contacts = ref([])
const sourceRoomId = ref('')
const roomName = ref('')
const roomPassword = ref('')
const roomId = ref('')
const ready = ref(null)
const busy = ref(false)
const error = ref('')
let timer = 0

function fail(err) {
  error.value = err?.message || '请求失败'
}

async function loadLists() {
  const [friendPage, inPage, outPage] = await Promise.all([
    api.get('/friends', { params: { limit: PAGE_LIMIT } }),
    api.get('/friends/requests', { params: { box: 'inbound', limit: PAGE_LIMIT } }),
    api.get('/friends/requests', { params: { box: 'outbound', limit: PAGE_LIMIT } })
  ])
  friends.value = friendPage.data.data.items
  inbound.value = inPage.data.data.items
  outbound.value = outPage.data.data.items
}

async function loadInbox(cursor) {
  inboxLoading.value = true
  try {
    const response = await api.get('/inbox', { params: { limit: PAGE_LIMIT, cursor: cursor || undefined } })
    const page = response.data.data
    if (cursor) {
      const known = new Set(inbox.value.map(item => item.kind + ':' + item.id))
      inbox.value = inbox.value.concat(page.items.filter(item => !known.has(item.kind + ':' + item.id)))
    } else {
      inbox.value = page.items
    }
    inboxCursor.value = page.nextCursor
  } finally {
    inboxLoading.value = false
  }
}

async function loadEnded() {
  const response = await api.get('/meeting/mine', { params: { page: 1, size: 8, status: 0 } })
  ended.value = response.data.data.items || []
}

async function refresh() {
  error.value = ''
  await Promise.all([loadLists(), loadInbox(null), loadEnded()])
}

async function onRequest(payload) {
  busy.value = true
  try {
    await api.post('/friends/requests', friendRequestBody(payload.username))
    await loadLists()
  } catch (err) {
    fail(err)
  } finally {
    busy.value = false
  }
}

async function onFriend(action, payload) {
  busy.value = true
  try {
    await api.post(`/friends/requests/${payload.id}/${action}`)
    await refresh()
  } catch (err) {
    fail(err)
  } finally {
    busy.value = false
  }
}

async function onRemove(payload) {
  busy.value = true
  try {
    await api.post(`/friends/${payload.id}/remove`)
    await refresh()
  } catch (err) {
    fail(err)
  } finally {
    busy.value = false
  }
}

async function createRoom() {
  busy.value = true
  try {
    const body = { roomName: roomName.value.trim() }
    if (roomPassword.value) body.password = roomPassword.value
    const response = await api.post('/meeting/create', body)
    roomId.value = response.data.data.roomId
    roomPassword.value = ''
    error.value = ''
  } catch (err) {
    fail(err)
  } finally {
    busy.value = false
  }
}

async function onInvite(payload) {
  busy.value = true
  try {
    await api.post('/invitations', invitationBody(payload))
    error.value = ''
  } catch (err) {
    fail(err)
  } finally {
    busy.value = false
  }
}

async function onInboxAccept(payload) {
  busy.value = true
  try {
    if (payload.kind === 'friend_request') {
      await api.post(`/friends/requests/${payload.id}/accept`)
    } else {
      const response = await api.post(`/invitations/${payload.id}/accept`)
      const card = response.data.data
      const path = joinPathOf(card)
      if (path) ready.value = { roomName: card.roomName, joinPath: path, hasPassword: card.hasPassword }
    }
    await refresh()
  } catch (err) {
    fail(err)
  } finally {
    busy.value = false
  }
}

async function onInboxReject(payload) {
  busy.value = true
  try {
    const path = payload.kind === 'friend_request'
      ? `/friends/requests/${payload.id}/reject`
      : `/invitations/${payload.id}/reject`
    await api.post(path)
    await refresh()
  } catch (err) {
    fail(err)
  } finally {
    busy.value = false
  }
}

function onOpen(payload) {
  const path = joinPathOf({ enterable: true, joinPath: payload.joinPath })
  if (path) router.push(path)
}

async function onSelectMeeting(payload) {
  sourceRoomId.value = payload.roomId
  contacts.value = []
  if (!payload.roomId) return
  try {
    const response = await api.get(`/friends/history/${payload.roomId}/contacts`)
    contacts.value = response.data.data
  } catch (err) {
    fail(err)
  }
}

async function onHistory(payload) {
  busy.value = true
  try {
    const response = await api.post('/friends/history/meetings', historyMeetingBody(payload))
    const view = response.data.data
    roomId.value = view.roomId
    if (view.joinPath) ready.value = { roomName: view.roomName, joinPath: view.joinPath, hasPassword: view.hasPassword }
    error.value = ''
  } catch (err) {
    fail(err)
  } finally {
    busy.value = false
  }
}

function logout() {
  auth.logout()
  router.push('/login')
}

function onVisible() {
  if (!document.hidden) loadInbox(null).catch(fail)
}

onMounted(async () => {
  try {
    await refresh()
  } catch (err) {
    fail(err)
  }
  timer = window.setInterval(() => {
    if (!document.hidden) loadInbox(null).catch(fail)
  }, INBOX_POLL_MS)
  document.addEventListener('visibilitychange', onVisible)
})

onUnmounted(() => {
  window.clearInterval(timer)
  document.removeEventListener('visibilitychange', onVisible)
})
</script>

<style scoped>
.friends { min-height: 100%; background: var(--ink-1); color: var(--text-1); }
.top { display: flex; align-items: center; gap: 12px; padding: 16px 20px; }
.mark { color: var(--text-1); text-decoration: none; font-family: var(--font-display); font-weight: 600; }
.mark span { color: var(--signal); }
.who { margin-left: auto; color: var(--text-2); font-size: 13px; }
.text { border: 0; background: none; color: var(--text-2); font: inherit; cursor: pointer; }
.grid {
  display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px;
  width: min(1080px, calc(100% - 32px)); margin: 0 auto 24px;
}
.card {
  background: var(--ink-2); border: 1px solid var(--line); border-radius: var(--radius-m); padding: 16px;
  display: flex; flex-direction: column; gap: 10px;
}
h2 { font-family: var(--font-display); font-size: 16px; font-weight: 600; }
.stack { display: flex; flex-direction: column; gap: 8px; }
.fi {
  width: 100%; border: 1px solid var(--line); background: var(--ink-2); color: var(--text-1);
  border-radius: var(--radius-s); padding: 8px 10px; font: inherit;
}
.btn, .ready button {
  border: 0; background: var(--signal); color: #fff; border-radius: var(--radius-s);
  padding: 8px 12px; font: inherit; cursor: pointer;
}
.meta, .ready { font-size: 13px; color: var(--text-2); }
.ready button { margin: 0 6px; }
.err { width: min(1080px, calc(100% - 32px)); margin: 0 auto 20px; color: var(--signal); font-size: 13px; }
button:disabled { opacity: 0.5; }
@media (max-width: 800px) {
  .grid { grid-template-columns: 1fr; }
}
</style>
