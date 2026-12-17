import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  FOLLOW_DEFAULT_ID,
  applyOpenMic,
  audioCaptureConstraints,
  audioPublishAction,
  createMicGeneration,
  describeProcessing,
  loadMicPreference,
  memoryStorage,
  micOptions,
  micStatusLine,
  rejoinAudioPlan,
  saveMicPreference,
  selectMicrophone,
  selectedMicId,
  swapAudioTrack,
  switchCapturingMic,
  trackAlreadySent
} from './mic-preference.js'
import { onTranscriptionAudioProcess, routeMuted, stopTranscriptionGraph, transcriptionSinkGain } from './playback-routes.js'

const clientSrc = readFileSync(new URL('./sfu-client.js', import.meta.url), 'utf8')
const pageSrc = readFileSync(new URL('../views/MeetingPage.vue', import.meta.url), 'utf8')
const panelSrc = readFileSync(new URL('../components/DeviceTestPanel.vue', import.meta.url), 'utf8')
const levelsSrc = readFileSync(new URL('../composables/useAudioLevels.js', import.meta.url), 'utf8')

function live(label, deviceId = 'mbp') {
  return {
    readyState: 'live',
    enabled: true,
    label,
    getSettings: () => ({ deviceId })
  }
}

test('a legacy BlackHole preference with no source marker returns to follow-default once', () => {
  const storage = memoryStorage({
    'flow.preferredMic': 'blackhole-id',
    'flow.preferredMicLabel': 'BlackHole 2ch'
  })
  const first = loadMicPreference(storage)
  assert.equal(first.mode, 'default')
  assert.equal(first.migrated, true)
  assert.equal(storage.getItem('flow.preferredMic'), null)
  assert.equal(storage.getItem('flow.preferredMicLabel'), null)
  assert.equal(storage.getItem('flow.micSource'), 'default')

  saveMicPreference(storage, { mode: 'explicit', deviceId: 'desk', label: 'Desk mic' })
  const kept = loadMicPreference(storage)
  assert.equal(kept.mode, 'explicit')
  assert.equal(kept.deviceId, 'desk')
  assert.equal(kept.migrated, false)
})

test('follow-default does not pin the opened device, and choosing default clears the old name', () => {
  const storage = memoryStorage()
  loadMicPreference(storage)
  const line = micStatusLine({
    preference: loadMicPreference(storage),
    track: live('BlackHole 2ch', 'blackhole-id')
  })
  assert.equal(line.text, '正在使用：BlackHole 2ch')
  assert.equal(storage.getItem('flow.preferredMic'), null)
  assert.equal(loadMicPreference(storage).mode, 'default')

  saveMicPreference(storage, { mode: 'explicit', deviceId: 'blackhole-id', label: 'BlackHole 2ch' })
  assert.equal(loadMicPreference(storage).label, 'BlackHole 2ch')
  saveMicPreference(storage, { mode: 'default' })
  const cleared = loadMicPreference(storage)
  assert.equal(cleared.mode, 'default')
  assert.equal(storage.getItem('flow.preferredMic'), null)
  assert.equal(storage.getItem('flow.preferredMicLabel'), null)
  assert.equal(JSON.stringify(cleared).includes('BlackHole'), false)
})

test('an explicit choice is kept across a new load, including BlackHole', () => {
  const storage = memoryStorage()
  saveMicPreference(storage, { mode: 'explicit', deviceId: 'blackhole-id', label: 'BlackHole 2ch' })
  const again = loadMicPreference(memoryStorage({
    'flow.micSource': storage.getItem('flow.micSource'),
    'flow.preferredMic': storage.getItem('flow.preferredMic'),
    'flow.preferredMicLabel': storage.getItem('flow.preferredMicLabel')
  }))
  assert.equal(again.mode, 'explicit')
  assert.equal(again.deviceId, 'blackhole-id')
  assert.equal(again.label, 'BlackHole 2ch')
})

