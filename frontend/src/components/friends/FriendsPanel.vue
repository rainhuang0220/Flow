<template>
  <div class="host" data-testid="friends-page" :style="hostStyle">
    <div class="scrim" @click="$emit('close')"></div>
    <aside
      class="panel"
      role="dialog"
      aria-label="好友"
      :style="panelStyle"
    >
      <header class="head">
        <button v-if="view !== 'list'" type="button" class="text" data-testid="friends-back" @click="view = 'list'">返回</button>
        <h2>{{ title }}</h2>
        <button v-if="view === 'list'" type="button" class="text" data-testid="friends-add" @click="openAdd">添加</button>
        <button v-if="view === 'list'" type="button" class="text" data-testid="friends-requests" @click="view = 'requests'">
          申请<span v-if="inbound.length" class="count" data-testid="friends-request-count">{{ inbound.length }}</span>
        </button>
        <button type="button" class="text close" data-testid="friends-close" @click="$emit('close')">关闭</button>
      </header>

      <template v-if="view === 'list'">
        <label class="search">
          <span class="sr">搜索好友</span>
          <input
            ref="searchRef"
            v-model="query"
            type="search"
            enterkeyhint="search"
            autocomplete="off"
            placeholder="搜索"
            data-testid="friends-search"
          />
        </label>
        <p v-if="note" class="note" :class="{ bad: noteBad }" role="status" data-testid="friends-note">{{ note }}</p>
        <div class="body" @click="closeMenu" @scroll="closeMenu">
          <p v-if="loading" class="quiet">正在读取</p>
          <p v-else-if="!friends.length" class="quiet" data-testid="friends-empty">还没有好友</p>
          <p v-else-if="!visible.length" class="quiet">没有匹配的联系人</p>
          <ul v-else class="list" data-testid="friend-list">
            <li v-for="person in visible" :key="person.friendshipId" data-testid="friend-row">
              <span class="avatar" aria-hidden="true">{{ mark(person) }}</span>
              <span class="who">
                <span class="name">{{ person.displayName || person.username }}</span>
                <span v-if="secondary(person)" class="user">{{ secondary(person) }}</span>
              </span>
              <button type="button" class="more" data-testid="friend-more" aria-label="更多操作" @click.stop="toggleMenu(person.friendshipId, $event)">
                <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><circle cx="3.5" cy="8" r="1.2" /><circle cx="8" cy="8" r="1.2" /><circle cx="12.5" cy="8" r="1.2" /></svg>
              </button>
              <div v-if="menu === person.friendshipId" class="menu" :style="menuStyle" @click.stop>
                <template v-if="confirming !== person.friendshipId">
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
const menu = ref(0)
const menuStyle = ref(null)
const kb = ref(0)
const narrow = ref(false)
const dockTop = ref(0)
const cover = ref(352)
const panelHeight = ref(0)
const searchRef = ref(null)
const lookupRef = ref(null)
let timer = 0
let frame = 0
let observer = null

const title = computed(() => view.value === 'add' ? '添加好友' : view.value === 'requests' ? '好友申请' : '好友')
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
    '--cover': cover.value + 'px'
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
  const openUp = window.innerHeight - rect.bottom < 112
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
  const bar = document.querySelector('.home .topbar')
  dockTop.value = !narrow.value && bar ? Math.round(bar.getBoundingClientRect().bottom) : 0
  const column = document.querySelector('.home .stage .right')
  if (narrow.value || !column) {
    cover.value = 352
  } else {
    const rect = column.getBoundingClientRect()
    const brand = document.querySelector('.home .stage .left')
    const clears = window.innerWidth - 352 >= rect.right + 16
    let width = clears ? 352 : Math.max(352, Math.round(window.innerWidth - rect.left + 36))
    if (brand) width = Math.min(width, Math.round(window.innerWidth - brand.getBoundingClientRect().right - 12))
    cover.value = Math.max(280, width)
    const room = window.innerHeight - dockTop.value
    panelHeight.value = Math.min(room, Math.max(360, Math.round(rect.bottom + 28 - dockTop.value)))
  }
  const vv = window.visualViewport
  if (!vv || !narrow.value) {
    kb.value = 0
    return
  }
  kb.value = Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop))
}

function onVisible() {
  if (!document.hidden) refresh().catch(err => say(failText(err, '没有刷新'), true))
}

onMounted(async () => {
  window.addEventListener('keydown', onKey)
  window.addEventListener('resize', measure)
  observer = new ResizeObserver(measure)
  const column = document.querySelector('.home .stage .right')
  const bar = document.querySelector('.home .topbar')
  if (column) observer.observe(column)
  if (bar) observer.observe(bar)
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
  if (!narrow.value) searchRef.value?.focus()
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
})
</script>

