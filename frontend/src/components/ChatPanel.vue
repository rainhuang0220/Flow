<template>
  <section class="chat-panel" data-testid="chat-panel">
    <button v-if="open === null" type="button" class="chat-entry" data-testid="chat-open" :aria-expanded="state.open" @click="toggle">
      聊天
      <span v-if="badge" class="chat-unread" data-testid="chat-unread">{{ badge }}</span>
    </button>

    <div v-if="state.open" class="chat-body" data-testid="chat-body">
      <p class="chat-target" data-testid="chat-target">{{ label }}</p>
      <div class="chat-members" role="group" aria-label="发送对象">
        <button
          type="button"
          data-testid="chat-member-room"
          :class="{ on: state.target.scope !== 'direct' }"
          :aria-pressed="state.target.scope !== 'direct'"
          @click="chooseRoom"
        >所有人</button>
        <button
          v-for="member in state.members"
          :key="member.participantId"
          type="button"
          :data-testid="`chat-member-${member.participantId}`"
          :class="{ on: selected(member), away: member.present === false }"
          :aria-pressed="selected(member)"
          @click="choose(member)"
        >
          {{ member.name }}
          <span v-if="directUnread(member)" class="chat-dot">{{ directUnread(member) }}</span>
          <span v-if="member.present === false"> · 已离开</span>
        </button>
      </div>

      <p v-if="gaps.length && state.target.scope !== 'direct'" class="chat-notice chat-gap" role="status" data-testid="chat-gap">
        部分公屏消息可能缺失<span v-for="(gap, index) in gaps" :key="index">{{ gap }}</span>
      </p>
      <p v-if="state.notice" class="chat-notice" data-testid="chat-notice">{{ state.notice }}</p>
      <p v-if="!connected" class="chat-notice">连接恢复后可发送，草稿会保留。</p>
      <p v-if="state.target.scope === 'direct' && !state.supported" class="chat-notice" data-testid="chat-unsupported">
        当前服务器不支持私聊，不会改为群发
      </p>

      <ol class="chat-log" data-testid="chat-log">
        <li
          v-for="message in shown"
          :key="`${message.senderParticipantId}:${message.clientMessageId}`"
          data-testid="chat-line"
          :data-status="message.status"
          :data-scope="message.scope"
        >
          <span class="chat-who">{{ message.self ? '我' : (message.senderName || '参会者') }}</span>
          <span class="chat-text" data-testid="chat-text">{{ displayText(message.text) }}</span>
          <span v-if="message.self" class="chat-state" data-testid="chat-status">{{ statusText(message.status) }}</span>
          <button v-if="canRetry(message)" type="button" data-testid="chat-retry" :disabled="!connected" @click="onRetry(message)">重试</button>
        </li>
      </ol>

      <div class="chat-emoji" data-testid="chat-emoji">
        <button
          v-for="emoji in emojis"
          :key="emoji"
          type="button"
          data-testid="chat-emoji-button"
          :data-emoji="emoji"
          @click="insertEmoji(emoji)"
        >{{ emoji }}</button>
      </div>

      <div class="chat-compose">
        <textarea
          ref="draftBox"
          data-testid="chat-draft"
          rows="2"
          :value="draft"
          :aria-label="label"
          :placeholder="label"
          @input="onInput"
          @compositionstart="onComposition(true)"
          @compositionend="onCompositionEnd"
          @keydown="onKeydown"
        ></textarea>
        <button type="button" data-testid="chat-send" :disabled="!connected || !draft.trim()" @click="submit">发送</button>
      </div>
    </div>
  </section>
</template>

<script setup>
import { computed, onUnmounted, ref, watch } from 'vue'
import {
  applyIncoming,
  applyLegacy,
  applyReceipt,
  applyResult,
  createChatState,
  currentDraft,
  displayText,
  prepareSend,
  retry,
  selectTarget,
  setComposing,
  setDraft,
  setMembers,
  setOpen,
  setSelf,
  setSupported,
  targetLabel,
  unreadLabel,
  visibleMessages
} from '@/utils/chat-state.js'

