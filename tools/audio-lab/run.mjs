// Synthetic echo and feedback measurements. No microphone, no speakers.
// The howl guard is the frozen copy in legacy-howl-guard.js, not the live module.
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHowlGuard } from './legacy-howl-guard.js'
import { createFeedbackRisk, RISK_THRESHOLDS, protectionNotice } from '../../frontend/src/utils/feedback-risk.js'
import { createFeedbackSuppressor } from '../../frontend/src/utils/feedback-suppressor.js'

const SAMPLE_RATE = 48000
const CLIP = 0.98
// Meeting page steps the guard every 100 ms and passes dt 100.
const GUARD_HOP_MS = 100
const GUARD_DT_MS = 100
const GROWTH_WINDOW_MS = 200
const GROWTH_RATIO = 2
// Windows at or below this RMS are silence. They cannot anchor a re-growth.
const SILENCE_RMS = 1e-4
const NARROW_RATIO = 40
const HARMONICS = [200, 400, 600, 800]
const HOWL_HZ = 2000
const COUPLING = 0.85
const LOOP_DELAY_MS = 40
const SEED_MS = 250
// A 250 ms seed ends before the guard's 1 s hold. The sustained tone is long
// enough for the cut and the release. Amplitude 0.05 sits under the RMS floor
// once gain is 0.3, and above it while gain is 1.
const SUSTAINED_MS = 3000
const SUSTAINED_AMPLITUDE = 0.05
const ECHO_DELAY_MS = 80
const ECHO_GAIN = 0.4

const here = dirname(fileURLToPath(import.meta.url))

function round(value, digits) {
  if (value == null || Number.isNaN(value)) return value
  const scale = 10 ** digits
  return Math.round(value * scale) / scale
}

function dbToRms(dbfs) {
  return 10 ** (dbfs / 20)
}

function mulberry32(seed) {
  let state = seed >>> 0
  return function next() {
    state = (state + 0x6d2b79f5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function makeNoise(length, rms, seed) {
  const next = mulberry32(seed)
  const out = new Float32Array(length)
  let sum = 0
  for (let i = 0; i < length; i++) {
    const sample = next() * 2 - 1
    out[i] = sample
    sum += sample * sample
  }
  const scale = rms / Math.sqrt(sum / length)
  for (let i = 0; i < length; i++) out[i] *= scale
  return out
}

function meanSquare(samples) {
  let sum = 0
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i]
  return samples.length ? sum / samples.length : 0
}

function pearson(left, right) {
  const n = Math.min(left.length, right.length)
  let meanL = 0
  let meanR = 0
  for (let i = 0; i < n; i++) {
    meanL += left[i]
    meanR += right[i]
  }
  meanL /= n
  meanR /= n
  let num = 0
  let denL = 0
  let denR = 0
  for (let i = 0; i < n; i++) {
    const a = left[i] - meanL
    const b = right[i] - meanR
    num += a * b
    denL += a * a
    denR += b * b
  }
  if (denL === 0 || denR === 0) return null
  return num / Math.sqrt(denL * denR)
}

function voiced(timeSec, localSec, durationSec, phase) {
  const attack = 0.08
  const release = 0.12
  let gate = 1
  if (localSec < attack) {
    gate = 0.5 * (1 - Math.cos((Math.PI * localSec) / attack))
  } else if (localSec > durationSec - release) {
    const left = Math.max(0, durationSec - localSec)
    gate = 0.5 * (1 - Math.cos((Math.PI * left) / release))
  }
  const ripple = 0.75 + 0.25 * Math.sin(2 * Math.PI * 3 * localSec + phase)
  let sum = 0
  for (const freq of HARMONICS) sum += Math.sin(2 * Math.PI * freq * timeSec + phase)
  return 0.45 * gate * ripple * (sum / HARMONICS.length)
}

function howlSample(timeSec) {
  return 0.5 * Math.sin(2 * Math.PI * HOWL_HZ * timeSec)
}

function fftPeak(time) {
  const n = time.length
  const re = new Float64Array(n)
  const im = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    const window = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (n - 1)))
    re[i] = time[i] * window
  }
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1
    for (; j & bit; bit >>= 1) j ^= bit
    j ^= bit
    if (i < j) {
      const swap = re[i]
      re[i] = re[j]
      re[j] = swap
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const angle = (-2 * Math.PI) / len
    const stepRe = Math.cos(angle)
    const stepIm = Math.sin(angle)
    for (let i = 0; i < n; i += len) {
      let twRe = 1
      let twIm = 0
      const half = len >> 1
      for (let k = 0; k < half; k++) {
        const even = i + k
        const odd = even + half
        const oddRe = re[odd] * twRe - im[odd] * twIm
        const oddIm = re[odd] * twIm + im[odd] * twRe
        re[odd] = re[even] - oddRe
        im[odd] = im[even] - oddIm
        re[even] += oddRe
        im[even] += oddIm
        const nextRe = twRe * stepRe - twIm * stepIm
        twIm = twRe * stepIm + twIm * stepRe
        twRe = nextRe
      }
    }
  }
  let max = 0
  let maxBin = 1
  const mags = new Float64Array(n / 2 - 1)
  for (let k = 1; k < n / 2; k++) {
    const mag = Math.hypot(re[k], im[k])
    mags[k - 1] = mag
    if (mag > max) {
      max = mag
      maxBin = k
    }
  }
  const sorted = Array.from(mags).sort((a, b) => a - b)
  const median = sorted[sorted.length >> 1] || 0
  return {
    peakHz: Math.round((maxBin * SAMPLE_RATE) / n),
    peakToMedian: median > 0 ? max / median : 0,
    peakMag: max
  }
}

