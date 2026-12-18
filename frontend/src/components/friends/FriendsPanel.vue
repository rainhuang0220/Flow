<template>
  <div class="host" data-testid="friends-page" :style="hostStyle">
    <div class="scrim" @click="$emit('close')"></div>
    <aside
      class="panel"
      tabindex="-1"
      ref="panelRef"
      role="dialog"
      aria-label="好友"
      :style="panelStyle"
    >
      <header class="head">
        <button v-if="view !== 'list'" type="button" class="icon-button back" data-testid="friends-back" aria-label="返回联系人" title="返回联系人" @click="view = 'list'">
          <svg viewBox="0 0 20 20" aria-hidden="true"><path d="m12.5 5-5 5 5 5"/></svg>
        </button>
        <h2>{{ title }}</h2>
        <button v-if="view === 'list'" type="button" class="tool" data-testid="friends-add" aria-label="添加好友" title="添加好友" @click="openAdd">
          <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 4v12M4 10h12"/></svg><span class="tool-label">添加</span>
        </button>
        <button v-if="view === 'list'" type="button" class="tool" data-testid="friends-requests" aria-label="好友申请" title="好友申请" @click="view = 'requests'">
          <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M3 5h14v10H3zM3 6l7 5 7-5"/></svg><span class="tool-label">申请</span><span v-if="inbound.length" class="count" data-testid="friends-request-count">{{ inbound.length }}</span>
        </button>
        <button v-if="view === 'list'" type="button" class="tool invite-tool" data-testid="friends-start-meeting" aria-label="邀请入会" title="邀请入会" :disabled="!friends.length" @click="openSelect">
          <svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="7" cy="6" r="2.5"/><path d="M2.5 15v-1a4.5 4.5 0 0 1 9 0v1M15 6v6M12 9h6"/></svg><span>邀请入会</span>
        </button>
        <button type="button" class="icon-button close" data-testid="friends-close" aria-label="关闭好友" title="关闭好友" @click="$emit('close')">
          <svg viewBox="0 0 20 20" aria-hidden="true"><path d="m5 5 10 10M15 5 5 15"/></svg>
        </button>
      </header>

      <template v-if="view === 'list'">
        <label class="search">
          <span class="sr">搜索好友</span>
          <svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="8.5" cy="8.5" r="5"/><path d="m12 12 4 4"/></svg>
          <input
            ref="searchRef"
            v-model="query"
            type="search"
            enterkeyhint="search"
            autocomplete="off"
            placeholder="搜索联系人"
            data-testid="friends-search"
          />
        </label>
        <p v-if="note" class="note" :class="{ bad: noteBad }" role="status" data-testid="friends-note">{{ note }}</p>
        <div class="body" @click="closeMenu" @scroll="closeMenu">
          <p v-if="loading" class="quiet">正在读取</p>
          <div v-else-if="!friends.length" class="empty" data-testid="friends-empty">
            <span class="empty-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="3"/><path d="M5 20v-2a7 7 0 0 1 14 0v2"/></svg></span>
            <p>还没有好友</p>
            <button type="button" class="empty-action" @click="openAdd">添加好友</button>
          </div>
          <p v-else-if="!visible.length" class="quiet">没有匹配的联系人</p>
          <ul v-else class="list" data-testid="friend-list">
            <li v-for="person in visible" :key="person.friendshipId" data-testid="friend-row">
              <span class="avatar" aria-hidden="true">{{ mark(person) }}</span>
              <span class="who">
                <span class="name">{{ person.displayName || person.username }}</span>
                <span v-if="secondary(person)" class="user">{{ secondary(person) }}</span>
              </span>
              <div class="row-actions">
              <button type="button" class="more row-action" :aria-label="'私聊 ' + person.username + (unread[person.friendshipId] ? '，' + unread[person.friendshipId] + ' 条未读' : '')" title="私聊" data-testid="friend-chat" @click.stop="openChat(person)">
                <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M3 4h14v10h-7l-4 3v-3H3z"/></svg>
                <span v-if="unread[person.friendshipId]" class="message-dot" data-testid="friend-unread-dot" aria-hidden="true"></span>
              </button>
              <button type="button" class="more" data-testid="friend-more" aria-label="更多操作" @click.stop="toggleMenu(person.friendshipId, $event)">
                <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><circle cx="3.5" cy="8" r="1.2" /><circle cx="8" cy="8" r="1.2" /><circle cx="12.5" cy="8" r="1.2" /></svg>
              </button>
              </div>
              <div v-if="menu === person.friendshipId" class="menu" :style="menuStyle" @click.stop>
                <template v-if="confirming !== person.friendshipId">
                  <button type="button" @click="invitePeople([person])">邀请入会</button>
                  <button type="button" data-testid="friend-remove" @click="confirming = person.friendshipId">删除好友</button>
                </template>
                <template v-else>
                  <button type="button" data-testid="friend-remove-confirm" :disabled="busy" @click="remove(person)">确认删除</button>
                  <button type="button" :disabled="busy" @click="confirming = 0">取消</button>
                </template>
              </div>
            </li>
          </ul>
          <button v-if="friendCursor" type="button" class="more-rows" :disabled="busy" @click="moreFriends">更多</button>
        </div>
      </template>

      <FriendConversation v-else-if="view === 'chat' && activePerson" :key="activePerson.friendshipId" :person="activePerson" @read="$emit('read')" />
      <template v-else-if="view === 'select'">
        <label class="search"><span class="sr">搜索待邀请好友</span><svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="8.5" cy="8.5" r="5"/><path d="m12 12 4 4"/></svg><input v-model="selectQuery" type="search" placeholder="搜索好友" data-testid="friends-select-search" /></label>
        <InviteSelection class="select-hint" v-model="selected" :people="selectVisible" :max="inviteLimit" :disabled="busy || loading" />
        <div class="body">
          <p v-if="!selectVisible.length" class="quiet">没有匹配的好友</p>
          <ul class="list"><li v-for="person in selectVisible" :key="person.friendshipId">
            <label class="pick-row"><span class="avatar">{{ mark(person) }}</span><span class="who"><span class="name">{{ person.displayName || person.username }}</span></span><input type="checkbox" v-model="selected" :value="person.username" :disabled="selected.length >= inviteLimit && !selected.includes(person.username)" /></label>
          </li></ul>
          <button v-if="friendCursor" type="button" class="more-rows" @click="moreFriends">更多好友</button>
        </div>
        <footer class="friend-footer"><button type="button" :disabled="!selected.length" @click="invitePeople(friends.filter(p => selected.includes(p.username)))">创建会议并邀请{{ selected.length ? ' ' + selected.length + ' 人' : '' }}</button></footer>
      </template>
      <form v-else-if="view === 'add'" class="sub" data-testid="add-dialog" @submit.prevent="lookup">
        <div class="lookup-row">
          <label class="lookup">
            <span class="sr">用户名</span>
            <input
              ref="lookupRef"
              v-model="lookupName"
              name="username"
              enterkeyhint="search"
              autocomplete="username"
              placeholder="用户名"
              data-testid="lookup-username"
              @input="found = null"
            />
          </label>
          <button type="submit" class="lookup-go" data-testid="lookup-submit" :disabled="busy || !lookupName.trim()">查找</button>
        </div>
        <p v-if="lookupNote" class="note bad" role="status">{{ lookupNote }}</p>
        <div v-if="found" class="hit" data-testid="lookup-result">
          <span class="avatar" aria-hidden="true">{{ mark(found) }}</span>
          <span class="who">
            <span class="name">{{ found.displayName || found.username }}</span>
            <span v-if="secondary(found)" class="user">{{ secondary(found) }}</span>
          </span>
          <span v-if="relation(found) && !canRequest(found)" class="rel">{{ relation(found) }}</span>
          <button v-if="canRequest(found)" type="button" class="text send" data-testid="lookup-send" :disabled="busy" @click="sendRequest">添加</button>
          <button v-else-if="found.direction === 'inbound'" type="button" class="text send" :disabled="busy" @click="decide('accept', found.friendshipId)">接受</button>
          <button v-else-if="found.direction === 'outbound'" type="button" class="text" data-testid="lookup-cancel" :disabled="busy" @click="decide('cancel', found.friendshipId)">取消</button>
        </div>
      </form>

      <div v-else class="body" data-testid="request-sheet" @scroll="closeMenu">
        <p v-if="note" class="note" :class="{ bad: noteBad }" role="status">{{ note }}</p>
        <p v-if="!inbound.length && !outbound.length" class="quiet">没有待处理的申请</p>
        <ul v-if="inbound.length" class="list">
          <li v-for="person in inbound" :key="'in-' + person.friendshipId">
            <span class="avatar" aria-hidden="true">{{ mark(person) }}</span>
            <span class="who">
              <span class="name">{{ person.displayName || person.username }}</span>
              <span v-if="secondary(person)" class="user">{{ secondary(person) }}</span>
            </span>
            <button type="button" class="text send" data-testid="request-accept" :disabled="busy" @click="decide('accept', person.friendshipId)">接受</button>
            <button type="button" class="text" data-testid="request-reject" :disabled="busy" @click="decide('reject', person.friendshipId)">拒绝</button>
          </li>
        </ul>
        <ul v-if="outbound.length" class="list wait">
          <li v-for="person in outbound" :key="'out-' + person.friendshipId">
            <span class="avatar" aria-hidden="true">{{ mark(person) }}</span>
            <span class="who">
              <span class="name">{{ person.displayName || person.username }}</span>
              <span class="user">等待对方接受</span>
            </span>
            <button type="button" class="text" data-testid="request-cancel" :disabled="busy" @click="decide('cancel', person.friendshipId)">取消</button>
          </li>
        </ul>
      </div>
    </aside>
  </div>
