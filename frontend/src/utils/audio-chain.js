// Send path for one microphone.
// Browser echo cancellation runs in the capture pipeline, before samples
// reach this graph. A later gain only ducks those samples. It does not open
// another microphone and it does not turn echo cancellation on or off.
// Standard mode is that gain into a MediaStreamDestination. No RNNoise.
// Enhanced mode inserts RNNoise before the same gain.
// The graph is never played locally.
// The send track keeps the capture deviceId so a mic switch can verify it.
// Processing flags stay the send track's own report. They are not copied
// from the capture track. A new graph stays pending until commit(), so a
// rejected device switch cannot stop the microphone already in the call.
// If the worklet cannot start, the original track is what gets sent.

export const NOISE_WORKLET_URL = '/audio/noise-worklet.js'
export const FEEDBACK_WORKLET_URL = '/audio/feedback-worklet.js'

function readSettings(track) {
  if (typeof track?.getSettings !== 'function') return {}
  try {
    const value = track.getSettings()
    return value && typeof value === 'object' ? { ...value } : {}
  } catch {
    return {}
  }
}

function mirrorDeviceId(sendTrack, rawTrack) {
  const readOwn = typeof sendTrack.getSettings === 'function' ? sendTrack.getSettings.bind(sendTrack) : null
  const ownSettings = () => {
    if (!readOwn) return {}
    try {
      const value = readOwn() || {}
      return value && typeof value === 'object' ? { ...value } : {}
    } catch {
      return {}
    }
  }
  sendTrack.getSettings = () => {
    const own = ownSettings()
    const captured = readSettings(rawTrack)
    if (captured.deviceId) own.deviceId = captured.deviceId
    if (captured.groupId) own.groupId = captured.groupId
    return own
  }
  return { track: sendTrack, ownSettings }
}

function plain(track, profile) {
  return { raw: track, send: track, profile }
}

function captureSource(context, track) {
  const Stream = globalThis.MediaStream
  return context.createMediaStreamSource(Stream ? new Stream([track]) : track)
}

function teardown(chain) {
  if (!chain) return
  try { chain.unwatch?.() } catch { /* already unhooked */ }
  try { chain.source?.disconnect() } catch { /* already disconnected */ }
  try { chain.node?.disconnect() } catch { /* already disconnected */ }
  try { chain.node?.port?.postMessage({ type: 'release' }) } catch { /* worklet already gone */ }
  try { chain.feedback?.disconnect() } catch { /* already disconnected */ }
  try { chain.feedback?.port?.postMessage({ type: 'targets', notches: [], gain: 1 }) } catch { /* worklet already gone */ }
  try { chain.gain?.disconnect() } catch { /* already disconnected */ }
  if (chain.send && chain.send !== chain.raw) {
    try { chain.send.stop() } catch { /* already stopped */ }
  }
  if (chain.raw && chain.send !== chain.raw) {
    try { chain.raw.stop() } catch { /* already stopped */ }
  }
  try { chain.context?.close() } catch { /* already closed */ }
}

