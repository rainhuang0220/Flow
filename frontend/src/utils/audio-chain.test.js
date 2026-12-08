import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createSendChain } from './audio-chain.js'

const chainSrc = readFileSync(new URL('./audio-chain.js', import.meta.url), 'utf8')
const workletSrc = readFileSync(new URL('../../public/audio/noise-worklet.js', import.meta.url), 'utf8')
const levelsSrc = readFileSync(new URL('../composables/useAudioLevels.js', import.meta.url), 'utf8')

function track(id, overrides = {}) {
  const settings = {
    deviceId: id,
    echoCancellation: true,
    noiseSuppression: false,
    autoGainControl: false,
    sampleRate: 48000,
    channelCount: 1,
    ...overrides
  }
  const listeners = new Set()
  return {
    id,
    kind: 'audio',
    enabled: true,
    readyState: 'live',
    label: 'MacBook Pro麦克风',
    stopped: false,
    constraints: null,
    getSettings() { return { ...settings } },
    async applyConstraints(next) { this.constraints = next },
    stop() { this.stopped = true; this.readyState = 'ended'; for (const fn of listeners) fn() },
    addEventListener(type, fn) { if (type === 'ended') listeners.add(fn) },
    removeEventListener(type, fn) { if (type === 'ended') listeners.delete(fn) }
  }
}

// Gain is downstream of the capture track. Chromium AEC has already run
// before those samples exist, so the graph must not open a second microphone.
function useGraph(processedOverrides = { echoCancellation: false }) {
  const connections = []
  const gains = []
  const sources = []
  const contexts = []
  const processedTracks = []
  const ownSnapshots = []
  let micOpens = 0
  let workletNodes = 0
  const previous = {
    MediaStream: globalThis.MediaStream,
    AudioWorkletNode: globalThis.AudioWorkletNode,
    navigator: Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  }
  globalThis.MediaStream = class { constructor(tracks) { this.tracks = tracks } }
  globalThis.AudioWorkletNode = class {
    constructor() { workletNodes += 1; this.port = { postMessage() {} } }
    connect(node) { connections.push(['worklet', node]) }
  }
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    enumerable: true,
    writable: true,
    value: {
      mediaDevices: {
        async getUserMedia() { micOpens += 1; throw new Error('unexpected capture') }
      }
    }
  })
  class AudioContextImpl {
    constructor(options) {
      this.options = options
      this.state = 'running'
      this.closed = false
      this.speakerReads = 0
      this.moduleLoads = 0
      this.audioWorklet = { addModule: async () => { this.moduleLoads += 1 } }
      Object.defineProperty(this, 'destination', {
        configurable: true,
        get() { this.speakerReads += 1; return { sink: true } }
      })
      contexts.push(this)
    }
    createMediaStreamSource(arg) {
      sources.push(arg)
      return { connect(node) { connections.push(['source', node]) } }
    }
    createGain() {
      const amp = { gain: { value: 1 }, connect(node) { connections.push(['gain', node]) } }
      gains.push(amp)
      return amp
    }
    createMediaStreamDestination() {
      const processed = track(`processed-${processedTracks.length}`, processedOverrides)
      ownSnapshots.push(processed.getSettings())
      processedTracks.push(processed)
      return { stream: { getAudioTracks: () => [processed] }, role: 'media-out' }
    }
    close() { this.closed = true }
  }
  return {
    AudioContextImpl,
    connections,
    gains,
    sources,
    contexts,
    processedTracks,
    ownSnapshots,
    micOpens: () => micOpens,
    workletNodes: () => workletNodes,
    restore() {
      globalThis.MediaStream = previous.MediaStream
      globalThis.AudioWorkletNode = previous.AudioWorkletNode
      if (previous.navigator) Object.defineProperty(globalThis, 'navigator', previous.navigator)
    }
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
  let contextOptions = null
  globalThis.MediaStream = class { constructor(tracks) { this.tracks = tracks } }
  globalThis.AudioWorkletNode = class {
    constructor() { this.port = { postMessage: (message) => { this.message = message } } }
    connect(node) { connections.push('worklet') ; this.next = node }
  }
  const chain = createSendChain({
    AudioContextImpl: class {
      constructor(options) {
        contextOptions = options
        this.state = 'running'
        this.sampleRate = 48000
        this.audioWorklet = { async addModule() {} }
      }
      createMediaStreamSource() { return { connect(node) { connections.push(['source', node]) } } }
      createGain() { amp = { gain: { value: 1 }, connect(node) { connections.push(['gain', node]) } }; return amp }
      createMediaStreamDestination() {
        processed = track('processed', {
          echoCancellation: false,
          noiseSuppression: true,
          autoGainControl: true,
          channelCount: 2
        })
        return { stream: { getAudioTracks: () => [processed] } }
      }
      close() { this.closed = true }
    }
  })
  const raw = track('built-in')
  const send = await chain.prepare(raw, 'denoise')
  assert.equal(send, processed)
  assert.equal(send.getSettings().deviceId, 'built-in')
  assert.equal(send.getSettings().echoCancellation, false)
  assert.notEqual(send.getSettings().echoCancellation, true)
  assert.equal(send.getSettings().noiseSuppression, true)
  assert.equal(send.getSettings().autoGainControl, true)
  assert.equal(send.getSettings().channelCount, 2)
  assert.deepEqual(contextOptions, { sampleRate: 48000 })
  chain.commit()
  assert.equal(chain.setGain(0.3), true)
  assert.equal(amp.gain.value, 0.3)
  const report = chain.describe()
  assert.equal(report.capture.deviceId, 'built-in')
  assert.equal(report.capture.echoCancellation, true)
  assert.equal(report.send.deviceId, 'processed')
  assert.equal(report.send.echoCancellation, false)
  assert.notEqual(report.send.echoCancellation, true)
  assert.equal(report.processors.browserEchoCancellation, true)
  assert.equal(report.processors.denoiseWorklet, true)
  assert.equal(report.processors.sendGainApplied, true)
  assert.equal(report.processors.sendGain, 0.3)
  chain.setMuted(true)
  assert.equal(send.enabled, false)
  assert.equal(raw.enabled, false)
  chain.release()
  assert.equal(raw.stopped, true)
  assert.equal(processed.stopped, true)
  assert.equal(connections.some((item) => item === 'worklet' || item[0] === 'source'), true)
})

