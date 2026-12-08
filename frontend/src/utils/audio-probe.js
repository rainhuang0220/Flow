// Feature probe for an explicit audio diagnostic. It describes taps and
// coarse bands. It does not record samples, and it does not open a device.

export const SPECTRUM_BANDS = Object.freeze([
  [0, 280],
  [280, 500],
  [500, 1000],
  [1000, 2000],
  [2000, 3500],
  [3500, 5200],
  [5200, 24000]
])

export function spectrumBands(floatDbBins, sampleRate = 48000, fftSize = 2048) {
  const bins = floatDbBins || []
  const rate = sampleRate > 0 ? sampleRate : 48000
  const size = fftSize > 0 ? fftSize : 2048
  const out = []
  for (const [from, to] of SPECTRUM_BANDS) {
    let peak = 0
    const k0 = Math.max(1, Math.ceil((from * size) / rate))
    const k1 = Math.min(bins.length - 1, Math.floor((to * size) / rate))
    for (let k = k0; k <= k1; k++) {
      const db = bins[k]
      // -120 dB is the analyser floor. A band of only that floor is empty.
      const mag = !(db > -120) ? 0 : 10 ** (db / 20)
      if (mag > peak) peak = mag
    }
    out.push({ from, to, peak: Math.round(peak * 1e6) / 1e6 })
  }
  return out
}

export function describeAudioTap(track, { role = 'unknown', sink = 'analyser' } = {}) {
  let settings = {}
  if (typeof track?.getSettings === 'function') {
    try {
      const value = track.getSettings()
      if (value && typeof value === 'object') settings = value
    } catch {
      settings = {}
    }
  }
  return {
    role,
    sink,
    trackId: track?.id || null,
    label: typeof track?.label === 'string' ? track.label : '',
    readyState: track?.readyState || 'none',
    muted: Boolean(track?.muted),
    enabled: track ? track.enabled !== false : false,
    deviceId: settings.deviceId ?? null,
    echoCancellation: settings.echoCancellation ?? null,
    noiseSuppression: settings.noiseSuppression ?? null,
    autoGainControl: settings.autoGainControl ?? null,
    sampleRate: settings.sampleRate ?? null,
    channelCount: settings.channelCount ?? null,
    rawRecording: false
  }
}