function analyze(samples) {
  const length = samples.length
  let sum = 0
  let peak = 0
  const rmsStart = Math.max(0, length - 256)
  let count = 0
  for (let i = rmsStart; i < length; i++) {
    const value = samples[i]
    const abs = value < 0 ? -value : value
    sum += value * value
    if (abs > peak) peak = abs
    count++
  }
  const rms = Math.sqrt(sum / count)
  if (rms < 1e-12) {
    return { rms: 0, peak: 0, peakHz: null, peakToMedian: 0, peakMag: 0 }
  }
  const spec = new Float32Array(2048)
  const take = Math.min(2048, length)
  spec.set(samples.subarray(length - take), 2048 - take)
  const found = fftPeak(spec)
  return { rms, peak, peakHz: found.peakHz, peakToMedian: found.peakToMedian, peakMag: found.peakMag }
}

function isHowl(features) {
  return features.peakHz != null
    && Math.abs(features.peakHz - HOWL_HZ) <= 40
    && features.peakToMedian >= NARROW_RATIO
    && features.rms >= 0.08
}

function renderTimeline() {
  const segments = [
    { name: 'silence', seconds: 0.5, kind: 'silence' },
    { name: 'near', seconds: 1.0, kind: 'near' },
    { name: 'stop', seconds: 1.5, kind: 'silence' },
    { name: 'far', seconds: 1.0, kind: 'far' },
    { name: 'doubletalk', seconds: 1.5, kind: 'doubletalk' },
    { name: 'endSilence', seconds: 1.5, kind: 'silence' }
  ]
  let total = 0
  for (const segment of segments) {
    segment.start = total
    segment.length = Math.round(segment.seconds * SAMPLE_RATE)
    total += segment.length
  }
  const samples = new Float32Array(total)
  for (const segment of segments) {
    for (let i = 0; i < segment.length; i++) {
      const local = i / SAMPLE_RATE
      const time = (segment.start + i) / SAMPLE_RATE
      if (segment.kind === 'near') samples[segment.start + i] = voiced(time, local, segment.seconds, 0)
      else if (segment.kind === 'far') samples[segment.start + i] = voiced(time, local, segment.seconds, Math.PI / 2)
      else if (segment.kind === 'doubletalk') {
        samples[segment.start + i] = voiced(time, local, segment.seconds, 0) + voiced(time, local, segment.seconds, Math.PI / 2)
      }
    }
  }
  return { samples, segments }
}

