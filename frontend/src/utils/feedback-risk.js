// Suspected acoustic feedback from a sustained narrow tone.
// A tone is not proof that two devices share a room, and this module
// never reads an address, a network, or an account. It also does not
// read the howl guard's gain: ducked is a separate protection state.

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

export const RISK_NOTICE = '检测到疑似啸叫或声学反馈。附近可能存在同时开启音频的会议设备，建议使用耳机或关闭其中一台设备的音频。'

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

export function createFeedbackRisk(options = {}) {
  const confirmGrowMs = options.confirmGrowMs ?? CONFIRM_GROW_MS
  const confirmHoldMs = options.confirmHoldMs ?? CONFIRM_HOLD_MS
  const extremeMs = options.extremeMs ?? EXTREME_MS
  const releaseMs = options.releaseMs ?? RELEASE_MS
  const cooldownMs = options.cooldownMs ?? COOLDOWN_MS
  const sources = new Map()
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
    if (!candidate(frame)) {
      state.stableMs = 0
      state.clearMs += dt
      if (state.clearMs >= releaseMs) {
        state.latched = false
        state.reason = null
      }
      refresh()
      return status()
    }
    state.clearMs = 0
    const nextHz = frame.peakHz || 0
    if (!state.trackHz || Math.abs(nextHz - state.trackHz) > HZ_TOL) {
      state.trackHz = nextHz
      state.stableMs = dt
      state.latched = false
      state.reason = null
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

  function clearSource(id) {
    sources.delete(String(id))
    refresh()
    return status()
  }

  function reset() {
    sources.clear()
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

  return { push, dismiss, clearSource, reset, status }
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
