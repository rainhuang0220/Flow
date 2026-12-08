// Suspected acoustic feedback from a sustained narrow tone.
// A tone is not proof that two devices share a room, and this module
// never reads an address, a network, or an account. It also does not
// read the howl guard's gain: ducked is a separate protection state.
// Diagnostics are off unless the caller enables them. They store features,
// never PCM, even if recordRaw is requested.

const NARROW = 80
const EXTREME = 140
const MIN_HZ = 280
const MAX_HZ = 5200
const HZ_TOL = 40
const MIN_RMS = 0.05
const MIN_PEAK = 0.11
const CONFIRM_GROW_MS = 700
const CONFIRM_HOLD_MS = 1600
const EXTREME_MS = 900
const RELEASE_MS = 1500
const COOLDOWN_MS = 12000
const GAP_MS = 500
const MAX_EVENTS = 600

export const RISK_THRESHOLDS = Object.freeze({
  narrow: NARROW,
  extreme: EXTREME,
  minHz: MIN_HZ,
  maxHz: MAX_HZ,
  hzTol: HZ_TOL,
  minRms: MIN_RMS,
  minPeak: MIN_PEAK,
  confirmGrowMs: CONFIRM_GROW_MS,
  confirmHoldMs: CONFIRM_HOLD_MS,
  extremeMs: EXTREME_MS,
  releaseMs: RELEASE_MS,
  cooldownMs: COOLDOWN_MS
})

export const RISK_NOTICE = '检测到疑似啸叫或声学反馈。附近可能存在同时开启音频的会议设备，建议使用耳机或关闭其中一台设备的音频。'

export const PROTECTION_NOTICE = '已自动抑制疑似尖声'

export function protectionNotice(effect) {
  if (!effect || typeof effect !== 'object') return null
  const notched = Array.isArray(effect.notches) && effect.notches.length > 0
  const ducked = effect.ducked === true || (typeof effect.gain === 'number' && effect.gain < 0.999)
  if (!ducked && !notched) return null
  return PROTECTION_NOTICE
}

// Explicit local switch only. A missing window or a thrown storage read stays off.
export function audioDiagnosticsEnabled(env = globalThis) {
  try {
    const search = env?.location?.search || ''
    if (new URLSearchParams(search).get('audioDiag') === '1') return true
    return env?.localStorage?.getItem?.('flow.audioDiag') === '1'
  } catch {
    return false
  }
}

function blankSource() {
  return {
    stableMs: 0,
    trackHz: 0,
    clearMs: 0,
    rms: [],
    latched: false,
    reason: null,
    latchedHz: 0
  }
}

function candidate(frame) {
  if (!frame || frame.playing === false) return false
  const hz = frame.peakHz || 0
  const ratio = frame.peakToMedian || 0
  const rms = frame.rms || 0
  const peak = frame.peak || 0
  if (hz < MIN_HZ || hz > MAX_HZ) return false
  if (ratio < NARROW) return false
  if (rms < MIN_RMS && peak < MIN_PEAK) return false
  return true
}

function playbackReject(frame) {
  if (frame.playing !== false) return null
  if (frame.playback === 'blocked' || frame.autoplayBlocked === true) return 'autoplay-blocked'
  if (frame.playback === 'muted' || frame.muted === true) return 'muted'
  if (frame.playback === 'switched') return 'output-switched'
  return 'not-playing'
}

function featureReject(frame) {
  const hz = frame.peakHz || 0
  const ratio = frame.peakToMedian || 0
  const rms = frame.rms || 0
  const peak = frame.peak || 0
  if (hz < MIN_HZ) return 'below-band'
  if (hz > MAX_HZ) return 'above-band'
  if (ratio < NARROW) return 'ratio-low'
  if (rms < MIN_RMS && peak < MIN_PEAK) return 'energy-low'
  return null
}

function protectionActive(frame) {
  const protection = frame?.protection
  if (!protection || typeof protection !== 'object') return false
  if (protection.ducked === true) return true
  if (typeof protection.gain === 'number' && protection.gain < 0.999) return true
  return Array.isArray(protection.notches) && protection.notches.length > 0
}

