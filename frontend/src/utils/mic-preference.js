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

export function audioCaptureConstraints(preference) {
  // 不写 channelCount。不请求时内置麦已经是单声道，没有外放对照说明 ideal:1 能减轻回声。
  const audio = {
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true
  }
  if (preference?.mode === 'explicit' && isExplicitDevice(preference.deviceId)) {
    audio.deviceId = { ideal: preference.deviceId }
  }
  return audio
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

export async function selectMicrophone({ storage, capturing, choice, openTrack }) {
  const previous = loadMicPreference(storage)
  const preference = saveMicPreference(storage, choice)
  if (!capturing) return { opened: false, preference, reopenOnUnmute: true }
  try {
    const stream = await openTrack(audioCaptureConstraints(preference))
    return { opened: true, preference, stream, reopenOnUnmute: false }
  } catch (error) {
    saveMicPreference(storage, previous.mode === 'explicit'
      ? { mode: 'explicit', deviceId: previous.deviceId, label: previous.label }
      : { mode: 'default' })
    error?.track?.stop?.()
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
