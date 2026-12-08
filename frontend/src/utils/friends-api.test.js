import { test } from 'node:test'
import assert from 'node:assert/strict'
import { friendRequestBody, historyMeetingBody, invitationBody, joinPathOf, newClientRequestId } from './friends-api.js'
import { friendDirectoryFixture, historyFixture, inboxFixture, inviteFixture } from '../components/friends/fixtures.js'

test('friend requests use the trimmed username and nothing else', () => {
  assert.deepEqual(friendRequestBody('  bob  '), { username: 'bob' })
  assert.throws(() => friendRequestBody('   '), /参数不合法/)
})

test('invitation and history bodies keep the client request id', () => {
  const id = 'req-1'
  assert.deepEqual(invitationBody({ roomId: '123456789', username: 'bob', clientRequestId: id }), {
    roomId: '123456789',
    username: 'bob',
    clientRequestId: id
  })
  assert.throws(() => invitationBody({ roomId: '1', username: 'bob', clientRequestId: 'bad id' }), /参数不合法/)
  const history = historyMeetingBody({
    sourceRoomId: '111',
    roomName: '续会',
    usernames: ['bob', 'bob', ' dee '],
    clientRequestId: id,
    password: 'secret'
  })
  assert.deepEqual(history.usernames, ['bob', 'dee'])
  assert.equal(history.password, 'secret')
  assert.equal(history.clientRequestId, id)
})

test('only an enterable invitation exposes the existing join path', () => {
  assert.equal(joinPathOf(inviteFixture), '/meeting/123456789')
  assert.equal(joinPathOf({ ...inviteFixture, enterable: false }), null)
  assert.equal(joinPathOf({ enterable: true, joinPath: 'https://evil.example' }), null)
})

test('a generated client request id can be sent again', () => {
  const id = newClientRequestId()
  assert.match(id, /^[A-Za-z0-9._-]{1,64}$/)
})

test('fixtures for A carry no avatar, password, or stranger', () => {
  const blob = JSON.stringify({ friendDirectoryFixture, inviteFixture, inboxFixture, historyFixture })
  assert.equal(blob.includes('avatar'), false)
  assert.equal(blob.includes('"password"'), false)
  assert.equal(inboxFixture.items.length, 2)
  assert.equal(friendDirectoryFixture.friends[0].direction, 'friend')
  assert.equal(historyFixture.contacts[0].username, 'bob')
})
