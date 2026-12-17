import test from 'node:test'
import assert from 'node:assert/strict'
import { resolveTurn, remoteTrackId, pairing, packRecording } from '../src/utils/local-notes.js'

function room() {
  const track = { id: 'chrome-receiver', enabled: true, readyState: 'live', muted: false }
  const pc = {
    get remoteDescription() { return this.pendingRemoteDescription || this.currentRemoteDescription },
    currentRemoteDescription: { sdp: 'v=0\r\nm=audio 9 RTP/AVP 111\r\na=mid:1\r\na=msid:b b-99\r\na=ssrc:72 msid:b b-99\r\n' },
    getTransceivers: () => [{ mid: '1', currentDirection: 'recvonly', receiver: { track } }]
  }
  return {
    pc, localId: 1, localPeer: 'a', sender: { track: { ...track, id: 'self' } },
    floor: { mode: 'hosted', floorGen: 2, mediaApplied: true, floorParticipantId: 2, you: { participantId: 1, host: true, holdsFloor: false } },
    streams: { b: { id: 'b', getAudioTracks: () => [track] } },
    peers: [{ userId: 'b', participantId: 2 }],
    members: [1, 2].map(id => ({ id, displayName: '同名', state: 'CONNECTED' }))
  }
}

test('the wire token and browser-generated track id can differ', () => {
  const r = room()
  const { meta } = resolveTurn(r)
  assert.deepEqual([meta.participantId, meta.trackId, meta.receiverTrackId], [2, 'b-99', 'chrome-receiver'])
  assert.equal(remoteTrackId(r.pc, 'b', { ...r.streams.b.getAudioTracks()[0] }), null)
  r.floor = { ...r.floor, floorGen: 3, floorParticipantId: 1, you: { participantId: 1, host: true, holdsFloor: true } }
  assert.equal(resolveTurn(r).meta.trackId, 'self')
  r.sender.track.enabled = false
  assert.equal(resolveTurn(r), null)
})

for (const [name, change] of Object.entries({
  otherSession: r => { r.floor.you.participantId = 9 },
  retiredHost: r => { r.floor.you.host = false },
  offline: r => { r.members[1].state = 'DISCONNECTED' },
  duplicate: r => r.peers.push({ userId: 'c', participantId: 2 }),
  missing: r => { delete r.peers[0].participantId },
  unsynced: r => { delete r.floor.mediaApplied },
  muted: r => { r.streams.b.getAudioTracks()[0].muted = true },
  mixed: r => { r.streams.b.getAudioTracks = () => [{}, {}] },
  mismatch: r => { r.streams.b.id = 'c' },
  old: r => { r.pc.remoteDescription.sdp = r.pc.remoteDescription.sdp.replace('a=mid:1', 'a=mid:2') },
  conflicting: r => { r.pc.remoteDescription.sdp += 'a=msid:c c-101\r\n' },
  open: r => { r.floor.mode = 'open' }
})) test('exclude ' + name, () => {
  const r = room()
  change(r)
  assert.equal(resolveTurn(r), null)
})

test('the pairing field cannot choose a different machine or arbitrary URL', () => {
  for (const code of ['https://example.org', '22.' + 'x'.repeat(32), '65536.' + 'x'.repeat(32)]) {
    assert.throws(() => pairing(code))
  }
})

test('packaging preserves the sample clock, turn boundaries and checksum', async () => {
  const turns = [{ first: 0, end: 3 }]
  const pcm = new Int16Array([1, -1, 3])
  const { body, pcmSha256 } = await packRecording(pcm, turns, 'a')
  const view = new DataView(await body.arrayBuffer())
  const n = view.getUint32(0, true)
  const header = JSON.parse(new TextDecoder().decode(view.buffer.slice(4, 4 + n)))
  assert.deepEqual(header.turns, turns)
  assert.equal(header.pcmSha256, pcmSha256)
  assert.deepEqual(new Int16Array(view.buffer.slice(4 + n)), pcm)
})

test('an offer can change the wire token before the live receiver changes', () => {
  const r = room()
  const { pc } = r
  const { sdp } = pc.currentRemoteDescription
  pc.pendingRemoteDescription = { sdp: sdp.replaceAll('b-99', 'b-100') }
  assert.equal(resolveTurn(r), null)
  pc.pendingRemoteDescription = null // rollback
  assert.equal(resolveTurn(r).meta.trackId, 'b-99')
  pc.pendingRemoteDescription = { sdp: sdp + 'm=video 9 RTP/AVP 96\r\na=mid:2\r\n' }
  assert.equal(resolveTurn(r).meta.trackId, 'b-99')
  pc.pendingRemoteDescription = { sdp: sdp + 'a=inactive\r\n' }
  assert.equal(resolveTurn(r), null)
  pc.pendingRemoteDescription = { sdp }
  pc.currentRemoteDescription = null
  assert.equal(resolveTurn(r), null)
})

