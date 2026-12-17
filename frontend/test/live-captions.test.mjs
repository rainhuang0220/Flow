import assert from 'node:assert/strict'
import test from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { retryMissingTranslations, liveCaptions, liveBuffer, confirmedPrefix, transcriptText } from '../src/utils/live-captions.js'
import { transcriptionQueue, fingerprint } from '../src/utils/local-notes.js'

const meta = { participantId: 1, displayName: 'A', peerId: 'a', trackId: 'm', floorGen: 1 }
const segment = { kind: 'segment', text: 'send the revised budget', id: 's1', speaker: 'A（#1）',
  startMs: 0, endMs: 1000, firstFrame: 0, endFrame: 16000, ...meta }
const response = async (body, text = '提交修订后的预算') => ({
  textSha256: await fingerprint(body), text, target: 'zh', alerts: []
})

test('only the common complete words are translated and previous windows cannot contribute', () => {
  assert.equal(confirmedPrefix({ ...segment, text: 'Send the review' }, segment), 'send the')
  assert.equal(confirmedPrefix({ ...segment, firstFrame: 1 }, segment), '')
  assert.equal(confirmedPrefix({ ...segment, text: '预算八千' }, { ...segment, text: '预算八万' }), '预算八')
  assert.equal(confirmedPrefix({ ...segment, text: 'do' }, { ...segment, text: "don't sign" }), '')
})

test('a new turn, lost frames and a forced cut finalize once with no overlapping source audio', () => {
  const events = []
  const buf = liveBuffer(r => events.push(r))
  const other = { ...meta, floorGen: 2 }
  for (let i = 0; i < 2000; i++) {
    buf.push(i * 128 + (i >= 1800 ? 512 : 0), new Int16Array(128).fill(i < 1600 ? 100 : 220), i < 1600 ? meta : other)
  }
  buf.flush()
  const finals = events.filter(r => !r.partial)
  assert.deepEqual(finals.map(r => [r.first, r.pcm.length, r.boundary]), [
    [0, 192000, true], [192000, 12800, true], [204800, 25600, false], [230912, 25600, false]
  ])
  assert.ok(events.some(r => r.partial && r.pcm.length < 16000))
  for (const {pcm, meta: source} of events) assert(pcm.every(x => x === (source === meta ? 100 : 220)))
})

test('an audible pause closes a live window well before the historical 20 second minimum', () => {
  const finals = []
  const buf = liveBuffer(r => { if (!r.partial) finals.push(r) })
  for (let i = 0; i < 250; i++) buf.push(i * 128, new Int16Array(128).fill(i < 125 ? 100 : 0), meta)
  assert.equal(finals.length, 1)
  assert.equal(finals[0].pcm.length, 27520)
  buf.discard()
  buf.flush()
  assert.equal(finals.length, 1)
})

test('late provisional translation cannot replace the final and the journal has only one original', async () => {
  let release
  const visible = [], inputs = []
  const signal = new AbortController().signal
  const send = async (path, body) => {
    assert.equal(path, '/translate')
    const {text} = JSON.parse(new TextDecoder().decode(body))
    inputs.push(text)
    if (inputs.length === 1) await new Promise(r => { release = r })
    return response(body, inputs.length === 1 ? '旧译' : '提交预算')
  }
  const live = liveCaptions(send, signal, 'auto', fingerprint, rows => visible.push(rows))
  live.update({ ...segment, text: 'send the review' }, true)
  live.update(segment, true)
  while (!release) await sleep(1)
  live.update(segment, false)
  release()
  const map = await live.finish()
  assert.deepEqual(inputs, ['send the', segment.text])
  assert.equal(map.size, 1)
  assert.equal(map.get('s1').text, '提交预算')
  assert.equal(visible.at(-1)[0].text, segment.text)
  assert(!JSON.stringify(visible).includes('旧译'))
})

test('source-only mode never sends a text request, even for speech in a different language', async () => {
  let calls = 0
  const live = liveCaptions(() => { calls++ }, new AbortController().signal, '', fingerprint, () => {})
  for (const partial of [true, true, false]) live.update(segment, partial)
  assert.equal((await live.finish()).size, 0)
  assert.equal(calls, 0)
})

test('revoking the session erases the view and ignores a late local response', async () => {
  const ctrl = new AbortController()
  const views = []
  let release
  const live = liveCaptions(async (_, body) => {
    await new Promise(r => { release = r })
    return response(body)
  }, ctrl.signal, 'auto', fingerprint, rows => views.push(rows))
  live.update(segment, false)
  while (!release) await sleep(1)
  ctrl.abort()
  release()
  assert.equal((await live.finish()).size, 0)
  assert.deepEqual(views.at(-1), [])
})