function analyzeAt(signal, end) {
  const start = Math.max(0, end - 2048)
  return analyze(signal.subarray(start, end))
}

function regionReport(samples, start, end) {
  const hop = Math.round((SAMPLE_RATE * GUARD_HOP_MS) / 1000)
  const slice = samples.subarray(start, end)
  const residualEnergy = meanSquare(slice)
  let growthFrames = 0
  let bestMag = 0
  let bestHz = null
  let previous = null
  const base = Math.max(0, start - hop)
  for (let n = base; n + hop <= end; n += hop) {
    const features = analyze(samples.subarray(n, n + hop))
    const inside = n >= start
    if (inside && features.peakMag > bestMag && features.rms >= SILENCE_RMS) {
      bestMag = features.peakMag
      bestHz = features.peakHz
    }
    if (inside && previous && features.rms >= SILENCE_RMS && features.peakToMedian >= NARROW_RATIO && features.peakHz != null) {
      const continued = previous.peakHz == null
        || previous.rms < SILENCE_RMS
        || Math.abs(features.peakHz - previous.peakHz) <= 40
      if (continued && features.peakMag > previous.peakMag * 1.02) growthFrames++
    }
    previous = features
  }
  return {
    narrowbandPeakGrows: growthFrames > 0,
    growthSeconds: round(growthFrames * (GUARD_HOP_MS / 1000), 2),
    peakHz: Math.sqrt(residualEnergy) >= SILENCE_RMS ? bestHz : null,
    residualEnergy: round(residualEnergy, 8)
  }
}

function growthAfterDuck(signal, start) {
  if (start < 0 || start >= signal.length) return { count: 0, windows: [] }
  const win = Math.round((SAMPLE_RATE * GROWTH_WINDOW_MS) / 1000)
  const windows = []
  let previous = null
  let count = 0
  for (let n = start; n + win <= signal.length; n += win) {
    let sum = 0
    for (let i = n; i < n + win; i++) sum += signal[i] * signal[i]
    const rms = Math.sqrt(sum / win)
    windows.push(round(rms, 6))
    if (previous != null && previous > SILENCE_RMS && rms >= GROWTH_RATIO * previous) count++
    previous = rms
  }
  return { count, windows }
}

// Closed loop: mic = coupling * delay(sent). Round-trip gain is coupling times
// the guard gain. At 0.85 and gain 1 the loop is stable; a seed decays.
function runFeedback({ total, excitation, coupling, delaySamples }) {
  const mic = new Float32Array(total)
  const sent = new Float32Array(total)
  const ring = new Float32Array(delaySamples)
  const guard = createHowlGuard()
  const hop = Math.round((SAMPLE_RATE * GUARD_HOP_MS) / 1000)
  let pos = 0
  let gain = 1
  let duckAt = -1
  let releases = 0
  let ducked = false
  let clipped = 0
  for (let n0 = 0; n0 < total; n0 += hop) {
    const n1 = Math.min(total, n0 + hop)
    for (let n = n0; n < n1; n++) {
      const sample = coupling * ring[pos] + excitation(n)
      mic[n] = sample
      let sentSample = gain * sample
      if (sentSample > CLIP || sentSample < -CLIP) {
        clipped++
        sentSample = sentSample > CLIP ? CLIP : -CLIP
      }
      sent[n] = sentSample
      ring[pos] = sentSample
      pos += 1
      if (pos === delaySamples) pos = 0
    }
    const features = analyzeAt(mic, n1)
    const decision = guard.push({
      rms: features.rms,
      peak: features.peak,
      peakHz: features.peakHz ?? 0,
      peakToMedian: features.peakToMedian
    }, GUARD_DT_MS)
    if (decision.ducked && !ducked && duckAt < 0) duckAt = n1
    if (ducked && !decision.ducked) releases += 1
    ducked = decision.ducked
    gain = decision.gain
  }
  return { mic, sent, duckAt, releases, clipped, samples: total }
}

