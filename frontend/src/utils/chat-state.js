// Meeting chat state. The panel and the SFU client share this module.
// Server acceptance and peer receipt stay different statuses.

export const CHAT_TEXT_MAX = 2000
export const CHAT_BUFFER_MAX = 200
export const CHAT_RATE_MAX = 20
export const CHAT_RATE_WINDOW_MS = 10_000

const RETRYABLE = new Set(['queue_full', 'rejected', 'rate_limited', 'recipient_left', 'superseded', 'unconfirmed'])
const UNSUPPORTED_TEXT = /[\u0000-\u0008\u000B-\u000D\u000E-\u001F\u007F\u202A-\u202E\u2066-\u2069]/

export function createChatState() {
  return {
    open: false,
    target: { scope: 'room' },
    drafts: { room: '', direct: {} },
    messages: [],
    unreadRoom: 0,
    unreadDirect: {},
    supported: false,
    composing: false,
    members: [],
    selfParticipantId: null,
    sentAt: [],
    notice: ''
  }
}

export function unreadCount(state) {
  const direct = Object.values(state.unreadDirect).reduce((sum, n) => sum + n, 0)
  return state.unreadRoom + direct
}

export function unreadLabel(state) {
  const count = unreadCount(state)
  return count > 0 ? String(count) : ''
}

export function currentDraft(state) {
  if (state.target.scope === 'room') return state.drafts.room
  return state.drafts.direct[keyOf(state.target.participantId)] || ''
}

export function setSelf(state, participantId) {
  return { ...state, selfParticipantId: participantId }
}

export function setSupported(state, supported) {
  return { ...state, supported: !!supported }
}

export function setComposing(state, composing) {
  return { ...state, composing: !!composing }
}

export function setMembers(state, members) {
  const current = new Map((members || []).map(member => [keyOf(member.participantId), member]))
  const relevant = new Set(Object.keys(state.drafts.direct).filter(id => state.drafts.direct[id]))
  if (state.target.scope === 'direct') relevant.add(keyOf(state.target.participantId))
  for (const message of state.messages) {
    if (message.scope === 'direct') {
      relevant.add(keyOf(message.self ? message.recipientParticipantId : message.senderParticipantId))
    }
  }
  for (const member of state.members) {
    const id = keyOf(member.participantId)
    if (!current.has(id) && relevant.has(id)) current.set(id, { ...member, present: false })
  }
  const next = { ...state, members: [...current.values()] }
  if (next.target.scope !== 'direct') return next
  if (isPresent(next, next.target.participantId)) {
    if (next.notice === '对方已离开，草稿已保留') next.notice = ''
    return next
  }
  return { ...next, notice: '对方已离开，草稿已保留' }
}

export function setDraft(state, text) {
  const next = String(text ?? '')
  if (currentDraft(state) === next) return state
  if (state.target.scope === 'room') {
    return { ...state, drafts: { ...state.drafts, room: next } }
  }
  const id = keyOf(state.target.participantId)
  return {
    ...state,
    drafts: { ...state.drafts, direct: { ...state.drafts.direct, [id]: next } }
  }
}

export function selectTarget(state, target) {
  const next = { ...state, target: { ...target } }
  if (target.scope === 'direct') {
    if (!isPresent(next, target.participantId)) next.notice = '对方已离开，草稿已保留'
    else if (next.notice === '对方已离开，草稿已保留') next.notice = ''
    if (next.open) next.unreadDirect = { ...next.unreadDirect, [keyOf(target.participantId)]: 0 }
    return next
  }
  if (next.open) next.unreadRoom = 0
  return next
}

export function setOpen(state, open) {
  if (!open) return { ...state, open: false }
  if (state.target.scope === 'direct') {
    return {
      ...state,
      open: true,
      unreadDirect: { ...state.unreadDirect, [keyOf(state.target.participantId)]: 0 }
    }
  }
  return { ...state, open: true, unreadRoom: 0 }
}

export function targetLabel(state) {
  if (state.target.scope !== 'direct') return '发给所有人'
  const member = findMember(state, state.target.participantId)
  return `发给${member?.name || '该成员'}`
}

export function visibleMessages(state) {
  return state.messages.filter((message) => messageVisible(state, message))
}