test('standard mode applies send gain on the capture track without a second microphone', async () => {
  const graph = useGraph({ echoCancellation: false, noiseSuppression: true, autoGainControl: true, channelCount: 2 })
  try {
    const raw = track('built-in')
    const chain = createSendChain({ AudioContextImpl: graph.AudioContextImpl })
    const send = await chain.prepare(raw, 'standard')
    chain.commit()
    assert.equal(chain.setGain(0.3), true)
    assert.equal(graph.gains.length, 1)
    assert.equal(graph.gains[0].gain.value, 0.3)
    assert.equal(graph.sources.length, 1)
    assert.equal(graph.sources[0].tracks[0], raw)
    assert.equal(chain.captureTrack(), raw)
    assert.equal(raw.getSettings().echoCancellation, true)
    assert.equal(raw.constraints, null)
    assert.equal(graph.micOpens(), 0)
    assert.equal(graph.workletNodes(), 1)
    assert.equal(graph.contexts[0].moduleLoads, 1)
    assert.equal(graph.contexts[0].options, undefined)
    assert.equal(graph.contexts[0].speakerReads, 0)
    assert.equal(chain.setFeedback([{ hz: 2000, depthDb: -12 }]), true)
    assert.equal(chainSrc.includes('.destination'), false)
    assert.equal(graph.connections.length, 3)
    assert.equal(graph.connections[0][0], 'source')
    assert.equal(graph.connections[1][0], 'worklet')
    assert.equal(graph.connections[1][1], graph.gains[0])
    assert.equal(graph.connections[2][0], 'gain')
    assert.equal(graph.connections[2][1].role, 'media-out')
    assert.equal(send, graph.processedTracks[0])
    assert.notEqual(send, raw)
  } finally {
    graph.restore()
  }
})