test('malformed, swapped, failed and timed-out translations preserve the original', async () => {
  for (const handler of [
    async () => { throw Error() },
    async () => ({ ...await response(new Uint8Array([1])) }),
    async (_, b) => ({ ...await response(b), text: ' ' }),
    async (_, b) => ({ ...await response(b), target: 'en' }),
    (_, b, signal) => new Promise((_, reject) => signal.addEventListener('abort', reject))
  ]) {
    let visible
    const live = liveCaptions(handler, new AbortController().signal, 'zh', fingerprint, rows => { visible = rows }, 50)
    live.update(segment, false)
    assert.equal((await live.finish()).get('s1').failed, true)
    assert.equal(visible[0].text, segment.text)
  }
})

test('partial and final replies are bound to distinct receipts, never duplicate the same PCM', async () => {
  const seen = []
  let resolve
  const pending = new Promise(r => { resolve = r })
  const signal = new AbortController().signal
  const q = transcriptionQueue(async (_, body) => {
    const captureSha256 = await fingerprint(await body.arrayBuffer())
    seen.push(captureSha256)
    resolve()
    return {captureSha256, rows: [segment]}
  }, 'a', signal, () => {}, 1000, { update() {} })
  const part = partial => ({ first: 0, pcm: new Int16Array(16000).fill(50), meta, partial })
  q.append(part(true))
  await pending
  q.append(part(false))
  const rows = await q.finish(16000)
  assert.equal(seen.length, 2)
  assert.notEqual(seen[0], seen[1])
  assert.equal(rows.length, 1)
  assert.equal(rows[0].text, segment.text)
})

test('plain and bilingual text exports retain original, corrections, gaps and risk labels', () => {
  const rows = [{ ...segment, correction: 'send the updated budget',
    translation: { target: 'zh', text: '提交预算', alerts: ['币种变化'] } },
    { kind: 'gap', text: '没有音轨', startMs: 1000, endMs: 2000 }]
  const src = transcriptText(rows)
  assert(!src.includes('提交预算'))
  const both = transcriptText(rows, true)
  for (const value of [segment.speaker, segment.text, rows[0].correction, '没有音轨', '00:00:01.000']) {
    assert(src.includes(value) && both.includes(value))
  }
  assert.match(both, /提交预算.*\n.*币种变化/)
})

test('a revised translation stays separate from both the raw text and the first translation', () => {
  const row = { ...segment, correction: 'submit by Monday',
    translation: { target: 'zh', text: '提交修订预算', alerts: [] },
    correctedTranslation: { target: 'zh', text: '请在周一前提交', alerts: ['核对日期'] } }
  const plain = transcriptText([row])
  assert(plain.includes(row.text) && plain.includes(row.correction))
  assert(!plain.includes('提交'))
  const both = transcriptText([row], true)
  assert(both.includes(row.translation.text))
  assert(both.includes('〔校对稿译文〕请在周一前提交'))
  assert(both.includes('〔请复核〕核对日期'))
  assert(!transcriptText([{ ...row, correction: undefined }], true).includes('周一'))
})

test('one stop deadline covers the entire translation backlog, retaining every original', async () => {
  let calls = 0
  const live = liveCaptions((path, body, signal) => {
    calls++
    return new Promise((_, reject) => signal.addEventListener('abort', reject))
  }, new AbortController().signal, 'auto', fingerprint, () => {}, 75)
  for (let i = 0; i < 40; i++) live.update({ ...segment, id: 's' + i }, false)
  const result = await live.finish()
  assert.equal(result.size, 40)
  assert([...result.values()].every(r => r.failed))
  assert(calls <= 2)
})

test('one live stop deadline preserves earlier text and reports every stalled audio window', async () => {
  let calls = 0
  const send = async (_, body, signal) => {
    if (++calls === 1) return { captureSha256: await fingerprint(await body.arrayBuffer()), rows: [segment] }
    return new Promise((_, reject) => signal.addEventListener('abort', reject))
  }
  const queue = transcriptionQueue(send, 'a', new AbortController().signal, () => {}, 120, { update() {} })
  const parts = Array.from({length: 5}, (_, i) => ({ first: i * 16000, pcm: new Int16Array(16000).fill(18), meta }))
  parts.forEach(queue.append)
  const rows = await queue.finish(80000)
  assert.equal(calls, 2)
  assert.equal(rows[0].text, segment.text)
  assert.deepEqual(rows.slice(1).map(r => [r.kind, r.startMs, r.endMs]), [
    ['gap',1000,2000], ['gap',2000,3000], ['gap',3000,4000], ['gap',4000,5000]
  ])
  assert(parts.every(r => r.pcm.every(x => x === 0)))
})