export function prepareSend(state, { now, clientMessageId }) {
  if (state.composing) return { state, blocked: 'composing' }
  const text = currentDraft(state)
  if (text.trim() === '') return { state, blocked: 'empty' }
  if ([...text].length > CHAT_TEXT_MAX || UNSUPPORTED_TEXT.test(text)) {
    return { state: { ...state, notice: '消息过长或含有不支持的字符，请修改后重试。' }, blocked: 'invalid_text' }
  }
  const scope = state.target.scope === 'direct' ? 'direct' : 'room'
  if (scope === 'direct' && !state.supported) {
    return { state: { ...state, notice: '当前服务器不支持私聊，不会改为群发' }, blocked: 'unsupported' }
  }
  if (scope === 'direct' && !isPresent(state, state.target.participantId)) {
    return { state: { ...state, notice: '对方已离开，草稿已保留' }, blocked: 'recipient_left' }
  }
  const recent = state.sentAt.filter((at) => now - at < CHAT_RATE_WINDOW_MS)
  if (recent.length >= CHAT_RATE_MAX) {
    return { state: { ...state, sentAt: recent, notice: '发送太快，请稍后再试' }, blocked: 'rate_limited' }
  }
  const recipient = scope === 'direct' ? Number(state.target.participantId) : null
  const legacy = !state.supported && scope === 'room'
  const message = {
    clientMessageId,
    scope,
    text,
    senderParticipantId: state.selfParticipantId,
    senderName: '',
    recipientParticipantId: recipient,
    status: legacy ? 'legacy' : 'pending',
    self: true,
    at: now
  }
  const send = { v: 1, scope, clientMessageId, text, legacy }
  if (recipient) send.recipientParticipantId = recipient
  return {
    state: {
      ...state,
      sentAt: [...recent, now],
      messages: bound([...state.messages, message]),
      notice: '',
      drafts: clearedDraft(state)
    },
    send,
    message
  }
}

export function applyResult(state, result) {
  if (result?.status === 'unsupported' && !result.clientMessageId) {
    const messages = state.messages.map((message) => (
      message.self && message.scope === 'direct' && (message.status === 'pending' || message.status === 'accepted')
        ? { ...message, status: 'unsupported' }
        : message
    ))
    return { ...state, messages, supported: false, notice: '当前服务器不支持私聊，不会改为群发' }
  }
  if (!result?.clientMessageId) return state
  const messages = state.messages.map((message) => {
    if (!message.self || message.clientMessageId !== result.clientMessageId) return message
    if (message.status === 'received') return message
    return { ...message, status: result.status }
  })
  return { ...state, messages, notice: noticeFor(result.status, state.notice) }
}

export function applyReceipt(state, receipt) {
  if (receipt?.status !== 'received' || !receipt.clientMessageId) return state
  const messages = state.messages.map((message) => {
    if (!message.self || message.clientMessageId !== receipt.clientMessageId) return message
    return { ...message, status: 'received' }
  })
  return { ...state, messages }
}

export function applyIncoming(state, incoming) {
  if (!incoming?.clientMessageId || incoming.text == null || incoming.text === '') {
    return { state, ack: false }
  }
  if (Number(incoming.senderParticipantId) === Number(state.selfParticipantId)) {
    return { state, ack: false }
  }
  const known = state.messages.some((message) => sameDelivery(message, incoming))
  if (known) return { state, ack: incoming.scope === 'direct' }
  const message = {
    clientMessageId: incoming.clientMessageId,
    scope: incoming.scope === 'direct' ? 'direct' : 'room',
    text: String(incoming.text),
    senderParticipantId: Number(incoming.senderParticipantId),
    senderName: incoming.senderName || '参会者',
    recipientParticipantId: incoming.recipientParticipantId ?? null,
    status: 'accepted',
    self: false,
    at: incoming.at || 0
  }
  let unreadRoom = state.unreadRoom
  const unreadDirect = { ...state.unreadDirect }
  if (message.scope === 'room') {
    if (!(state.open && state.target.scope === 'room')) unreadRoom += 1
  } else {
    const viewing = state.open && state.target.scope === 'direct'
      && Number(state.target.participantId) === Number(message.senderParticipantId)
    if (!viewing) {
      const id = keyOf(message.senderParticipantId)
      unreadDirect[id] = (unreadDirect[id] || 0) + 1
    }
  }
  return {
    state: {
      ...state,
      messages: bound([...state.messages, message]),
      unreadRoom,
      unreadDirect
    },
    ack: message.scope === 'direct'
  }
}

