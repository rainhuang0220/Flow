<template>
  <div class="page" data-testid="friends-page">
    <header class="bar">
      <router-link to="/" class="back">FLOW</router-link>
      <label class="search">
        <span class="sr">搜索好友</span>
        <input
          v-model="query"
          type="search"
          autocomplete="off"
          placeholder="搜索"
          data-testid="friends-search"
        />
      </label>
      <button type="button" class="text" data-testid="friends-add" @click="openAdd">添加</button>
      <button type="button" class="text" data-testid="friends-requests" @click="requestsOpen = true">
        申请
        <span v-if="inbound.length" class="count" data-testid="friends-request-count">{{ inbound.length }}</span>
      </button>
    </header>

    <p v-if="note" class="note" :class="{ bad: noteBad }" role="status" data-testid="friends-note">{{ note }}</p>

    <main class="list-wrap">
      <p v-if="loading" class="quiet">正在读取联系人</p>
      <p v-else-if="!friends.length" class="quiet" data-testid="friends-empty">还没有好友</p>
      <p v-else-if="!visible.length" class="quiet">没有匹配的联系人</p>
      <ul v-else class="list" data-testid="friend-list">
        <li v-for="person in visible" :key="person.friendshipId" data-testid="friend-row">
          <div class="who">
            <span class="name">{{ person.displayName }}</span>
            <span class="user">@{{ person.username }}</span>
          </div>
          <div v-if="confirming === person.friendshipId" class="confirm">
            <button type="button" data-testid="friend-remove-confirm" :disabled="busy" @click="remove(person)">确认删除</button>
            <button type="button" class="muted" :disabled="busy" @click="confirming = 0">取消</button>
          </div>
          <button v-else type="button" class="muted" data-testid="friend-remove" @click="confirming = person.friendshipId">删除</button>
        </li>
      </ul>
      <button v-if="friendCursor" type="button" class="more" :disabled="busy" @click="moreFriends">更多</button>
    </main>

    <div v-if="addOpen" class="shade" @click.self="addOpen = false">
      <form class="sheet" role="dialog" aria-modal="true" aria-label="添加好友" data-testid="add-dialog" @submit.prevent="lookup">
        <div class="sheet-head">
          <h2>添加好友</h2>
          <button type="button" class="muted" @click="addOpen = false">关闭</button>
        </div>
        <label class="field">
          <span>用户名</span>
          <input
            v-model="lookupName"
            name="username"
            autocomplete="username"
            data-testid="lookup-username"
            @input="found = null"
          />
        </label>
        <button type="submit" data-testid="lookup-submit" :disabled="busy || !lookupName.trim()">查找</button>
        <p v-if="lookupNote" class="quiet">{{ lookupNote }}</p>
        <div v-if="found" class="found" data-testid="lookup-result">
          <div class="who">
            <span class="name">{{ found.displayName }}</span>
            <span class="user">@{{ found.username }}</span>
          </div>
          <button
            v-if="canRequest(found)"
            type="button"
            data-testid="lookup-send"
            :disabled="busy"
            @click="sendRequest"
          >发送申请</button>
          <span v-else-if="found.status === 'ACCEPTED'" class="quiet">已是好友</span>
          <span v-else-if="found.direction === 'outbound'" class="quiet">已申请</span>
          <button
            v-else-if="found.direction === 'inbound'"
            type="button"
            :disabled="busy"
            @click="decide('accept', found.friendshipId)"
          >接受</button>
        </div>
      </form>
    </div>

    <div v-if="requestsOpen" class="shade" @click.self="requestsOpen = false">
      <section class="sheet" role="dialog" aria-modal="true" aria-label="好友申请" data-testid="request-sheet">
        <div class="sheet-head">
          <h2>好友申请</h2>
          <button type="button" class="muted" @click="requestsOpen = false">关闭</button>
        </div>
        <p v-if="!inbound.length && !outbound.length" class="quiet">没有待处理的申请</p>
        <template v-if="inbound.length">
          <h3>需要处理</h3>
          <ul class="list">
            <li v-for="person in inbound" :key="person.friendshipId">
              <div class="who">
                <span class="name">{{ person.displayName }}</span>
                <span class="user">@{{ person.username }}</span>
              </div>
              <div class="pair">
                <button type="button" data-testid="request-accept" :disabled="busy" @click="decide('accept', person.friendshipId)">接受</button>
                <button type="button" class="muted" data-testid="request-reject" :disabled="busy" @click="decide('reject', person.friendshipId)">拒绝</button>
              </div>
            </li>
          </ul>
        </template>
        <template v-if="outbound.length">
          <h3>等待对方</h3>
          <ul class="list">
            <li v-for="person in outbound" :key="person.friendshipId">
              <div class="who">
                <span class="name">{{ person.displayName }}</span>
                <span class="user">@{{ person.username }}</span>
              </div>
              <button type="button" class="muted" data-testid="request-cancel" :disabled="busy" @click="decide('cancel', person.friendshipId)">取消</button>
            </li>
          </ul>
        </template>
      </section>
    </div>
  </div>