function copyProtection(protection) {
  if (!protection || typeof protection !== 'object') return null
  const notches = Array.isArray(protection.notches)
    ? protection.notches.map((notch) => ({
      hz: Number(notch?.hz) || 0,
      depthDb: Number(notch?.depthDb) || 0
    }))
    : []
  return {
    ducked: protection.ducked === true || (typeof protection.gain === 'number' && protection.gain < 0.999),
    gain: typeof protection.gain === 'number' ? protection.gain : null,
    notches
  }
}

function copyPre(frame) {
  const pre = frame?.pre
  if (!pre || typeof pre !== 'object') return null
  return {
    rms: pre.rms || 0,
    peak: pre.peak || 0,
    peakHz: pre.peakHz || 0,
    peakToMedian: pre.peakToMedian || 0
  }
}

export function createFeedbackRisk(options = {}) {
  const confirmGrowMs = options.confirmGrowMs ?? CONFIRM_GROW_MS
  const confirmHoldMs = options.confirmHoldMs ?? CONFIRM_HOLD_MS
  const extremeMs = options.extremeMs ?? EXTREME_MS
  const releaseMs = options.releaseMs ?? RELEASE_MS
  const cooldownMs = options.cooldownMs ?? COOLDOWN_MS
  const sources = new Map()
  const events = []
  let diagnostics = options.diagnostics === true
  let build = options.build || null
  const rawRefused = options.recordRaw === true
  let clock = 0
  let alert = false
  let suspected = false
  let dismissed = false
  let hz = null
  let sourceId = null
  let reason = null
  let phase = 'idle'
  let cooldownUntil = 0

  function source(id) {
    let found = sources.get(id)
    if (!found) {
      found = blankSource()
      sources.set(id, found)
    }
    return found
  }

  function classify(state, frame) {
    const ratio = frame.peakToMedian || 0
    const rms = frame.rms || 0
    const early = state.rms[0] || 0
    const late = state.rms[state.rms.length - 1] || 0
    const growing = state.rms.length >= 5 && early >= 0.02 && late >= MIN_RMS && late >= early * 1.35
    if (growing && state.stableMs >= confirmGrowMs) return 'growing'
    if (ratio >= EXTREME && state.stableMs >= extremeMs && rms >= 0.06) return 'extreme'
    if (state.stableMs >= confirmHoldMs) return 'held'
    return null
  }

  function refresh() {
    let best = null
    for (const [id, state] of sources) {
      if (!state.latched) continue
      if (!best || state.stableMs >= best.stableMs) best = { id, state }
    }
    if (!best) {
      alert = false
      suspected = false
      dismissed = false
      hz = null
      sourceId = null
      reason = null
      phase = 'idle'
      return
    }
    suspected = true
    hz = Math.round(best.state.latchedHz || best.state.trackHz)
    sourceId = best.id
    reason = best.state.reason
    if (phase === 'suppressed' && clock < cooldownUntil) {
      alert = false
      dismissed = true
      return
    }
    phase = 'alerting'
    alert = true
    dismissed = false
  }

  function status() {
    return { alert, suspected, dismissed, hz, sourceId, reason }
  }

  function note(frame, state, extra) {
    if (!diagnostics) return
    const bands = Array.isArray(frame.bands)
      ? frame.bands.map((band) => ({
        from: Number(band?.from) || 0,
        to: Number(band?.to) || 0,
        peak: Number(band?.peak) || 0
      }))
      : null
    events.push({
      t: clock,
      sourceId: String(frame.id || 'local'),
      peakHz: frame.peakHz || 0,
      bands,
      rms: frame.rms || 0,
      peak: frame.peak || 0,
      peakToMedian: frame.peakToMedian || 0,
      stableMs: state?.stableMs || 0,
      playing: frame.playing !== false,
      playback: frame.playback || (frame.playing === false ? 'not-playing' : 'playing'),
      protection: copyProtection(frame.protection),
      pre: copyPre(frame),
      gapMs: extra.gapMs || 0,
      decision: extra.decision,
      reject: extra.reject,
      alert,
      suspected,
      rawRecording: false
    })
    if (events.length > MAX_EVENTS) events.shift()
  }

  function diagnosticsReport() {
    return {
      enabled: diagnostics,
      rawRecording: false,
      rawRefused,
      build,
      thresholds: RISK_THRESHOLDS,
      events: diagnostics ? events.map((item) => ({ ...item })) : []
    }
  }

  function enableDiagnostics(flag = true, meta = {}) {
    diagnostics = flag === true
    if (meta && meta.build) build = String(meta.build)
    if (!diagnostics) events.length = 0
    return diagnosticsReport()
  }

  function push(frame = {}, dtMs = 100, nowMs) {
    const id = String(frame.id || 'local')
    const state = source(id)
    const hinted = dtMs > 0 ? dtMs : 0
    let dt = hinted
    // nowMs is the shared sample time. Every source in one tick names the
    // same instant, so the cooldown clock moves once. Per-source confirm and
    // release still use that source's own gap, including a throttled timer.
    if (Number.isFinite(nowMs)) {
      if (state.lastAt != null) dt = Math.max(0, nowMs - state.lastAt)
      state.lastAt = nowMs
      if (nowMs > clock) clock = nowMs
    } else {
      clock += dt
    }
    state.rms.push(frame.rms || 0)
    if (state.rms.length > 8) state.rms.shift()
    const gapMs = dt >= GAP_MS ? dt : 0
    if (!candidate(frame)) {
      state.stableMs = 0
      state.clearMs += dt
      let released = false
      if (state.clearMs >= releaseMs) {
        state.latched = false
        state.reason = null
        released = true
      }
      refresh()
      let reject = playbackReject(frame)
      if (!reject && protectionActive(frame) && candidate({ ...frame.pre, playing: frame.playing !== false })) {
        reject = 'protection-first'
      }
      if (!reject) reject = featureReject(frame)
      if (!reject) reject = released ? 'released' : 'rejected'
      note(frame, state, { decision: released ? 'released' : 'rejected', reject, gapMs })
      return status()
    }
    state.clearMs = 0
    const nextHz = frame.peakHz || 0
    const previousHz = state.trackHz
    let jumped = false
    if (!previousHz || Math.abs(nextHz - previousHz) > HZ_TOL) {
      state.trackHz = nextHz
      state.stableMs = dt
      state.latched = false
      state.reason = null
      jumped = Boolean(previousHz)
    } else {
      state.stableMs += dt
    }
    const why = classify(state, frame)
    if (why) {
      state.latched = true
      state.reason = why
      state.latchedHz = state.trackHz
    }
    refresh()
    let decision = 'confirming'
    let reject = 'confirming'
    if (state.latched && dismissed && !alert) {
      decision = 'cooldown'
      reject = 'cooldown'
    } else if (jumped && !state.latched) {
      decision = 'reset'
      reject = 'frequency-changed'
    } else if (state.latched) {
      decision = 'latched'
      reject = null
    }
    note(frame, state, { decision, reject, gapMs })
    return status()
  }

  function dismiss() {
    if (phase !== 'alerting' && !alert) return status()
    phase = 'suppressed'
    alert = false
    dismissed = true
    cooldownUntil = clock + cooldownMs
    return status()
  }

  function clearSource(id, meta = {}) {
    const key = String(id)
    const state = sources.get(key) || blankSource()
    sources.delete(key)
    refresh()
    note({
      id: key,
      playing: false,
      playback: meta.playback || 'switched',
      protection: meta.protection || null,
      rms: 0,
      peak: 0,
      peakHz: state.trackHz || 0,
      peakToMedian: 0
    }, state, { decision: 'cleared', reject: meta.reason || 'source-cleared', gapMs: 0 })
    return status()
  }

  function reset() {
    sources.clear()
    events.length = 0
    clock = 0
    alert = false
    suspected = false
    dismissed = false
    hz = null
    sourceId = null
    reason = null
    phase = 'idle'
    cooldownUntil = 0
    return status()
  }

  return { push, dismiss, clearSource, reset, status, diagnostics: diagnosticsReport, enableDiagnostics }
}

export function feedbackRiskActions({ micLive = false, speakerMuted = false } = {}) {
  const actions = []
  if (!speakerMuted) actions.push({ id: 'mute-speaker', label: '关闭本机扬声器' })
  if (micLive) actions.push({ id: 'mute-both', label: '关闭本机麦克风与扬声器' })
  actions.push({ id: 'dismiss', label: '暂时忽略' })
  actions.push({ id: 'why', label: '了解原因' })
  return actions
}

export function audioIntent(state, intent) {
  const speakerMuted = Boolean(state?.speakerMuted)
  const micLive = Boolean(state?.micLive)
  if (intent === 'mute-speaker') return { speakerMuted: true, micLive }
  if (intent === 'mute-both') return { speakerMuted: true, micLive: false }
  return { speakerMuted, micLive }
}