</template>

<script setup>
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue'
import { api } from '@/stores/auth'
import FriendConversation from './FriendConversation.vue'
import InviteSelection from './InviteSelection.vue'
import { INBOX_POLL_MS, PAGE_LIMIT, friendRequestBody } from '@/utils/friends-api'

defineProps({ unread: { type: Object, default: () => ({}) } })
const emit = defineEmits(['close', 'invite', 'read'])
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
const activePerson = ref(null)
const inviteLimit = 19
const selected = ref([])
const selectQuery = ref('')
const selectVisible = computed(() => {
  const q = selectQuery.value.trim().toLowerCase()
  return friends.value.filter(person => !q || [person.displayName, person.username].some(name => String(name || '').toLowerCase().includes(q)))
})
function openChat(person) { closeMenu(); activePerson.value = person; view.value = 'chat' }
function openSelect() { closeMenu(); selected.value = []; selectQuery.value = ''; view.value = 'select' }
function invitePeople(people) { closeMenu(); if (people.length) emit('invite', people) }
const lookupName = ref('')
const lookupNote = ref('')
const found = ref(null)
const confirming = ref(0)
const menu = ref(0)
const menuStyle = ref(null)
const kb = ref(0)
const narrow = ref(false)
const dockTop = ref(0)
const dockRight = ref(16)
const panelHeight = ref(460)
const panelRef = ref(null)
const searchRef = ref(null)
const lookupRef = ref(null)
let timer = 0
let frame = 0
let observer = null

