import { test } from 'node:test'
import assert from 'node:assert/strict'
import { audioIntent, createFeedbackRisk, feedbackRiskActions } from './feedback-risk.js'

const fast = { confirmGrowMs: 700, confirmHoldMs: 1600, extremeMs: 900, releaseMs: 1500, cooldownMs: 1200 }

function push(risk, frame, times, dt = 100) {
  let status
  for (let i = 0; i < times; i++) status = risk.push(frame, dt)
  return status
}

function howl(over = {}) {
  return { id: 'local', rms: 0.2, peak: 0.8, peakHz: 2700, peakToMedian: 220, playing: true, ...over }
}

test('a growing narrow tone becomes a suspected alert and is not a room verdict', () => {
  const risk = createFeedbackRisk(fast)
  const levels = [0.05, 0.06, 0.08, 0.11, 0.15, 0.18, 0.22, 0.24]
  let status
  for (let i = 0; i < levels.length; i++) {
    status = risk.push(howl({ rms: levels[i], peak: levels[i] * 3 }), 100)
  }
  assert.equal(status.alert, true)
  assert.equal(status.suspected, true)
  assert.equal(status.reason, 'growing')
  assert.equal(status.hz, 2700)
  assert.equal(status.sourceId, 'local')
  assert.equal(Object.hasOwn(status, 'ducked'), false)
  assert.equal(Object.hasOwn(status, 'sameRoom'), false)
})

test('a loud stable howl alerts even when the level is already flat', () => {
  const risk = createFeedbackRisk(fast)
  const status = push(risk, howl(), 9)
  assert.equal(status.alert, true)
  assert.equal(status.reason, 'extreme')
})

test('speech, music, a short beep, and a speaker-test glide do not keep an alert', () => {
  const speech = createFeedbackRisk(fast)
  let status
  for (let i = 0; i < 30; i++) {
    status = speech.push({
      id: 'local',
      rms: [0.04, 0.09, 0.03, 0.12, 0.05][i % 5],
      peak: 0.4,
      peakHz: 180 + (i % 4) * 90,
      peakToMedian: 70,
      playing: true
    }, 100)
  }
  assert.equal(status.alert, false)

  const music = createFeedbackRisk(fast)
  status = push(music, { id: 'local', rms: 0.16, peak: 0.5, peakHz: 440, peakToMedian: 8, playing: true }, 30)
  assert.equal(status.alert, false)

  const beep = createFeedbackRisk(fast)
  status = push(beep, howl({ rms: 0.18, peakHz: 880 }), 4)
  status = push(beep, { id: 'local', rms: 0.001, peak: 0.004, peakHz: 0, peakToMedian: 1, playing: true }, 5)
  assert.equal(status.alert, false)

  const glide = createFeedbackRisk(fast)
  for (let i = 0; i < 12; i++) {
    status = glide.push(howl({ peakHz: 440 + i * 220, rms: 0.12 }), 100)
  }
  assert.equal(status.alert, false)
})

test('remote howl still alerts when the local microphone is not analysed', () => {
  const risk = createFeedbackRisk(fast)
  const status = push(risk, howl({ id: 'remote:win' }), 9)
  assert.equal(status.alert, true)
  assert.equal(status.sourceId, 'remote:win')
})

test('a remote track that is not playing cannot raise the alert', () => {
  const risk = createFeedbackRisk(fast)
  const status = push(risk, howl({ id: 'remote:win', playing: false }), 20)
  assert.equal(status.alert, false)
  assert.equal(status.suspected, false)
})

test('ducked, shared ip, and shared account do not count as evidence', () => {
  const risk = createFeedbackRisk(fast)
  let status
  for (let i = 0; i < 20; i++) {
    status = risk.push({
      id: 'local',
      rms: 0.08,
      peak: 0.3,
      peakHz: 200 + (i % 3) * 70,
      peakToMedian: 18,
      playing: true,
      ducked: true,
      ip: '10.1.1.8',
      account: 'same-user'
    }, 100)
  }
  assert.equal(status.alert, false)
  assert.equal(status.suspected, false)
})

test('dismiss hides the alert, a clear rearms it, and a cooldown can show it again', () => {
  const risk = createFeedbackRisk({ ...fast, cooldownMs: 500 })
  push(risk, howl(), 9)
  let status = risk.dismiss()
  assert.equal(status.alert, false)
  assert.equal(status.dismissed, true)
  assert.equal(status.suspected, true)

  status = push(risk, howl(), 4)
  assert.equal(status.alert, false)

  status = push(risk, { id: 'local', rms: 0.001, peak: 0.004, peakHz: 0, peakToMedian: 1, playing: true }, 16)
  assert.equal(status.alert, false)
  assert.equal(status.suspected, false)
  assert.equal(status.dismissed, false)

  status = push(risk, howl(), 9)
  assert.equal(status.alert, true)

  const held = createFeedbackRisk({ ...fast, cooldownMs: 500 })
  push(held, howl(), 9)
  held.dismiss()
  status = push(held, howl(), 5)
  assert.equal(status.alert, true)
})