test('standard mode without an audio context keeps the raw track and refuses gain', async () => {
  const raw = track('mic')
  const chain = createSendChain({ AudioContextImpl: null })
  const send = await chain.prepare(raw, 'standard')
  assert.equal(send, raw)
  assert.equal(chain.setGain(0.3), false)
  chain.commit()
  assert.equal(chain.setGain(0.3), false)
  assert.equal(raw.stopped, false)
  assert.equal(raw.constraints, null)
  assert.deepEqual(chain.describe(), {
    capture: raw.getSettings(),
    send: raw.getSettings(),
    processors: {
      browserEchoCancellation: true,
      denoiseWorklet: false,
      sendGainApplied: false,
      sendGain: null
    }
  })
})

test('a standard audio context that throws still sends the raw track', async () => {
  const raw = track('mic')
  let constructed = 0
  const chain = createSendChain({
    AudioContextImpl: class {
      constructor() { constructed += 1; throw new Error('no audio') }
    }
  })
  const send = await chain.prepare(raw, 'standard')
  assert.equal(send, raw)
  assert.equal(constructed, 1)
  chain.commit()
  assert.equal(chain.setGain(0.2), false)
  assert.equal(raw.constraints, null)
  assert.equal(raw.stopped, false)
  const report = chain.describe()
  assert.equal(report.processors.sendGainApplied, false)
  assert.equal(report.processors.sendGain, null)
  assert.equal(report.processors.denoiseWorklet, false)
  assert.equal(report.processors.browserEchoCancellation, true)
  assert.equal(report.capture.echoCancellation, true)
  assert.equal(report.send.echoCancellation, true)
})

test('describe keeps the send track settings that the browser reported', async () => {
  const graph = useGraph({ echoCancellation: false })
  try {
    const raw = track('built-in')
    const chain = createSendChain({ AudioContextImpl: graph.AudioContextImpl })
    await chain.prepare(raw, 'standard')
    chain.commit()
    chain.setGain(0.3)
    const report = chain.describe()
    assert.deepEqual(Object.keys(report).sort(), ['capture', 'processors', 'send'])
    assert.deepEqual(Object.keys(report.processors).sort(), ['browserEchoCancellation', 'denoiseWorklet', 'sendGain', 'sendGainApplied'])
    assert.deepEqual(report.capture, raw.getSettings())
    assert.deepEqual(report.send, graph.ownSnapshots[0])
    assert.equal(report.send.echoCancellation, false)
    assert.notEqual(report.send.echoCancellation, true)
    assert.equal(report.send.deviceId, 'processed-0')
    assert.equal(report.processors.browserEchoCancellation, true)
    assert.equal(report.processors.denoiseWorklet, false)
    assert.equal(report.processors.sendGainApplied, true)
    assert.equal(report.processors.sendGain, 0.3)
  } finally {
    graph.restore()
  }
})

test('describe does not invent echo cancellation when the send track omits it', async () => {
  const connections = []
  let processed = null
  const previousStream = globalThis.MediaStream
  globalThis.MediaStream = class { constructor(tracks) { this.tracks = tracks } }
  try {
    const raw = track('built-in')
    raw.getSettings = () => ({ deviceId: 'built-in', noiseSuppression: false, autoGainControl: false, sampleRate: 48000, channelCount: 1 })
    const chain = createSendChain({
      AudioContextImpl: class {
        constructor() { this.state = 'running' }
        createMediaStreamSource(arg) { this.source = arg; return { connect(node) { connections.push(node) } } }
        createGain() { const amp = { gain: { value: 1 }, connect() {} }; this.gain = amp; return amp }
        createMediaStreamDestination() {
          processed = track('processed-own')
          processed.getSettings = () => ({ deviceId: 'processed-own', sampleRate: 16000 })
          return { stream: { getAudioTracks: () => [processed] } }
        }
        close() {}
      }
    })
    const send = await chain.prepare(raw, 'standard')
    chain.commit()
    const report = chain.describe()
    assert.equal(report.capture.echoCancellation, undefined)
    assert.equal(report.processors.browserEchoCancellation, false)
    assert.equal(report.send.echoCancellation, undefined)
    assert.notEqual(report.send.echoCancellation, true)
    assert.equal(report.send.deviceId, 'processed-own')
    assert.equal(send.getSettings().echoCancellation, undefined)
    assert.notEqual(send.getSettings().echoCancellation, true)
    assert.equal(send.getSettings().deviceId, 'built-in')
    assert.equal(report.processors.denoiseWorklet, false)
    assert.equal(report.processors.sendGainApplied, true)
    assert.equal(report.processors.sendGain, 1)
  } finally {
    globalThis.MediaStream = previousStream
  }
})