</template>

<script setup>
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { api } from '@/stores/auth'
import { INBOX_POLL_MS, PAGE_LIMIT, friendRequestBody } from '@/utils/friends-api'

const friends = ref([])
const inbound = ref([])
const outbound = ref([])
const friendCursor = ref(null)
const query = ref('')
const loading = ref(true)
const busy = ref(false)
const note = ref('')
const noteBad = ref(false)
const addOpen = ref(false)
const requestsOpen = ref(false)
const lookupName = ref('')
const lookupNote = ref('')
const found = ref(null)
const confirming = ref(0)
let timer = 0

const visible = computed(() => {
  const q = query.value.trim().toLowerCase()
  if (!q) return friends.value
  return friends.value.filter(person =>
    String(person.displayName || '').toLowerCase().includes(q) ||
    String(person.username || '').toLowerCase().includes(q))
})

function say(text, bad = false) {
  note.value = text
  noteBad.value = bad
}

function canRequest(card) {
  return card.status === 'NONE' || card.status === 'REJECTED' || card.status === 'REMOVED'
}

async function pageOf(path, params) {
  const response = await api.get(path, { params })
  return response.data.data
}

async function loadBox(box) {
  const page = await pageOf('/friends/requests', { box, limit: PAGE_LIMIT })
  return page.items || []
}

async function loadFriends(cursor) {
  const page = await pageOf('/friends', { limit: PAGE_LIMIT, cursor: cursor || undefined })
  if (cursor) {
    const known = new Set(friends.value.map(item => item.friendshipId))
    friends.value = friends.value.concat((page.items || []).filter(item => !known.has(item.friendshipId)))
  } else {
    friends.value = page.items || []
  }
  friendCursor.value = page.nextCursor || null
}

async function refresh() {
  const [inPage, outPage] = await Promise.all([loadBox('inbound'), loadBox('outbound'), loadFriends(null)])
  inbound.value = inPage
  outbound.value = outPage
}

async function moreFriends() {
  if (!friendCursor.value) return
  busy.value = true
  try {
    await loadFriends(friendCursor.value)
  } catch (err) {
    say(err?.message || '没有加载更多', true)
  } finally {
    busy.value = false
  }
}

function openAdd() {
  lookupName.value = ''
  lookupNote.value = ''
  found.value = null
  addOpen.value = true
}

async function lookup() {
  lookupNote.value = ''
  found.value = null
  busy.value = true
  try {
    const name = friendRequestBody(lookupName.value).username
    const response = await api.get('/friends/lookup', { params: { username: name } })
    found.value = response.data.data
  } catch (err) {
    lookupNote.value = err?.message || '没有找到'
  } finally {
    busy.value = false
  }
}

async function sendRequest() {
  busy.value = true
  try {
    const response = await api.post('/friends/requests', friendRequestBody(found.value.username))
    found.value = response.data.data
    lookupNote.value = ''
    say('已发送申请')
    await refresh()
  } catch (err) {
    lookupNote.value = err?.message || '没有发出'
  } finally {
    busy.value = false
  }
}

async function decide(action, id) {
  busy.value = true
  try {
    await api.post(`/friends/requests/${id}/${action}`)
    const text = { accept: '已添加', reject: '已拒绝', cancel: '已取消' }[action]
    say(text)
    if (found.value?.friendshipId === id) found.value = null
    await refresh()
  } catch (err) {
    say(err?.message || '没有完成', true)
  } finally {
    busy.value = false
  }
}

async function remove(person) {
  busy.value = true
  try {
    await api.post(`/friends/${person.friendshipId}/remove`)
    confirming.value = 0
    say('已删除')
    await refresh()
  } catch (err) {
    say(err?.message || '没有删除', true)
  } finally {
    busy.value = false
  }
}

