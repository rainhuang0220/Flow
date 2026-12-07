// 默认策略、显式偏好、实际打开的设备是三件事。
// flow.preferredMic 曾经同时被用户选择和 rememberOpenedMic 写入，没有来源标记。
// 第一次读到没有 flow.micSource 的旧值时，丢掉设备 ID 和名字，回到跟随默认。
// 这一次迁移之后，只有用户在选择器里指定的设备才会再写回来。

export const FOLLOW_DEFAULT_ID = '__flow_follow_default__'
export const MIC_SOURCE_KEY = 'flow.micSource'
export const MIC_DEVICE_KEY = 'flow.preferredMic'
export const MIC_DEVICE_LABEL_KEY = 'flow.preferredMicLabel'
export const SCREEN_SHARE_AUDIO = false

export function memoryStorage(initial = {}) {
  const data = { ...initial }
  return {
    getItem(key) { return Object.prototype.hasOwnProperty.call(data, key) ? data[key] : null },
    setItem(key, value) { data[key] = String(value) },
    removeItem(key) { delete data[key] }
  }
}

export function isExplicitDevice(deviceId) {
  return !!deviceId && deviceId !== FOLLOW_DEFAULT_ID && deviceId !== 'default' && deviceId !== 'communications'
}

export function loadMicPreference(storage) {
  const source = storage.getItem(MIC_SOURCE_KEY)
  if (source !== 'default' && source !== 'explicit') {
    storage.removeItem(MIC_DEVICE_KEY)
    storage.removeItem(MIC_DEVICE_LABEL_KEY)
    storage.setItem(MIC_SOURCE_KEY, 'default')
    return { mode: 'default', deviceId: '', label: '', migrated: true }
  }
  if (source === 'explicit') {
    const deviceId = storage.getItem(MIC_DEVICE_KEY) || ''
    const label = storage.getItem(MIC_DEVICE_LABEL_KEY) || ''
    if (!isExplicitDevice(deviceId)) {
      storage.removeItem(MIC_DEVICE_KEY)
      storage.removeItem(MIC_DEVICE_LABEL_KEY)
      storage.setItem(MIC_SOURCE_KEY, 'default')
      return { mode: 'default', deviceId: '', label: '', migrated: false }
    }
    return { mode: 'explicit', deviceId, label, migrated: false }
  }
  storage.removeItem(MIC_DEVICE_KEY)
  storage.removeItem(MIC_DEVICE_LABEL_KEY)
  return { mode: 'default', deviceId: '', label: '', migrated: false }
}

export function saveMicPreference(storage, choice) {
  if (choice?.mode === 'explicit' && isExplicitDevice(choice.deviceId)) {
    storage.setItem(MIC_SOURCE_KEY, 'explicit')
    storage.setItem(MIC_DEVICE_KEY, choice.deviceId)
    if (choice.label) storage.setItem(MIC_DEVICE_LABEL_KEY, choice.label)
    else storage.removeItem(MIC_DEVICE_LABEL_KEY)
  } else {
    storage.setItem(MIC_SOURCE_KEY, 'default')
    storage.removeItem(MIC_DEVICE_KEY)
    storage.removeItem(MIC_DEVICE_LABEL_KEY)
  }
  return loadMicPreference(storage)
}

export const AUDIO_PROFILE_KEY = 'flow.audioProfile'

export function loadAudioProfile(storage) {
  return storage?.getItem?.(AUDIO_PROFILE_KEY) === 'denoise' ? 'denoise' : 'standard'
}

export function saveAudioProfile(storage, profile) {
  const next = profile === 'denoise' ? 'denoise' : 'standard'
  storage?.setItem?.(AUDIO_PROFILE_KEY, next)
  return next
}

export function audioCaptureConstraints(preference, profile = 'standard') {
  // 2026-12-08 这台 MacBook 的安静对照：显式选中的内置麦在自动增益打开时
  // 峰值接近满幅；关掉自动增益后峰值明显回落。显式 channelCount 配上自动增益
  // 会拉出持续窄带。回声消除保持打开。增强降噪时关掉浏览器降噪，避免两级叠加。
  const audio = {
    echoCancellation: true,
    noiseSuppression: profile !== 'denoise',
    autoGainControl: false
  }
  if (preference?.mode === 'explicit' && isExplicitDevice(preference.deviceId)) {
    // ideal 会在打不开时悄悄换一台。手动点过的设备必须就是这一台。
    audio.deviceId = { exact: preference.deviceId }
  }
  return audio
}