test('send settings keep the capture device id and the destination echo cancellation', async () => {
  const graph = useGraph({
    echoCancellation: false,
    noiseSuppression: true,
    autoGainControl: true,
    channelCount: 2
  })
  try {
    const raw = track('built-in')
    const chain = createSendChain({ AudioContextImpl: graph.AudioContextImpl })
    const send = await chain.prepare(raw, 'standard')
    chain.commit()
    const shown = send.getSettings()
    assert.equal(shown.deviceId, 'built-in')
    assert.equal(shown.deviceId, raw.getSettings().deviceId)
    assert.equal(shown.echoCancellation, false)
    assert.notEqual(shown.echoCancellation, true)
    assert.equal(shown.noiseSuppression, true)
    assert.equal(shown.autoGainControl, true)
    assert.equal(shown.channelCount, 2)
    assert.equal(graph.ownSnapshots[0].echoCancellation, false)
    assert.equal(raw.constraints, null)
  } finally {
    graph.restore()
  }
})

test('setGain changes only the committed chain while a switch is pending', async () => {
  const graph = useGraph({ echoCancellation: false })
  try {
    const chain = createSendChain({ AudioContextImpl: graph.AudioContextImpl })
    const first = track('first')
    await chain.prepare(first, 'standard')
    assert.equal(chain.setGain(0.9), false)
    assert.equal(graph.gains[0].gain.value, 1)
    chain.commit()
    assert.equal(chain.setGain(0.3), true)
    assert.equal(graph.gains[0].gain.value, 0.3)
    const second = track('second')
    await chain.prepare(second, 'standard')
    assert.equal(graph.gains[0].gain.value, 0.3)
    assert.equal(graph.gains[1].gain.value, 1)
    assert.equal(chain.captureTrack(), second)
    assert.equal(chain.setGain(0.55), true)
    assert.equal(graph.gains[0].gain.value, 0.55)
    assert.equal(graph.gains[1].gain.value, 1)
    assert.equal(chain.describe().capture.deviceId, 'first')
    assert.equal(chain.describe().processors.sendGain, 0.55)
    chain.commit()
    assert.equal(chain.captureTrack(), second)
    assert.equal(chain.setGain(0.4), true)
    assert.equal(graph.gains[1].gain.value, 0.4)
    assert.equal(graph.gains[0].gain.value, 0.55)
    assert.equal(chain.describe().capture.deviceId, 'second')
    assert.equal(chain.describe().processors.sendGain, 0.4)
    assert.equal(chain.describe().processors.denoiseWorklet, false)
  } finally {
    graph.restore()
  }
})

test('a suspended audio context keeps the raw track so send gain cannot silence the call', async () => {
  const raw = track('mic')
  const chain = createSendChain({
    AudioContextImpl: class {
      constructor() { this.state = 'suspended' }
      async resume() {}
      close() { this.closed = true }
      createMediaStreamSource() { throw new Error('must not build a silent graph') }
    }
  })
  const send = await chain.prepare(raw, 'standard')
  assert.equal(send, raw)
  chain.commit()
  assert.equal(chain.setGain(0.3), false)
  assert.equal(chain.setFeedback([{ hz: 2000, depthDb: -12 }]), false)
  assert.equal(raw.stopped, false)
})