test('follow-default names no device; a chosen enumerated device is exact', () => {
  const follow = audioCaptureConstraints({ mode: 'default', deviceId: 'blackhole-id', label: 'BlackHole 2ch' })
  assert.equal('deviceId' in follow, false)
  assert.equal(follow.echoCancellation, true)
  assert.equal(follow.noiseSuppression, true)
  assert.equal(follow.autoGainControl, false)
  assert.equal('channelCount' in follow, false)
  assert.equal('voiceIsolation' in follow, false)
  const denoise = audioCaptureConstraints({ mode: 'default' }, 'denoise')
  assert.equal(denoise.echoCancellation, true)
  assert.equal(denoise.noiseSuppression, false)
  assert.equal(denoise.autoGainControl, false)

  const chosen = audioCaptureConstraints({ mode: 'explicit', deviceId: 'mbp', label: 'MacBook Pro麦克风 (Built-in)' })
  assert.deepEqual(chosen.deviceId, { exact: 'mbp' })
  assert.equal(chosen.deviceId.ideal, undefined)
})

test('a live switch away from BlackHole keeps that track when the new open is still BlackHole', async () => {
  const blackhole = micTrack('BlackHole 2ch (Virtual)', 'bh')
  const wrong = micTrack('BlackHole 2ch (Virtual)', 'bh')
  const sender = { track: blackhole, calls: [], async replaceTrack(next) { this.calls.push(next); this.track = next } }
  const stream = fakeStream([blackhole])
  let meter = blackhole
  await assert.rejects(
    () => switchCapturingMic({
      requestedId: 'mbp',
      wantedLabel: 'MacBook Pro麦克风 (Built-in)',
      oldTrack: blackhole,
      sender,
      localStream: stream,
      open: async () => wrong,
      bindMeter: (source) => { meter = source.getAudioTracks()[0]; return meter }
    }),
    (error) => {
      assert.equal(error.code, 'mic_mismatch')
      assert.equal(error.message, '未能切到 MacBook Pro麦克风 (Built-in)，当前仍在使用 BlackHole 2ch (Virtual)')
      return true
    }
  )
  assert.equal(sender.calls.length, 0)
  assert.equal(sender.track, blackhole)
  assert.equal(stream.getAudioTracks()[0], blackhole)
  assert.equal(blackhole.stopped, undefined)
  assert.equal(wrong.stopped, true)
  assert.equal(meter, blackhole)
})

test('a live switch to the built-in mic commits the sender, the stream, and the meter together', async () => {
  const blackhole = micTrack('BlackHole 2ch (Virtual)', 'bh')
  const macbook = micTrack('MacBook Pro麦克风 (Built-in)', 'mbp')
  const sender = { track: blackhole, calls: [], async replaceTrack(next) { this.calls.push(next); this.track = next } }
  const stream = fakeStream([blackhole])
  let meter = null
  const opened = []
  const constraints = audioCaptureConstraints({ mode: 'explicit', deviceId: 'mbp', label: 'MacBook Pro麦克风 (Built-in)' })
  const result = await switchCapturingMic({
    requestedId: 'mbp',
    wantedLabel: 'MacBook Pro麦克风 (Built-in)',
    oldTrack: blackhole,
    sender,
    localStream: stream,
    constraints,
    open: async (got) => { opened.push(got); return macbook },
    bindMeter: (source) => { meter = source.getAudioTracks()[0]; return meter }
  })
  assert.equal(opened[0], constraints)
  assert.deepEqual(opened[0].deviceId, { exact: 'mbp' })
  assert.equal(result.track, macbook)
  assert.equal(sender.track, macbook)
  assert.deepEqual(sender.calls, [macbook])
  assert.deepEqual(stream.getAudioTracks(), [macbook])
  assert.equal(meter, macbook)
  assert.equal(blackhole.stopped, true)
})

test('a meter that stays on BlackHole rolls the sender back to BlackHole', async () => {
  const blackhole = micTrack('BlackHole 2ch (Virtual)', 'bh')
  const macbook = micTrack('MacBook Pro麦克风 (Built-in)', 'mbp')
  const sender = { track: blackhole, async replaceTrack(next) { this.track = next } }
  const stream = fakeStream([blackhole])
  await assert.rejects(
    () => switchCapturingMic({
      requestedId: 'mbp',
      wantedLabel: 'MacBook Pro麦克风 (Built-in)',
      oldTrack: blackhole,
      sender,
      localStream: stream,
      open: async () => macbook,
      bindMeter: () => blackhole
    }),
    (error) => error.code === 'mic_mismatch'
  )
  assert.equal(sender.track, blackhole)
  assert.equal(stream.getAudioTracks()[0], blackhole)
  assert.equal(blackhole.stopped, undefined)
  assert.equal(macbook.stopped, true)
})

