import { test } from 'node:test'
import assert from 'node:assert/strict'
import { emptyNetworkBook, foldNetworkSample } from './network-sample.js'

function pair(id, rttSeconds, extra = {}) {
  return {
    id, type: 'candidate-pair', state: 'succeeded', nominated: false, selected: false,
    currentRoundTripTime: rttSeconds,
    localCandidateId: id + '-l', remoteCandidateId: id + '-r',
    ...extra
  }
}
function local(id, candidateType) {
  return { id: id + '-l', type: 'local-candidate', candidateType, protocol: 'udp' }
}
function remote(id, candidateType) {
  return { id: id + '-r', type: 'remote-candidate', candidateType, protocol: 'udp' }
}
function audio(id, packets, lost, bytes, extra = {}) {
  return {
    id, type: 'inbound-rtp', kind: 'audio', ssrc: extra.ssrc || 11,
    packetsReceived: packets, packetsLost: lost, bytesReceived: bytes,
    jitter: extra.jitter ?? 0.008, codecId: 'codec-audio'
  }
}
function transport(selectedId) {
  return { id: 'transport-1', type: 'transport', selectedCandidatePairId: selectedId }
}
const codec = { id: 'codec-audio', type: 'codec', mimeType: 'audio/opus' }

function sample(rows, book, now, extra = {}) {
  return foldNetworkSample(rows, book, {
    now,
    connectionState: 'connected',
    iceState: 'connected',
    hidden: false,
    playbackBlocked: false,
    ...extra
  })
}

function pathRows(id, rtt) {
  return [transport(id), pair(id, rtt), local(id, 'host'), remote(id, 'host'), codec]
}

test('uses the selected candidate pair, not another succeeded pair', () => {
  const rows = [
    transport('good'),
    pair('bad', 0.4, { nominated: true }),
    local('bad', 'relay'),
    remote('bad', 'relay'),
    pair('good', 0.03),
    local('good', 'host'),
    remote('good', 'host'),
    codec
  ]
  const view = sample(rows, emptyNetworkBook(), 1000)
  assert.equal(view.rttMs, 30)
  assert.equal(view.pathType, 'host')
  assert.equal(view.pathSource, 'selectedCandidatePairId')
  assert.match(view.explain, /SFU/)
})

test('a selected id that is missing does not fall back to some other pair', () => {
  const rows = [
    transport('gone'),
    pair('other', 0.01, { nominated: true, selected: true }),
    local('other', 'srflx'),
    remote('other', 'srflx')
  ]
  const view = sample(rows, emptyNetworkBook(), 1000)
  assert.equal(view.rttMs, null)
  assert.equal(view.pathSource, 'missing')
  assert.notEqual(view.pill, '良好')
})

test('without a transport selection, pair.selected is the legacy fallback', () => {
  const rows = [pair('old', 0.05, { selected: true }), local('old', 'srflx'), remote('old', 'srflx')]
  const view = sample(rows, emptyNetworkBook(), 1000)
  assert.equal(view.rttMs, 50)
  assert.equal(view.pathSource, 'pair.selected')
  assert.equal(view.pathType, 'srflx')
})

test('the first sample is a baseline, not zero loss', () => {
  const view = sample([...pathRows('p', 0.04), audio('a', 100, 0, 8000)], emptyNetworkBook(), 1000)
  assert.equal(view.lossPct, null)
  assert.equal(view.audioKbps, null)
  assert.equal(view.label, '测量中')
  assert.notEqual(view.pill, '良好')
})

test('two normal samples stay connected', () => {
  let view = sample([...pathRows('p', 0.04), audio('a', 100, 0, 1000)], emptyNetworkBook(), 1000)
  view = sample([...pathRows('p', 0.04), audio('a', 160, 0, 7000)], view.book, 2000)
  assert.equal(view.lossPct, 0)
  assert.equal(view.label, '已连接')
  assert.equal(view.pill, '良好')
  assert.equal(view.audioCodec, 'OPUS')
  view = sample([...pathRows('p', 0.04), audio('a', 220, 0, 13000)], view.book, 3000)
  assert.equal(view.label, '已连接')
  assert.equal(view.pill, '良好')
})