export function micSwitchFailure(wantedLabel, currentLabel) {
  return `未能切到 ${wantedLabel || '所选麦克风'}，当前仍在使用 ${currentLabel || '当前输入设备'}`
}

export function createMicGeneration() {
  let token = 0
  return {
    issue() { return ++token },
    current(issued) { return issued === token }
  }
}

export function settingsDeviceId(track) {
  try { return track?.getSettings?.().deviceId || '' } catch { return '' }
}

function mismatch(wantedLabel, currentLabel) {
  const error = new Error(micSwitchFailure(wantedLabel, currentLabel))
  error.code = 'mic_mismatch'
  return error
}

function stopTrack(track) {
  try { track?.stop?.() } catch { /* already stopped */ }
}

// 正在采集时换麦。新轨的 deviceId、sender.track、音量表绑定的轨必须是同一条，
// 才停掉旧轨。任何一步不一致都留着原来的轨。
export async function switchCapturingMic({
  requestedId = '',
  wantedLabel = '',
  oldTrack = null,
  sender = null,
  localStream = null,
  constraints = null,
  open,
  bindMeter = null,
  token = null,
  isCurrent = null
}) {
  const currentLabel = oldTrack?.label || ''
  let newTrack = null
  try {
    newTrack = await open(constraints)
  } catch (error) {
    if (token != null && isCurrent && !isCurrent(token)) {
      const stale = new Error('stale mic open')
      stale.code = 'mic_stale'
      throw stale
    }
    const failed = mismatch(wantedLabel, currentLabel)
    failed.cause = error
    throw failed
  }
  if (!newTrack) throw mismatch(wantedLabel, currentLabel)
  if (token != null && isCurrent && !isCurrent(token)) {
    stopTrack(newTrack)
    const stale = new Error('stale mic open')
    stale.code = 'mic_stale'
    throw stale
  }
  if (requestedId && settingsDeviceId(newTrack) !== requestedId) {
    stopTrack(newTrack)
    throw mismatch(wantedLabel, currentLabel)
  }
  const staleNow = () => token != null && isCurrent && !isCurrent(token)
  if (sender) {
    await sender.replaceTrack(newTrack)
    if (staleNow()) {
      if (sender.track === newTrack) {
        try { await sender.replaceTrack(oldTrack || null) } catch { /* newer open owns the sender */ }
      }
      stopTrack(newTrack)
      const stale = new Error('stale mic open')
      stale.code = 'mic_stale'
      throw stale
    }
    if (sender.track !== newTrack) {
      try { await sender.replaceTrack(oldTrack || null) } catch { /* keep going into the mismatch */ }
      stopTrack(newTrack)
      throw mismatch(wantedLabel, currentLabel)
    }
  }
  const displaced = []
  if (localStream) {
    for (const track of [...localStream.getAudioTracks()]) {
      if (track === newTrack) continue
      localStream.removeTrack(track)
      displaced.push(track)
    }
    if (!localStream.getAudioTracks().includes(newTrack)) localStream.addTrack(newTrack)
  }
  let bound = newTrack
  try {
    bound = bindMeter ? bindMeter(localStream) : newTrack
  } catch {
    bound = null
  }
  if (bound !== newTrack) {
    if (localStream) {
      if (localStream.getAudioTracks().includes(newTrack)) localStream.removeTrack(newTrack)
      for (const track of displaced) {
        if (!localStream.getAudioTracks().includes(track)) localStream.addTrack(track)
      }
    }
    if (sender) {
      try { await sender.replaceTrack(oldTrack || null) } catch { /* the old sender track is still the fallback */ }
    }
    if (bindMeter && localStream) bindMeter(localStream)
    stopTrack(newTrack)
    throw mismatch(wantedLabel, currentLabel)
  }
  for (const track of displaced) stopTrack(track)
  return { track: newTrack, stream: localStream }
}

export function micStatusLine({ preference, track }) {
  const capturing = !!track && track.readyState === 'live' && track.enabled !== false
  if (capturing) {
    return { phase: 'live', text: '正在使用：' + (track.label || '当前输入设备') }
  }
  if (preference?.mode === 'explicit' && (preference.label || preference.deviceId)) {
    return { phase: 'next', text: '下次开麦：' + (preference.label || '已指定的麦克风') }
  }
  return { phase: 'next', text: '下次开麦：跟随系统/浏览器默认' }
}