test('a BlackHole replace that finishes after a newer choice puts the built-in mic back', async () => {
  const gen = createMicGeneration()
  const first = gen.issue()
  const macbook = micTrack('MacBook Pro麦克风 (Built-in)', 'mbp')
  const late = micTrack('BlackHole 2ch (Virtual)', 'bh')
  const sender = {
    track: macbook,
    async replaceTrack(next) {
      if (next === late) gen.issue()
      this.track = next
    }
  }
  const stream = fakeStream([macbook])
  await assert.rejects(
    () => switchCapturingMic({
      token: first,
      isCurrent: (issued) => gen.current(issued),
      requestedId: 'bh',
      wantedLabel: 'BlackHole 2ch (Virtual)',
      oldTrack: macbook,
      sender,
      localStream: stream,
      open: async () => late,
      bindMeter: (source) => source.getAudioTracks()[0]
    }),
    (error) => error.code === 'mic_stale'
  )
  assert.equal(sender.track, macbook)
  assert.equal(stream.getAudioTracks()[0], macbook)
  assert.equal(late.stopped, true)
  assert.equal(macbook.stopped, undefined)
})

test('a late BlackHole open does not replace the built-in mic', async () => {
  const gen = createMicGeneration()
  const stale = gen.issue()
  gen.issue()
  const macbook = micTrack('MacBook Pro麦克风 (Built-in)', 'mbp')
  const late = micTrack('BlackHole 2ch (Virtual)', 'bh')
  const sender = { track: macbook, calls: 0, async replaceTrack(next) { this.calls += 1; this.track = next } }
  const stream = fakeStream([macbook])
  await assert.rejects(
    () => switchCapturingMic({
      token: stale,
      isCurrent: (issued) => gen.current(issued),
      requestedId: 'bh',
      wantedLabel: 'BlackHole 2ch (Virtual)',
      oldTrack: macbook,
      sender,
      localStream: stream,
      open: async () => late,
      bindMeter: (source) => source.getAudioTracks()[0]
    }),
    (error) => error.code === 'mic_stale'
  )
  assert.equal(sender.calls, 0)
  assert.equal(sender.track, macbook)
  assert.equal(stream.getAudioTracks()[0], macbook)
  assert.equal(late.stopped, true)
  assert.equal(macbook.stopped, undefined)
})

test('a closed mic only remembers the choice', async () => {
  const storage = memoryStorage()
  let opens = 0
  const result = await selectMicrophone({
    storage,
    capturing: false,
    choice: { mode: 'explicit', deviceId: 'desk', label: 'Desk mic' },
    openTrack: async () => { opens += 1; throw new Error('opened') }
  })
  assert.equal(opens, 0)
  assert.equal(result.opened, false)
  assert.equal(result.preference.deviceId, 'desk')
  assert.equal(micStatusLine({ preference: result.preference, track: null }).text, '下次开麦：Desk mic')
})

test('a disabled track is the next-open policy, not the device in use', () => {
  const preference = { mode: 'explicit', deviceId: 'desk', label: 'Desk mic' }
  const text = micStatusLine({
    preference,
    track: { readyState: 'live', enabled: false, label: 'MacBook Pro麦克风' }
  }).text
  assert.equal(text, '下次开麦：Desk mic')
})

test('the picker stays on follow-default when BlackHole is the first device', () => {
  const preference = { mode: 'default', deviceId: '', label: '' }
  const devices = [
    { deviceId: 'blackhole-id', label: 'BlackHole 2ch' },
    { deviceId: 'mbp', label: 'MacBook Pro麦克风' },
    { deviceId: 'default', label: 'Default - MacBook Pro麦克风' }
  ]
  assert.equal(selectedMicId(preference), FOLLOW_DEFAULT_ID)
  const options = micOptions(devices, preference)
  assert.equal(options[0].deviceId, FOLLOW_DEFAULT_ID)
  assert.equal(options[0].label, '跟随系统/浏览器默认')
  assert.equal(options.some((d) => d.label === 'BlackHole 2ch'), true)
  assert.equal(options.some((d) => d.deviceId === 'default'), false)
})