test('only the negotiated receiving direction supplies a recording source', () => {
  const r = room()
  const t = r.pc.getTransceivers()[0]
  r.pc.getTransceivers = () => [t]
  for (const direction of [null, 'sendonly', 'inactive', 'stopped']) {
    t.currentDirection = direction
    assert.equal(resolveTurn(r), null)
  }
  t.currentDirection = 'sendrecv'
  assert.equal(resolveTurn(r).meta.trackId, 'b-99')
  r.pc.currentRemoteDescription.sdp = r.pc.currentRemoteDescription.sdp.replace('audio 9', 'audio 0')
  assert.equal(resolveTurn(r), null)
})

test('identical PCM under distinct grants has distinct capture receipts', async () => {
  const pcm = new Int16Array([10, 30])
  const a = await packRecording(pcm, [{ floorGen: 1 }], 'a')
  const b = await packRecording(pcm, [{ floorGen: 3 }], 'a')
  assert.equal(a.pcmSha256, b.pcmSha256)
  assert.notEqual(a.captureSha256, b.captureSha256)
})

test('grant confirmation is bounded and cannot restart after cancellation', async () => {
  const { retryNotesSync } = await import('../src/utils/local-notes.js')
  const queue = new Set()
  const clock = {
    setTimeout(fn) { queue.add(fn); return fn },
    clearTimeout(fn) { queue.delete(fn) }
  }
  const tick = () => {
    const [fn] = queue
    queue.delete(fn)
    return fn()
  }
  let calls = 0
  retryNotesSync(() => calls++, clock)
  for (let i = 0; i < 5; i++) await tick()
  assert.equal(calls, 5)
  assert.equal(queue.size, 0)
  let resolve
  const cancel = retryNotesSync(() => new Promise(r => { resolve = r }), clock)
  const busy = tick()
  cancel()
  resolve()
  await busy
  assert.equal(queue.size, 0)
  retryNotesSync(() => calls++, clock)()
  assert.equal(queue.size, 0)
})

import { turnBuffer, transcriptionQueue, fingerprint } from '../src/utils/local-notes.js'

test('one hour of PCM and 720 turns preserve every frame with a bounded window', () => {
  let count = 0, frames = 0
  const b = turnBuffer(({ first, pcm, meta }) => {
    assert.equal(first, frames)
    assert.equal(meta.floorGen, count++)
    assert.equal(pcm.length, 80000)
    frames += pcm.length
  })
  const samples = new Int16Array(128).fill(150)
  for (let turn = 0; turn < 720; turn++) {
    const source = { floorGen: turn }
    for (let i = 0; i < 625; i++) b.push(turn * 80000 + i * 128, samples, source)
  }
  b.flush()
  assert.equal(count, 720)
  assert.equal(frames, 16000 * 3600)
})

test('avoid the 25s word when a pause exists, mark both sides of a forced split', () => {
  for (const pause of [true, false]) {
    const slices = []
    const buffer = turnBuffer(p => slices.push([p.pcm.length, p.boundary]))
    const source = {}
    for (let i = 0; i < 3750; i++) {
      const silent = pause && i >= 2625 && i < 2670
      buffer.push(i*128, new Int16Array(128).fill(silent ? 0 : 800), source)
    }
    buffer.flush()
    assert.equal(slices.length, 2)
    assert.equal(slices[0][0] + slices[1][0], 480000)
    assert.equal(slices[0][0] < 25*16000, pause)
    assert.deepEqual(slices.map(x => x[1]), [!pause, !pause])
  }
})

test('late recognition cannot reinstate a cancelled transcript', async () => {
  const ctrl = new AbortController()
  const part = { first: 0, pcm: new Int16Array(16000).fill(40), meta: resolveTurn(room()).meta }
  const queue = transcriptionQueue(async (path, body) => {
    assert.equal(path, '/transcribe')
    ctrl.abort()
    return { captureSha256: await fingerprint(await body.arrayBuffer()), rows: [] }
  }, 'a', ctrl.signal)
  queue.append(part)
  assert.deepEqual(await queue.finish(17000), [])
  assert.equal(part.pcm.some(Boolean), false)
})

test('mislabeled local replies become explicit gaps even with the correct digest', async () => {
  const ctrl = new AbortController()
  const part = { first: 0, pcm: new Int16Array(16000).fill(40), meta: resolveTurn(room()).meta }
  const queue = transcriptionQueue(async (_, body) => ({
    captureSha256: await fingerprint(await body.arrayBuffer()),
    rows: [{ ...part.meta, participantId: 1, speaker: '同名（#1）', firstFrame: 0, endFrame: 16000, kind: 'segment', text: '错人' }]
  }), 'a', ctrl.signal)
  queue.append(part)
  const rows = await queue.finish(16000)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].kind, 'gap')
})