const title = computed(() => view.value === 'chat' ? (activePerson.value?.displayName || activePerson.value?.username || '私聊') : view.value === 'select' ? '邀请好友开会' : view.value === 'add' ? '添加好友' : view.value === 'requests' ? '好友申请' : '好友')
const visible = computed(() => {
  const q = query.value.trim().toLowerCase()
  if (!q) return friends.value
  return friends.value.filter(person =>
    String(person.displayName || '').toLowerCase().includes(q) ||
    String(person.username || '').toLowerCase().includes(q))
})
const hostStyle = computed(() => {
  const style = {
    '--dock': dockTop.value + 'px',
    '--dock-right': dockRight.value + 'px'
  }
  if (panelHeight.value) style['--panel-h'] = panelHeight.value + 'px'
  return style
})
const panelStyle = computed(() => narrow.value
  ? { bottom: kb.value + 'px', '--kb': kb.value + 'px' }
  : null)

function mark(person) {
  const text = String(person?.displayName || person?.username || '').trim()
  return text ? text.slice(0, 1).toUpperCase() : '?'
}

function secondary(person) {
  const name = String(person?.displayName || '').trim()
  const user = String(person?.username || '').trim()
  if (!user || name.toLowerCase() === user.toLowerCase()) return ''
  return user
}