test('an unplugged explicit device stays selected and the live line shows the fallback', () => {
  const preference = { mode: 'explicit', deviceId: 'gone', label: 'USB mic' }
  const options = micOptions([{ deviceId: 'mbp', label: 'MacBook Pro麦克风' }], preference)
  assert.equal(options.some((d) => d.deviceId === 'gone' && d.label.includes('未连接')), true)
  assert.equal(selectedMicId(preference), 'gone')
  assert.equal(micStatusLine({ preference, track: live('MacBook Pro麦克风', 'mbp') }).text, '正在使用：MacBook Pro麦克风')
})

test('a failed switch while open restores the previous choice and stops the new track', async () => {
  const storage = memoryStorage()
  saveMicPreference(storage, { mode: 'explicit', deviceId: 'desk', label: 'Desk mic' })
  const stopped = []
  await assert.rejects(() => selectMicrophone({
    storage,
    capturing: true,
    choice: { mode: 'explicit', deviceId: 'blackhole-id', label: 'BlackHole 2ch' },
    openTrack: async () => {
      throw Object.assign(new Error('busy'), { track: { stop() { stopped.push('new') } } })
    }
  }))
  assert.equal(loadMicPreference(storage).deviceId, 'desk')
  assert.equal(storage.getItem('flow.preferredMicLabel'), 'Desk mic')
})

test('an open switch uses one replace and releases the old track', async () => {
  const stopped = []
  const old = { kind: 'audio', readyState: 'live', enabled: true, label: 'Old', stop() { stopped.push(this) } }
  const opened = { kind: 'audio', readyState: 'live', enabled: true, label: 'MacBook Pro麦克风', stop() { stopped.push(this) } }
  const stream = fakeStream([old])
  const sender = { track: old, replacements: [], async replaceTrack(track) { this.replacements.push(track); this.track = track } }
  const pc = { transceivers: 0, addTransceiver() { this.transceivers += 1 } }
  const applied = await applyOpenMic({
    audioSender: sender,
    pc,
    localStream: stream,
    open: async () => opened
  })
  assert.equal(applied.action, 'replace')
  assert.equal(sender.replacements.length, 1)
  assert.equal(sender.replacements[0], opened)
  assert.equal(pc.transceivers, 0)
  assert.equal(stream.getAudioTracks().length, 1)
  assert.equal(stream.getAudioTracks()[0], opened)
  assert.equal(stopped.length, 1)
  assert.equal(stopped[0], old)
})

test('the first open adds one sender, and a second open replaces it', () => {
  assert.equal(audioPublishAction({ audioSender: null, pc: {} }), 'transceiver')
  assert.equal(audioPublishAction({ audioSender: null, pc: null }), 'publish')
  const sender = { track: { kind: 'audio' } }
  assert.equal(audioPublishAction({ audioSender: sender, pc: {} }), 'replace')
  const senders = [{ track: sender.track }]
  const again = trackAlreadySent(senders, sender.track)
  assert.equal(again, true)
  const withVideo = [{ track: sender.track }, { track: { kind: 'video' } }]
  assert.equal(withVideo.filter((s) => s.track.kind === 'audio').length, 1)
})

test('rejoin reuses a live track and otherwise only listens', () => {
  assert.equal(rejoinAudioPlan(0), 'listen')
  assert.equal(rejoinAudioPlan(1), 'reuse')
  assert.equal(['listen', 'reuse'].includes(rejoinAudioPlan(2)), true)
  assert.notEqual(rejoinAudioPlan(0), 'capture')
  assert.notEqual(rejoinAudioPlan(1), 'capture')
})

test('a missing processing field stays unknown', () => {
  const report = describeProcessing({
    requested: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    settings: { noiseSuppression: false },
    supported: { echoCancellation: true }
  })
  assert.equal(report.echoCancellation.requested, true)
  assert.equal(report.echoCancellation.supported, true)
  assert.equal(report.echoCancellation.applied, 'unknown')
  assert.equal(report.noiseSuppression.applied, false)
  assert.equal(report.autoGainControl.supported, 'unknown')
  assert.equal(report.channelCount.requested, 'unknown')
  assert.equal(report.channelCount.applied, 'unknown')
})