<style scoped>
.host { position: fixed; inset: 0; z-index: 70; pointer-events: none; }
.scrim, .panel { pointer-events: auto; }
.scrim { position: absolute; inset: 0; background: transparent; }
.panel {
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  width: 352px;
  display: flex;
  flex-direction: column;
  background: var(--ink-2);
  border-left: 1px solid var(--line);
  border-top: 1px solid var(--line);
  box-shadow: -12px 0 32px rgba(17, 20, 24, 0.08);
  color: var(--text-1);
}
.head {
  display: flex;
  align-items: center;
  gap: 12px;
  height: 48px;
  padding: 0 12px 0 16px;
  flex: none;
  min-width: 0;
}
h2 {
  margin: 0;
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 15px;
  font-weight: 600;
  letter-spacing: 0;
}
button { border: 0; background: none; font: inherit; cursor: pointer; padding: 0; }
.text { color: var(--text-2); font-size: 13px; white-space: nowrap; }
.text:hover { color: var(--text-1); }
.send { color: var(--signal); }
.count { margin-left: 4px; color: var(--signal); font-variant-numeric: tabular-nums; }
.search { display: block; margin: 0 0 4px; padding: 0 16px; }
.lookup { display: block; flex: 1; min-width: 0; }
.search input, .lookup input {
  width: 100%;
  height: 36px;
  box-sizing: border-box;
  border: 1px solid var(--line);
  border-radius: var(--radius-s);
  background: var(--ink-1);
  color: var(--text-1);
  font: inherit;
  font-size: 14px;
  padding: 0 10px;
}
.search input:focus, .lookup input:focus { outline: none; border-color: var(--text-2); }
.note { margin: 8px 16px 0; font-size: 12px; color: var(--text-2); }
.note.bad { color: var(--signal); }
.body, .sub {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding-bottom: 12px;
}
.quiet { margin: 20px 16px; color: var(--text-3); font-size: 13px; }
.list { list-style: none; margin: 8px 0 0; padding: 0; }
li {
  position: relative;
  display: flex;
  align-items: center;
  gap: 10px;
  height: 60px;
  padding: 0 8px 0 16px;
}
li + li { box-shadow: inset 0 1px 0 var(--line-soft); }
li:hover { background: var(--ink-1); }
.avatar {
  width: 34px;
  height: 34px;
  flex: none;
  border-radius: 50%;
  background: var(--ink-0);
  color: var(--text-1);
  font-size: 13px;
  font-weight: 600;
  display: grid;
  place-items: center;
}
.who { min-width: 0; flex: 1; }
.name, .user, .state { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.name { font-size: 14px; line-height: 1.25; }
.user, .state { margin-top: 1px; color: var(--text-3); font-size: 12px; }
.more {
  width: 32px;
  height: 32px;
  flex: none;
  display: grid;
  place-items: center;
  border-radius: var(--radius-s);
  color: var(--text-3);
}
.more svg { display: block; fill: currentColor; }
.more:hover { background: var(--ink-0); color: var(--text-2); }
.menu {
  position: fixed;
  z-index: 3;
  min-width: 128px;
  padding: 4px;
  border: 1px solid var(--line);
  border-radius: var(--radius-s);
  background: var(--ink-2);
  box-shadow: 0 8px 20px rgba(17, 20, 24, 0.08);
}
.menu button {
  display: block;
  width: 100%;
  height: 32px;
  text-align: left;
  padding: 0 8px;
  border-radius: 4px;
  color: var(--text-1);
  font-size: 13px;
}
.menu button:hover { background: var(--ink-0); }
.menu button[data-testid="friend-remove"],
.menu button[data-testid="friend-remove-confirm"] { color: var(--signal); }
.more-rows { margin: 8px 16px; color: var(--text-2); font-size: 13px; }
.sub { padding-top: 4px; }
.lookup-row { display: flex; align-items: center; gap: 8px; padding: 0 12px 0 16px; }
.lookup-go {
  height: 36px;
  flex: none;
  padding: 0 2px;
  color: var(--signal);
  font-size: 14px;
}
.lookup-go:hover { color: var(--text-1); }
.hit {
  display: flex;
  align-items: center;
  gap: 10px;
  height: 60px;
  margin: 8px 0 0;
  padding: 0 16px;
  border-top: 1px solid var(--line-soft);
}
.rel { flex: none; color: var(--text-3); font-size: 12px; white-space: nowrap; }
.wait { margin-top: 4px; }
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
.host.friends-drawer-enter-active,
.host.friends-drawer-leave-active { transition: opacity 200ms ease; }
.host.friends-drawer-enter-active .panel,
.host.friends-drawer-leave-active .panel { transition: transform 200ms ease; }
.host.friends-drawer-enter-from,
.host.friends-drawer-leave-to { opacity: 0; }
.host.friends-drawer-enter-from .panel,
.host.friends-drawer-leave-to .panel { transform: translateX(24px); }
@media (prefers-reduced-motion: reduce) {
  .host.friends-drawer-enter-active,
  .host.friends-drawer-leave-active,
  .host.friends-drawer-enter-active .panel,
  .host.friends-drawer-leave-active .panel { transition: none; }
  .host.friends-drawer-enter-from .panel,
  .host.friends-drawer-leave-to .panel { transform: none; }
}
@media (min-width: 901px) {
  .scrim { top: var(--dock, 68px); }
  .panel {
    top: var(--dock, 68px);
    bottom: auto;
    width: var(--cover, 352px);
    height: var(--panel-h, calc(100vh - var(--dock, 68px)));
    border-bottom: 1px solid var(--line);
  }
}
@media (max-width: 420px) {
  .head { gap: 8px; padding: 0 10px 0 12px; }
}
@media (max-width: 900px) {
  .scrim { background: rgba(17, 20, 24, 0.28); }
  .panel {
    top: auto;
    left: 0;
    right: 0;
    width: auto;
    height: auto;
    max-height: calc(100dvh - var(--kb, 0px) - 8px);
    border-left: 0;
    border-radius: 12px 12px 0 0;
    box-shadow: 0 -8px 24px rgba(17, 20, 24, 0.08);
    padding-bottom: env(safe-area-inset-bottom);
  }
  .body, .sub { flex: none; max-height: min(46dvh, calc(100dvh - var(--kb, 0px) - 120px)); }
  .host.friends-drawer-enter-from .panel,
  .host.friends-drawer-leave-to .panel { transform: translateY(16px); }
}
</style>
