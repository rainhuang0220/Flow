// Send path for one microphone.
// Standard mode forwards the capture track, so browser AEC stays on that track.
// Enhanced mode inserts RNNoise between the capture and the sender.
// The graph ends at a MediaStreamDestination. It is never played locally.
// A new graph stays pending until commit(), so a rejected device switch
// cannot stop the microphone that is already in the call.
// If the worklet cannot start, the original track is what gets sent.

export const NOISE_WORKLET_URL = '/audio/noise-worklet.js'

function mirrorCaptureSettings(sendTrack, rawTrack) {
  const readSend = sendTrack.getSettings?.bind(sendTrack)
  sendTrack.getSettings = () => {
    let captured = {}
    let own = {}
    try { captured = rawTrack.getSettings?.() || {} } catch { captured = {} }
    try { own = readSend ? readSend() : {} } catch { own = {} }
    return {
      ...own,
      deviceId: captured.deviceId || own.deviceId,
      groupId: captured.groupId || own.groupId,
      echoCancellation: captured.echoCancellation,
      noiseSuppression: captured.noiseSuppression,
      autoGainControl: captured.autoGainControl,
      channelCount: captured.channelCount,
      sampleRate: captured.sampleRate || own.sampleRate
    }
  }
  return sendTrack
}

function teardown(chain) {
  if (!chain) return
  try { chain.unwatch?.() } catch { /* already unhooked */ }
  try { chain.source?.disconnect() } catch { /* already disconnected */ }
  try { chain.node?.disconnect() } catch { /* already disconnected */ }
  try { chain.node?.port?.postMessage({ type: 'release' }) } catch { /* worklet already gone */ }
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

  async function build(track, profile, token) {
    if (profile !== 'denoise' || typeof AudioContextImpl !== 'function') {
      return { raw: track, send: track }
    }
    let created = null
    try {
      created = new AudioContextImpl({ sampleRate: 48000 })
      if (created.state === 'suspended' && created.resume) await created.resume()
      await created.audioWorklet.addModule(workletUrl)
      if (token !== generation) {
        try { created.close() } catch { /* a newer prepare owns the chain */ }
        return { raw: track, send: track }
      }
      const Stream = globalThis.MediaStream
      const input = created.createMediaStreamSource(Stream ? new Stream([track]) : track)
      const worklet = new AudioWorkletNode(created, 'flow-noise-suppressor')
      const amp = created.createGain()
      amp.gain.value = 1
      const destination = created.createMediaStreamDestination()
      input.connect(worklet)
      worklet.connect(amp)
      amp.connect(destination)
      const processed = destination.stream.getAudioTracks()[0]
      if (!processed || token !== generation) {
        try { processed?.stop() } catch { /* not usable */ }
        try { created.close() } catch { /* already closing */ }
        return { raw: track, send: track }
      }
      return {
        context: created,
        source: input,
        node: worklet,
        gain: amp,
        raw: track,
        send: mirrorCaptureSettings(processed, track)
      }
    } catch {
      try { created?.close() } catch { /* context never started */ }
      try {
        await track.applyConstraints({ echoCancellation: true, noiseSuppression: true, autoGainControl: false })
      } catch { /* the capture constraints stay as opened */ }
      return { raw: track, send: track }
    }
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
    if (chain?.gain) chain.gain.gain.value = value
  }

  function captureTrack() {
    return current()?.raw || null
  }

  return { prepare, commit, abandon, release, setMuted, setGain, captureTrack }
}

function trackAdd(track, fn) {
  try { track?.addEventListener?.('ended', fn) } catch { /* synthetic track */ }
}

function trackRemove(track, fn) {
  try { track?.removeEventListener?.('ended', fn) } catch { /* synthetic track */ }
}