function scenarioA() {
  const total = Math.round(2 * SAMPLE_RATE)
  const mic = makeNoise(total, dbToRms(-60), 0xa11ce)
  const sent = new Float32Array(total)
  const guard = createHowlGuard()
  const hop = Math.round((SAMPLE_RATE * GUARD_HOP_MS) / 1000)
  let gain = 1
  let minGain = 1
  let inventedHowl = false
  let sentPeakHz = null
  let sentRatio = 0
  for (let n0 = 0; n0 < total; n0 += hop) {
    const n1 = Math.min(total, n0 + hop)
    for (let n = n0; n < n1; n++) sent[n] = gain * mic[n]
    const micFeatures = analyzeAt(mic, n1)
    const sentFeatures = analyzeAt(sent, n1)
    if (isHowl(sentFeatures) && !isHowl(micFeatures)) inventedHowl = true
    if (sentFeatures.peakToMedian >= sentRatio) {
      sentRatio = sentFeatures.peakToMedian
      sentPeakHz = sentFeatures.peakHz
    }
    const decision = guard.push({
      rms: micFeatures.rms,
      peak: micFeatures.peak,
      peakHz: micFeatures.peakHz ?? 0,
      peakToMedian: micFeatures.peakToMedian
    }, GUARD_DT_MS)
    if (decision.gain < minGain) minGain = decision.gain
    gain = decision.gain
  }
  return {
    noiseDbfs: -60,
    seconds: 2,
    gainStayedAtUnity: minGain === 1,
    minGain,
    strongestSentPeakHz: sentPeakHz,
    strongestSentPeakToMedian: round(sentRatio, 2),
    inventedHowl
  }
}

function scenarioB(far) {
  const delay = Math.round((ECHO_DELAY_MS / 1000) * SAMPLE_RATE)
  const noise = makeNoise(far.length, dbToRms(-50), 0xb055)
  const mic = new Float32Array(far.length)
  for (let i = 0; i < far.length; i++) {
    const delayed = i >= delay ? far[i - delay] : 0
    mic[i] = ECHO_GAIN * delayed + noise[i]
  }
  const correlation = pearson(mic.subarray(delay), far.subarray(0, far.length - delay))
  return {
    delayMs: ECHO_DELAY_MS,
    echoGain: ECHO_GAIN,
    noiseDbfs: -50,
    canceller: false,
    correlation: round(correlation, 4),
    residualEnergy: round(meanSquare(mic), 8),
    echoEstimate: null,
    cancellerOutput: null,
    erleApplicable: false,
    erle: null
  }
}

function loopMetrics(ran, exciteEnd) {
  const growth = growthAfterDuck(ran.mic, ran.duckAt)
  const immediate = analyze(ran.mic.subarray(exciteEnd, Math.min(ran.samples, exciteEnd + 2048)))
  const tailEnergy = meanSquare(ran.mic.subarray(exciteEnd, ran.samples))
  return {
    firstDuckSeconds: ran.duckAt < 0 ? null : round(ran.duckAt / SAMPLE_RATE, 3),
    releaseCount: ran.releases,
    growthCount: growth.count,
    growthWindowsRms: growth.windows,
    clippingFraction: round(ran.clipped / ran.samples, 4),
    afterExcitation: {
      peakHz: immediate.rms >= SILENCE_RMS ? immediate.peakHz : null,
      residualEnergy: round(tailEnergy, 8)
    }
  }
}

function runLoop(total, excitation) {
  return runFeedback({
    total,
    coupling: COUPLING,
    delaySamples: Math.round((LOOP_DELAY_MS / 1000) * SAMPLE_RATE),
    excitation
  })
}

