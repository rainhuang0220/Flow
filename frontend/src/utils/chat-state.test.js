import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  applyIncoming,
  applyLegacy,
  applyReceipt,
  applyResult,
  createChatState,
  currentDraft,
  displayText,
  interpretChatError,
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
  visibleMessages,
  wireChat
} from './chat-state.js'

function roomState() {
  return setSelf(setSupported(createChatState(), true), 7)
}

test('room and direct drafts stay independent of the selected target', () => {
  let state = setMembers(roomState(), [
    { participantId: 9, name: '贝', present: true }
  ])
  state = setDraft(state, '全体草稿')
  state = selectTarget(state, { scope: 'direct', participantId: 9 })
  state = setDraft(state, '私下草稿')
  state = selectTarget(state, { scope: 'room' })
  assert.equal(currentDraft(state), '全体草稿')
  state = selectTarget(state, { scope: 'direct', participantId: 9 })
  assert.equal(currentDraft(state), '私下草稿')
  assert.equal(targetLabel(state), '发给贝')
})

test('an incoming private message does not change who the draft is for', () => {
  let state = setOpen(setMembers(roomState(), [
    { participantId: 9, name: '贝', present: true }
  ]), true)
  state = setDraft(state, '仍发给所有人')
  const found = applyIncoming(state, {
    v: 1,
    scope: 'direct',
    clientMessageId: 'direct-msg-1',
    text: '悄悄话',
    senderParticipantId: 9,
    senderName: '贝',
    recipientParticipantId: 7
  })
  assert.equal(found.state.target.scope, 'room')
  assert.equal(currentDraft(found.state), '仍发给所有人')
  assert.equal(targetLabel(found.state), '发给所有人')
})

test('composition blocks send and an unsupported private send is not rewritten as room chat', () => {
  let state = setMembers(setSelf(createChatState(), 7), [
    { participantId: 9, name: '贝', present: true }
  ])
  state = selectTarget(state, { scope: 'direct', participantId: 9 })
  state = setDraft(state, '不能群发')
  state = setComposing(state, true)
  const composing = prepareSend(state, { now: 1000, clientMessageId: 'compose-msg-1' })
  assert.equal(composing.blocked, 'composing')
  assert.equal(composing.send, undefined)

  state = setComposing(state, false)
  const blocked = prepareSend(state, { now: 1000, clientMessageId: 'private-msg-1' })
  assert.equal(blocked.blocked, 'unsupported')
  assert.equal(blocked.send, undefined)
  assert.equal(blocked.state.notice.includes('不会改为群发'), true)
  assert.equal(currentDraft(blocked.state), '不能群发')
  assert.deepEqual(interpretChatError('unknown message type: chat', 'direct'), {
    status: 'unsupported',
    fallback: 'none'
  })
})

test('the unread badge is only a count and hides private text', () => {
  let state = setMembers(roomState(), [
    { participantId: 9, name: '贝', present: true }
  ])
  const found = applyIncoming(state, {
    v: 1,
    scope: 'direct',
    clientMessageId: 'direct-msg-2',
    text: '密码是秘密',
    senderParticipantId: 9,
    senderName: '贝',
    recipientParticipantId: 7
  })
  assert.equal(unreadLabel(found.state), '1')
  assert.equal(unreadLabel(found.state).includes('秘密'), false)
  assert.equal(JSON.stringify(found.state.unreadDirect).includes('秘密'), false)
  state = setOpen(selectTarget(found.state, { scope: 'direct', participantId: 9 }), true)
  assert.equal(unreadLabel(state), '')
})

test('unread private messages and drafts remain reachable after a sender leaves', () => {
  let state = setMembers(roomState(), [{ participantId: 9, name: '贝' }])
  state = applyIncoming(state, {
    scope: 'direct', clientMessageId: 'before-leave', text: '先离开了',
    senderParticipantId: 9, senderName: '贝', recipientParticipantId: 7
  }).state
  state = setMembers(state, [])
  assert.deepEqual(state.members, [{ participantId: 9, name: '贝', present: false }])
  state = setOpen(selectTarget(state, { scope: 'direct', participantId: 9 }), true)
  assert.equal(unreadLabel(state), '')
  assert.equal(visibleMessages(state)[0].text, '先离开了')
  state = setDraft(state, '回头见')
  assert.equal(prepareSend(state, { now: 1000, clientMessageId: 'after-leave' }).blocked, 'recipient_left')
})

test('pasted control characters leave an editable draft instead of a pending message', () => {
  const text = '汉字\u202E text'
  const state = setDraft(roomState(), text)
  const result = prepareSend(state, { now: 1000, clientMessageId: 'bad-char-test' })
  assert.equal(result.send, undefined)
  assert.equal(currentDraft(result.state), text)
  assert.equal(result.state.messages.length, 0)
  assert.ok(result.state.notice)
})

test('queue full stays failed and retry keeps the same client message id', () => {
  let state = setMembers(roomState(), [
    { participantId: 9, name: '贝', present: true }
  ])
  state = selectTarget(state, { scope: 'direct', participantId: 9 })
  state = setDraft(state, '再试一次')
  const sent = prepareSend(state, { now: 2000, clientMessageId: 'retry-msg-01' })
  state = applyResult(sent.state, {
    v: 1,
    clientMessageId: 'retry-msg-01',
    status: 'queue_full',
    scope: 'direct'
  })
  assert.equal(state.messages[0].status, 'queue_full')
  assert.equal(state.messages[0].status === 'received', false)
  const again = retry(state, 'retry-msg-01', 2500)
  assert.equal(again.send.clientMessageId, 'retry-msg-01')
  assert.equal(again.send.scope, 'direct')
  assert.equal(again.send.text, '再试一次')
  assert.equal(wireChat(again.send).type, 'chat')
  assert.equal(JSON.stringify(wireChat(again.send)).includes('senderParticipantId'), false)
})

