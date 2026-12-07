import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRosterSession, rosterFromSnapshot, rosterRemove, rosterUpsert, settleRoster } from './roster.js'

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

test('a snapshot drops self and duplicate ids before any later event', () => {
  const roster = rosterFromSnapshot([
    { id: 'self', name: 'Me' },
    { id: 'peer-a', name: 'A' },
    { id: 'peer-a', name: 'A again' },
    { id: '', name: 'nobody' },
    { id: 'peer-b', name: 'B' }
  ], 'self')
  assert.deepEqual(roster.map((person) => person.userId), ['peer-a', 'peer-b'])
  assert.equal(roster[0].displayName, 'A')
})

test('join and leave are idempotent', () => {
  let roster = rosterFromSnapshot([{ id: 'peer-a', name: 'A' }], 'self')
  const again = rosterUpsert(roster, { id: 'peer-a', name: 'A' })
  assert.equal(again, roster)
  roster = rosterUpsert(roster, { id: 'peer-b', name: 'B' })
  const gone = rosterRemove(roster, 'peer-b')
  assert.deepEqual(rosterRemove(gone, 'peer-b'), gone)
  assert.deepEqual(gone.map((person) => person.userId), ['peer-a'])
})

test('a join and a leave during init stay in the live list', async () => {
  const session = createRosterSession()
  const roster = await settleRoster({
    session,
    selfId: 'self',
    snapshot: [{ id: 'peer-b', name: 'B' }, { id: 'self', name: 'Me' }],
    wait: async (send) => {
      await delay(20)
      await send({ type: 'joined', id: 'peer-c', name: 'C' })
      await send({ type: 'left', id: 'peer-b' })
    }
  })
  assert.deepEqual(roster.map((person) => [person.userId, person.displayName]), [['peer-c', 'C']])
})

test('a late callback from the previous connection cannot replace the new roster', async () => {
  const session = createRosterSession()
  const first = session.begin()
  let roster = rosterFromSnapshot([{ id: 'old', name: 'Old' }], 'self-1')
  const second = session.begin()
  roster = rosterFromSnapshot([{ id: 'new', name: 'New' }], 'self-2', roster)
  await delay(15)
  if (session.isCurrent(first)) {
    roster = rosterFromSnapshot([{ id: 'old', name: 'Old' }], 'self-1')
  }
  assert.equal(session.isCurrent(second), true)
  assert.deepEqual(roster.map((person) => person.userId), ['new'])
})
