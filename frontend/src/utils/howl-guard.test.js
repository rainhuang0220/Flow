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

test('silence and quiet speech do not duck', () => {
  const guard = createHowlGuard()
  const quiet = push(guard, { rms: 0.003, peak: 0.02, peakHz: 94, peakToMedian: 80 }, 20)
  assert.equal(quiet.gain, 1)
  const soft = push(createHowlGuard(), { rms: 0.02, peak: 0.08, peakHz: 180, peakToMedian: 200 }, 20)
  assert.equal(soft.gain, 1)
})

test('a steady loud tone ducks, then releases after it leaves', () => {
  const guard = createHowlGuard()
  const ducked = push(guard, { rms: 0.2, peak: 0.9, peakHz: 375, peakToMedian: 200 }, 20)
  assert.equal(ducked.ducked, true)
  assert.equal(ducked.gain, 0.3)
  const released = push(guard, { rms: 0.002, peak: 0.01, peakHz: 90, peakToMedian: 4 }, 10)
  assert.equal(released.gain, 1)
})

test('varying speech and broadband noise stay open', () => {
  const speech = createHowlGuard()
  const levels = [0.03, 0.14, 0.02, 0.16, 0.04, 0.11, 0.02, 0.13]
  let last = null
  for (let i = 0; i < 24; i++) {
    last = speech.push({ rms: levels[i % levels.length], peak: 0.4, peakHz: 200 + (i % 3) * 80, peakToMedian: 70 }, 100)
  }
  assert.equal(last.gain, 1)

  const noise = createHowlGuard()
  const broad = push(noise, { rms: 0.2, peak: 0.8, peakHz: 400, peakToMedian: 3 }, 20)
  assert.equal(broad.gain, 1)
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