function onVisible() {
  if (!document.hidden) refresh().catch(err => say(err?.message || '没有刷新', true))
}

onMounted(async () => {
  try {
    await refresh()
  } catch (err) {
    say(err?.message || '没有读到联系人', true)
  } finally {
    loading.value = false
  }
  timer = window.setInterval(onVisible, INBOX_POLL_MS)
  document.addEventListener('visibilitychange', onVisible)
})

onUnmounted(() => {
  window.clearInterval(timer)
  document.removeEventListener('visibilitychange', onVisible)
})
</script>

<style scoped>
.page {
  min-height: 100%;
  background: var(--ink-1);
  color: var(--text-1);
}
.bar {
  display: flex;
  align-items: center;
  gap: 16px;
  height: 56px;
  padding: 0 20px;
  border-bottom: 1px solid var(--line);
  background: var(--ink-2);
}
.back {
  color: var(--text-1);
  text-decoration: none;
  font-family: var(--font-display);
  font-weight: 600;
  letter-spacing: 0.04em;
}
.search { flex: 1; min-width: 0; }
.search input {
  width: 100%;
  border: 0;
  border-bottom: 1px solid #c5ccd4;
  background: transparent;
  color: var(--text-1);
  font: inherit;
  font-size: 14px;
  padding: 6px 0;
  border-radius: 0;
}
.search input:focus { outline: none; border-bottom-color: var(--text-1); }
.text, .muted, .more, .sheet button {
  border: 0;
  background: none;
  font: inherit;
  cursor: pointer;
}
.text { color: var(--text-1); font-size: 14px; padding: 6px 0; }
.count {
  display: inline-block;
  min-width: 16px;
  margin-left: 4px;
  color: var(--signal);
  font-variant-numeric: tabular-nums;
}
.list-wrap { padding: 4px 20px 32px; }
.list { list-style: none; margin: 0; padding: 0; }
li {
  display: flex;
  align-items: center;
  gap: 16px;
  min-height: 60px;
  border-bottom: 1px solid var(--line-soft);
}
.who { min-width: 0; flex: 1; }
.name { display: block; font-size: 15px; }
.user { display: block; margin-top: 2px; color: var(--text-3); font-size: 12px; font-family: var(--font-mono); }
.muted { color: var(--text-2); font-size: 13px; }
.confirm { display: flex; gap: 12px; }
.confirm button { color: var(--signal); font-size: 13px; }
.note { width: min(640px, calc(100% - 40px)); margin: 12px auto 0; font-size: 13px; color: var(--text-2); }
.note.bad { color: var(--signal); }
.quiet { color: var(--text-3); font-size: 13px; margin: 18px 0; }
.more { margin-top: 12px; color: var(--text-2); font-size: 13px; }
.shade {
  position: fixed;
  inset: 0;
  background: rgba(17, 20, 24, 0.28);
  display: flex;
  justify-content: center;
  align-items: flex-start;
  padding: 11vh 16px 24px;
  overflow: auto;
}
.sheet {
  width: min(400px, 100%);
  background: var(--ink-2);
  border: 1px solid var(--line);
  border-radius: 8px;
  padding: 16px 16px 8px;
}
.sheet-head, .found, .field {
  display: flex;
  align-items: center;
  gap: 12px;
}
.sheet-head { justify-content: space-between; margin-bottom: 12px; }
h2, h3 { margin: 0; font-size: 15px; font-weight: 600; }
h3 { margin: 14px 0 0; color: var(--text-2); font-size: 12px; font-weight: 600; }
.field { margin-bottom: 8px; }
.field span { width: 48px; color: var(--text-2); font-size: 13px; }
.field input {
  flex: 1;
  border: 0;
  border-bottom: 1px solid var(--line);
  background: transparent;
  color: var(--text-1);
  font: inherit;
  font-size: 14px;
  padding: 6px 0;
  border-radius: 0;
}
.sheet > button, .found > button { color: var(--signal); font-size: 14px; padding: 8px 0; }
.found { min-height: 52px; border-top: 1px solid var(--line-soft); margin-top: 8px; }
.pair { display: flex; gap: 12px; }
.sr {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  border: 0;
}
button:disabled { opacity: 0.4; }
@media (max-width: 640px) {
  .bar { gap: 12px; padding: 0 14px; }
  .list-wrap { padding: 4px 14px 28px; }
  .shade { padding-top: 8vh; }
}
</style>