test('one bad sample does not escalate and the second does', () => {
  let view = sample([...pathRows('p', 0.04), audio('a', 100, 0, 1000)], emptyNetworkBook(), 1000)
  view = sample([...pathRows('p', 0.04), audio('a', 160, 0, 7000)], view.book, 2000)
  assert.equal(view.label, '已连接')
  view = sample([...pathRows('p', 0.5), audio('a', 220, 0, 13000)], view.book, 3000)
  assert.equal(view.label, '已连接')
  assert.notEqual(view.phase, 'unstable')
  view = sample([...pathRows('p', 0.5), audio('a', 280, 0, 19000)], view.book, 4000)
  assert.equal(view.label, '网络不稳')
  assert.equal(view.phase, 'unstable')
  assert.equal(view.pill, '较差')
})

test('recovery takes two good samples', () => {
  let view = sample([...pathRows('p', 0.04), audio('a', 100, 0, 1000)], emptyNetworkBook(), 1000)
  view = sample([...pathRows('p', 0.5), audio('a', 110, 40, 2000)], view.book, 2000)
  view = sample([...pathRows('p', 0.5), audio('a', 120, 80, 3000)], view.book, 3000)
  assert.equal(view.label, '网络不稳')
  view = sample([...pathRows('p', 0.04), audio('a', 180, 80, 9000)], view.book, 4000)
  assert.equal(view.label, '网络不稳')
  view = sample([...pathRows('p', 0.04), audio('a', 240, 80, 15000)], view.book, 5000)
  assert.equal(view.label, '已连接')
  assert.equal(view.pill, '良好')
})

test('a new stats id is not diffed against the previous track', () => {
  let view = sample([...pathRows('p', 0.04), audio('old', 5000, 0, 900000)], emptyNetworkBook(), 1000)
  view = sample([...pathRows('p', 0.04), audio('old', 5060, 0, 906000)], view.book, 2000)
  assert.equal(view.label, '已连接')
  view = sample([...pathRows('p', 0.04), audio('new', 20, 0, 2000, { ssrc: 99 })], view.book, 3000)
  assert.equal(view.lossPct, null)
  assert.notEqual(view.label, '网络不稳')
  assert.equal(view.label, '测量中')
})

test('a counter that goes backwards is a reset, not loss', () => {
  let view = sample([...pathRows('p', 0.04), audio('a', 500, 0, 50000)], emptyNetworkBook(), 1000)
  view = sample([...pathRows('p', 0.04), audio('a', 10, 0, 1000)], view.book, 2000)
  assert.equal(view.lossPct, null)
  assert.notEqual(view.label, '网络不稳')
})

test('active audio is aggregated by stats id and the worst stream is marked', () => {
  let view = sample([
    ...pathRows('p', 0.04),
    audio('good', 1000, 0, 100000, { ssrc: 1 }),
    audio('bad', 1000, 50, 100000, { ssrc: 2, jitter: 0.04 }),
    audio('idle', 8000, 400, 800000, { ssrc: 3 })
  ], emptyNetworkBook(), 1000)
  view = sample([
    ...pathRows('p', 0.04),
    audio('good', 1100, 0, 110000, { ssrc: 1 }),
    audio('bad', 1010, 60, 101000, { ssrc: 2, jitter: 0.04 }),
    audio('idle', 8000, 400, 800000, { ssrc: 3 })
  ], view.book, 2000)
  assert.equal(view.worst.id, 'bad')
  assert.ok(Math.abs(view.lossPct - (10 / 120) * 100) < 0.1)
  assert.notEqual(view.phase, 'unstable')
  view = sample([
    ...pathRows('p', 0.04),
    audio('good', 1200, 0, 120000, { ssrc: 1 }),
    audio('bad', 1020, 70, 102000, { ssrc: 2, jitter: 0.04 }),
    audio('idle', 8000, 400, 800000, { ssrc: 3 })
  ], view.book, 3000)
  assert.equal(view.label, '网络不稳')
  assert.equal(view.worst.id, 'bad')
})

test('missing round-trip time is not treated as zero', () => {
  let view = sample([audio('a', 100, 0, 1000), codec], emptyNetworkBook(), 1000)
  view = sample([audio('a', 160, 0, 7000), codec], view.book, 2000)
  assert.equal(view.rttMs, null)
  assert.equal(view.lossPct, 0)
  assert.notEqual(view.pill, '良好')
  assert.equal(view.label, '测量中')
})

test('a hidden page does not turn the gap into loss', () => {
  let view = sample([...pathRows('p', 0.04), audio('a', 100, 0, 1000)], emptyNetworkBook(), 1000)
  view = foldNetworkSample(
    [...pathRows('p', 0.04), audio('a', 90000, 0, 9000000)],
    view.book,
    { now: 4000, connectionState: 'connected', iceState: 'connected', hidden: true, playbackBlocked: false }
  )
  assert.equal(view.label, '已转入后台')
  assert.equal(view.phase, 'background')
  view = sample([...pathRows('p', 0.04), audio('a', 90100, 0, 9010000)], view.book, 5000)
  assert.equal(view.lossPct, null)
  assert.equal(view.label, '测量中')
})

