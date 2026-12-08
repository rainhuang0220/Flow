// The composable imports Vue and registers window listeners at call time.
// Bookkeeping lives in playback-elements.js so these cases can run under node --test.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createPlaybackElements } from '../utils/playback-elements.js'

function fakeElement() {
  const listeners = new Map()
  let srcObject = null
  let srcWrites = 0
  const el = {
    muted: false,
    paused: true,
    playCalls: 0,
    plays: [],
    get srcObject() { return srcObject },
    set srcObject(value) {
      srcWrites += 1
      srcObject = value
    },
    get srcWrites() { return srcWrites },
    play() {
      el.playCalls += 1
      el.paused = false
      let resolve, reject
      const promise = new Promise((res, rej) => {
        resolve = res
        reject = rej
      })
      const pending = {
        promise,
        resolve() { resolve() },
        reject(err) { reject(err instanceof Error ? err : new Error('NotAllowedError')) }
      }
      el.plays.push(pending)
      return promise
    },
    pause() {
      el.paused = true
      for (const fn of listeners.get('pause') || []) fn()
    },
    addEventListener(type, fn) {
      const list = listeners.get(type) || []
      list.push(fn)
      listeners.set(type, list)
    },
    removeEventListener(type, fn) {
      const list = listeners.get(type) || []
      const index = list.indexOf(fn)
      if (index >= 0) list.splice(index, 1)
    }
  }
  return el
}

function playback() {
  return createPlaybackElements()
}

async function settle(pending) {
  try {
    await pending.promise
  } catch {
    // The caller decides whether a rejection is still in play.
  }
}

test('detach pauses the element and clears srcObject', () => {
  const pb = playback()
  const el = fakeElement()
  const stream = { id: 's1' }
  pb.attach('remote', el, stream)

  pb.detach('remote')

  assert.equal(el.paused, true)
  assert.equal(el.srcObject, null)
})

test('replacing an attach stops the previous element and keeps only the new one', () => {
  const pb = playback()
  const first = fakeElement()
  const second = fakeElement()
  const stream = { id: 's1' }
  const stream2 = { id: 's2' }

  pb.attach('remote', first, stream)
  pb.attach('remote', second, stream2)

  assert.equal(first.paused, true)
  assert.equal(first.srcObject, null)
  assert.equal(second.srcObject, stream2)

  const firstCalls = first.playCalls
  const secondCalls = second.playCalls
  pb.unlock()
  assert.equal(first.playCalls, firstCalls)
  assert.equal(second.playCalls, secondCalls + 1)
})

test('a play() that resolves after detach does not assign srcObject or block the next attach', async () => {
  const pb = playback()
  const el = fakeElement()
  const stream = { id: 's1' }
  pb.attach('remote', el, stream)
  const first = el.plays[0]

  pb.detach('remote')
  assert.equal(el.paused, true)
  assert.equal(el.srcObject, null)
  const writes = el.srcWrites

  const next = fakeElement()
  const stream2 = { id: 's2' }
  pb.attach('remote', next, stream2)
  assert.equal(pb.blockedCount.value, 0)

  first.resolve()
  await settle(first)

  assert.equal(el.srcWrites, writes)
  assert.equal(el.srcObject, null)
  assert.equal(el.paused, true)
  assert.equal(next.srcObject, stream2)
  assert.equal(pb.blockedCount.value, 0)
})

test('a play() that rejects after detach does not block the replacement', async () => {
  const pb = playback()
  const el = fakeElement()
  const stream = { id: 's1' }
  pb.attach('remote', el, stream)
  const first = el.plays[0]

  pb.detach('remote')

  const next = fakeElement()
  const stream2 = { id: 's2' }
  pb.attach('remote', next, stream2)
  next.plays[0].resolve()
  await settle(next.plays[0])
  assert.equal(pb.blockedCount.value, 0)

  first.reject(new Error('NotAllowedError'))
  await settle(first)

  assert.equal(pb.blockedCount.value, 0)
  assert.equal(next.srcObject, stream2)
  assert.equal(el.srcObject, null)
  assert.equal(el.paused, true)
})

test('a rejected play marks that element blocked while it is still attached', async () => {
  const pb = playback()
  const el = fakeElement()
  pb.attach('a-peer', el, { id: 's' })
  el.plays[0].reject(new Error('NotAllowedError'))
  await settle(el.plays[0])
  assert.equal(pb.isBlocked('a-peer'), true)
  assert.equal(pb.blockedCount.value, 1)
})

test('attaching a different key does not stop the other element', () => {
  const pb = playback()
  const a = fakeElement()
  const b = fakeElement()
  const streamA = { id: 'a' }
  const streamB = { id: 'b' }

  pb.attach('a', a, streamA)
  pb.attach('b', b, streamB)

  assert.equal(a.paused, false)
  assert.equal(a.srcObject, streamA)
  assert.equal(a.playCalls, 1)
  assert.equal(b.paused, false)
  assert.equal(b.srcObject, streamB)
  assert.equal(b.playCalls, 1)
})

test('unlock and retry after detach do not play the detached element', () => {
  const pb = playback()
  const el = fakeElement()
  pb.attach('remote', el, { id: 's1' })
  pb.detach('remote')
  const calls = el.playCalls

  pb.unlock()
  pb.retryAll()

  assert.equal(el.playCalls, calls)
})
