const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const test = require('node:test')

test('worker renders an invitation and turns a tap into a short-lived same-origin intent', async () => {
  const handlers = new Map()
  const records = new Map()
  const notifications = []
  const opened = []
  const cache = { put: async (key, value) => records.set(key, value) }
  const self = {
    addEventListener: (name, handler) => handlers.set(name, handler),
    location: { origin: 'https://flow.example' },
    registration: { showNotification: async (...args) => notifications.push(args) },
    clients: { matchAll: async () => [], openWindow: async url => opened.push(url) }
  }
  vm.runInNewContext(fs.readFileSync(new URL('../../public/sw.js', 'file://' + __filename), 'utf8'),
    { self, caches: { open: async () => cache }, Response, URL, Date })
  const data = { type: 'meeting_invite', inviteId: '42', recipient: '81', inviter: 'Rain' }
  let operation
  const waitUntil = promise => { operation = promise }

  handlers.get('push')({ data: { json: () => ({ ...data, inviteId: '../admin' }) }, waitUntil })
  assert.equal(notifications.length, 0)
  handlers.get('push')({ data: { json: () => data }, waitUntil })
  await operation
  const [[title, options]] = notifications
  assert.equal(title, 'Rain 邀请你加入会议')
  assert.equal(options.tag, 'flow-invite-42')
  assert.equal(records.size, 0)

  let closed = false
  handlers.get('notificationclick')({ notification: { data: options.data, close: () => { closed = true } }, waitUntil })
  await operation
  assert.equal(closed, true)
  assert.deepEqual(opened, ['https://flow.example/invite/42'])
  const marker = await records.get('/_flow-invite-click').json()
  assert.equal(marker.inviteId, '42')
  assert.equal(marker.recipient, '81')
  assert.ok(marker.expires > Date.now())
})