test('overload marks the dropped samples and abort zeroes queued buffers immediately', async () => {
  const ctrl = new AbortController()
  const queue = transcriptionQueue(async () => { throw Error('offline') }, 'a', ctrl.signal)
  const meta = resolveTurn(room()).meta
  const samples = Array.from({length: 5}, () => new Int16Array(25 * 16000).fill(30))
  samples.forEach((pcm,i) => queue.append({ first: i * pcm.length, pcm, meta }))
  assert.ok(samples[2][0])
  assert.equal(samples[3][0],0)
  ctrl.abort()
  assert.ok(samples.every(pcm => !pcm.some(Boolean)))
  assert.deepEqual(await queue.finish(5*400000),[])
  const full = transcriptionQueue(async () => { throw Error('offline') }, 'a', new AbortController().signal)
  samples.forEach((pcm,i) => full.append({ first: i * pcm.length, pcm, meta }))
  const rows = await full.finish(5*400000)
  assert.equal(rows.filter(r => r.text.includes('积压')).length,2)
  assert.equal(rows.reduce((n,r) => n+r.endFrame-r.firstFrame,0),5*400000)
})

test('pending audio and missing durations are observable before finish', async () => {
  const ctrl = new AbortController()
  const updates = []
  let resolve
  const queue = transcriptionQueue(() => new Promise(r => { resolve = r }), 'a', ctrl.signal, state => updates.push(state))
  const meta = resolveTurn(room()).meta
  for (let i=0;i<4;i++) queue.append({ first:i*400000, pcm:new Int16Array(400000).fill(30),meta })
  assert.deepEqual(updates.at(-1),{seconds:75, count:3, lostSeconds:25})
  ctrl.abort()
  assert.deepEqual(updates.at(-1),{seconds:0,count:0,lostSeconds:0})
  resolve?.({})
  await queue.finish(1600000)
  assert.deepEqual(updates.at(-1),{seconds:0,count:0,lostSeconds:0})
})

test('a stalled local request times out and later turns still complete', async () => {
  const ctrl = new AbortController()
  const meta = resolveTurn(room()).meta
  let calls=0
  const queue = transcriptionQueue(async (path,body,signal) => {
    if (++calls === 1) return new Promise((_,reject) => signal.addEventListener('abort',reject,{once:true}))
    return {captureSha256:await fingerprint(await body.arrayBuffer()), rows:[
      {kind:'gap',speaker:'',text:'无信号',firstFrame:0,endFrame:16000}
    ]}
  },'a',ctrl.signal,()=>{},30)
  for(let i=0;i<2;i++) queue.append({first:i*16000,pcm:new Int16Array(16000).fill(15),meta})
  const rows=await queue.finish(32000)
  assert.equal(calls,2)
  assert.match(rows[0].text,/超时/)
  assert.equal(rows[1].text,'无信号')
})

test('GPU busy retry reuses the exact original, respects cancellation, never repeats a save', async t => {
  const send = pairing('38147.' + 'A'.repeat(32))
  const body = new Uint8Array([1, 2, 3, 4, 5])
  let calls = 0
  const fetch = t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(init.body, body)
    calls++
    return calls === 2 ? Response.json({ ok: true }) : new Response(null, { status: 409 })
  })
  const ctrl = new AbortController()
  assert.deepEqual(await send('/translate', body, ctrl.signal), { ok: true })
  await assert.rejects(send('/minutes', body, ctrl.signal), /上一项/)
  const retry = send('/transcribe', body, ctrl.signal)
  setTimeout(() => ctrl.abort(), 5)
  await assert.rejects(retry, { name: 'AbortError' })
  assert.equal(fetch.mock.callCount(), 4)
})

import { openTurns } from '../src/utils/local-notes.js'
import { decode, features } from '../src/captions/sense.js'
import { checkedTranslation, translationUnits } from '../src/captions/text.js'
import { confirmedPrefix } from '../src/utils/live-captions.js'

test('open discussions preserve two independent same-name microphone identities', () => {
  const r = room()
  r.floor.mode = 'open'
  const entries = openTurns(r)
  assert.deepEqual(entries.map(t => [t.meta.participantId, t.meta.trackId]), [[1,'self'], [2,'b-99']])
  r.peers[0].muted = true
  assert.equal(openTurns(r).length, 1)
  r.floor.you.host = false
  assert.deepEqual(openTurns(r), [])
})

