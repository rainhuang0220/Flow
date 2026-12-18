<template>
  <Teleport to="body">
    <Transition name="invite">
      <aside v-if="visible.length || ready || note" class="invites" data-testid="meeting-invites"
        aria-label="会议邀请" aria-live="polite" :class="{ compact, 'in-meeting': inMeeting }">
        <button class="heading" type="button" :aria-expanded="!compact" @click="compact = !compact">
          <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="2" y="5" width="14" height="14" rx="3"/><path d="m16 10 6-4v12l-6-4"/></svg>
          会议邀请<span v-if="visible.length > 1" class="count">{{ visible.length }}</span>
          <svg class="chevron" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>
        </button>
        <div v-show="!compact" class="content">
          <p v-if="note" role="status">{{ note }} <button type="button" @click="note = ''">知道了</button></p>
          <div v-if="ready" class="row">
            <div class="who">
              <strong>{{ ready.roomName || '会议' }}</strong>
              <p>{{ ready.scheduledAt ? formatSchedule(ready.scheduledAt) + ' · 已接受' : ready.hasPassword ? '已接受，入会需要密码' : '已接受邀请' }}</p>
            </div>
            <button type="button" class="primary" data-testid="invite-enter" @click="open">{{ ready.scheduledAt > Date.now() ? '查看预定' : '进入会议' }}</button>
          </div>
          <div v-for="item in visible" :key="item.id" class="row">
            <div class="who">
              <strong>{{ item.displayName || item.username }} 邀请你加入</strong>
              <p>{{ item.roomName || '会议' }}</p>
              <p v-if="item.scheduledAt">{{ formatSchedule(item.scheduledAt) }}</p>
            </div>
            <div v-if="!inMeeting" class="actions">
              <button type="button" :disabled="busy" @click="respond(item, 'reject')">拒绝</button>
              <button type="button" class="primary" data-testid="inbox-accept" :disabled="busy" @click="respond(item, 'accept')">接受</button>
            </div>
          </div>
          <p v-if="inMeeting">离开当前会议后，可在首页处理邀请。</p>
        </div>
      </aside>
    </Transition>
  </Teleport>
</template>

<script setup>
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { api, useAuthStore } from '@/stores/auth'
import { formatSchedule } from '@/utils/schedule'
import { listenForInvites } from '@/utils/invite-events'
import { PAGE_LIMIT, joinPathOf } from '@/utils/friends-api'

const auth = useAuthStore()
const route = useRoute()
const router = useRouter()
const items = ref([])
const ready = ref(null)
const note = ref('')
const busy = ref(false)
const compact = ref(false)
const inMeeting = computed(() => route.name === 'Meeting')
const visible = computed(() => items.value.filter(item => !inMeeting.value || item.roomId !== route.params.roomId))

watch(inMeeting, () => {
  ready.value = null
  compact.value = false
  note.value = ''
})

let unsubscribe
let snapshot
let retry
let hideTimer
let dirty = false

function pause() {
  clearTimeout(hideTimer)
  unsubscribe?.()
  unsubscribe = null
  snapshot?.abort()
  snapshot = null
  clearTimeout(retry)
}

function resume() {
  clearTimeout(hideTimer)
  if (!navigator.onLine || auth.token !== localStorage.getItem('token')) {
    pause()
    return
  }
  // Keep the owner through short tab switches so repeated switches don't
  // create a burst of connections waiting for the server to detect closure.
  if (document.hidden) {
    if (unsubscribe) hideTimer = setTimeout(pause, 30000)
    return
  }
  if (!unsubscribe) unsubscribe = listenForInvites(auth.userId, auth.token, refresh)
}

async function refresh() {
  if (!unsubscribe || busy.value) return
  if (snapshot) { dirty = true; return }
  clearTimeout(retry)
  dirty = false
  snapshot = new AbortController()
  const { signal } = snapshot
  try {
    const response = await api.get('/inbox', { params: { limit: PAGE_LIMIT }, signal })
    if (signal.aborted) return
    const page = response.data.data.items || []
    const incoming = page.filter(item => item.kind === 'meeting_invite' && item.enterable)
    if (incoming.some(item => !items.value.some(old => old.id === item.id))) {
      compact.value = false
      note.value = ''
    }
    items.value = incoming
    // A room may end without a direct invitation action. Only revalidate
    // while there are pending cards, never for an empty inbox.
    if (incoming.length) retry = setTimeout(refresh, 30000)
  } catch {
    if (!signal.aborted) retry = setTimeout(refresh, 5000)
  } finally {
    if (!signal.aborted) {
      snapshot = null
      if (dirty) refresh()
    }
  }
}

