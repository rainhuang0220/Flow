import assert from 'node:assert/strict'
import test from 'node:test'
import { claimInvitePushPrompt } from './invite-push.js'

test('first-time consent is shown once per account and browser', () => {
  const storage = new Map()
  const adapter = { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) }
  assert.equal(claimInvitePushPrompt(null, adapter), false)
  assert.equal(claimInvitePushPrompt('1', adapter), true)
  assert.equal(claimInvitePushPrompt('1', adapter), false)
  assert.equal(claimInvitePushPrompt('2', adapter), true)
  assert.equal(claimInvitePushPrompt('2', adapter), false)
})

test('unavailable storage falls back to manual opt-in', () => {
  const storage = { getItem() { throw new Error('blocked') } }
  assert.equal(claimInvitePushPrompt('1', storage), false)
})
