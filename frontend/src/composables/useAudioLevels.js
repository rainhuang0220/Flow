/**
 * 电平引擎（从 MeetingPage 抽出，行为不变）：
 * 本地麦克风 + 全部远端流共享一个 AudioContext，单 setInterval 循环采样 RMS。
 * 不用 rAF：后台标签页 rAF 停摆，电平会假死；定时器后台降到 1Hz 仍在走。
 * 用途：空房引导卡麦克风测试、自己磁贴说话电平柱、远端磁贴说话电平柱。
 */
import { ref, onUnmounted } from 'vue'
import { describeAudioTap, spectrumBands } from '../utils/audio-probe.js'

function rawRms(analyser, buf) {
  analyser.getByteTimeDomainData(buf)
  let sum = 0
  let peak = 0
  for (let i = 0; i < buf.length; i++) {
    const v = (buf[i] - 128) / 128
    const a = v < 0 ? -v : v
    sum += v * v
    if (a > peak) peak = a
  }
  return { rms: Math.sqrt(sum / buf.length), peak }
}

function linearSpectrum(analyser, bins) {
  if (typeof analyser.getFloatFrequencyData !== 'function') return null
  analyser.getFloatFrequencyData(bins)
  let max = 0
  let maxK = 1
  const magnitudes = []
  for (let k = 1; k < bins.length; k++) {
    const db = bins[k]
    const mag = db < -120 ? 0 : 10 ** (db / 20)
    magnitudes.push(mag)
    if (mag > max) {
      max = mag
      maxK = k
    }
  }
  magnitudes.sort((a, b) => a - b)
  const median = magnitudes[magnitudes.length >> 1] || 0
  const rate = analyser.context?.sampleRate || 48000
  // A pure tone leaves every other bin at digital silence, so the median is 0.
  // That is the narrowest peak, not a missing one.
  return {
    peakHz: Math.round(maxK * rate / analyser.fftSize),
    peakToMedian: median > 1e-8 ? max / median : (max > 1e-6 ? 1000 : 0)
  }
}

export function readSpectrum(levelAnalyser, spectrumAnalyser, timeBuf, freqBuf, options) {
  if (!spectrumAnalyser) return null
  const tone = linearSpectrum(spectrumAnalyser, freqBuf)
  if (!tone) return null
  const level = rawRms(levelAnalyser || spectrumAnalyser, timeBuf)
  const frame = { ...level, ...tone }
  // Bands are experimental and only attached when a diagnostic asks for them.
  if (options?.bands) {
    const rate = spectrumAnalyser.context?.sampleRate || 48000
    frame.bands = spectrumBands(freqBuf, rate, spectrumAnalyser.fftSize || 2048)
  }
  return frame
}

