import { test } from 'node:test'
import assert from 'node:assert/strict'
import { inviteUrl } from './public-config.js'

test('invite links use the public origin and the logged-in meeting path', () => {
  assert.equal(
    inviteUrl('123456789', { publicBaseUrl: 'https://flow.example/' }, 'http://localhost:3000'),
    'https://flow.example/meeting/123456789'
  )
  assert.equal(
    inviteUrl('123456789', {}, 'http://192.168.1.8:3000'),
    'http://192.168.1.8:3000/meeting/123456789'
  )
})
