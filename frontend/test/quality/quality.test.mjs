import test from 'node:test'
import assert from 'node:assert/strict'
import { summarizeAttempts } from './attempts.mjs'
import { createPeerMonitor } from '../../src/utils/peer-monitor.js'

test('A01: both directions must succeed, and only elapsed times leave the report', () => {
  const trial = Object.freeze({ start: 4, media: 8, heardAB: 12, heardBA: 9, name: 'private' })
  const input = Object.freeze([trial, { start: 0, media: 0, heardAB: 0, heardBA: 0 },
    { start: 0 }, { start: 0, media: 100, heardBA: 100 },
    { start: 0, media: 20, heardAB: 22 }, { start: 0, media: 6 }])
  assert.deepEqual(summarizeAttempts(input), {
    total: 6, passed: 2, failed: 4, mediaP95Ms: 100, duplexP50Ms: 0, duplexP95Ms: 8,
    failures: { invalid: 0, media: 1, ab: 1, ba: 1, both: 1 }
  })
})

test('A01: nearest rank P95, unsorted data, no wall-clock offsets', () => {
  const rows = Array.from({ length: 20 }, (_, i) => ({
    start: 500, media: 520-i, heardAB: 540-i, heardBA: 545-i
  }))
  const report = summarizeAttempts(rows)
  assert.equal(report.mediaP95Ms, 19)
  assert.equal(report.duplexP50Ms, 35)
  assert.equal(report.duplexP95Ms, 44)
})

test('A01: invalid clocks do not enter percentiles or disappear from denominator', () => {
  const report = summarizeAttempts([null, {}, {start:-1}, {start:1,media:0}, {start:0,media:NaN},
    {start:0,media:2,heardBA:1}, {start:0,media:1,heardAB:'3'}, {start:Infinity}])
  assert.equal(report.failures.invalid, 8)
  assert.equal(report.failed, 8)
  assert.equal(report.mediaP95Ms, null)
  assert.equal(report.duplexP95Ms, null)
  assert.equal(summarizeAttempts([]).duplexP50Ms, null)
})

const row = (peer, packets, stream = '1/t1', expected = true) => Object.freeze({peer, stream, packets, expected})

test('A02: a healthy speaker cannot mask another speaker losing packets', () => {
  const sample = createPeerMonitor()
  for (let i=0; i<=6; i++) {
    const peers = Object.freeze([row('a', 5), row('b', 50*i)])
    assert.deepEqual(sample(2000*i, peers), i<5 ? [] : ['a'])
  }
  assert.deepEqual(sample(14000, [row('a', 6), row('b', 350)]), [])
})

test('A02: interrupted observation clears the baseline, including a disappearing speaker', () => {
  for (const interruption of [[], [row('a', 2)], [row('a', 3, '2/t1')], [row('a', 3, '1/t1', false)],
    [row('a', 3, '1/t1', 'yes')], [row('a', NaN)], [row('a', -1)], [row('a', 1.5)], [null], null]) {
    const sample = createPeerMonitor()
    const rows = [row('a', 3)]
    sample(0, rows)
    sample(5000, rows)
    assert.deepEqual(sample(10000, interruption), [])
    assert.deepEqual(sample(12000, rows), [])
  }
})

test('A02: a tab pause or out-of-order sample is not a stall', () => {
  for (const gap of [5000, 4999, Infinity, NaN, 10001]) {
    const sample = createPeerMonitor()
    const rows = [row('a', 0)]
    sample(0, rows)
    sample(5000, rows)
    assert.deepEqual(sample(gap, rows), [])
    assert.deepEqual(sample(12000, rows), [])
  }
})

test('A02: exact threshold, current snapshot order, no state shared by two rooms', () => {
  const first = createPeerMonitor()
  const rows = [row('__proto__', 0), row('b', 0)]
  first(0, rows)
  first(5000, rows)
  assert.deepEqual(first(10000, rows.slice().reverse()), ['b', '__proto__'])
  assert.deepEqual(createPeerMonitor()(10000, rows), [])
})

import { createAudioProgressMonitor } from '../../src/utils/peer-monitor.js'
import { createTimeline } from './timeline.mjs'

test('A01: no automatic speech confirmation, no stale generation or raw fields', () => {
  let time = 500
  const t = createTimeline(() => time++)
  assert.equal(t.mark('a',1,'name'),false)
  t.mark('a',1,'click')
  t.mark('a',1,'media')
  t.mark('b',1,'media')
  t.mark('b',1,'playing')
  assert.equal(t.snapshot().attempt.heardAB,null)
  t.mark('b',2,'joined')
  assert.equal(t.mark('b',1,'heard'),false)
  assert.equal(t.snapshot().attempt.media,null)
  t.mark('b',2,'media')
  t.mark('b',2,'heard')
  t.mark('a',1,'heard')
  assert.equal(summarizeAttempts([t.snapshot().attempt]).passed,1)
})

test('A02: only a confirmed publisher is eligible, including a missing first subscription', () => {
  const sample = createAudioProgressMonitor()
  const metric = (id,n) => ({type:'inbound-rtp',kind:'audio',trackIdentifier:id,id,packetsReceived:n})
  for (let i=0; i<=12; i++) {
    const sources = ['missing','lost','ok','muted','quiet'].map(peer =>
      ({peer,track:'sfu-'+peer,receiver:peer,published:peer==='quiet'?1:i,subscribed:peer!=='missing'}))
    const stats = [metric('lost',i>10?2:1),metric('ok',2*i),metric('quiet',1)]
    const res = sample(i*1000,sources,stats,id => id!=='muted')
    assert.deepEqual(res.stalled, i<8 ? [] : i<=10 ? ['missing','lost'] : ['missing'])
  }
  assert.deepEqual(sample(13000, [{peer:'missing',track:'sfu-missing',receiver:'missing',published:13}], [metric(undefined,4)],()=>true),
    {stalled:[],unknown:['missing']})
})
