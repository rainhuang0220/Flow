import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  audioDiagnosticsEnabled,
  audioIntent,
  createFeedbackRisk,
  feedbackRiskActions,
  protectionNotice,
  RISK_THRESHOLDS
} from './feedback-risk.js'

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

test('diagnostics stay off unless asked, and raw audio is never stored', () => {
  assert.equal(audioDiagnosticsEnabled({}), false)
  assert.equal(audioDiagnosticsEnabled({ location: { search: '' }, localStorage: { getItem: () => null } }), false)
  assert.equal(audioDiagnosticsEnabled({ location: { search: '?audioDiag=1' } }), true)
  assert.equal(audioDiagnosticsEnabled({ localStorage: { getItem: (key) => key === 'flow.audioDiag' ? '1' : null } }), true)
  assert.equal(audioDiagnosticsEnabled({ location: { get search() { throw new Error('blocked') } } }), false)

  const quiet = createFeedbackRisk({ ...fast, recordRaw: true })
  push(quiet, howl(), 9)
  const hidden = quiet.diagnostics()
  assert.equal(hidden.enabled, false)
  assert.equal(hidden.rawRecording, false)
  assert.equal(hidden.rawRefused, true)
  assert.deepEqual(hidden.events, [])
  assert.equal(hidden.thresholds.narrow, 80)
  assert.equal(hidden.thresholds.minRms, 0.05)
  assert.equal(hidden.thresholds.minPeak, 0.11)
  assert.equal(hidden.thresholds.cooldownMs, 12000)
  assert.equal(RISK_THRESHOLDS.confirmGrowMs, 700)
  assert.equal(RISK_THRESHOLDS.extremeMs, 900)
  assert.equal(RISK_THRESHOLDS.confirmHoldMs, 1600)
  assert.equal(protectionNotice(null), null)
  assert.equal(protectionNotice({ ducked: true, gain: 0.45, notches: [] }), '已自动抑制疑似尖声')
})

test('explicit diagnostics record rejects for speech, music, beeps, and playback gates', () => {
  const speech = createFeedbackRisk({ ...fast, diagnostics: true })
  for (let i = 0; i < 30; i++) {
    speech.push({
      id: 'local',
      rms: [0.04, 0.09, 0.03, 0.12, 0.05][i % 5],
      peak: 0.4,
      peakHz: 180 + (i % 4) * 90,
      peakToMedian: 70,
      playing: true,
      playback: 'playing'
    }, 100)
  }
  assert.equal(speech.status().alert, false)
  assert.equal(speech.diagnostics().events.some((event) => event.reject === 'below-band' || event.reject === 'ratio-low'), true)

  const music = createFeedbackRisk({ ...fast, diagnostics: true })
  push(music, { id: 'local', rms: 0.16, peak: 0.5, peakHz: 440, peakToMedian: 8, playing: true }, 30)
  assert.equal(music.status().alert, false)
  assert.equal(music.diagnostics().events.every((event) => event.reject === 'ratio-low'), true)
  assert.equal(music.diagnostics().events.every((event) => event.rawRecording === false), true)

  const beep = createFeedbackRisk({ ...fast, diagnostics: true })
  push(beep, howl({ rms: 0.18, peakHz: 880 }), 4)
  push(beep, { id: 'local', rms: 0.001, peak: 0.004, peakHz: 0, peakToMedian: 1, playing: true }, 16)
  assert.equal(beep.status().alert, false)
  assert.equal(beep.diagnostics().events.some((event) => event.reject === 'released' || event.reject === 'below-band'), true)

  const blocked = createFeedbackRisk({ ...fast, diagnostics: true })
  push(blocked, howl({ playing: false, playback: 'blocked' }), 20)
  assert.equal(blocked.status().alert, false)
  assert.equal(blocked.diagnostics().events.every((event) => event.reject === 'autoplay-blocked'), true)

  const muted = createFeedbackRisk({ ...fast, diagnostics: true })
  push(muted, howl({ playing: false, playback: 'muted' }), 5)
  assert.equal(muted.diagnostics().events.every((event) => event.reject === 'muted'), true)

  const glide = createFeedbackRisk({ ...fast, diagnostics: true })
  for (let i = 0; i < 12; i++) glide.push(howl({ peakHz: 440 + i * 220, rms: 0.12 }), 100)
  assert.equal(glide.status().alert, false)
  assert.equal(glide.diagnostics().events.some((event) => event.reject === 'frequency-changed'), true)
})

