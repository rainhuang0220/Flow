<template>
  <div class="host" data-testid="friends-page" @keydown.esc.stop.prevent="onEsc">
    <div class="scrim" @click="$emit('close')"></div>
    <aside class="panel" role="dialog" aria-label="好友" aria-modal="false">
      <header class="head">
        <button v-if="view !== 'list'" type="button" class="quiet" data-testid="friends-back" @click="view = 'list'">返回</button>
        <h2>{{ view === 'add' ? '添加好友' : view === 'requests' ? '好友申请' : '好友' }}</h2>
        <button type="button" class="quiet close" data-testid="friends-close" @click="$emit('close')">关闭</button>
      </header>

      <template v-if="view === 'list'">
        <label class="search">
          <span class="sr">搜索好友</span>
          <input
            ref="searchRef"
            v-model="query"
            type="search"
            autocomplete="off"
            placeholder="搜索"
            data-testid="friends-search"
          />
        </label>
        <div class="tools">
          <button type="button" data-testid="friends-add" @click="openAdd">添加</button>
          <button type="button" data-testid="friends-requests" @click="view = 'requests'">
            申请
            <span v-if="inbound.length" class="count" data-testid="friends-request-count">{{ inbound.length }}</span>
          </button>
        </div>
        <p v-if="note" class="note" :class="{ bad: noteBad }" role="status" data-testid="friends-note">{{ note }}</p>
        <div class="body">
          <p v-if="loading" class="quiet">正在读取</p>
          <p v-else-if="!friends.length" class="quiet" data-testid="friends-empty">还没有好友</p>
          <p v-else-if="!visible.length" class="quiet">没有匹配的联系人</p>
          <ul v-else class="list" data-testid="friend-list">
            <li v-for="person in visible" :key="person.friendshipId" data-testid="friend-row">
              <div class="who">
                <span class="name">{{ person.displayName }}</span>
                <span class="user">@{{ person.username }}</span>
              </div>
              <div v-if="confirming === person.friendshipId" class="pair">
                <button type="button" data-testid="friend-remove-confirm" :disabled="busy" @click="remove(person)">确认</button>
                <button type="button" class="quiet" :disabled="busy" @click="confirming = 0">取消</button>
              </div>
              <button v-else type="button" class="quiet" data-testid="friend-remove" @click="confirming = person.friendshipId">删除</button>
            </li>
          </ul>
          <button v-if="friendCursor" type="button" class="more" :disabled="busy" @click="moreFriends">更多</button>
        </div>
      </template>

      <form v-else-if="view === 'add'" class="sub" data-testid="add-dialog" @submit.prevent="lookup">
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
        <button type="submit" class="action" data-testid="lookup-submit" :disabled="busy || !lookupName.trim()">查找</button>
        <p v-if="lookupNote" class="quiet">{{ lookupNote }}</p>
        <div v-if="found" class="hit" data-testid="lookup-result">
          <div class="who">
            <span class="name">{{ found.displayName }}</span>
            <span class="user">@{{ found.username }}</span>
          </div>
          <button v-if="canRequest(found)" type="button" class="action" data-testid="lookup-send" :disabled="busy" @click="sendRequest">发送申请</button>
          <span v-else-if="found.status === 'ACCEPTED'" class="quiet">已是好友</span>
          <span v-else-if="found.direction === 'outbound'" class="quiet">已申请</span>
          <button v-else-if="found.direction === 'inbound'" type="button" class="action" :disabled="busy" @click="decide('accept', found.friendshipId)">接受</button>
        </div>
      </form>

      <div v-else class="sub" data-testid="request-sheet">
        <p v-if="note" class="note" :class="{ bad: noteBad }" role="status">{{ note }}</p>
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
                <button type="button" class="action" data-testid="request-accept" :disabled="busy" @click="decide('accept', person.friendshipId)">接受</button>
                <button type="button" class="quiet" data-testid="request-reject" :disabled="busy" @click="decide('reject', person.friendshipId)">拒绝</button>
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
              <button type="button" class="quiet" data-testid="request-cancel" :disabled="busy" @click="decide('cancel', person.friendshipId)">取消</button>
            </li>
          </ul>
        </template>
      </div>
    </aside>
  </div>
</template>

<script setup>
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue'
import { api } from '@/stores/auth'
import { INBOX_POLL_MS, PAGE_LIMIT, friendRequestBody } from '@/utils/friends-api'

const emit = defineEmits(['close'])
const friends = ref([])
const inbound = ref([])
const outbound = ref([])
const friendCursor = ref(null)
const query = ref('')
const loading = ref(true)
const busy = ref(false)
const note = ref('')
const noteBad = ref(false)
const view = ref('list')
const lookupName = ref('')
const lookupNote = ref('')
const found = ref(null)
const confirming = ref(0)
const searchRef = ref(null)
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

