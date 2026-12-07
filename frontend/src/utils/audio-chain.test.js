import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createSendChain } from './audio-chain.js'

const chainSrc = readFileSync(new URL('./audio-chain.js', import.meta.url), 'utf8')
const workletSrc = readFileSync(new URL('../../public/audio/noise-worklet.js', import.meta.url), 'utf8')
const levelsSrc = readFileSync(new URL('../composables/useAudioLevels.js', import.meta.url), 'utf8')

function track(id) {
  const listeners = new Set()
  return {
    id,
    kind: 'audio',
    enabled: true,
    readyState: 'live',
    label: 'MacBook Pro麦克风',
    stopped: false,
    constraints: null,
    getSettings() { return { deviceId: id, echoCancellation: true, noiseSuppression: false, autoGainControl: false, sampleRate: 48000, channelCount: 1 } },
    async applyConstraints(next) { this.constraints = next },
    stop() { this.stopped = true; this.readyState = 'ended'; for (const fn of listeners) fn() },
    addEventListener(type, fn) { if (type === 'ended') listeners.add(fn) },
    removeEventListener(type, fn) { if (type === 'ended') listeners.delete(fn) }
  }
}

test('the send graph is not connected to the speakers', () => {
  assert.equal(chainSrc.includes('.destination'), false)
  assert.equal(chainSrc.includes('createMediaStreamDestination'), true)
  assert.equal(workletSrc.includes('destination'), false)
  assert.equal(levelsSrc.includes('destination'), false)
})

test('a missing audio context sends the original track', async () => {
  const chain = createSendChain({ AudioContextImpl: null })
  const raw = track('mic')
  const send = await chain.prepare(raw, 'denoise')
  assert.equal(send, raw)
  chain.commit()
  assert.equal(raw.stopped, false)
  chain.release()
  assert.equal(raw.stopped, false)
})

test('a worklet failure falls back to the original track and asks for browser noise suppression', async () => {
  const raw = track('mic')
  const chain = createSendChain({
    AudioContextImpl: class {
      constructor() { this.audioWorklet = { addModule: async () => { throw new Error('no worklet') } }; this.state = 'running' }
      close() {}
    }
  })
  const send = await chain.prepare(raw, 'denoise')
  assert.equal(send, raw)
  assert.equal(raw.constraints.noiseSuppression, true)
  assert.equal(raw.constraints.echoCancellation, true)
  assert.equal(raw.constraints.autoGainControl, false)
  assert.equal(raw.stopped, false)
})

test('a rejected switch does not stop the microphone already in the call', async () => {
  const chain = createSendChain({ AudioContextImpl: null })
  const first = track('first')
  await chain.prepare(first, 'standard')
  chain.commit()
  const second = track('second')
  await chain.prepare(second, 'standard')
  second.stop()
  assert.equal(first.stopped, false)
  assert.equal(chain.captureTrack().id, 'first')
})

test('enhanced mode returns the processed track and can duck it', async () => {
  const connections = []
  let amp = null
  let processed = null
  globalThis.MediaStream = class { constructor(tracks) { this.tracks = tracks } }
  globalThis.AudioWorkletNode = class {
    constructor() { this.port = { postMessage: (message) => { this.message = message } } }
    connect(node) { connections.push('worklet') ; this.next = node }
  }
  const chain = createSendChain({
    AudioContextImpl: class {
      constructor() {
        this.state = 'running'
        this.sampleRate = 48000
        this.audioWorklet = { async addModule() {} }
      }
      createMediaStreamSource() { return { connect(node) { connections.push(['source', node]) } } }
      createGain() { amp = { gain: { value: 1 }, connect(node) { connections.push(['gain', node]) } }; return amp }
      createMediaStreamDestination() {
        processed = track('processed')
        return { stream: { getAudioTracks: () => [processed] } }
      }
      close() { this.closed = true }
    }
  })
  const raw = track('built-in')
  const send = await chain.prepare(raw, 'denoise')
  assert.equal(send, processed)
  assert.equal(send.getSettings().deviceId, 'built-in')
  assert.equal(send.getSettings().echoCancellation, true)
  chain.commit()
  chain.setGain(0.3)
  assert.equal(amp.gain.value, 0.3)
  chain.setMuted(true)
  assert.equal(send.enabled, false)
  assert.equal(raw.enabled, false)
  chain.release()
  assert.equal(raw.stopped, true)
  assert.equal(processed.stopped, true)
  assert.equal(connections.some((item) => item === 'worklet' || item[0] === 'source'), true)
})