export function createSendChain({
  AudioContextImpl = globalThis.AudioContext,
  workletUrl = NOISE_WORKLET_URL
} = {}) {
  let active = null
  let pending = null
  let generation = 0

  function current() {
    return pending || active
  }

  function closeUnused(context) {
    try { context?.close() } catch { /* already closing */ }
  }

  async function runningContext(created) {
    if (created?.state === 'suspended' && created.resume) await created.resume()
    return created?.state !== 'suspended' && created?.state !== 'interrupted'
  }

  // Notch updates arrive from the level timer. Broadband duck stays on the
  // gain node, so this worklet is asked to keep gain at 1. A failure here
  // leaves the gain node in place. It must not open another microphone.
  async function attachFeedback(context, token) {
    if (typeof context?.audioWorklet?.addModule !== 'function') return null
    if (typeof globalThis.AudioWorkletNode !== 'function') return null
    try {
      await context.audioWorklet.addModule(FEEDBACK_WORKLET_URL)
      if (token !== generation) return null
      return new AudioWorkletNode(context, 'flow-feedback-suppressor')
    } catch {
      return null
    }
  }

  function connectSend(input, feedback, amp, output) {
    if (feedback) {
      input.connect(feedback)
      feedback.connect(amp)
    } else {
      input.connect(amp)
    }
    amp.connect(output)
  }

  async function buildStandard(track, profile, token) {
    let created = null
    try {
      created = new AudioContextImpl()
      if (!(await runningContext(created)) || token !== generation) {
        closeUnused(created)
        return plain(track, profile)
      }
      const input = captureSource(created, track)
      const amp = created.createGain()
      amp.gain.value = 1
      const feedback = await attachFeedback(created, token)
      if (token !== generation) {
        closeUnused(created)
        return plain(track, profile)
      }
      const output = created.createMediaStreamDestination()
      connectSend(input, feedback, amp, output)
      const processed = output.stream.getAudioTracks()[0]
      if (!processed || token !== generation) {
        try { processed?.stop() } catch { /* not usable */ }
        closeUnused(created)
        return plain(track, profile)
      }
      const mirrored = mirrorDeviceId(processed, track)
      return {
        context: created,
        source: input,
        feedback,
        gain: amp,
        raw: track,
        send: mirrored.track,
        ownSendSettings: mirrored.ownSettings,
        profile
      }
    } catch {
      closeUnused(created)
      return plain(track, profile)
    }
  }

  async function buildDenoise(track, profile, token) {
    let created = null
    try {
      created = new AudioContextImpl({ sampleRate: 48000 })
      if (!(await runningContext(created))) {
        closeUnused(created)
        return plain(track, profile)
      }
      await created.audioWorklet.addModule(workletUrl)
      if (token !== generation) {
        closeUnused(created)
        return plain(track, profile)
      }
      const input = captureSource(created, track)
      const worklet = new AudioWorkletNode(created, 'flow-noise-suppressor')
      const amp = created.createGain()
      amp.gain.value = 1
      const output = created.createMediaStreamDestination()
      const feedback = await attachFeedback(created, token)
      if (token !== generation) {
        closeUnused(created)
        return plain(track, profile)
      }
      input.connect(worklet)
      if (feedback) {
        worklet.connect(feedback)
        feedback.connect(amp)
      } else {
        worklet.connect(amp)
      }
      amp.connect(output)
      const processed = output.stream.getAudioTracks()[0]
      if (!processed || token !== generation) {
        try { processed?.stop() } catch { /* not usable */ }
        closeUnused(created)
        return plain(track, profile)
      }
      const mirrored = mirrorDeviceId(processed, track)
      return {
        context: created,
        source: input,
        node: worklet,
        feedback,
        gain: amp,
        raw: track,
        send: mirrored.track,
        ownSendSettings: mirrored.ownSettings,
        profile
      }
    } catch {
      closeUnused(created)
      try {
        await track.applyConstraints({ echoCancellation: true, noiseSuppression: true, autoGainControl: false })
      } catch { /* the capture constraints stay as opened */ }
      return plain(track, profile)
    }
  }

  async function build(track, profile, token) {
    if (typeof AudioContextImpl !== 'function') return plain(track, profile)
    if (profile === 'denoise') return buildDenoise(track, profile, token)
    return buildStandard(track, profile, token)
  }

  async function prepare(track, profile) {
    const token = ++generation
    const chain = await build(track, profile, token)
    if (token !== generation) {
      teardown(chain)
      return track
    }
    const onEnded = () => {
      if (pending === chain) abandon()
    }
    trackAdd(chain.send, onEnded)
    if (chain.raw && chain.raw !== chain.send) {
      trackAdd(chain.raw, () => {
        try { chain.send.stop() } catch { /* already stopped */ }
      })
    }
    chain.unwatch = () => trackRemove(chain.send, onEnded)
    chain.onEnded = onEnded
    const stale = pending
    pending = chain
    if (stale && stale !== chain) teardown(stale)
    return chain.send
  }

  function commit() {
    if (!pending) return
    const previous = active
    const next = pending
    pending = null
    try { next.unwatch?.() } catch { /* already unhooked */ }
    next.unwatch = null
    active = next
    teardown(previous)
  }

  function abandon() {
    const chain = pending
    pending = null
    teardown(chain)
  }

  function release() {
    const previous = active
    const waiting = pending
    active = null
    pending = null
    teardown(previous)
    teardown(waiting)
  }

  function setMuted(muted) {
    const chain = current()
    if (!chain) return
    try { chain.node?.port?.postMessage({ type: 'mute', muted: !!muted }) } catch { /* direct track */ }
    if (chain.send) chain.send.enabled = !muted
    if (chain.raw && chain.raw !== chain.send) chain.raw.enabled = !muted
  }

  function setGain(value) {
    const chain = active
    if (!chain?.gain?.gain) return false
    chain.gain.gain.value = value
    return true
  }

  // Notches only. Gain stays 1 here so setGain is the single broadband cut.
  function setFeedback(notches) {
    const port = active?.feedback?.port
    if (!port?.postMessage) return false
    try {
      port.postMessage({
        type: 'targets',
        notches: Array.isArray(notches) ? notches : [],
        gain: 1
      })
      return true
    } catch {
      return false
    }
  }

  function captureTrack() {
    return current()?.raw || null
  }

  function describe() {
    const chain = active || pending
    if (!chain) {
      return {
        capture: null,
        send: null,
        processors: {
          browserEchoCancellation: false,
          denoiseWorklet: false,
          sendGainApplied: false,
          sendGain: null
        }
      }
    }
    const capture = readSettings(chain.raw)
    const send = typeof chain.ownSendSettings === 'function' ? chain.ownSendSettings() : readSettings(chain.send)
    const gainNode = chain.gain || null
    return {
      capture,
      send,
      processors: {
        browserEchoCancellation: capture.echoCancellation === true,
        denoiseWorklet: chain.profile === 'denoise' && !!chain.node,
        sendGainApplied: !!gainNode,
        sendGain: gainNode ? gainNode.gain.value : null
      }
    }
  }

  return { prepare, commit, abandon, release, setMuted, setGain, setFeedback, captureTrack, describe }
}

function trackAdd(track, fn) {
  try { track?.addEventListener?.('ended', fn) } catch { /* synthetic track */ }
}

function trackRemove(track, fn) {
  try { track?.removeEventListener?.('ended', fn) } catch { /* synthetic track */ }
}
