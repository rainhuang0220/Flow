import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createFeedbackSuppressor, designPeaking } from './feedback-suppressor.js'
import { createWorkletKernel, designPeaking as designPeakingWorklet } from '../../public/audio/feedback-worklet.js'

// Frozen copy of createHowlGuard at 6094538396559c139701bac2de69f7e70ef25cf8.
// Do not import the module under test for this path.
function legacyHowlGuard({
  rmsFloor = 0.08,
  peakFloor = 0.5,
  peakRatio = 40,
  spreadMax = 0.35,
  holdMs = 1000,
  releaseMs = 800,
  duckedGain = 0.3
} = {}) {
  const recent = []
  let hz = null
  let held = 0
  let clearFor = 0
  let ducked = false
  return {
    push({ rms = 0, peak = 0, peakHz = 0, peakToMedian = 0 } = {}, dtMs = 100) {
      recent.push(rms)
      if (recent.length > 8) recent.shift()
      const mean = recent.reduce((sum, value) => sum + value, 0) / recent.length
      const variance = recent.reduce((sum, value) => sum + (value - mean) ** 2, 0) / recent.length
      const spread = mean > 1e-4 ? Math.sqrt(variance) / mean : 1
      const loud = rms >= rmsFloor || peak >= peakFloor
      const tonal = loud && peakToMedian >= peakRatio && spread <= spreadMax && recent.length >= 6
      if (tonal && hz != null && Math.abs(peakHz - hz) <= 40) {
        held += dtMs
        clearFor = 0
      } else if (tonal) {
        hz = peakHz
        held = 0
        clearFor = 0
      } else {
        hz = null
        held = 0
        clearFor += dtMs
      }
      if (!ducked && held >= holdMs) ducked = true
      if (ducked && clearFor >= releaseMs) ducked = false
      return { ducked, gain: ducked ? duckedGain : 1, spread }
    }
  }
}

function clipSample(value) {
  if (value > 0.98) return 0.98
  if (value < -0.98) return -0.98
  return value
}