function scenarioC() {
  const near = Math.round(1 * SAMPLE_RATE)
  const seed = Math.round((SEED_MS / 1000) * SAMPLE_RATE)
  const stop = Math.round(1.5 * SAMPLE_RATE)
  const scriptedTotal = near + stop
  const scriptedEnd = near + seed
  const scripted = runLoop(scriptedTotal, (n) => {
    const time = n / SAMPLE_RATE
    if (n < near) return voiced(time, time, 1, 0)
    if (n < scriptedEnd) return howlSample(time)
    return 0
  })
  const tone = Math.round((SUSTAINED_MS / 1000) * SAMPLE_RATE)
  const sustainedTotal = tone + stop
  const sustained = runLoop(sustainedTotal, (n) => {
    if (n < tone) return SUSTAINED_AMPLITUDE * Math.sin((2 * Math.PI * HOWL_HZ * n) / SAMPLE_RATE)
    return 0
  })
  const sustainedMetrics = loopMetrics(sustained, tone)
  return {
    coupling: COUPLING,
    delayMs: LOOP_DELAY_MS,
    excitationHz: HOWL_HZ,
    clip: CLIP,
    nearSpeechThenStop: {
      nearSpeechSeconds: 1,
      excitationMs: SEED_MS,
      stopSeconds: 1.5,
      ...loopMetrics(scripted, scriptedEnd),
      afterNearSpeech: regionReport(scripted.mic, near, scriptedTotal)
    },
    sustainedTone: {
      excitationMs: SUSTAINED_MS,
      amplitude: SUSTAINED_AMPLITUDE,
      stopSeconds: 1.5,
      ...sustainedMetrics
    },
    growthCount: sustainedMetrics.growthCount,
    clippingFraction: sustainedMetrics.clippingFraction,
    afterExcitation: sustainedMetrics.afterExcitation
  }
}

// Checklist only. This does not open a router and does not prove the SFU.
function flagsSelfSubscription({ publisher, subscribers }) {
  return subscribers.includes(publisher)
}

function scenarioD() {
  const cases = [
    { publisher: 'mac', subscribers: ['windows'], selfLoop: false },
    { publisher: 'mac', subscribers: ['mac', 'windows'], selfLoop: true }
  ]
  const results = cases.map((entry) => {
    const selfLoop = flagsSelfSubscription(entry)
    if (selfLoop !== entry.selfLoop) throw new Error('routing checklist disagreed with its fixture')
    return { publisher: entry.publisher, subscribers: entry.subscribers, selfLoop }
  })
  return { provesLiveSfu: false, cases: results }
}

function assertReferenceTones() {
  const howl = new Float32Array(2048)
  const voice = new Float32Array(2048)
  for (let i = 0; i < howl.length; i++) {
    const time = i / SAMPLE_RATE
    howl[i] = howlSample(time)
    voice[i] = voiced(time, 0.4, 1, 0)
  }
  const howlPeak = analyze(howl).peakHz
  const voicePeak = analyze(voice).peakHz
  if (howlPeak == null || Math.abs(howlPeak - HOWL_HZ) > 40) {
    throw new Error('howl reference peaked at ' + howlPeak)
  }
  if (!HARMONICS.some((freq) => Math.abs(voicePeak - freq) <= 40)) {
    throw new Error('voiced reference peaked at ' + voicePeak)
  }
}

// Same narrow-tone rule as useAudioLevels.linearSpectrum: a digital-silence
// median is the narrowest peak, not a missing one. Scenarios A–D keep analyze().
function asBrowser(spec) {
  const ratio = spec.peakToMedian > 0 ? spec.peakToMedian : (spec.peakMag > 1e-6 ? 1000 : 0)
  return {
    rms: spec.rms,
    peak: spec.peak,
    peakHz: spec.peakHz || 0,
    peakToMedian: ratio
  }
}

