// Narrow howl suppressor. Notches come in slowly and leave more slowly.
// Broadband gain is only a backstop, and it never drops below 0.45.
// This module is the pure-JS process() surface. It is not in the meeting graph.

const GAIN_FLOOR = 0.45
const MAX_DEPTH_DB = 18
const MAX_NOTCHES = 3
const NOTCH_Q = 10
const FEATURE_RATIO = 80
const FEATURE_RMS = 0.05
const FEATURE_PEAK = 0.11
const FEATURE_CONFIRM_MS = 200
const FEATURE_ATTACK_MS = 120
const FEATURE_RELEASE_MS = 2000

export function designPeaking(sampleRate, freq, q, gainDb) {
  const nyquist = sampleRate * 0.45
  const f0 = Math.min(Math.max(40, freq), nyquist)
  const depth = Math.max(-MAX_DEPTH_DB, Math.min(0, gainDb))
  const A = 10 ** (depth / 40)
  const w0 = (2 * Math.PI * f0) / sampleRate
  const cos = Math.cos(w0)
  const sin = Math.sin(w0)
  const alpha = sin / (2 * Math.max(0.5, q))
  const b0 = 1 + alpha * A
  const b1 = -2 * cos
  const b2 = 1 - alpha * A
  const a0 = 1 + alpha / A
  const a1 = -2 * cos
  const a2 = 1 - alpha / A
  return {
    b0: b0 / a0,
    b1: b1 / a0,
    b2: b2 / a0,
    a1: a1 / a0,
    a2: a2 / a0
  }
}

export function biquadStep(state, x, coeff) {
  const y = coeff.b0 * x + state.z1
  state.z1 = coeff.b1 * x - coeff.a1 * y + state.z2
  state.z2 = coeff.b2 * x - coeff.a2 * y
  return y
}

function goertzel(samples, sampleRate, hz) {
  const coeff = 2 * Math.cos((2 * Math.PI * hz) / sampleRate)
  let s0 = 0
  let s1 = 0
  let s2 = 0
  for (let i = 0; i < samples.length; i++) {
    s0 = samples[i] + coeff * s1 - s2
    s2 = s1
    s1 = s0
  }
  return Math.sqrt(Math.max(0, s1 * s1 + s2 * s2 - coeff * s1 * s2)) / samples.length
}

function measureBlock(samples, sampleRate) {
  let sum = 0
  let peak = 0
  for (let i = 0; i < samples.length; i++) {
    const value = samples[i]
    const mag = value < 0 ? -value : value
    if (mag > peak) peak = mag
    sum += value * value
  }
  const rms = Math.sqrt(sum / Math.max(1, samples.length))
  const limit = Math.min(6000, sampleRate * 0.45)
  const bins = []
  for (let hz = 120; hz <= limit; hz += 40) bins.push({ hz, mag: goertzel(samples, sampleRate, hz) })
  let best = { hz: 0, mag: 0 }
  for (const bin of bins) if (bin.mag > best.mag) best = bin
  if (best.hz) {
    for (let hz = best.hz - 30; hz <= best.hz + 30; hz += 10) {
      if (hz < 80 || hz > limit) continue
      const mag = goertzel(samples, sampleRate, hz)
      if (mag > best.mag) best = { hz, mag }
    }
  }
  let second = 0
  for (const bin of bins) {
    if (Math.abs(bin.hz - best.hz) <= 80) continue
    if (bin.mag > second) second = bin.mag
  }
  const secondRatio = second > 1e-8 ? best.mag / second : (best.mag > 1e-6 ? 1000 : 0)
  return { rms, peak, peakHz: best.hz, secondRatio }
}

function emptyNotch() {
  return { hz: 0, depth: 0, engaged: false, quietMs: 0, z1: 0, z2: 0, coeff: null, coeffDepth: 1 }
}