test('a sample more than five seconds later is a gap', () => {
  let view = sample([...pathRows('p', 0.04), audio('a', 100, 0, 1000)], emptyNetworkBook(), 1000)
  view = sample([...pathRows('p', 0.04), audio('a', 160, 0, 7000)], view.book, 2000)
  assert.equal(view.label, '已连接')
  view = sample([...pathRows('p', 0.5), audio('a', 50000, 2000, 5000000)], view.book, 12000)
  assert.equal(view.lossPct, null)
  assert.notEqual(view.label, '网络不稳')
})

test('reconnect clears the baseline', () => {
  let view = sample([...pathRows('p', 0.04), audio('a', 400, 0, 40000)], emptyNetworkBook(), 1000)
  view = foldNetworkSample([...pathRows('p', 0.04), audio('a', 10, 0, 1000)], view.book, {
    now: 2000, connectionState: 'disconnected', iceState: 'disconnected', hidden: false, playbackBlocked: false
  })
  assert.equal(view.label, '正在重连')
  view = sample([...pathRows('p', 0.04), audio('a', 12, 0, 1200)], view.book, 3000)
  assert.equal(view.lossPct, null)
  assert.equal(view.label, '测量中')
})

test('blocked playback is not called packet loss', () => {
  let view = sample([...pathRows('p', 0.04), audio('a', 100, 0, 1000)], emptyNetworkBook(), 1000)
  view = sample([...pathRows('p', 0.04), audio('a', 160, 0, 7000)], view.book, 2000, { playbackBlocked: true })
  assert.equal(view.lossPct, 0)
  assert.equal(view.label, '播放受限')
  assert.equal(view.phase, 'playback-blocked')
  assert.match(view.explain, /不是网络/)
})

test('a poor link stays visible while playback is blocked', () => {
  let view = sample([...pathRows('p', 0.5), audio('a', 100, 0, 1000)], emptyNetworkBook(), 1000)
  view = sample([...pathRows('p', 0.5), audio('a', 110, 30, 2000)], view.book, 2000)
  view = sample([...pathRows('p', 0.5), audio('a', 120, 60, 3000)], view.book, 3000, { playbackBlocked: true })
  assert.equal(view.label, '网络不稳')
  assert.match(view.explain, /播放/)
})

test('connecting and failed keep their own labels', () => {
  const joining = foldNetworkSample([], emptyNetworkBook(), {
    now: 1, connectionState: 'connecting', iceState: 'checking', hidden: false, playbackBlocked: false
  })
  assert.equal(joining.label, '正在加入')
  const failed = foldNetworkSample([], emptyNetworkBook(), {
    now: 1, connectionState: 'failed', iceState: 'failed', hidden: false, playbackBlocked: false
  })
  assert.equal(failed.label, '连接失败')
})

test('shared video shows the actual send and decode rates independently', () => {
  const out = { type: 'outbound-rtp', kind: 'video', id: 'out', framesSent: 12, frameWidth: 2560, frameHeight: 1600 }
  const rx = { type: 'inbound-rtp', kind: 'video', id: 'rx', framesDecoded: 20, frameWidth: 1920, frameHeight: 1080 }
  const first = sample([out, rx], emptyNetworkBook(), 1000)
  assert.deepEqual(first.share, {})
  const next = sample([{ ...out, framesSent: 57 }, { ...rx, framesDecoded: 50 }], first.book, 2500)
  assert.deepEqual(next.share, {
    sent: { width: 2560, height: 1600, fps: 30 },
    received: { width: 1920, height: 1080, fps: 20 }
  })
})

test('shared video readings expire on idle, counter reset, new track or background gap', () => {
  const v = { type: 'inbound-rtp', kind: 'video', id: 'a', framesDecoded: 100, frameWidth: 2560, frameHeight: 1440 }
  const first = sample([v], emptyNetworkBook(), 1000)
  const active = sample([{ ...v, framesDecoded: 130 }], first.book, 2000)
  for (const [delta, at] of [[{ framesDecoded:130 },3000],[{},3000],[{ id:'b', framesDecoded:160 },3000],[{ framesDecoded:160 },11000]]) {
    assert.deepEqual(sample([{ ...v,...delta }], active.book, at).share, {})
  }
})