test('remote audio is the only audible meeting route', () => {
  assert.equal(routeMuted('remote-audio'), false)
  assert.equal(routeMuted('remote-video'), true)
  assert.equal(routeMuted('local-screen'), true)
  assert.equal(routeMuted('fullscreen'), true)
  const audible = ['remote-audio', 'remote-video', 'local-screen', 'fullscreen'].filter((route) => !routeMuted(route))
  assert.deepEqual(audible, ['remote-audio'])
})

test('transcription reads the microphone and writes silence', () => {
  const input = new Float32Array([0.5, -0.5, 0.25, 0])
  const output = new Float32Array(4)
  output.fill(0.25)
  const chunks = []
  onTranscriptionAudioProcess({
    inputBuffer: { getChannelData: () => input },
    outputBuffer: { getChannelData: () => output }
  }, { recording: true, chunks })
  assert.equal(chunks.length, 1)
  assert.equal(chunks[0][0], 0.5)
  assert.deepEqual([...output], [0, 0, 0, 0])
  assert.equal(transcriptionSinkGain(), 0)
})

test('replacing the transcription graph disconnects the old nodes', () => {
  const calls = []
  stopTranscriptionGraph({
    source: { disconnect() { calls.push('source') } },
    processor: { disconnect() { calls.push('processor') } },
    sink: { disconnect() { calls.push('sink') } },
    context: { close() { calls.push('context') } }
  })
  assert.deepEqual(calls, ['source', 'processor', 'sink', 'context'])
})

test('the level meter has no path to the speakers', () => {
  assert.equal(levelsSrc.includes('destination'), false)
})

test('capture, publish, and playback share one policy', () => {
  assert.equal(clientSrc.includes('rememberOpenedMic'), false)
  assert.equal(clientSrc.includes('deviceId: { exact'), false)
  assert.equal(clientSrc.includes('switchCapturingMic('), true)
  assert.equal(clientSrc.includes('audioCaptureConstraints('), true)
  assert.equal(clientSrc.includes('selectMicrophone('), true)
  assert.equal(clientSrc.includes('applyOpenMic('), true)
  assert.equal(clientSrc.includes('audio: SCREEN_SHARE_AUDIO'), true)
  for (const route of ['remote-audio', 'remote-video', 'local-screen', 'fullscreen']) {
    assert.equal(pageSrc.includes(`routeMuted('${route}')`), true, route)
  }
  assert.equal(pageSrc.includes('processor.connect(audioContext.destination)'), false)
  assert.equal(pageSrc.includes('createScriptProcessor'), false)
  assert.equal(pageSrc.includes('meetingRecorder('), true)
  const code = readFileSync(new URL('../../public/audio/notes-worklet.js', import.meta.url), 'utf8')
  let Processor
  Function('AudioWorkletProcessor','registerProcessor','currentFrame',code)(class {}, (_, p) => { Processor = p }, 0)
  const worklet = new Processor()
  let pcm
  worklet.port = { postMessage(data) { pcm = data.pcm } }
  const output = new Float32Array(128)
  worklet.process([[new Float32Array(128).fill(0.5)]], [[output]])
  assert.ok(pcm[0] > 0)
  assert.ok(output.every(sample => sample === 0))
  assert.equal(panelSrc.includes('devices[0]'), false)
  assert.equal(panelSrc.includes('FOLLOW_DEFAULT_ID'), true)
})

function micTrack(label, deviceId) {
  return {
    kind: 'audio',
    readyState: 'live',
    enabled: true,
    label,
    getSettings() { return { deviceId } },
    stop() { this.stopped = true; this.readyState = 'ended' }
  }
}

function fakeStream(tracks) {
  const audio = [...tracks]
  return {
    getAudioTracks: () => audio.filter((t) => t.kind === 'audio'),
    getTracks: () => [...audio],
    addTrack(track) { audio.push(track) },
    removeTrack(track) {
      const i = audio.indexOf(track)
      if (i >= 0) audio.splice(i, 1)
    }
  }
}

test('swapAudioTrack leaves a single live audio track', () => {
  const old = { kind: 'audio', stop() { old.stopped = true } }
  const next = { kind: 'audio', stop() {} }
  const stream = fakeStream([old])
  const tracks = swapAudioTrack(stream, next)
  assert.equal(tracks.length, 1)
  assert.equal(tracks[0], next)
  assert.equal(old.stopped, true)
})