test('accepted is not receipt, and a receipt marks only that message received', () => {
  let state = setMembers(roomState(), [
    { participantId: 9, name: '贝', present: true }
  ])
  state = setDraft(state, '你好')
  const sent = prepareSend(state, { now: 3000, clientMessageId: 'accept-msg-1' })
  state = applyResult(sent.state, {
    v: 1,
    clientMessageId: 'accept-msg-1',
    status: 'accepted',
    scope: 'room'
  })
  assert.equal(state.messages[0].status, 'accepted')
  state = applyReceipt(state, {
    v: 1,
    clientMessageId: 'accept-msg-1',
    status: 'received',
    recipientParticipantId: 9,
    senderParticipantId: 7
  })
  assert.equal(state.messages[0].status, 'received')
})

test('a departed recipient keeps the direct draft and blocks the send', () => {
  let state = setMembers(roomState(), [
    { participantId: 9, name: '贝', present: true }
  ])
  state = selectTarget(state, { scope: 'direct', participantId: 9 })
  state = setDraft(state, '等你回来')
  state = setMembers(state, [
    { participantId: 9, name: '贝', present: false }
  ])
  assert.equal(currentDraft(state), '等你回来')
  assert.equal(state.notice.includes('草稿已保留'), true)
  const blocked = prepareSend(state, { now: 4000, clientMessageId: 'left-msg-0001' })
  assert.equal(blocked.blocked, 'recipient_left')
  assert.equal(blocked.send, undefined)
})

test('the same incoming id is stored once and a room message is visible to the room thread', () => {
  let state = roomState()
  const first = applyIncoming(state, {
    v: 1,
    scope: 'room',
    clientMessageId: 'room-msg-0001',
    text: '大家好',
    senderParticipantId: 8,
    senderName: '阿',
    recipientParticipantId: null
  })
  const second = applyIncoming(first.state, {
    v: 1,
    scope: 'room',
    clientMessageId: 'room-msg-0001',
    text: '大家好',
    senderParticipantId: 8,
    senderName: '阿'
  })
  assert.equal(second.state.messages.length, 1)
  assert.equal(second.ack, false)
  state = setOpen(second.state, true)
  assert.equal(visibleMessages(state).map((m) => m.text).join(','), '大家好')
})

test('direct ack is requested once the message is stored, including a duplicate delivery', () => {
  let state = roomState()
  const first = applyIncoming(state, {
    v: 1,
    scope: 'direct',
    clientMessageId: 'ack-msg-00001',
    text: '只给你',
    senderParticipantId: 9,
    senderName: '贝',
    recipientParticipantId: 7
  })
  assert.equal(first.ack, true)
  const second = applyIncoming(first.state, {
    v: 1,
    scope: 'direct',
    clientMessageId: 'ack-msg-00001',
    text: '只给你',
    senderParticipantId: 9,
    senderName: '贝',
    recipientParticipantId: 7
  })
  assert.equal(second.state.messages.length, 1)
  assert.equal(second.ack, true)
})

test('the visible buffer drops the oldest message past the bound', () => {
  let state = roomState()
  for (let i = 0; i < 205; i++) {
    state = applyIncoming(state, {
      v: 1,
      scope: 'room',
      clientMessageId: `buf-msg-${String(i).padStart(4, '0')}`,
      text: `n${i}`,
      senderParticipantId: 8,
      senderName: '阿'
    }).state
  }
  assert.equal(state.messages.length, 200)
  assert.equal(state.messages[0].text, 'n5')
  assert.equal(state.messages.at(-1).text, 'n204')
})

test('legacy public chat stays public and text is rendered as text', () => {
  const state = applyLegacy(roomState(), {
    text: '<img src=x onerror=alert(1)>',
    fromPeerId: 'peer-old'
  })
  assert.equal(state.messages[0].scope, 'room')
  assert.equal(state.messages[0].text.includes('<img'), true)
  assert.equal(displayText(state.messages[0].text), state.messages[0].text)
  assert.equal(displayText('a\u202eb'), 'ab')
  const legacy = prepareSend(setDraft(setSelf(createChatState(), 7), '旧群发'), {
    now: 5000,
    clientMessageId: 'legacy-room-01'
  })
  assert.equal(legacy.send.legacy, true)
  assert.equal(legacy.send.scope, 'room')
})

test('twenty sends in the window are kept and the twenty-first is refused', () => {
  let state = roomState()
  for (let i = 0; i < 20; i++) {
    state = setDraft(state, `m${i}`)
    const sent = prepareSend(state, { now: 10_000 + i, clientMessageId: `rate-msg-${String(i).padStart(4, '0')}` })
    assert.equal(sent.blocked, undefined)
    state = sent.state
  }
  state = setDraft(state, '太多')
  const blocked = prepareSend(state, { now: 10_500, clientMessageId: 'rate-msg-9999' })
  assert.equal(blocked.blocked, 'rate_limited')
  assert.equal(blocked.send, undefined)
})
