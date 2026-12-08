import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHowlGuard } from './howl-guard.js'
import { remoteAudioElement } from './playback-routes.js'
import { createResampler } from '../../public/audio/resample.js'

function push(guard, frame, times, dt = 100) {
  let last = null
  for (let i = 0; i < times; i++) last = guard.push(frame, dt)
  return last
}

function deepestNotch(decision) {
  const notches = decision.notches || []
  return notches.reduce((min, notch) => Math.min(min, notch.depthDb), 0)
}

test('silence and quiet speech do not duck', () => {
  const guard = createHowlGuard()
  const quiet = push(guard, { rms: 0.003, peak: 0.02, peakHz: 94, peakToMedian: 80 }, 20)
  assert.equal(quiet.gain, 1)
  assert.ok(deepestNotch(quiet) > -6)
  const soft = push(createHowlGuard(), { rms: 0.02, peak: 0.08, peakHz: 180, peakToMedian: 200 }, 20)
  assert.equal(soft.gain, 1)
  assert.ok(deepestNotch(soft) > -6)
})

test('a steady loud tone ducks, then releases after it leaves', () => {
  const guard = createHowlGuard()
  const ducked = push(guard, { rms: 0.2, peak: 0.9, peakHz: 375, peakToMedian: 200 }, 20)
  assert.equal(ducked.ducked, true)
  assert.ok(ducked.gain < 1 && ducked.gain >= 0.45)
  const mid = push(guard, { rms: 0.002, peak: 0.01, peakHz: 90, peakToMedian: 4 }, 8)
  assert.ok(mid.gain < 1)
  const released = push(guard, { rms: 0.002, peak: 0.01, peakHz: 90, peakToMedian: 4 }, 20)
  assert.ok(released.gain > 0.95)
})

test('varying speech and broadband noise stay open', () => {
  const speech = createHowlGuard()
  const levels = [0.03, 0.14, 0.02, 0.16, 0.04, 0.11, 0.02, 0.13]
  let last = null
  for (let i = 0; i < 24; i++) {
    last = speech.push({ rms: levels[i % levels.length], peak: 0.4, peakHz: 200 + (i % 3) * 80, peakToMedian: 70 }, 100)
  }
  assert.equal(last.gain, 1)
  assert.ok(deepestNotch(last) > -6)

  const noise = createHowlGuard()
  const broad = push(noise, { rms: 0.2, peak: 0.8, peakHz: 400, peakToMedian: 3 }, 20)
  assert.equal(broad.gain, 1)
  assert.ok(deepestNotch(broad) > -6)
})

test('a quiet stable narrow peak engages within 500ms', () => {
  const guard = createHowlGuard()
  const frame = { rms: 0.07, peak: 0.12, peakHz: 2700, peakToMedian: 500 }
  let engaged = null
  for (let i = 1; i <= 5; i++) {
    const decision = guard.push(frame, 100)
    if (decision.ducked || decision.gain < 0.999) engaged = i * 100
    if (engaged != null) break
  }
  assert.ok(engaged != null && engaged <= 500, `engaged at ${engaged}`)
})

test('a clear 2000 Hz howl engages within 400ms', () => {
  const guard = createHowlGuard()
  const frame = { rms: 0.2, peak: 0.9, peakHz: 2000, peakToMedian: 200 }
  let engaged = null
  for (let i = 1; i <= 4; i++) {
    const decision = guard.push(frame, 100)
    if (decision.ducked || decision.gain < 0.999) engaged = i * 100
    if (engaged != null) break
  }
  assert.ok(engaged != null && engaged <= 400, `engaged at ${engaged}`)
})

test('frames under the old loudness floors do not restore full gain', () => {
  const guard = createHowlGuard()
  const loud = { rms: 0.2, peak: 0.9, peakHz: 2700, peakToMedian: 500 }
  let decision
  for (let i = 0; i < 20; i++) decision = guard.push(loud, 100)
  assert.ok(decision.gain < 1)
  const held = { rms: 0.07, peak: 0.12, peakHz: 2700, peakToMedian: 500 }
  for (let i = 0; i < 8; i++) decision = guard.push(held, 100)
  assert.ok(decision.gain < 1, `restored gain ${decision.gain}`)
  assert.ok(decision.gain >= 0.45)
})

test('release is gradual and an 800ms gap does not reopen the howl', () => {
  const guard = createHowlGuard()
  const tone = { rms: 0.2, peak: 0.9, peakHz: 2000, peakToMedian: 200 }
  const quiet = { rms: 0.001, peak: 0.005, peakHz: 0, peakToMedian: 2 }
  let decision
  for (let i = 0; i < 20; i++) decision = guard.push(tone, 100)
  assert.ok(decision.gain < 1)
  const during = []
  for (let i = 0; i < 8; i++) {
    decision = guard.push(quiet, 100)
    during.push(decision.gain)
  }
  assert.ok(during[during.length - 1] < 1, `800ms restored ${during[during.length - 1]}`)
  assert.ok(during[during.length - 1] > during[0] + 0.02, 'release did not move')
  let maxStep = 0
  for (let i = 1; i < during.length; i++) maxStep = Math.max(maxStep, Math.abs(during[i] - during[i - 1]))
  assert.ok(maxStep < 0.2, `release step ${maxStep}`)
  let atFull = 0
  let protectedAt = null
  for (let i = 1; i <= 2; i++) {
    decision = guard.push(tone, 100)
    if (decision.gain >= 0.999) atFull += 1
    if ((decision.ducked || decision.gain < 0.95) && protectedAt == null) protectedAt = i * 100
  }
  assert.equal(atFull, 0)
  assert.ok(protectedAt != null && protectedAt <= 200, `resumed at ${protectedAt}`)

  const settled = createHowlGuard()
  for (let i = 0; i < 20; i++) settled.push(tone, 100)
  let end = null
  for (let i = 0; i < 30; i++) end = settled.push(quiet, 100)
  assert.ok(end.gain > 0.95, `final gain ${end.gain}`)
})

test('speaker mute and watch mode silence playback without pretending howl is zero', () => {
  assert.deepEqual(remoteAudioElement(), { muted: false, volume: 1 })
  assert.deepEqual(remoteAudioElement({ howlGain: 0.3 }), { muted: false, volume: 0.3 })
  assert.deepEqual(remoteAudioElement({ speakerMuted: true, howlGain: 0.3 }), { muted: true, volume: 0 })
  assert.deepEqual(remoteAudioElement({ watchMode: true }), { muted: true, volume: 0 })
})

test('resampler keeps a constant and a 48 kHz sine', () => {
  const same = createResampler(48000, 48000)
  assert.deepEqual(Array.from(same.push(Float32Array.from([0.25, -0.5]))), [0.25, -0.5])

  const down = createResampler(48000, 24000)
  const flat = down.push(Float32Array.from([0.5, 0.5, 0.5, 0.5, 0.5, 0.5]))
  for (const sample of flat) assert.ok(Math.abs(sample - 0.5) < 1e-6)

  const up = createResampler(48000, 44100)
  const input = new Float32Array(480)
  for (let i = 0; i < input.length; i++) input[i] = Math.sin((2 * Math.PI * 1000 * i) / 48000)
  const output = up.push(input)
  assert.ok(output.length > 400 && output.length < 460)
  let sum = 0
  for (const sample of output) sum += sample * sample
  const rms = Math.sqrt(sum / output.length)
  assert.ok(rms > 0.5 && rms < 0.8, String(rms))
})