function onEsc() {
  if (view.value !== 'list') {
    view.value = 'list'
    return
  }
  emit('close')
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
  view.value = 'add'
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
    say({ accept: '已添加', reject: '已拒绝', cancel: '已取消' }[action])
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

function onKey(event) {
  if (event.key === 'Escape') onEsc()
}

function onVisible() {
  if (!document.hidden) refresh().catch(err => say(err?.message || '没有刷新', true))
}

onMounted(async () => {
  window.addEventListener('keydown', onKey)
  try {
    await refresh()
  } catch (err) {
    say(err?.message || '没有读到联系人', true)
  } finally {
    loading.value = false
  }
  await nextTick()
  searchRef.value?.focus()
  timer = window.setInterval(onVisible, INBOX_POLL_MS)
  document.addEventListener('visibilitychange', onVisible)
})

onUnmounted(() => {
  window.removeEventListener('keydown', onKey)
  window.clearInterval(timer)
  document.removeEventListener('visibilitychange', onVisible)
})
</script>

<style scoped>
.host { position: fixed; inset: 0; z-index: 70; pointer-events: none; }
.scrim { position: absolute; inset: 0; pointer-events: auto; background: transparent; }
.panel {
  pointer-events: auto;
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  width: 360px;
  display: flex;
  flex-direction: column;
  background: var(--ink-2);
  border-left: 1px solid var(--line);
  box-shadow: -8px 0 24px rgba(17, 20, 24, 0.06);
  color: var(--text-1);
}
.head {
  display: flex;
  align-items: center;
  gap: 10px;
  height: 48px;
  padding: 0 14px;
  border-bottom: 1px solid var(--line-soft);
  flex: none;
}
h2 { margin: 0; flex: 1; font-size: 14px; font-weight: 600; }
h3 { margin: 14px 14px 0; color: var(--text-2); font-size: 12px; font-weight: 600; }
button { border: 0; background: none; font: inherit; cursor: pointer; }
.quiet { color: var(--text-2); font-size: 13px; }
.close { margin-left: auto; }
.action { color: var(--signal); font-size: 13px; }
.search, .tools, .note, .body, .sub { padding-left: 14px; padding-right: 14px; }
.search { padding-top: 10px; }
.search input, .field input {
  width: 100%;
  height: 32px;
  border: 1px solid var(--line);
  border-radius: 4px;
  background: var(--ink-1);
  color: var(--text-1);
  font: inherit;
  font-size: 13px;
  padding: 0 8px;
}
.search input:focus, .field input:focus { outline: none; border-color: var(--text-2); }
.tools { display: flex; gap: 16px; padding-top: 8px; padding-bottom: 8px; }
.tools button { color: var(--text-1); font-size: 13px; padding: 0; }
.count { margin-left: 4px; color: var(--signal); font-variant-numeric: tabular-nums; }
.note { margin: 0; padding-bottom: 6px; font-size: 12px; color: var(--text-2); }
.note.bad { color: var(--signal); }
.body, .sub { flex: 1; min-height: 0; overflow: auto; padding-bottom: 16px; }
.quiet { margin: 16px 0; }
.list { list-style: none; margin: 0; padding: 0; }
li {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 52px;
  border-bottom: 1px solid var(--line-soft);
}
.who { min-width: 0; flex: 1; }
.name { display: block; font-size: 14px; line-height: 1.3; }
.user { display: block; margin-top: 1px; color: var(--text-3); font-size: 12px; font-family: var(--font-mono); }
.pair { display: flex; gap: 10px; flex: none; }
.more { margin-top: 8px; color: var(--text-2); font-size: 13px; }
.field { display: flex; align-items: center; gap: 8px; margin-top: 12px; }
.field span { width: 42px; color: var(--text-2); font-size: 13px; flex: none; }
.sub > .action { margin-top: 8px; padding: 0; }
.hit {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 52px;
  margin-top: 12px;
  border-top: 1px solid var(--line-soft);
}
.sr {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  border: 0;
}
button:disabled { opacity: 0.4; }
@media (max-width: 720px) {
  .scrim { background: rgba(17, 20, 24, 0.28); }
  .panel {
    top: auto;
    left: 0;
    right: 0;
    width: auto;
    height: auto;
    max-height: 86vh;
    border-left: 0;
    border-top: 1px solid var(--line);
    border-radius: 12px 12px 0 0;
    box-shadow: 0 -8px 24px rgba(17, 20, 24, 0.08);
  }
  .body, .sub { flex: none; max-height: 48vh; }
}
</style>