export function createFeedbackSuppressor(options = {}) {
  const gainFloor = Math.max(GAIN_FLOOR, Number(options.gainFloor) || GAIN_FLOOR)
  const notches = [emptyNotch(), emptyNotch(), emptyNotch()]
  const recent = []
  let gain = 1
  let targetGain = 1
  let protecting = false
  let ducked = false
  let lastHz = null
  let stableMs = 0
  let goneMs = 0
  let trackHz = 0
  let trackMs = 0
  let prevOutRms = 0
  let growMs = 0
  let spread = 1

  function notchView() {
    return notches
      .filter((notch) => notch.hz && notch.depth < -0.4)
      .map((notch) => ({ hz: Math.round(notch.hz), depthDb: notch.depth }))
  }

  function assignNotch(hz) {
    let slot = notches.find((notch) => notch.hz && Math.abs(notch.hz - hz) <= 50)
    if (!slot) slot = notches.find((notch) => !notch.engaged && notch.depth > -1)
    if (!slot) {
      slot = notches[0]
      for (const notch of notches) if (notch.depth > slot.depth) slot = notch
    }
    slot.hz = hz
    slot.engaged = true
    slot.quietMs = 0
  }

  function slewToward(value, target, dtMs, attackMs, releaseMs) {
    if (target === value) return target
    const tau = target < value ? attackMs : releaseMs
    const step = (1 - gainFloor) * dtMs / tau
    if (target < value) return Math.max(target, value - step)
    return Math.min(target, value + step)
  }

  function push(features = {}, dtMs = 100) {
    const frame = {
      rms: features.rms || 0,
      peak: features.peak || 0,
      peakHz: features.peakHz || 0,
      peakToMedian: features.peakToMedian || 0
    }
    const dt = dtMs > 0 ? dtMs : 0
    recent.push(frame.rms)
    if (recent.length > 8) recent.shift()
    const mean = recent.reduce((sum, value) => sum + value, 0) / recent.length
    const variance = recent.reduce((sum, value) => sum + (value - mean) ** 2, 0) / recent.length
    spread = mean > 1e-4 ? Math.sqrt(variance) / mean : 1
    const howl = frame.peakToMedian >= FEATURE_RATIO
      && frame.peakHz > 0
      && (frame.rms >= FEATURE_RMS || frame.peak >= FEATURE_PEAK)
    const gone = frame.rms <= 0.002 && frame.peak <= 0.01 && frame.peakToMedian <= 4
    if (howl) {
      if (lastHz == null || Math.abs(frame.peakHz - lastHz) > 40) {
        lastHz = frame.peakHz
        stableMs = dt
      } else {
        stableMs += dt
      }
      goneMs = 0
      const held = protecting && lastHz != null && Math.abs(frame.peakHz - lastHz) <= 40
      if (stableMs >= FEATURE_CONFIRM_MS || held) {
        protecting = true
        targetGain = gainFloor
        assignNotch(frame.peakHz)
      }
    } else if (gone) {
      stableMs = 0
      goneMs += dt
      if (protecting) targetGain = 1
    }
    gain = slewToward(gain, targetGain, dt, FEATURE_ATTACK_MS, FEATURE_RELEASE_MS)
    if (gain <= gainFloor + 1e-4) gain = gainFloor
    if (targetGain === 1 && gain >= 0.999) {
      gain = 1
      if (goneMs > 0) {
        protecting = false
        ducked = false
      }
    }
    const depthTarget = protecting ? -MAX_DEPTH_DB : 0
    for (const notch of notches) {
      if (!notch.hz) continue
      const aimed = notch.engaged ? depthTarget : 0
      notch.depth = slewToward(notch.depth, aimed, dt, 160, 1600)
      if (!notch.engaged && notch.depth > -0.4) {
        notch.hz = 0
        notch.depth = 0
      }
    }
    ducked = protecting || gain < 0.999
    return { ducked, gain, spread, notches: notchView() }
  }

  function refreshCoeffs(notch, sampleRate) {
    if (!notch.hz || notch.depth > -0.15) {
      notch.coeff = null
      return
    }
    if (notch.coeff && Math.abs(notch.depth - notch.coeffDepth) < 0.08) return
    notch.coeff = designPeaking(sampleRate, notch.hz, NOTCH_Q, notch.depth)
    notch.coeffDepth = notch.depth
  }

  function updateSampleTargets(info, dtMs) {
    const fast = info.secondRatio >= 4 && (info.rms >= 0.08 || info.peak >= 0.2)
    const howl = info.secondRatio >= 2.6 && info.peakHz > 90 && (info.rms >= 0.05 || info.peak >= 0.12)
    if (howl && trackHz && Math.abs(info.peakHz - trackHz) <= 40) trackMs += dtMs
    else if (howl) {
      trackHz = info.peakHz
      trackMs = dtMs
    } else {
      trackMs = 0
    }
    const need = fast ? 40 : 140
    if (howl && trackMs >= need) assignNotch(info.peakHz)
    for (const notch of notches) {
      if (!notch.hz) continue
      const near = howl && Math.abs(info.peakHz - notch.hz) <= 50
      if (near) {
        notch.engaged = true
        notch.quietMs = 0
      } else {
        notch.quietMs += dtMs
        if (notch.quietMs > 700) notch.engaged = false
      }
    }
  }

  function followBroadband(outRms, howlBack) {
    const deep = notches.some((notch) => notch.depth < -12)
    if (deep && outRms > prevOutRms * 1.12 && outRms > 0.05) growMs += 20
    else growMs = Math.max(0, growMs - 20)
    if (deep && growMs >= 60) targetGain = gainFloor
    else if (outRms < 0.03) targetGain = 1
    if (targetGain > gain && howlBack && outRms > 0.05) targetGain = gainFloor
    prevOutRms = outRms
  }

  function processChunk(samples, sampleRate, out, offset) {
    const dtMs = (samples.length / sampleRate) * 1000
    const info = measureBlock(samples, sampleRate)
    updateSampleTargets(info, dtMs)
    const attackSamples = 0.028 * sampleRate
    const releaseSamples = 1.7 * sampleRate
    const gainAttack = 0.045 * sampleRate
    const gainRelease = 2.1 * sampleRate
    let energy = 0
    for (let i = 0; i < samples.length; i++) {
      for (const notch of notches) {
        if (!notch.hz) continue
        const target = notch.engaged ? -MAX_DEPTH_DB : 0
        const tau = target < notch.depth ? attackSamples : releaseSamples
        notch.depth += (target - notch.depth) * (1 - Math.exp(-1 / tau))
        if (notch.depth < -MAX_DEPTH_DB) notch.depth = -MAX_DEPTH_DB
        if (notch.depth > 0) notch.depth = 0
        refreshCoeffs(notch, sampleRate)
      }
      const gainTau = targetGain < gain ? gainAttack : gainRelease
      gain += (targetGain - gain) * (1 - Math.exp(-1 / gainTau))
      if (gain < gainFloor) gain = gainFloor
      if (gain > 1) gain = 1
      let y = samples[i]
      for (const notch of notches) {
        if (!notch.coeff) continue
        y = biquadStep(notch, y, notch.coeff)
        if (!Number.isFinite(y)) {
          notch.z1 = 0
          notch.z2 = 0
          y = 0
        }
      }
      y *= gain
      // A sharp notch rings for a few samples when a loud tone disappears.
      // Keep that ring from exceeding the sample that is actually present.
      const follow = Math.max(0.02, (samples[i] < 0 ? -samples[i] : samples[i]) * 2)
      if (notches.some((notch) => notch.coeff) && (y < 0 ? -y : y) > follow) {
        y = (y < 0 ? -follow : follow)
      }
      out[offset + i] = Number.isFinite(y) ? y : 0
      energy += out[offset + i] * out[offset + i]
    }
    const outRms = Math.sqrt(energy / Math.max(1, samples.length))
    followBroadband(outRms, info.secondRatio >= 2.6 && (info.rms >= 0.05 || info.peak >= 0.12))
    const active = notches.some((notch) => notch.engaged || notch.depth < -1)
    ducked = active || gain < 0.999
    protecting = active || targetGain < 1
  }

  function process(samples, sampleRate = 48000) {
    const input = samples instanceof Float32Array ? samples : Float32Array.from(samples || [])
    const out = new Float32Array(input.length)
    const chunk = Math.max(64, Math.round(sampleRate * 0.02))
    for (let start = 0; start < input.length; start += chunk) {
      processChunk(input.subarray(start, start + chunk), sampleRate, out, start)
    }
    return out
  }

  function processFixed(samples, sampleRate, spec, fixedGain = 1) {
    const input = samples instanceof Float32Array ? samples : Float32Array.from(samples || [])
    const setup = (spec || []).slice(0, MAX_NOTCHES).map((notch) => ({
      coeff: designPeaking(sampleRate, notch.hz, notch.q || NOTCH_Q, notch.depthDb),
      z1: 0,
      z2: 0
    }))
    const out = new Float32Array(input.length)
    const level = Math.max(GAIN_FLOOR, Math.min(1, fixedGain))
    for (let i = 0; i < input.length; i++) {
      let y = input[i]
      for (const notch of setup) y = biquadStep(notch, y, notch.coeff)
      out[i] = y * level
    }
    return out
  }

  function inspect() {
    return {
      ducked,
      gain,
      spread,
      notches: notchView()
    }
  }

  return { push, process, processFixed, inspect }
}