function relation(card) {
  if (card.status === 'ACCEPTED') return '已是好友'
  if (card.direction === 'outbound') return '等待对方接受'
  if (card.direction === 'inbound') return '对方已申请'
  return ''
}

function canRequest(card) {
  return card.status === 'NONE' || card.status === 'REJECTED' || card.status === 'REMOVED'
}

function say(text, bad = false) {
  note.value = text
  noteBad.value = bad
}

function failText(err, fallback) {
  if (!err?.response) return '没有连上，请再试一次'
  return err.message || fallback
}

function onEsc() {
  if (menu.value) {
    menu.value = 0
    confirming.value = 0
    return
  }
  if (view.value !== 'list') {
    view.value = 'list'
    return
  }
  emit('close')
}

function toggleMenu(id, event) {
  confirming.value = 0
  if (menu.value === id) {
    menu.value = 0
    return
  }
  const rect = event.currentTarget.getBoundingClientRect()
  const openUp = window.innerHeight - rect.bottom < 140
  menuStyle.value = openUp
    ? { top: 'auto', bottom: `${Math.round(window.innerHeight - rect.top + 4)}px`, right: `${Math.round(window.innerWidth - rect.right)}px` }
    : { top: `${Math.round(rect.bottom + 4)}px`, right: `${Math.round(window.innerWidth - rect.right)}px` }
  menu.value = id
}

function closeMenu(event) {
  if (event?.target?.closest?.('.menu, .more')) return
  menu.value = 0
  confirming.value = 0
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
    say(failText(err, '没有加载更多'), true)
  } finally {
    busy.value = false
  }
}

async function openAdd() {
  menu.value = 0
  lookupName.value = ''
  lookupNote.value = ''
  found.value = null
  view.value = 'add'
  await nextTick()
  lookupRef.value?.focus()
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
    lookupNote.value = failText(err, '没有找到')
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
    await refresh()
  } catch (err) {
    lookupNote.value = failText(err, '没有发出')
  } finally {
    busy.value = false
  }
}

async function decide(action, id) {
  busy.value = true
  try {
    await api.post(`/friends/requests/${id}/${action}`)
    const text = { accept: '已添加', reject: '已拒绝', cancel: '已取消' }[action]
    if (found.value?.friendshipId === id) found.value = null
    await refresh()
    if (action === 'accept' || view.value !== 'add') {
      say(text)
      if (action === 'accept') view.value = 'list'
    } else {
      lookupNote.value = text
    }
  } catch (err) {
    const text = failText(err, '没有完成')
    if (view.value === 'add') lookupNote.value = text
    else say(text, true)
  } finally {
    busy.value = false
  }
}

async function remove(person) {
  busy.value = true
  try {
    await api.post(`/friends/${person.friendshipId}/remove`)
    menu.value = 0
    confirming.value = 0
    say('已删除')
    await refresh()
  } catch (err) {
    say(failText(err, '没有删除'), true)
  } finally {
    busy.value = false
  }
}

function onKey(event) {
  if (event.key === 'Escape') {
    event.preventDefault()
    onEsc()
  }
}

function measure() {
  cancelAnimationFrame(frame)
  frame = requestAnimationFrame(readPlace)
}