test('a pause over a steady noise floor splits speech without erasing quiet frames', () => {
  const finals = []
  const buf = liveBuffer(r => { if (!r.partial) finals.push(r) })
  const expected = new Int16Array(810 * 128)
  for (let i = 0; i < 810; i++) {
    const level = (i < 625 && i % 5 === 1) || (i >= 640 && i < 680) ? 120 : 1900
    const frame = new Int16Array(128).fill(level)
    expected.set(frame, i * 128)
    buf.push(i * 128, frame, meta)
  }
  buf.flush()
  assert.equal(finals.length, 2)
  assert.equal(finals[0].pcm.length, 665 * 128)
  for (const r of finals) {
    assert.equal(r.boundary, false)
    assert.deepEqual(r.pcm, expected.slice(r.first, r.first + r.pcm.length))
  }
})

test('the installer is a deterministic source-only archive with a runnable launcher', async () => {
  const { companionArchive } = await import('../scripts/companion.mjs')
  const { unzipSync, strFromU8 } = await import('fflate')
  const zip = companionArchive()
  assert.deepEqual(zip, companionArchive())
  const files = unzipSync(zip)
  for (const name of Object.keys(files)) {
    if (name === 'Flow-Live-Mac/LICENSE') continue
    assert.match(name, /^Flow-Live-Mac\/(?:journal\/)?[A-Za-z_-]+\.(?:command|py|md|json|lock)$/u)
  }
  assert.match(strFromU8(files['Flow-Live-Mac/Flow.command']), /^#!\/bin\/zsh/)
  assert(files['Flow-Live-Mac/mac_app.py'])
})

test('a single timed out final can recover during the meeting and never duplicates the original', async () => {
  let attempts = 0
  let visible
  const live = liveCaptions(async (_, body, signal) => {
    if (++attempts === 1) {
      await new Promise((resolve, reject) => signal.addEventListener('abort', reject, { once: true }))
    }
    return response(body)
  }, new AbortController().signal, 'auto', fingerprint, rows => { visible = rows }, 40)
  live.update(segment, false)
  for (let i = 0; i < 100 && !visible[0].translation; i++) await sleep(5)
  const saved = await live.finish()
  assert.equal(attempts, 2)
  assert.equal(saved.size, 1)
  assert.equal(visible.length, 1)
  assert.equal(visible[0].text, segment.text)
  assert.equal(saved.get(segment.id).text, '提交修订后的预算')
})

test('a healthy backlog is not cut off while valid final text keeps arriving', async () => {
  const ctrl = new AbortController()
  const slow = async (path, body, signal) => {
    await sleep(42, null, { signal })
    if (path === '/translate') return response(body)
    return { captureSha256: await fingerprint(await body.arrayBuffer()), rows: [segment] }
  }
  const queue = transcriptionQueue(slow, 'a', ctrl.signal, () => {}, 150, { update() {} })
  const live = liveCaptions(slow, ctrl.signal, 'auto', fingerprint, () => {}, 150)
  for (let i = 0; i < 6; i++) {
    live.update({ ...segment, id: 's' + i }, false)
    queue.append({ first: i * 16000, pcm: new Int16Array(16000).fill(100), meta })
  }
  const [rows, translations] = await Promise.all([queue.finish(96000), live.finish()])
  assert.equal(rows.length, 6)
  assert.equal(translations.size, 6)
  assert(rows.every(r => r.kind === 'segment'))
  assert([...translations.values()].every(t => t.text))
})

test('retry only missing originals, keep corrections and continue past rejected translations', async () => {
  const translated = { ...segment, translation: { text: '旧译' } }
  const rows = [translated, { kind: 'gap' }, { ...segment, id: 's3', text: 'error' },
    { ...segment, id: 's4', reading: 'edited', translation: { failed: true }, correctedTranslation: { text: '校对译文' } }]
  const calls = []
  await retryMissingTranslations(rows, async (path, body) => {
    calls.push(JSON.parse(new TextDecoder().decode(body)).text)
    if (calls.length === 1) throw Error()
    return response(body)
  }, new AbortController().signal, 'zh', fingerprint, () => {})
  assert.deepEqual(calls, ['error', segment.text])
  assert.equal(translated.translation.text, '旧译')
  assert.equal(rows[2].translation.failed, true)
  assert.equal(rows[3].translation.text, '提交修订后的预算')
  assert.equal(rows[3].correctedTranslation.text, '校对译文')
})

test('cancelling batch retry suppresses the late result and further requests', async () => {
  const ctrl = new AbortController()
  const rows = [{ ...segment }, { ...segment, id: 's2' }]
  let calls = 0
  await retryMissingTranslations(rows, async (path, body) => {
    calls++
    ctrl.abort()
    return response(body)
  }, ctrl.signal, 'zh', fingerprint, () => {})
  assert.equal(calls, 1)
  assert(rows.every(r => !r.translation))
})