function rmsOf(samples, start, end) {
  let sum = 0
  const n = Math.max(1, end - start)
  let peak = 0
  for (let i = start; i < end; i++) {
    const value = samples[i]
    const mag = value < 0 ? -value : value
    if (mag > peak) peak = mag
    sum += value * value
  }
  return { rms: Math.sqrt(sum / n), peak }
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

function analyzeBlock(samples, sampleRate) {
  let sum = 0
  let peak = 0
  for (let i = 0; i < samples.length; i++) {
    const value = samples[i]
    const mag = value < 0 ? -value : value
    if (mag > peak) peak = mag
    sum += value * value
  }
  const rms = Math.sqrt(sum / samples.length)
  let maxMag = 0
  let peakHz = 0
  const mags = []
  for (let hz = 100; hz <= 4000; hz += 25) {
    const mag = goertzel(samples, sampleRate, hz)
    mags.push(mag)
    if (mag > maxMag) {
      maxMag = mag
      peakHz = hz
    }
  }
  const sorted = mags.slice().sort((a, b) => a - b)
  const median = sorted[sorted.length >> 1] || 0
  const peakToMedian = median > 1e-8 ? maxMag / median : (maxMag > 1e-6 ? 1000 : 0)
  return { rms, peak, peakHz, peakToMedian }
}

function runLoop({ mode, feedback = 0.9, reflections = 1, seconds = 4, sampleRate = 16000 }) {
  const delayMs = reflections > 1 ? [40, 47] : [40]
  const delays = delayMs.map((ms) => new Float64Array(Math.round((ms / 1000) * sampleRate)))
  const indexes = delayMs.map(() => 0)
  const hop = Math.round(0.02 * sampleRate)
  const total = Math.round(seconds * sampleRate)
  const speaker = new Float64Array(total)
  const guard = mode === 'legacy' ? legacyHowlGuard() : null
  const suppressor = mode === 'modern' ? createFeedbackSuppressor() : null
  let gain = 1
  let pending = []
  let pendingMs = 0
  let duckedAt = null
  for (let start = 0; start < total; start += hop) {
    const count = Math.min(hop, total - start)
    const mic = new Float32Array(count)
    const writes = []
    for (let i = 0; i < count; i++) {
      const t = (start + i) / sampleRate
      const exc = t < 0.3 ? 0.32 * Math.sin(2 * Math.PI * 2000 * t) : 0
      let fb = 0
      const at = []
      for (let r = 0; r < delays.length; r++) {
        at.push(indexes[r])
        fb += feedback * delays[r][indexes[r]]
        indexes[r] = (indexes[r] + 1) % delays[r].length
      }
      writes.push(at)
      mic[i] = clipSample(exc + fb)
    }
    let out
    if (mode === 'legacy') {
      pending.push(mic)
      pendingMs += (count / sampleRate) * 1000
      if (pendingMs >= 99) {
        const joined = new Float32Array(pending.reduce((sum, block) => sum + block.length, 0))
        let offset = 0
        for (const block of pending) {
          joined.set(block, offset)
          offset += block.length
        }
        const decision = guard.push(analyzeBlock(joined, sampleRate), 100)
        if (decision.ducked && duckedAt == null) duckedAt = start / sampleRate
        gain = decision.gain
        pending = []
        pendingMs = 0
      }
      out = new Float32Array(count)
      for (let i = 0; i < count; i++) out[i] = clipSample(mic[i] * gain)
    } else {
      out = suppressor.process(mic, sampleRate)
    }
    for (let i = 0; i < count; i++) {
      const y = clipSample(out[i])
      speaker[start + i] = y
      for (let r = 0; r < delays.length; r++) delays[r][writes[i][r]] = y
    }
  }
  const exciteEnd = Math.round(0.3 * sampleRate)
  let peakAfter = 0
  for (let i = exciteEnd; i < speaker.length; i++) {
    const mag = speaker[i] < 0 ? -speaker[i] : speaker[i]
    if (mag > peakAfter) peakAfter = mag
  }
  const win = Math.round(0.5 * sampleRate)
  const windows = []
  for (let start = 0; start + win <= speaker.length; start += win) {
    windows.push({ t: (start + win) / sampleRate, ...rmsOf(speaker, start, start + win) })
  }
  let regrowth = null
  if (duckedAt != null) {
    const just = windows.find((window) => window.t > duckedAt + 0.49)
    if (just) {
      for (const window of windows) {
        if (window.t > just.t + 0.4 && window.rms > just.rms) {
          regrowth = { just, later: window }
          break
        }
      }
    }
  }
  let oscillations = 0
  for (let i = 1; i < windows.length; i++) {
    if (windows[i].t <= 0.3) continue
    if (windows[i - 1].t <= 0.3) continue
    if (windows[i].rms >= 2 * windows[i - 1].rms && windows[i].rms > 1e-4) oscillations += 1
  }
  return { peakAfter, windows, duckedAt, regrowth, oscillations, speaker }
}

function speechStack(sampleRate, seconds) {
  const n = Math.round(sampleRate * seconds)
  const input = new Float32Array(n)
  const amps = [1, 0.7, 0.48, 0.33, 0.2]
  for (let i = 0; i < n; i++) {
    const t = i / sampleRate
    const env = 0.22 + 0.12 * Math.sin(2 * Math.PI * 3.1 * t) + 0.06 * Math.sin(2 * Math.PI * 8.3 * t)
    let sample = 0
    for (let h = 0; h < amps.length; h++) sample += amps[h] * Math.sin(2 * Math.PI * 1000 * (h + 1) * t)
    input[i] = env * sample * 0.18
  }
  return input
}

test('one 2000 Hz frame is attenuated by the js process and the worklet kernel', () => {
  const sampleRate = 48000
  const n = 480
  const input = new Float32Array(n)
  for (let i = 0; i < n; i++) input[i] = 0.45 * Math.sin((2 * Math.PI * 2000 * i) / sampleRate)
  const inputRms = rmsOf(input, 0, n).rms
  const suppressor = createFeedbackSuppressor()
  const js = suppressor.processFixed(input, sampleRate, [{ hz: 2000, depthDb: -18, q: 10 }], 1)
  const kernel = createWorkletKernel(sampleRate)
  kernel.setTargets([{ hz: 2000, depthDb: -18, q: 10 }], 1)
  const wk = kernel.process(input)
  const jsRms = rmsOf(js, 0, js.length).rms
  const wkRms = rmsOf(wk, 0, wk.length).rms
  assert.ok(jsRms < inputRms * 0.4, `js ${jsRms} input ${inputRms}`)
  assert.ok(wkRms < inputRms * 0.4, `worklet ${wkRms} input ${inputRms}`)
  assert.ok(Math.abs(jsRms - wkRms) / inputRms < 0.05)
  const a = designPeaking(sampleRate, 2000, 10, -18)
  const b = designPeakingWorklet(sampleRate, 2000, 10, -18)
  for (const key of ['b0', 'b1', 'b2', 'a1', 'a2']) {
    assert.ok(Math.abs(a[key] - b[key]) < 1e-12, key)
  }
})

test('process slews into a howl instead of jumping the sample gain', () => {
  const sampleRate = 16000
  const n = sampleRate
  const input = new Float32Array(n)
  for (let i = 0; i < n; i++) input[i] = 0.4 * Math.sin((2 * Math.PI * 2000 * i) / sampleRate)
  const suppressor = createFeedbackSuppressor()
  const hop = 320
  const output = new Float32Array(n)
  for (let start = 0; start < n; start += hop) {
    output.set(suppressor.process(input.subarray(start, start + hop), sampleRate), start)
  }
  const win = Math.round(0.005 * sampleRate)
  let prev = null
  for (let start = win; start + win < n; start += win) {
    const env = rmsOf(output, start, start + win).rms
    if (prev != null && prev > 0.05 && env < prev * 0.5) {
      assert.fail(`envelope jumped ${prev.toFixed(4)} -> ${env.toFixed(4)}`)
    }
    prev = env
  }
  const state = suppressor.inspect()
  assert.ok(state.notches.length <= 3)
  for (const notch of state.notches) assert.ok(notch.depthDb >= -18.01)
  assert.ok(state.gain >= 0.45)
  const late = rmsOf(output, Math.round(0.6 * sampleRate), n).rms
  const early = rmsOf(input, 0, Math.round(0.1 * sampleRate)).rms
  assert.ok(late < early * 0.5, `late ${late} early ${early}`)
})

test('a harmonic stack with moving amplitude keeps at least half its level', () => {
  const sampleRate = 16000
  const input = speechStack(sampleRate, 1.5)
  const suppressor = createFeedbackSuppressor()
  const hop = 320
  const output = new Float32Array(input.length)
  for (let start = 0; start < input.length; start += hop) {
    const count = Math.min(hop, input.length - start)
    output.set(suppressor.process(input.subarray(start, start + count), sampleRate), start)
  }
  const inRms = rmsOf(input, 0, input.length).rms
  const outRms = rmsOf(output, 0, output.length).rms
  const ratio = outRms / inRms
  const depth = (suppressor.inspect().notches || []).reduce((min, notch) => Math.min(min, notch.depthDb), 0)
  console.log(JSON.stringify({ speechRatio: Number(ratio.toFixed(4)), speechNotchDb: Number(depth.toFixed(2)) }))
  assert.ok(ratio >= 0.5, `speech ratio ${ratio}`)
  assert.ok(depth > -6, `speech notch ${depth}`)
})

test('bounded howl loop: legacy regrows, the suppressor does not', () => {
  // One 40ms hop at 0.9 decays before the old guard can duck, so the
  // restore bug is measured with a second 0.9 tap 47ms later. The sum can
  // sit on the 0.98 ceiling and rebuild after gain returns to 1.
  const modern = runLoop({ mode: 'modern', feedback: 0.9, reflections: 1, seconds: 3 })
  const legacyPlain = runLoop({ mode: 'legacy', feedback: 0.9, reflections: 1, seconds: 3 })
  const legacy = runLoop({ mode: 'legacy', feedback: 0.9, reflections: 2, seconds: 6 })
  console.log(JSON.stringify({
    modernPeak: Number(modern.peakAfter.toFixed(4)),
    modernOsc: modern.oscillations,
    modernWindows: modern.windows.map((window) => Number(window.rms.toFixed(4))),
    legacyPlainDuck: legacyPlain.duckedAt,
    legacyPlainWindows: legacyPlain.windows.map((window) => Number(window.rms.toFixed(4))),
    legacyDuck: legacy.duckedAt,
    legacyJust: legacy.regrowth ? Number(legacy.regrowth.just.rms.toFixed(4)) : null,
    legacyLater: legacy.regrowth ? Number(legacy.regrowth.later.rms.toFixed(4)) : null,
    legacyWindows: legacy.windows.map((window) => Number(window.rms.toFixed(4)))
  }))
  // A notch can ring for one sample after the seed. That is not a new howl.
  // The loop is stable when later half-second windows stay small and do not rise.
  const tail = modern.windows.slice(1)
  assert.ok(tail.every((window) => window.rms < 0.01), `tail ${tail.map((window) => window.rms)}`)
  assert.ok(modern.windows[modern.windows.length - 1].rms < 0.001)
  assert.equal(modern.oscillations, 0)
  assert.equal(legacyPlain.duckedAt, null)
  assert.ok(legacy.duckedAt != null, 'legacy never ducked')
  assert.ok(legacy.regrowth, 'legacy did not regrow after the duck')
  assert.ok(legacy.regrowth.later.rms > legacy.regrowth.just.rms)
  const burst = rmsOf(modern.speaker, 0, Math.round(0.3 * 16000)).rms
  assert.ok(burst > 0.01, 'suppressor zeroed the burst')
})
