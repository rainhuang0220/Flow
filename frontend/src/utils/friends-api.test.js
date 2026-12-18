import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sendInvitations, friendRequestBody, historyMeetingBody, invitationBody, joinPathOf, newClientRequestId } from './friends-api.js'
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

test('inviting a full group limits concurrency and preserves retry order', async () => {
  const payloads = Array.from({ length: 19 }, (_, i) => ({
    roomId: '123456789', username: 'p' + i, clientRequestId: 'invite-' + i
  }))
  let active = 0
  let peak = 0
  const calls = []
  const api = { async post(url, body) {
    calls.push(body)
    peak = Math.max(++active, peak)
    await new Promise(resolve => setTimeout(resolve, body.username === 'p1' ? 15 : 1))
    active--
    if (body.username === 'p1') throw new Error('unavailable')
    return { data: { data: { status: 'PENDING', enterable: body.username !== 'p9' } } }
  } }
  assert.deepEqual(await sendInvitations(api, payloads), { sent: 17, failures: ['p1', 'p9'] })
  assert.equal(peak, 4)
  assert.deepEqual(calls, payloads)
})

test('invitation stream handles split messages, multiple events and idle heartbeats', async () => {
  const { readInviteEvents } = await import('./invite-events.js')
  const events = []
  let activity = 0
  const stream = new ReadableStream({
    start(controller) {
      for (const data of ['data:', 'ready\n\n:ping\n\n', ':ping\r\n\r\n', 'data:chan', 'ged\n\ndata: changed\r\n\r\n']) {
        controller.enqueue(new TextEncoder().encode(data))
      }
      controller.close()
    }
  })
  await readInviteEvents(new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } }),
    event => events.push(event), () => activity++)
  assert.deepEqual(events, ['ready', 'changed', 'changed'])
  assert.equal(activity, 5)
  await assert.rejects(readInviteEvents(new Response('{}'), () => {}, () => {}), /unavailable/)
})