// Borderline 2700 Hz tone. The pre-protection features are what the local
// raw-mic tap sees. The post-process features are what a remote analyser
// sees after feedback-suppressor.process. Thresholds are not changed.
function scenarioE() {
  const seconds = 2.4
  const total = Math.round(seconds * SAMPLE_RATE)
  const amplitude = 0.08 * Math.SQRT2
  const input = new Float32Array(total)
  for (let i = 0; i < total; i++) {
    input[i] = amplitude * Math.sin((2 * Math.PI * 2700 * i) / SAMPLE_RATE)
  }
  const processed = createFeedbackSuppressor().process(input, SAMPLE_RATE)
  const preRisk = createFeedbackRisk({ diagnostics: true, build: 'audio-lab' })
  const postRisk = createFeedbackRisk({ diagnostics: true, build: 'audio-lab' })
  const featureGuard = createFeedbackSuppressor()
  const hop = Math.round(SAMPLE_RATE * 0.1)
  let firstDuckMs = null
  let postMinRms = null
  let preRms = null
  for (let start = 0, step = 0; start + 256 < total; start += hop, step++) {
    const pre = asBrowser(analyze(input.subarray(0, start + hop)))
    const post = asBrowser(analyze(processed.subarray(0, start + hop)))
    const guard = featureGuard.push(pre, 100)
    if (guard.ducked && firstDuckMs == null) firstDuckMs = step * 100
    if (firstDuckMs != null) postMinRms = postMinRms == null ? post.rms : Math.min(postMinRms, post.rms)
    preRms = pre.rms
    const now = (step + 1) * 100
    preRisk.push({ id: 'pre', ...pre, playing: true, playback: 'playing' }, 100, now)
    postRisk.push({
      id: 'post',
      ...post,
      playing: true,
      playback: 'playing',
      protection: {
        ducked: guard.ducked,
        gain: guard.gain,
        notches: (guard.notches || []).map((notch) => ({ hz: notch.hz, depthDb: notch.depthDb }))
      },
      pre
    }, 100, now)
  }
  const postEvents = postRisk.diagnostics().events
  return {
    kind: 'synthetic-feature-compare',
    rawRecording: false,
    thresholds: RISK_THRESHOLDS,
    amplitude: round(amplitude, 4),
    pre: {
      alert: preRisk.status().alert,
      reason: preRisk.status().reason,
      hz: preRisk.status().hz,
      rms: preRms == null ? null : round(preRms, 6)
    },
    post: {
      alert: postRisk.status().alert,
      reason: postRisk.status().reason,
      rejects: [...new Set(postEvents.map((event) => event.reject).filter(Boolean))]
    },
    firstDuckMs,
    postMinRms: postMinRms == null ? null : round(postMinRms, 6),
    notice: protectionNotice({
      ducked: firstDuckMs != null,
      gain: firstDuckMs != null ? 0.45 : 1,
      notches: firstDuckMs != null ? [{ hz: 2700, depthDb: -18 }] : []
    }),
    provesPhysicalHowl: false
  }
}

function buildReport() {
  assertReferenceTones()
  const timeline = renderTimeline()
  const stop = timeline.segments.find((segment) => segment.name === 'stop')
  const far = timeline.segments.find((segment) => segment.name === 'far')
  return {
    sampleRate: SAMPLE_RATE,
    timeCompression: 10,
    guard: 'tools/audio-lab/legacy-howl-guard.js',
    guardStep: { hopMs: GUARD_HOP_MS, dtMs: GUARD_DT_MS },
    timeline: {
      productSeconds: {
        silence: 5,
        near: 10,
        stop: 15,
        far: 10,
        doubletalk: 15,
        endSilence: 15
      },
      labSeconds: {
        silence: 0.5,
        near: 1,
        stop: 1.5,
        far: 1,
        doubletalk: 1.5,
        endSilence: 1.5
      },
      afterNearSpeech: regionReport(timeline.samples, stop.start, stop.start + stop.length)
    },
    scenarios: {
      A: scenarioA(),
      B: scenarioB(timeline.samples.subarray(far.start, far.start + far.length)),
      C: scenarioC(),
      D: scenarioD(),
      E: scenarioE()
    },
    notRun: [
      'real browsers',
      'real SFU',
      'real speakers',
      'Windows',
      'Android'
    ]
  }
}