async function respond(item, action) {
  if (busy.value || inMeeting.value) return
  snapshot?.abort()
  snapshot = null
  busy.value = true
  note.value = ''
  try {
    const response = await api.post('/invitations/' + item.id + '/' + action)
    items.value = items.value.filter(row => row.id !== item.id)
    if (action === 'accept' && !inMeeting.value) {
      const card = response.data.data
      if (joinPathOf(card)) {
        ready.value = card
        if (card.scheduledAt) window.dispatchEvent(new Event('flow-schedule-accepted'))
      } else note.value = '这场会议已经不能进入'
    }
  } catch (err) {
    note.value = err?.message || '暂时无法处理邀请，请重试'
  } finally {
    busy.value = false
    refresh()
  }
}

function open() {
  const path = joinPathOf(ready.value)
  if (path && !inMeeting.value) router.push(path)
}

function accountChanged(event) {
  if ((event.key === 'token' || !event.key) && auth.token !== localStorage.getItem('token')) {
    pause()
    items.value = []
    ready.value = null
    note.value = ''
  }
}

onMounted(() => {
  resume()
  document.addEventListener('visibilitychange', resume)
  window.addEventListener('online', resume)
  window.addEventListener('offline', pause)
  window.addEventListener('pageshow', resume)
  window.addEventListener('pagehide', pause)
  window.addEventListener('storage', accountChanged)
})
onUnmounted(() => {
  pause()
  document.removeEventListener('visibilitychange', resume)
  window.removeEventListener('online', resume)
  window.removeEventListener('offline', pause)
  window.removeEventListener('pageshow', resume)
  window.removeEventListener('pagehide', pause)
  window.removeEventListener('storage', accountChanged)
})
</script>

<style scoped>
.invites {
  position: fixed;
  z-index: 120;
  top: calc(72px + env(safe-area-inset-top));
  right: clamp(12px, 3vw, 32px);
  width: min(360px, calc(100vw - 24px));
  color: var(--text-1);
  background: var(--ink-2);
  border: 1px solid var(--line);
  border-radius: var(--radius-m);
  box-shadow: var(--dock-shadow);
}
button {
  border: 0;
  background: transparent;
  color: var(--text-2);
  font: inherit;
  font-size: 13px;
  font-weight: 550;
  min-height: 36px;
  padding: 0 10px;
  border-radius: var(--radius-s);
  cursor: pointer;
}
button:hover { background: var(--ink-3); }
button:disabled { opacity: .5; cursor: default; }
.heading { display: flex; width: 100%; gap: 8px; align-items: center; padding: 0 14px; min-height: 42px; color: var(--signal); }
.heading svg { width: 17px; height: 17px; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linejoin: round; stroke-linecap: round; }
.chevron { margin-left: auto; color: var(--text-2); transform: rotate(180deg); }
.compact { width: auto; }
.compact .chevron { transform: none; }
.count { border-radius: 12px; background: var(--signal-soft); padding: 1px 6px; font-size: 12px; }
.content { padding: 0 14px; max-height: min(48dvh, 360px); overflow: auto; overscroll-behavior: contain; }
.row { display: flex; align-items: center; gap: 10px; padding: 12px 0; border-top: 1px solid var(--line-soft); }
.who { flex: 1; min-width: 0; font-size: 14px; overflow-wrap: anywhere; }
strong { font-weight: 600; }
p { color: var(--text-2); font-size: 13px; line-height: 1.5; margin-top: 3px; overflow-wrap: anywhere; }
.content > p { margin: 0 0 12px; }
.actions { display: flex; gap: 4px; }
.primary { color: white; background: var(--signal); padding: 0 14px; }
.primary:hover { background: var(--el-color-primary-dark-2); }
@media (max-width: 600px) {
  .invites:not(.in-meeting) { top: auto; bottom: calc(16px + env(safe-area-inset-bottom)); }
  .actions button, .primary { min-height: 42px; }
  .invite-enter-from:not(.in-meeting), .invite-leave-to:not(.in-meeting) { transform: translateY(6px); }
}
@media (prefers-reduced-motion: no-preference) {
  .invite-enter-active, .invite-leave-active { transition: opacity .18s ease, transform .18s ease; }
  .invite-enter-from, .invite-leave-to { opacity: 0; transform: translateY(-6px); }
}
</style>