export function applyLegacy(state, legacy) {
  const text = legacy?.text || legacy?.message || ''
  if (!text) return state
  const message = {
    clientMessageId: `legacy-${state.messages.length}-${legacy.fromPeerId || 'peer'}`,
    scope: 'room',
    text: String(text),
    senderParticipantId: null,
    senderName: '参会者',
    recipientParticipantId: null,
    status: 'legacy',
    self: false,
    at: 0,
    legacy: true
  }
  const unreadRoom = state.open && state.target.scope === 'room' ? state.unreadRoom : state.unreadRoom + 1
  return { ...state, messages: bound([...state.messages, message]), unreadRoom }
}

export function retry(state, clientMessageId, now) {
  const message = state.messages.find((item) => item.self && item.clientMessageId === clientMessageId)
  if (!message) return { state, blocked: 'missing' }
  if (message.scope === 'direct' && !state.supported) {
    return { state: { ...state, notice: '当前服务器不支持私聊，不会改为群发' }, blocked: 'unsupported' }
  }
  if (!RETRYABLE.has(message.status)) return { state, blocked: 'not_failed' }
  if (message.scope === 'direct' && !isPresent(state, message.recipientParticipantId)) {
    return { state: { ...state, notice: '对方已离开，草稿已保留' }, blocked: 'recipient_left' }
  }
  const recent = state.sentAt.filter((at) => now - at < CHAT_RATE_WINDOW_MS)
  if (recent.length >= CHAT_RATE_MAX) {
    return { state: { ...state, sentAt: recent, notice: '发送太快，请稍后再试' }, blocked: 'rate_limited' }
  }
  const send = {
    v: 1,
    scope: message.scope,
    clientMessageId: message.clientMessageId,
    text: message.text,
    legacy: false
  }
  if (message.scope === 'direct') send.recipientParticipantId = message.recipientParticipantId
  const messages = state.messages.map((item) => (
    item === message ? { ...item, status: 'pending' } : item
  ))
  return { state: { ...state, messages, sentAt: [...recent, now], notice: '' }, send }
}

export function wireChat(send) {
  if (!send || send.legacy) return null
  const data = {
    v: 1,
    scope: send.scope,
    clientMessageId: send.clientMessageId,
    text: send.text
  }
  if (send.scope === 'direct') data.recipientParticipantId = send.recipientParticipantId
  return { type: 'chat', data }
}

export function interpretChatError(message, scope) {
  const text = String(message || '')
  if (scope === 'direct' && text.includes('unknown message type')) {
    return { status: 'unsupported', fallback: 'none' }
  }
  return { status: 'rejected', fallback: 'none' }
}

export function displayText(value) {
  return String(value ?? '')
    .replace(/[\u202A-\u202E\u2066-\u2069]/g, '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
}

function keyOf(participantId) {
  return String(participantId)
}

function findMember(state, participantId) {
  return state.members.find((member) => Number(member.participantId) === Number(participantId))
}

function isPresent(state, participantId) {
  const member = findMember(state, participantId)
  return !!member && member.present !== false
}

function clearedDraft(state) {
  if (state.target.scope === 'room') return { ...state.drafts, room: '' }
  const id = keyOf(state.target.participantId)
  return { ...state.drafts, direct: { ...state.drafts.direct, [id]: '' } }
}

function bound(messages) {
  if (messages.length <= CHAT_BUFFER_MAX) return messages
  return messages.slice(messages.length - CHAT_BUFFER_MAX)
}

function sameDelivery(message, incoming) {
  return message.clientMessageId === incoming.clientMessageId
    && Number(message.senderParticipantId) === Number(incoming.senderParticipantId)
}

function messageVisible(state, message) {
  if (state.target.scope !== 'direct') return message.scope === 'room'
  const id = Number(state.target.participantId)
  return message.scope === 'direct' && (
    Number(message.senderParticipantId) === id || Number(message.recipientParticipantId) === id
  )
}

function noticeFor(status, current) {
  if (status === 'queue_full') return '发送队列已满，未能送出'
  if (status === 'recipient_left') return '对方已离开，草稿已保留'
  if (status === 'unsupported') return '当前服务器不支持私聊，不会改为群发'
  if (status === 'rate_limited') return '发送太快，请稍后再试'
  if (status === 'rejected') return '这条消息没有通过校验'
  if (status === 'superseded') return '这条连接已更换，请用当前连接重试'
  if (status === 'accepted') return current === '对方已离开，草稿已保留' ? current : ''
  return current
}