test('a faster overlapping speaker can finish first without losing the other transcript', async () => {
  const r = room()
  r.floor.mode = 'open'
  const [a,b] = openTurns(r)
  const ctrl = new AbortController()
  const send = { recognize: async pcm => String(pcm[0]) }
  const queue = transcriptionQueue(send, 'a', ctrl.signal, undefined, 1000, {update(){}})
  queue.append({ first: 4000, pcm: new Int16Array(6000).fill(201), meta:b.meta })
  queue.append({ first: 0, pcm: new Int16Array(16000).fill(100), meta:a.meta })
  const rows = await queue.finish(16000)
  assert.deepEqual(rows.map(r=>[r.participantId,r.text]), [[1,'100'],[2,'201']])
  assert.equal(confirmedPrefix(rows[0],{...rows[0], participantId:2}), '')
  ctrl.abort()
})

test('signed PCM frames and repeated CTC labels with blanks', () => {
  const frames = features(new Int16Array(16000), {mean: new Float32Array(560),scale: new Float32Array(560).fill(1)})
  assert.equal(frames.length, 17 * 560)
  assert.ok(frames.every(Number.isFinite))
  const labels = [2,1,2,1,1,1,0,1,2]
  assert.equal(decode(labels.flatMap(i=>[0,1,2].map(j=>Number(j===i))),['','好','▁yes']), '好好 yes')
})

test('preserve negative imperatives and flag suspicious translations', () => {
  assert.deepEqual(translationUnits('预算尚未批准先别发。'),['预算尚未批准。','先别发。'])
  assert.throws(()=>checkedTranslation('不签', 'no, no, no, no, no, no, no, no, ', 'en'))
  assert.deepEqual(checkedTranslation('do not pay 200', '不要支付20', 'zh').alerts,['数字','否定或条件'])
})

test('lobby checks for both translations, never fetches weights on page load, and detects evicted blocks', async () => {
  const { hasCaptionFiles } = await import('../src/captions/cache.js')
  const present = []
  let queries = 0
  const storage = { has: async () => present.length > 0, open: async () => ({
    keys: async () => present.map(key => ({ url: 'https://example.org/captions-v1/' + (key.endsWith('.wasm') ? key : key + '.bin') })),
  }) }
  const request = async path => {
    assert.equal(path, '/captions-v1/manifest.json')
    queries++
    return { ok: true, json: async () => ({
      'voice.onnx': { parts: [['voice']] },
      'Xenova/opus-mt-zh-en/config.json': { parts: [['a']] },
      'Xenova/opus-mt-en-zh/config.json': { parts: [['b'], ['c']] },
    }) }
  }
  assert.equal(await hasCaptionFiles(storage, request), false)
  assert.equal(queries, 0)
  present.push('a', 'b', 'voice')
  assert.equal(await hasCaptionFiles(storage, request), false)
  present.push('c')
  assert.equal(await hasCaptionFiles(storage, request), false)
  present.push('ort-wasm-simd-threaded.wasm')
  assert.equal(await hasCaptionFiles(storage, request), true)
  present.pop()
  assert.equal(await hasCaptionFiles(storage, request), false)
})


test('an invalid runtime is evicted and a failed replacement is never stored', async () => {
  const { loadRuntime, wasmPath } = await import('../src/captions/runtime.js')
  const removed = [], stored = []
  const cache = { match: async () => new Response('not wasm'), delete: async p => removed.push(p), put: async p => stored.push(p) }
  await assert.rejects(loadRuntime(cache, async () => new Response('truncated')), /不完整/)
  assert.deepEqual(removed, [wasmPath])
  assert.deepEqual(stored, [])
})

import { approvedTurns } from '../src/utils/local-notes.js'

test('a meeting transcript accepts only current participant and peer pairs, even with identical names', () => {
  const r = room()
  r.floor.mode = 'open'
  const both = openTurns(r)
  const state = { owner: true, state: 'active', received: 100, allowed: { a: 1 } }
  assert.equal(both.length, 2)
  assert.deepEqual(approvedTurns(both, state, 110), [both[0]])
  state.allowed.b = 2
  assert.deepEqual(approvedTurns(both, state, 110), both)
  assert.deepEqual(approvedTurns(both, state, 9100), [])
  state.allowed.b = 3
  assert.deepEqual(approvedTurns(both, state, 110), [both[0]])
  assert.deepEqual(approvedTurns(both, { ...state, owner: false }, 110), [])
})

test('personal caption tracks do not require host privileges, in both room modes', () => {
  const r = room()
  r.floor.you.host = false
  assert.equal(resolveTurn(r), null)
  assert.equal(resolveTurn({ ...r, personal: true }).meta.peerId, 'b')
  r.floor.mode = 'open'
  assert.deepEqual(openTurns(r), [])
  assert.deepEqual(openTurns({ ...r, personal: true }).map(t => t.meta.peerId), ['a', 'b'])
})