const props = defineProps({
  members: { type: Array, default: () => [] },
  gaps: { type: Array, default: () => [] },
  selfParticipantId: { type: Number, default: null },
  supported: { type: Boolean, default: false },
  open: { type: Boolean, default: null },
  connected: { type: Boolean, default: true }
})

const emit = defineEmits(['send', 'ack', 'public-message'])

const emojis = ['😀', '👍', '🎉', '❤️', '😂', '🙏']
const state = ref(setMembers(
  setSelf(setSupported(createChatState(), props.supported), props.selfParticipantId),
  props.members
))
const draftBox = ref(null)
let composing = false
const pending = new Map()

watch(() => props.members, (members) => {
  state.value = setMembers(state.value, members)
})

watch(() => props.supported, (supported) => {
  state.value = setSupported(state.value, supported)
})

watch(() => props.selfParticipantId, (id) => {
  state.value = setSelf(state.value, id)
})

watch(() => props.open, (open) => {
  if (open !== null) state.value = setOpen(state.value, open)
}, { immediate: true })

watch(() => props.connected, (connected) => {
  if (connected) return
  for (const clientMessageId of pending.keys()) {
    result({ clientMessageId, status: 'superseded' })
  }
})

onUnmounted(() => {
  for (const timer of pending.values()) clearTimeout(timer)
  pending.clear()
})

const badge = computed(() => unreadLabel(state.value))
const label = computed(() => targetLabel(state.value))
const draft = computed(() => currentDraft(state.value))
const shown = computed(() => visibleMessages(state.value))

function toggle() {
  state.value = setOpen(state.value, !state.value.open)
}

function chooseRoom() {
  state.value = selectTarget(state.value, { scope: 'room' })
}

function choose(member) {
  state.value = selectTarget(state.value, { scope: 'direct', participantId: Number(member.participantId) })
}

function selected(member) {
  return state.value.target.scope === 'direct'
    && Number(state.value.target.participantId) === Number(member.participantId)
}

function directUnread(member) {
  const count = state.value.unreadDirect[String(member.participantId)] || 0
  return count > 0 ? String(count) : ''
}

function onInput(event) {
  state.value = setDraft(state.value, event.target.value)
}

function onComposition(active) {
  composing = active
  state.value = setComposing(state.value, active)
}

function onCompositionEnd() {
  setTimeout(() => onComposition(false), 0)
}

function onKeydown(event) {
  if (event.key !== 'Enter' || event.shiftKey) return
  if (composing || event.isComposing || event.keyCode === 229) return
  event.preventDefault()
  submit()
}

function insertEmoji(emoji) {
  state.value = setDraft(state.value, currentDraft(state.value) + emoji)
}

function newId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID()
  return `chat-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`
}

function submit() {
  if (!props.connected) return
  const result = prepareSend(state.value, { now: Date.now(), clientMessageId: newId() })
  state.value = result.state
  if (result.send) send(result.send)
}

function onRetry(message) {
  if (!props.connected) return
  const result = retry(state.value, message.clientMessageId, Date.now())
  state.value = result.state
  if (result.send) send(result.send)
}

function send(message) {
  if (!message.legacy) {
    const { clientMessageId } = message
    pending.set(clientMessageId, setTimeout(() => {
      result({ clientMessageId, status: 'unconfirmed' })
    }, 5000))
  }
  emit('send', message)
}

function clearPending(id) {
  clearTimeout(pending.get(id))
  pending.delete(id)
}

function canRetry(message) {
  return message.self && ['queue_full', 'rejected', 'rate_limited', 'recipient_left', 'superseded', 'unconfirmed'].includes(message.status)
}

function statusText(status) {
  switch (status) {
    case 'pending': return '正在发送'
    case 'accepted': return '服务器已接收，尚未确认对方看到'
    case 'received': return '对方已收到'
    case 'queue_full': return '发送队列已满，未能送出'
    case 'recipient_left': return '对方已离开，草稿已保留'
    case 'unsupported': return '当前服务器不支持私聊，不会改为群发'
    case 'rate_limited': return '发送太快，请稍后再试'
    case 'rejected': return '这条消息没有通过校验'
    case 'superseded': return '这条连接已更换，请重试'
    case 'unconfirmed': return '服务器未确认，可重试'
    case 'legacy': return '已按旧协议群发，服务器不确认送达'
    default: return ''
  }
}