function readPlace() {
  narrow.value = window.matchMedia('(max-width: 900px)').matches
  const anchor = document.querySelector('[data-testid="open-friends"]')
  const rect = anchor?.getBoundingClientRect()
  dockTop.value = rect ? Math.round(rect.bottom + 12) : 68
  dockRight.value = rect ? Math.max(16, Math.round(window.innerWidth - rect.right)) : 16
  panelHeight.value = Math.max(140, Math.min(460, window.innerHeight - dockTop.value - 16))
  const vv = window.visualViewport
  if (!vv || !narrow.value) {
    kb.value = 0
    return
  }
  kb.value = Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop))
}

function onVisible() {
  if (!document.hidden && view.value !== 'select') refresh().catch(err => say(failText(err, '没有刷新'), true))
}

onMounted(async () => {
  window.addEventListener('keydown', onKey)
  window.addEventListener('resize', measure)
  observer = new ResizeObserver(measure)
  const anchor = document.querySelector('[data-testid="open-friends"]')
  if (anchor) observer.observe(anchor)
  window.visualViewport?.addEventListener('resize', measure)
  window.visualViewport?.addEventListener('scroll', measure)
  measure()
  try {
    await refresh()
  } catch (err) {
    say(failText(err, '没有读到联系人'), true)
  } finally {
    loading.value = false
  }
  await nextTick()
  measure()
  // Do not autofocus the search field: opening the panel should not imply typing.
  if (!narrow.value) panelRef.value?.focus({ preventScroll: true })
  timer = window.setInterval(onVisible, INBOX_POLL_MS)
  document.addEventListener('visibilitychange', onVisible)
})

onUnmounted(() => {
  cancelAnimationFrame(frame)
  observer?.disconnect()
  window.removeEventListener('keydown', onKey)
  window.removeEventListener('resize', measure)
  window.visualViewport?.removeEventListener('resize', measure)
  window.visualViewport?.removeEventListener('scroll', measure)
  window.clearInterval(timer)
  document.removeEventListener('visibilitychange', onVisible)
  const anchor = document.querySelector('[data-testid="open-friends"]')
  if (anchor && document.activeElement === document.body) anchor.focus({ preventScroll: true })
})
</script>