test('mic switch, remote teardown, and reset drop only the matching evidence', () => {
  const risk = createFeedbackRisk(fast)
  push(risk, howl({ id: 'local', peakHz: 1800 }), 4)
  let status = push(risk, howl({ id: 'remote:win' }), 9)
  assert.equal(status.alert, true)
  status = risk.clearSource('local')
  assert.equal(status.alert, true)
  assert.equal(status.sourceId, 'remote:win')
  status = risk.clearSource('remote:win')
  assert.equal(status.alert, false)
  push(risk, howl(), 9)
  status = risk.reset()
  assert.equal(status.alert, false)
  assert.equal(status.suspected, false)
  assert.equal(status.hz, null)
})

// In-process spectra only. These counts are not WebRTC peers and not a room-capacity result.
test('cooldown follows one clock for 1, 2, 8, 20, 200, and 300 synthetic sources', () => {
  for (const count of [1, 2, 8, 20, 200, 300]) {
    const risk = createFeedbackRisk({ ...fast, cooldownMs: 12000 })
    let now = 0
    for (let step = 0; step < 9; step++) {
      now += 100
      risk.push(howl({ id: 's0' }), 100, now)
    }
    risk.dismiss()
    const dismissedAt = now
    while (now + 100 < dismissedAt + 12000) {
      now += 100
      for (let index = 0; index < count; index++) {
        risk.push(howl({ id: 's' + index }), 100, now)
      }
    }
    assert.equal(risk.status().alert, false, count + ' sources still inside 12s')
    now += 100
    for (let index = 0; index < count; index++) {
      risk.push(howl({ id: 's' + index }), 100, now)
    }
    assert.equal(risk.status().alert, true, count + ' sources realert at 12s')
    assert.equal(now - dismissedAt, 12000)
  }
})

test('adding, removing, and a throttled timer do not spend the cooldown faster', () => {
  const risk = createFeedbackRisk({ ...fast, cooldownMs: 12000, extremeMs: 900 })
  let now = 0
  for (let step = 0; step < 9; step++) {
    now += 100
    risk.push(howl({ id: 's0' }), 100, now)
  }
  risk.dismiss()
  const dismissedAt = now
  for (let step = 0; step < 10; step++) {
    now += 100
    for (let index = 0; index < 8; index++) risk.push(howl({ id: 's' + index }), 100, now)
  }
  risk.clearSource('s0')
  assert.equal(risk.status().alert, false)
  assert.equal(risk.status().suspected, true)
  while (now + 1000 < dismissedAt + 12000) {
    now += 1000
    for (let index = 1; index < 20; index++) risk.push(howl({ id: 's' + index }), 100, now)
  }
  assert.equal(risk.status().alert, false)
  now = dismissedAt + 12000
  for (let index = 1; index < 20; index++) risk.push(howl({ id: 's' + index }), 100, now)
  assert.equal(risk.status().alert, true)

  const throttled = createFeedbackRisk({ ...fast, extremeMs: 900 })
  throttled.push(howl({ id: 'a' }), 100, 0)
  assert.equal(throttled.status().alert, false)
  const woke = throttled.push(howl({ id: 'a' }), 100, 1000)
  assert.equal(woke.alert, true)
})

test('risk actions follow the live mic and speaker, and intents do not toggle back on', () => {
  assert.deepEqual(feedbackRiskActions({ micLive: true, speakerMuted: false }).map((item) => item.id), [
    'mute-speaker', 'mute-both', 'dismiss', 'why'
  ])
  assert.deepEqual(feedbackRiskActions({ micLive: false, speakerMuted: false }).map((item) => item.id), [
    'mute-speaker', 'dismiss', 'why'
  ])
  assert.deepEqual(feedbackRiskActions({ micLive: false, speakerMuted: true }).map((item) => item.id), [
    'dismiss', 'why'
  ])
  assert.equal(feedbackRiskActions({ micLive: false, speakerMuted: false }).some((item) => item.label.includes('麦克风')), false)

  const open = { speakerMuted: false, micLive: true }
  const speaker = audioIntent(open, 'mute-speaker')
  assert.deepEqual(speaker, { speakerMuted: true, micLive: true })
  assert.deepEqual(audioIntent(speaker, 'mute-speaker'), speaker)

  const both = audioIntent(open, 'mute-both')
  assert.deepEqual(both, { speakerMuted: true, micLive: false })
  assert.deepEqual(audioIntent(both, 'mute-both'), both)
  assert.deepEqual(audioIntent({ speakerMuted: true, micLive: false }, 'mute-speaker'), {
    speakerMuted: true,
    micLive: false
  })
})