function receive(data) {
  const found = applyIncoming(state.value, data)
  const changed = found.state !== state.value
  state.value = found.state
  if (changed && !data.replay && data.scope === 'room') emit('public-message', { senderName: data.senderName, text: displayText(data.text) })
  if (found.ack) {
    emit('ack', {
      scope: 'direct',
      clientMessageId: data.clientMessageId,
      senderParticipantId: data.senderParticipantId
    })
  }
}

function result(data) {
  if (data?.clientMessageId) clearPending(data.clientMessageId)
  else if (data?.status === 'unsupported') {
    for (const message of state.value.messages) {
      if (message.self && message.scope === 'direct') clearPending(message.clientMessageId)
    }
  }
  state.value = applyResult(state.value, data)
  if (data?.status === 'unsupported') state.value = setSupported(state.value, false)
}

function receipt(data) {
  if (data?.status === 'received') clearPending(data.clientMessageId)
  state.value = applyReceipt(state.value, data)
}

function legacy(data) {
  const next = applyLegacy(state.value, data)
  if (next !== state.value) emit('public-message', { senderName: '参会者', text: displayText(data.text || data.message) })
  state.value = next
}

defineExpose({ receive, result, receipt, legacy, badge, state })
</script>

<style scoped>
.chat-panel {
  display: flex;
  flex-direction: column;
  min-height: 0;
  height: 100%;
  background: var(--ink-2);
  color: var(--text-1);
  font-family: var(--font-body);
}
.chat-entry {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin: 10px;
  padding: 8px 10px;
  border: 1px solid var(--line);
  border-radius: var(--radius-s);
  background: var(--ink-2);
  color: var(--text-1);
  font: inherit;
  font-size: 13px;
  cursor: pointer;
}
.chat-entry:hover { background: var(--ink-3); }
.chat-unread, .chat-dot {
  min-width: 18px;
  padding: 0 5px;
  border-radius: 999px;
  background: var(--signal);
  color: white;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  line-height: 18px;
  text-align: center;
}
.chat-body {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-height: 0;
  flex: 1;
  padding: 0 10px 12px;
}
.chat-target {
  margin: 0;
  font-size: 13px;
  font-weight: 650;
}
.chat-members {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  max-height: 72px;
  overflow-y: auto;
  flex-shrink: 0;
}
.chat-members button, .chat-compose button, .chat-emoji button, .chat-log button {
  border: 1px solid var(--line);
  border-radius: var(--radius-s);
  background: var(--ink-2);
  color: var(--text-2);
  font: inherit;
  font-size: 12px;
  padding: 4px 8px;
  cursor: pointer;
}
.chat-members button.on {
  background: var(--signal-soft);
  color: var(--signal);
  border-color: transparent;
}
.chat-members button.away { color: var(--text-3); }
.chat-notice {
  margin: 0;
  color: var(--amber);
  font-size: 12px;
  line-height: 1.4;
}
.chat-gap { max-height: 4.2em; overflow: auto; flex-shrink: 0; }
.chat-gap span { display: block; font-variant-numeric: tabular-nums; }
.chat-log {
  list-style: none;
  margin: 0;
  padding: 0;
  overflow: auto;
  flex: 1;
  min-height: 120px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.chat-log li {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
}
.chat-who { color: var(--text-3); font-size: 11px; }
.chat-text {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font-size: 14px;
  line-height: 1.45;
}
.chat-state { color: var(--text-3); font-size: 11px; }
.chat-emoji { display: flex; flex-wrap: wrap; gap: 4px; }
.chat-compose { display: flex; gap: 8px; align-items: flex-end; }
.chat-compose textarea {
  flex: 1;
  min-width: 0;
  resize: none;
  border: 1px solid var(--line);
  border-radius: var(--radius-s);
  background: var(--ink-1);
  color: var(--text-1);
  font: inherit;
  font-size: 14px;
  padding: 8px;
}
.chat-compose button {
  background: var(--signal);
  color: white;
  border-color: transparent;
  padding: 8px 12px;
}
.chat-compose button:disabled, .chat-log button:disabled { opacity: 0.5; cursor: default; }
</style>