test('output switch clears one source, and a sampling gap is recorded without speeding cooldown', () => {
  const risk = createFeedbackRisk({ ...fast, diagnostics: true })
  push(risk, howl(), 9)
  assert.equal(risk.status().alert, true)
  const cleared = risk.clearSource('local', { reason: 'output-switched', playback: 'switched' })
  assert.equal(cleared.alert, false)
  const last = risk.diagnostics().events.at(-1)
  assert.equal(last.reject, 'output-switched')
  assert.equal(last.decision, 'cleared')
  assert.equal(last.rawRecording, false)

  const gapped = createFeedbackRisk({ diagnostics: true, extremeMs: 900 })
  gapped.push(howl(), 100, 0)
  const woke = gapped.push(howl(), 100, 1000)
  assert.equal(woke.alert, true)
  assert.equal(gapped.diagnostics().events.some((event) => event.gapMs >= 500), true)
})

test('a post-protection tap can miss the banner while the pre-protection tap still explains it', () => {
  const post = createFeedbackRisk({ ...fast, diagnostics: true })
  const preFrame = { rms: 0.08, peak: 0.2, peakHz: 2700, peakToMedian: 220 }
  const protection = { ducked: true, gain: 0.45, notches: [{ hz: 2700, depthDb: -18 }] }
  let status
  for (let i = 0; i < 20; i++) {
    status = post.push({
      id: 'remote:guest',
      rms: 0.008,
      peak: 0.02,
      peakHz: 2700,
      peakToMedian: 30,
      playing: true,
      playback: 'playing',
      protection,
      pre: preFrame
    }, 100)
  }
  assert.equal(status.alert, false)
  assert.equal(post.diagnostics().events.every((event) => event.reject === 'protection-first'), true)
  assert.equal(post.diagnostics().events.every((event) => event.rawRecording === false), true)
  assert.equal(protectionNotice(protection), '已自动抑制疑似尖声')

  const pre = createFeedbackRisk(fast)
  status = push(pre, howl(preFrame), 9)
  assert.equal(status.alert, true)
  assert.equal(status.reason, 'extreme')
})

test('an enabled trace keeps the 12s cooldown and then alerts again', () => {
  const risk = createFeedbackRisk({ ...fast, cooldownMs: 12000, diagnostics: true, build: 'test-sha' })
  let now = 0
  for (let step = 0; step < 9; step++) {
    now += 100
    risk.push(howl(), 100, now)
  }
  assert.equal(risk.status().alert, true)
  risk.dismiss()
  const dismissedAt = now
  while (now + 100 < dismissedAt + 12000) {
    now += 100
    risk.push(howl(), 100, now)
  }
  assert.equal(risk.status().alert, false)
  assert.equal(risk.diagnostics().events.some((event) => event.reject === 'cooldown'), true)
  now = dismissedAt + 12000
  risk.push(howl(), 100, now)
  assert.equal(risk.status().alert, true)
  assert.equal(now - dismissedAt, 12000)
  const report = risk.diagnostics()
  assert.equal(report.enabled, true)
  assert.equal(report.build, 'test-sha')
  assert.equal(report.rawRecording, false)
  assert.equal(report.events.some((event) => event.samples || event.pcm), false)
  risk.enableDiagnostics(false)
  assert.deepEqual(risk.diagnostics().events, [])
})