export function micOptions(devices, preference) {
  const options = [{ deviceId: FOLLOW_DEFAULT_ID, label: '跟随系统/浏览器默认' }]
  for (const device of devices || []) {
    if (!isExplicitDevice(device?.deviceId) || device.deviceId === FOLLOW_DEFAULT_ID) continue
    options.push({ deviceId: device.deviceId, label: device.label || '输入设备' })
  }
  if (preference?.mode === 'explicit' && isExplicitDevice(preference.deviceId) && !options.some((d) => d.deviceId === preference.deviceId)) {
    options.push({
      deviceId: preference.deviceId,
      label: (preference.label || '已指定的麦克风') + '（未连接）'
    })
  }
  return options
}

export function selectedMicId(preference) {
  if (preference?.mode === 'explicit' && isExplicitDevice(preference.deviceId)) return preference.deviceId
  return FOLLOW_DEFAULT_ID
}

export async function selectMicrophone({ storage, capturing, choice, openTrack, oldTrack = null, sender = null, localStream = null, bindMeter = null, token = null, isCurrent = null }) {
  if (!capturing) {
    return { opened: false, preference: saveMicPreference(storage, choice), reopenOnUnmute: true }
  }
  const previous = loadMicPreference(storage)
  const requestedId = choice?.mode === 'explicit' && isExplicitDevice(choice.deviceId) ? choice.deviceId : ''
  try {
    const result = await switchCapturingMic({
      requestedId,
      wantedLabel: choice?.label || '',
      oldTrack,
      sender,
      localStream,
      constraints: audioCaptureConstraints(requestedId
        ? { mode: 'explicit', deviceId: requestedId, label: choice?.label || '' }
        : { mode: 'default' }),
      open: openTrack,
      bindMeter,
      token,
      isCurrent
    })
    return {
      opened: true,
      preference: saveMicPreference(storage, choice),
      stream: result.stream,
      track: result.track,
      reopenOnUnmute: false
    }
  } catch (error) {
    if (error?.code !== 'mic_stale') {
      saveMicPreference(storage, previous.mode === 'explicit'
        ? { mode: 'explicit', deviceId: previous.deviceId, label: previous.label }
        : { mode: 'default' })
    }
    throw error
  }
}

export function audioPublishAction({ audioSender, pc }) {
  if (audioSender) return 'replace'
  if (pc) return 'transceiver'
  return 'publish'
}

export function swapAudioTrack(stream, newTrack) {
  for (const track of [...stream.getAudioTracks()]) {
    if (track === newTrack) continue
    stream.removeTrack(track)
    track.stop?.()
  }
  if (!stream.getAudioTracks().includes(newTrack)) stream.addTrack(newTrack)
  return stream.getAudioTracks()
}

export async function applyOpenMic({ audioSender, pc, localStream, open, renegotiate, publish }) {
  const newTrack = await open()
  if (!newTrack) throw new Error('该输入设备没有音频轨道')
  const action = audioPublishAction({ audioSender, pc })
  if (localStream && !localStream.getAudioTracks().includes(newTrack)) localStream.addTrack(newTrack)
  try {
    if (action === 'replace') await audioSender.replaceTrack(newTrack)
    else if (action === 'transceiver') {
      const transceiver = pc.addTransceiver(newTrack, {
        direction: 'sendonly',
        streams: localStream ? [localStream] : []
      })
      audioSender = transceiver.sender
      if (renegotiate) await renegotiate()
    } else if (publish) {
      audioSender = await publish(newTrack)
    }
  } catch (error) {
    newTrack.stop?.()
    if (localStream?.getAudioTracks().includes(newTrack)) localStream.removeTrack(newTrack)
    throw error
  }
  if (localStream) swapAudioTrack(localStream, newTrack)
  return { action, audioSender, localStream, track: newTrack }
}

export function trackAlreadySent(senders, track) {
  return (senders || []).some((sender) => sender.track === track)
}

export function rejoinAudioPlan(audioTrackCount) {
  return audioTrackCount > 0 ? 'reuse' : 'listen'
}

const PROCESSING_KEYS = ['echoCancellation', 'noiseSuppression', 'autoGainControl', 'channelCount']

export function describeProcessing({ requested, settings, supported }) {
  const report = {}
  for (const key of PROCESSING_KEYS) {
    report[key] = {
      supported: supported && Object.prototype.hasOwnProperty.call(supported, key) ? !!supported[key] : 'unknown',
      requested: requested && Object.prototype.hasOwnProperty.call(requested, key) ? requested[key] : 'unknown',
      applied: settings && Object.prototype.hasOwnProperty.call(settings, key) ? settings[key] : 'unknown'
    }
  }
  return report
}
