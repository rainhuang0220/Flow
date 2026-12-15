import { test } from 'node:test'
import assert from 'node:assert/strict'
import { emptyNetworkBook, foldNetworkSample } from './network-sample.js'
import { formatKbps, formatLoss, formatMillis, networkQualityView } from './network-quality.js'

function view(extra) {
  return networkQualityView(extra)
}

test('a settled good link is three filled bars', () => {
  const bars = view({ phase: 'connected', grade: 'good', linkState: 'connected' })
  assert.deepEqual(bars.bars, ['on', 'on', 'on'])
  assert.equal(bars.color, 'green')
  assert.equal(bars.tier, 'good')
  assert.equal(bars.filled, 3)
})

test('a fair link is two amber bars and one gray bar', () => {
  const bars = view({ phase: 'connected', grade: 'fair', linkState: 'connected' })
  assert.deepEqual(bars.bars, ['on', 'on', 'off'])
  assert.equal(bars.color, 'amber')
  assert.equal(bars.filled, 2)
})

test('a poor link is one red bar and two gray bars', () => {
  const bars = view({ phase: 'unstable', grade: 'poor', linkState: 'connected' })
  assert.deepEqual(bars.bars, ['on', 'off', 'off'])
  assert.equal(bars.color, 'red')
  assert.equal(bars.filled, 1)
})

test('measuring does not look good', () => {
  for (const sample of [
    {},
    { phase: 'measuring', grade: 'unknown', linkState: 'connected' },
    { phase: 'measuring', grade: 'good', linkState: 'connected' },
    { phase: 'joining', grade: 'good', linkState: 'connected' }
  ]) {
    const bars = view(sample)
    assert.equal(bars.tier, 'pending', JSON.stringify(sample))
    assert.equal(bars.filled, 0)
    assert.notEqual(bars.color, 'green')
  }
})

test('reconnecting and failure hide a stale good grade', () => {
  const reconnecting = view({ phase: 'connected', grade: 'good', linkState: 'reconnecting' })
  assert.equal(reconnecting.tier, 'pending')
  assert.equal(reconnecting.pendingLabel, '正在重连')
  assert.equal(reconnecting.filled, 0)
  const failed = view({ phase: 'connected', grade: 'good', linkState: 'failed' })
  assert.equal(failed.pendingLabel, '连接失败')
  assert.equal(failed.filled, 0)
})

test('a live sample that is still baselining is not painted good', () => {
  const folded = foldNetworkSample([], emptyNetworkBook(), {
    now: 1000,
    connectionState: 'connected',
    iceState: 'connected',
    hidden: false,
    playbackBlocked: false
  })
  const bars = view({ phase: folded.phase, grade: folded.grade, linkState: 'connected' })
  assert.equal(folded.pill, '测量中')
  assert.equal(bars.tier, 'pending')
  assert.equal(bars.filled, 0)
})

test('a reconnect sample is not painted good', () => {
  const folded = foldNetworkSample([], emptyNetworkBook(), {
    now: 1000,
    connectionState: 'reconnecting',
    iceState: 'disconnected',
    hidden: false,
    playbackBlocked: false
  })
  const bars = view({ phase: folded.phase, grade: folded.grade, linkState: 'reconnecting' })
  assert.equal(folded.phase, 'reconnecting')
  assert.notEqual(folded.grade, 'good')
  assert.equal(bars.filled, 0)
  assert.equal(bars.pendingLabel, '正在重连')
})

test('missing readings stay blank and a real zero stays a zero', () => {
  assert.equal(formatMillis(null), '—')
  assert.equal(formatMillis(undefined), '—')
  assert.equal(formatLoss(null), '—')
  assert.equal(formatKbps(null), '—')
  assert.equal(formatMillis(41.4), '41 ms')
  assert.equal(formatLoss(0), '0.0%')
  assert.equal(formatKbps(0), '0 kbps')
  assert.equal(formatKbps(31.6), '32 kbps')
})