function summary(report) {
  const stop = report.timeline.afterNearSpeech
  const a = report.scenarios.A
  const b = report.scenarios.B
  const c = report.scenarios.C
  const lines = [
    'Audio lab. Synthetic 48 kHz. 10x stand-in for the 5s/10s/15s/10s/15s/15s listening timeline.',
    `Clean stop after near speech: peak grows ${stop.narrowbandPeakGrows}, for ${stop.growthSeconds}s, peak ${stop.peakHz ?? 'none'} Hz, residual energy ${stop.residualEnergy}.`,
    `A  noise floor only. Guard gain stayed at 1: ${a.gainStayedAtUnity}. 2000 Hz peak created by the guard: ${a.inventedHowl}.`,
    `B  correlation ${b.correlation}, residual energy ${b.residualEnergy}. ERLE not applicable.`,
    `C  250 ms seed after near speech: gain cut ${c.nearSpeechThenStop.firstDuckSeconds == null ? 'none' : c.nearSpeechThenStop.firstDuckSeconds + 's'}, growth count ${c.nearSpeechThenStop.growthCount}, clipping ${c.nearSpeechThenStop.clippingFraction}, residual energy ${c.nearSpeechThenStop.afterExcitation.residualEnergy}.`,
    `C  sustained ${c.sustainedTone.excitationMs} ms tone: peak ${c.afterExcitation.peakHz ?? 'none'} Hz, growth count ${c.growthCount}, clipping fraction ${c.clippingFraction}, residual energy ${c.afterExcitation.residualEnergy}, first cut ${c.sustainedTone.firstDuckSeconds}s, releases ${c.sustainedTone.releaseCount}.`,
    'D  mac with only windows: no self loop. mac with mac and windows: self loop. Not a live SFU run.',
    `E  pre-protection alert ${report.scenarios.E.pre.alert} (${report.scenarios.E.pre.reason || 'none'}). post-protection alert ${report.scenarios.E.post.alert}. first duck ${report.scenarios.E.firstDuckMs == null ? 'none' : report.scenarios.E.firstDuckMs + ' ms'}. Not a room.`
  ]
  return lines.join('\n')
}

const report = buildReport()
const outDir = join(here, 'out')
await mkdir(outDir, { recursive: true })
await writeFile(join(outDir, 'latest.json'), JSON.stringify(report, null, 2) + '\n')
console.log(summary(report))

const check = process.argv.includes('--check')
if (check) {
  const legacyDefect = report.scenarios.C.growthCount >= 1
  const guardQuiet = report.scenarios.A.inventedHowl === false
  const pass = legacyDefect && guardQuiet
  console.log(pass
    ? 'check: pass'
    : 'check: fail. The legacy snapshot did not re-grow after a gain cut, or scenario A invented a howl.')
  process.exitCode = pass ? process.exitCode : 1
}

const diagnose = process.argv.includes('--diagnose')
if (diagnose) {
  const found = report.scenarios.E
  const thresholdsOk = found.thresholds.narrow === 80
    && found.thresholds.minRms === 0.05
    && found.thresholds.minPeak === 0.11
    && found.thresholds.cooldownMs === 12000
  const preOk = found.pre.alert === true
  const postHidden = found.post.alert === false
  const rawOk = found.rawRecording === false
  const pass = thresholdsOk && preOk && postHidden && rawOk
  console.log(pass
    ? 'diagnose: pass. Thresholds unchanged. Pre-protection tap alerts. Post-protection tap does not. No threshold was lowered.'
    : 'diagnose: fail. Thresholds moved, raw audio was stored, or the pre/post tap result changed.')
  if (!pass) process.exitCode = 1
}