<style scoped>
.host { position: fixed; inset: 0; z-index: 70; pointer-events: none; }
.scrim, .panel { pointer-events: auto; }
.scrim { position: absolute; inset: 0; background: transparent; }
.panel {
  position: absolute;
  top: var(--dock, 68px);
  right: var(--dock-right, 16px);
  width: min(360px, calc(100vw - 32px));
  max-height: var(--panel-h, 460px);
  display: flex;
  flex-direction: column;
  background: var(--ink-2);
  border: 1px solid var(--line);
  border-radius: 12px;
  box-shadow: 0 6px 20px rgba(17,20,24,.09), 0 20px 42px rgba(17,20,24,.06);
  color: var(--text-1);
}
.panel:focus { outline: none; }
.head {
  display: flex; align-items: center; gap: 4px; min-width: 0;
  min-height: 56px; padding: 8px 12px 8px 16px; flex: none;
}
h2 { margin: 0; flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 16px; font-weight: 650; }
button { border: 0; background: none; font: inherit; cursor: pointer; padding: 0; }
.tool, .icon-button {
  display: inline-flex; align-items: center; justify-content: center; gap: 4px;
  height: 34px; flex: none; border-radius: 7px; color: var(--text-2); font-size: 12px; white-space: nowrap;
}
.tool { padding: 0 5px; }
.invite-tool { color: var(--signal); font-weight: 550; }
.icon-button { width: 34px; }
.close { margin-left: 2px; }
.back { margin-left: -6px; }
.tool:hover, .icon-button:hover { background: var(--ink-3); color: var(--text-1); }
.tool svg, .icon-button svg, .search svg, .empty-icon svg { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 1.6; stroke-linecap: round; stroke-linejoin: round; }
.count { min-width: 17px; height: 17px; padding: 0 3px; display: grid; place-items: center; border-radius: 9px; background: var(--signal); color: white; font-size: 10px; font-variant-numeric: tabular-nums; }
.text { color: var(--text-2); font-size: 13px; white-space: nowrap; border-radius: 6px; padding: 6px 8px; }
.text:hover { color: var(--text-1); background: var(--ink-3); }
.send { color: var(--signal); font-weight: 550; background: var(--signal-soft); }
.send:hover { color: var(--signal); background: var(--ink-4); }
.search { position: relative; display: block; margin: 0 16px 8px; flex: none; }
.search svg { position: absolute; left: 11px; top: 11px; color: var(--text-2); pointer-events: none; }
.lookup { display: block; flex: 1; min-width: 0; }
.search input, .lookup input {
  width: 100%; height: 38px; box-sizing: border-box; border: 1px solid transparent;
  border-radius: 8px; background: var(--ink-3); color: var(--text-1); font: inherit; font-size: 14px; padding: 0 11px;
}
.search input { padding-left: 34px; }
.search input:focus, .lookup input:focus { outline: none; border-color: var(--signal); background: var(--ink-2); }
.note { margin: 4px 16px 6px; font-size: 12px; color: var(--text-2); }
.note.bad { color: #b42318; }
.body, .sub { flex: 0 1 auto; min-height: 0; overflow: auto; overscroll-behavior: contain; padding: 0 8px 8px; }
.quiet { margin: 20px 12px; text-align: center; color: var(--text-2); font-size: 13px; }
.empty { display: flex; flex-direction: column; align-items: center; gap: 9px; padding: 20px 16px 24px; }
.empty-icon { display: grid; place-items: center; width: 40px; height: 40px; border-radius: 50%; background: var(--ink-3); color: var(--text-2); }
.empty-icon svg { width: 22px; height: 22px; }
.empty p { margin: 0; color: var(--text-2); font-size: 13px; }
.empty-action { color: var(--signal); font-size: 13px; font-weight: 550; padding: 7px 12px; border-radius: 6px; }
.empty-action:hover { background: var(--signal-soft); }
.list { list-style: none; margin: 0; padding: 0; }
li { position: relative; display: flex; align-items: center; gap: 10px; min-height: 54px; padding: 6px 8px; border-radius: 7px; }
li:hover, li:focus-within { background: var(--ink-1); }
li:has(.row-action:focus-visible) .message-dot { box-shadow: 0 0 0 2px var(--ink-1); }
.avatar { width: 34px; height: 34px; flex: none; border-radius: 50%; background: var(--ink-0); color: var(--text-2); font-size: 14px; font-weight: 600; display: grid; place-items: center; }
.who { min-width: 0; flex: 1; }
.name { display: block; color: var(--text-1); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.user, .state { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.name { font-size: 14px; font-weight: 550; line-height: 1.3; }
.row-actions { display: flex; flex: none; align-items: center; gap: 2px; }
.row-action { position: relative; }
.message-dot { position: absolute; top: 7px; right: 6px; width: 9px; height: 9px; border-radius: 50%; background: #e5484d; box-shadow: 0 0 0 2px var(--ink-2); pointer-events: none; }
.user, .state { margin-top: 2px; color: var(--text-2); font-size: 12px; }
.more { width: 34px; height: 34px; flex: none; display: grid; place-items: center; border-radius: 7px; color: var(--text-2); }
.more svg { display: block; fill: currentColor; }
.more:hover { background: var(--ink-0); }
.row-action svg { width: 18px; height: 18px; stroke: currentColor; stroke-width: 1.6; stroke-linejoin: round; fill: none; }
.friend-footer { border-top: 1px solid var(--line-soft); padding: 10px 12px; }
.friend-footer button { width: 100%; min-height: 38px; border-radius: 8px; color: var(--signal); background: var(--signal-soft); font-size: 13px; font-weight: 600; }
.pick-row { display: flex; width: 100%; align-items: center; gap: 10px; cursor: pointer; }
.pick-row input { accent-color: var(--signal); width: 18px; height: 18px; }
.select-hint { margin: 0 16px 4px; }
.menu { position: fixed; z-index: 3; min-width: 108px; padding: 4px; border: 1px solid var(--line); border-radius: 8px; background: var(--ink-2); box-shadow: 0 8px 20px rgba(17,20,24,.12); }
.menu button { display: block; width: 100%; height: 36px; text-align: center; padding: 0 10px; white-space: nowrap; border-radius: 5px; color: var(--text-1); font-size: 13px; }
.menu button:hover { background: var(--ink-0); }
.menu button[data-testid="friend-remove"], .menu button[data-testid="friend-remove-confirm"] { color: #b42318; }
.more-rows { display: block; margin: 8px auto; color: var(--signal); font-size: 13px; padding: 6px 10px; }
.sub { padding: 0 16px 16px; }
.lookup-row { display: flex; align-items: center; gap: 8px; }
.lookup-go { height: 38px; flex: none; padding: 0 14px; border-radius: 8px; background: var(--signal); color: white; font-size: 13px; font-weight: 550; }
.lookup-go:hover:not(:disabled) { filter: brightness(.94); }
.hit { display: flex; align-items: center; gap: 9px; min-height: 60px; margin: 8px 0 0; padding: 8px 0; border-top: 1px solid var(--line-soft); }
.rel { flex: none; color: var(--text-2); font-size: 12px; white-space: nowrap; }
.wait { margin-top: 4px; border-top: 1px solid var(--line-soft); }
.sr { position: absolute; width: 1px; height: 1px; margin: -1px; overflow: hidden; clip: rect(0,0,0,0); border: 0; }
button:disabled { opacity: .45; cursor: default; }
.host.friends-drawer-enter-active, .host.friends-drawer-leave-active { transition: opacity 160ms ease; }
.host.friends-drawer-enter-active .panel, .host.friends-drawer-leave-active .panel { transition: transform 180ms cubic-bezier(.2,.8,.2,1); }
.host.friends-drawer-enter-from, .host.friends-drawer-leave-to { opacity: 0; }
.host.friends-drawer-enter-from .panel, .host.friends-drawer-leave-to .panel { transform: translateY(-6px); }
@media (min-width: 901px) { .scrim { top: var(--dock, 68px); } }
@media (max-width: 900px) {
  .scrim { background: rgba(17,20,24,.20); }
  .panel { top: auto; left: 0; right: 0; width: auto; max-height: min(72dvh, calc(100dvh - var(--kb,0px) - 12px)); border-radius: 16px 16px 0 0; border: 0; padding-bottom: env(safe-area-inset-bottom); box-shadow: 0 -8px 32px rgba(17,20,24,.12); }
  .panel::before { content: ''; display: block; margin: 8px auto 0; width: 30px; height: 4px; background: var(--ink-4); border-radius: 4px; flex: none; }
  .head { min-height: 58px; }
  .tool, .icon-button, .more { height: 44px; }
  .icon-button, .more { width: 44px; }
  .text { min-height: 42px; }
  .search input, .lookup input { height: 44px; font-size: 16px; }
  .search svg { top: 14px; }
  .lookup-go { height: 44px; }
  .host.friends-drawer-enter-from .panel, .host.friends-drawer-leave-to .panel { transform: translateY(14px); }
}
@media (min-width: 601px) and (max-width: 900px) { .panel { left: 50%; right: auto; width: min(480px, calc(100vw - 32px)); margin-left: calc(-1 * min(240px, (100vw - 32px) / 2)); } }
@media (max-width: 405px) { .head { padding-left: 12px; padding-right: 8px; gap: 2px; } .tool { padding: 0 4px; } .tool-label { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0,0,0,0); } .tool:not(.invite-tool) { min-width: 44px; } .message-dot { top: 10px; right: 9px; } }
@media (prefers-reduced-motion: reduce) {
  .host.friends-drawer-enter-active, .host.friends-drawer-leave-active, .host.friends-drawer-enter-active .panel, .host.friends-drawer-leave-active .panel { transition: none; }
  .host.friends-drawer-enter-from .panel, .host.friends-drawer-leave-to .panel { transform: none; }
}
</style>
