import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spaceAudioPlan } from './space-audio.js'

const members = ['mac', 'windows', 'phone']

function room(primaryId, extra = {}) {
  return {
    id: 'room-1',
    memberIds: ['mac', 'windows'],
    primaryId,
    ...extra
  }
}

function plan(selfId, spaces, extra = {}) {
  return spaceAudioPlan({ selfId, memberIds: members, spaces, ...extra })
}

function assertMic(result) {
  assert.equal(result.publishMic, 'unchanged')
  assert.deepEqual(Object.keys(result).sort(), ['playRemote', 'publishMic', 'receiveFrom'])
}

test('no spaces: each of three members receives the other two and plays remote audio', () => {
  for (const selfId of members) {
    const result = plan(selfId, [])
    assertMic(result)
    assert.equal(result.playRemote, true)
    assert.deepEqual(result.receiveFrom, members.filter((id) => id !== selfId))
  }
})

test('Mac and Windows share room-1 with Mac primary; the phone is outside', () => {
  const mac = plan('mac', [room('mac')])
  const windows = plan('windows', [room('mac')])
  const phone = plan('phone', [room('mac')])
  assertMic(mac)
  assertMic(windows)
  assertMic(phone)
  assert.equal(mac.playRemote, true)
  assert.deepEqual(mac.receiveFrom, ['phone'])
  assert.equal(windows.playRemote, false)
  assert.deepEqual(windows.receiveFrom, ['phone'])
  assert.equal(phone.playRemote, true)
  assert.deepEqual(phone.receiveFrom, ['mac', 'windows'])
})

test('the plan never sets a mic flag other than unchanged', () => {
  const cases = [
    plan('mac', []),
    plan('windows', [room('mac')]),
    plan('phone', [room('mac')]),
    plan('windows', [room('windows')], { publishMic: 'off', muted: true })
  ]
  for (const result of cases) assertMic(result)
  assert.equal(cases[3].playRemote, true)
  assert.deepEqual(cases[3].receiveFrom, ['phone'])
})

test('a shared ip does not group two members unless a space lists them', () => {
  const plain = plan('mac', [])
  const shared = plan('mac', [], { ip: '10.0.0.8' })
  const other = plan('windows', [], { ip: '10.0.0.8' })
  assert.deepEqual(shared, plain)
  assert.equal(shared.playRemote, true)
  assert.equal(other.playRemote, true)
  assert.deepEqual(shared.receiveFrom, ['windows', 'phone'])
  assert.deepEqual(other.receiveFrom, ['mac', 'phone'])

  const listedAlone = plan('mac', [room('mac', { memberIds: ['mac'], ip: '10.0.0.8' })], { ip: '10.0.0.8' })
  const stillOutside = plan('windows', [room('mac', { memberIds: ['mac'], ip: '10.0.0.8' })], { ip: '10.0.0.8' })
  assert.deepEqual(listedAlone.receiveFrom, ['windows', 'phone'])
  assert.deepEqual(stillOutside.receiveFrom, ['mac', 'phone'])
  assert.equal(listedAlone.playRemote, true)
  assert.equal(stillOutside.playRemote, true)
})

test('switching the primary flips playback and leaves the co-located pair unsubscribed', () => {
  const macBefore = plan('mac', [room('mac')])
  const windowsBefore = plan('windows', [room('mac')])
  const macAfter = plan('mac', [room('windows')])
  const windowsAfter = plan('windows', [room('windows')])
  assert.equal(macBefore.playRemote, true)
  assert.equal(windowsBefore.playRemote, false)
  assert.equal(macAfter.playRemote, false)
  assert.equal(windowsAfter.playRemote, true)
  assert.deepEqual(macAfter.receiveFrom, macBefore.receiveFrom)
  assert.deepEqual(windowsAfter.receiveFrom, windowsBefore.receiveFrom)
  assert.deepEqual(macAfter.receiveFrom, ['phone'])
  assert.deepEqual(windowsAfter.receiveFrom, ['phone'])
  assert.equal(macAfter.receiveFrom.includes('windows'), false)
  assert.equal(windowsAfter.receiveFrom.includes('mac'), false)
  assertMic(macAfter)
  assertMic(windowsAfter)
})

test('an empty space is ignored', () => {
  const onlyEmpty = plan('mac', [{ id: 'empty', memberIds: [], primaryId: 'mac' }])
  const beside = plan('mac', [
    { id: 'empty', memberIds: [], primaryId: 'windows' },
    room('mac')
  ])
  assert.deepEqual(onlyEmpty, plan('mac', []))
  assert.equal(beside.playRemote, true)
  assert.deepEqual(beside.receiveFrom, ['phone'])
})

test('an unknown primary is the first member id in the space', () => {
  const mac = plan('mac', [room('nobody')])
  const windows = plan('windows', [room(undefined)])
  const phone = plan('phone', [{ id: 'room-1', memberIds: ['mac', 'windows'] }])
  assert.equal(mac.playRemote, true)
  assert.equal(windows.playRemote, false)
  assert.equal(phone.playRemote, true)
  assert.deepEqual(mac.receiveFrom, ['phone'])
  assert.deepEqual(windows.receiveFrom, ['phone'])
  assert.deepEqual(phone.receiveFrom, ['mac', 'windows'])
})

test('members of another space are still received, and they do not hear each other', () => {
  const roster = ['mac', 'windows', 'phone', 'tablet', 'laptop']
  const spaces = [
    room('mac'),
    { id: 'room-2', memberIds: ['tablet', 'laptop'], primaryId: 'tablet' }
  ]
  const hear = (selfId) => spaceAudioPlan({ selfId, memberIds: roster, spaces })
  const mac = hear('mac')
  const tablet = hear('tablet')
  const laptop = hear('laptop')
  const phone = hear('phone')
  assert.equal(mac.playRemote, true)
  assert.deepEqual(mac.receiveFrom, ['phone', 'tablet', 'laptop'])
  assert.equal(tablet.playRemote, true)
  assert.deepEqual(tablet.receiveFrom, ['mac', 'windows', 'phone'])
  assert.equal(laptop.playRemote, false)
  assert.deepEqual(laptop.receiveFrom, ['mac', 'windows', 'phone'])
  assert.equal(phone.playRemote, true)
  assert.deepEqual(phone.receiveFrom, ['mac', 'windows', 'tablet', 'laptop'])
})