export function useAudioLevels({ getLocalTrack, onLocalSpectrum, onRemoteSpectrum, diagnostics = false } = {}) {
  const micLevel = ref(0)
  const micPeak = ref(0)
  const remoteLevels = ref({})
  const diagCtx = ref('未启动')
  const diagTrack = ref('无')
  const diagDevice = ref('')

  let levelCtx = null
  let levelTimer = null
  let localSource = null
  let localAnalyser = null
  let localSpectrum = null
  let diagCounter = 0
  const remoteNodes = {} // peerId -> { source, analyser }

  function ensureLevelCtx() {
    if (!levelCtx) levelCtx = new (window.AudioContext || window.webkitAudioContext)()
    resumeLevelCtx()
    return levelCtx
  }

  // autoplay 策略 / iOS 中断（来电、Siri）会把上下文停在 suspended 或 interrupted：
  // 任何一次真实点击/按键都尝试唤醒；采样循环里再每秒兜底重试一次。
  function resumeLevelCtx() {
    if (levelCtx && (levelCtx.state === 'suspended' || levelCtx.state === 'interrupted')) {
      levelCtx.resume().catch(() => {})
    }
  }

  function rmsOf(analyser, buf) {
    analyser.getByteTimeDomainData(buf)
    let sum = 0
    for (let i = 0; i < buf.length; i++) {
      const v = (buf[i] - 128) / 128
      sum += v * v
    }
    // 增益 6.0：真人语音 RMS 只有 0.02-0.1，按真实语音标定（见 opt.md 第 11 轮）
    return Math.min(1, Math.sqrt(sum / buf.length) * 6.0)
  }

  function startLevelLoop() {
    if (levelTimer) return
    const buf = new Uint8Array(256) // fftSize=256，时域数据长度同为 256
    const freq = new Float32Array(1024)
    let resumeTriedAt = 0
    levelTimer = setInterval(() => {
      if (levelCtx && levelCtx.state !== 'running') {
        const now = performance.now()
        if (now - resumeTriedAt > 1000) {
          resumeTriedAt = now
          resumeLevelCtx()
        }
      }
      if (localAnalyser) micLevel.value = rmsOf(localAnalyser, buf)
      micPeak.value = Math.max(micLevel.value, micPeak.value * 0.9) // 峰值缓降，状态文案不抖动
      if (diagCounter % 2 === 0) {
        const now = performance.now()
        const readOptions = diagnostics ? { bands: true } : null
        if (localSpectrum && onLocalSpectrum) {
          const frame = readSpectrum(localAnalyser || localSpectrum, localSpectrum, buf, freq, readOptions)
          if (frame) onLocalSpectrum(frame, now)
        }
        if (onRemoteSpectrum) {
          for (const [pid, n] of Object.entries(remoteNodes)) {
            if (!n.spectrum) continue
            const frame = readSpectrum(n.analyser, n.spectrum, buf, freq, readOptions)
            if (frame) onRemoteSpectrum(pid, frame, now)
          }
        }
      }
      if (++diagCounter % 10 === 0) updateDiag()
      for (const [pid, n] of Object.entries(remoteNodes)) {
        remoteLevels.value[pid] = rmsOf(n.analyser, buf)
      }
    }, 50) // 20fps 足够顺滑；后台被钳到 1Hz 也仍有更新
  }

  function updateDiag() {
    diagCtx.value = levelCtx ? levelCtx.state : '未启动'
    const track = getLocalTrack?.()
    diagTrack.value = track
      ? `${track.readyState}${track.muted ? '·muted' : ''}${track.enabled ? '' : '·disabled'}`
      : '无'
    diagDevice.value = track?.label || ''
  }

  function attachLocalMeter(stream) {
    const track = stream?.getAudioTracks?.()[0]
    if (!stream || !track) return null
    const ctx = ensureLevelCtx()
    if (localSource) localSource.disconnect()
    // 分析器吃的是这条流此刻的音轨。换轨后必须重建，否则电平还停在上一只麦。
    localSource = ctx.createMediaStreamSource(stream)
    localAnalyser = ctx.createAnalyser()
    localAnalyser.fftSize = 256
    localSource.connect(localAnalyser)
    localSpectrum = ctx.createAnalyser()
    localSpectrum.fftSize = 2048
    localSource.connect(localSpectrum)
    startLevelLoop()
    updateDiag()
    return track
  }

  function attachRemoteMeter(peerId, stream) {
    detachRemoteMeter(peerId)
    if (!stream || !stream.getAudioTracks().length) return
    const ctx = ensureLevelCtx()
    const source = ctx.createMediaStreamSource(stream)
    const analyser = ctx.createAnalyser()
    analyser.fftSize = 256
    source.connect(analyser)
    // Tap only. Nothing here connects to the speakers, so the meter cannot play the remote mix twice.
    const spectrum = ctx.createAnalyser()
    spectrum.fftSize = 2048
    source.connect(spectrum)
    remoteNodes[peerId] = { source, analyser, spectrum }
    startLevelLoop()
  }

  function detachRemoteMeter(peerId) {
    const n = remoteNodes[peerId]
    if (n) {
      n.source.disconnect()
      delete remoteNodes[peerId]
    }
    delete remoteLevels.value[peerId]
  }

  function stopLevelEngine() {
    if (levelTimer) clearInterval(levelTimer)
    levelTimer = null
    localSource = null
    localAnalyser = null
    localSpectrum = null
    for (const pid of Object.keys(remoteNodes)) detachRemoteMeter(pid)
    if (levelCtx) levelCtx.close().catch(() => {})
    levelCtx = null
    micLevel.value = 0
    micPeak.value = 0
    remoteLevels.value = {}
    diagCtx.value = '未启动'
    diagTrack.value = '无'
    diagDevice.value = ''
  }

  function resetPeak() {
    micPeak.value = 0
  }

  // Identity of the analyser taps. No samples. rawRecording stays false.
  function tapSnapshot() {
    const localTrack = getLocalTrack?.() || null
    const remotes = {}
    for (const [pid, node] of Object.entries(remoteNodes)) {
      const track = node.source?.mediaStream?.getAudioTracks?.()[0] || null
      remotes[pid] = describeAudioTap(track, { role: 'remote-inbound', sink: 'analyser' })
    }
    return {
      context: levelCtx ? levelCtx.state : '未启动',
      rawRecording: false,
      local: describeAudioTap(localTrack, { role: 'local-capture', sink: 'analyser' }),
      remotes
    }
  }

  onUnmounted(stopLevelEngine)

  return {
    micLevel,
    micPeak,
    remoteLevels,
    diagCtx,
    diagTrack,
    diagDevice,
    ensureLevelCtx,
    resumeLevelCtx,
    attachLocalMeter,
    attachRemoteMeter,
    detachRemoteMeter,
    stopLevelEngine,
    resetPeak,
    tapSnapshot,
    getCtxState: () => (levelCtx ? levelCtx.state : '未启动')
  }
}