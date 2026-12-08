import { test } from 'node:test'
import assert from 'node:assert/strict'
import { describeAudioTap, spectrumBands } from './audio-probe.js'
import { readSpectrum } from '../composables/useAudioLevels.js'

function analyserAt(bin) {
  return {
    fftSize: 2048,
    context: { sampleRate: 48000 },
    getFloatFrequencyData(bins) {
      bins.fill(-120)
      bins[bin] = -6
    },
    getByteTimeDomainData(buf) {
      for (let i = 0; i < buf.length; i++) buf[i] = 140
    }
  }
}

test('spectrum bands are coarse peaks and describeAudioTap stores no samples', () => {
  const bins = new Float32Array(1024)
  bins.fill(-120)
  bins[40] = 0
  const bands = spectrumBands(bins, 48000, 2048)
  assert.equal(bands.length, 7)
  assert.equal(bands[2].from, 500)
  assert.equal(bands[2].to, 1000)
  assert.ok(bands[2].peak > 0.9)
  assert.equal(bands[0].peak, 0)

  const tap = describeAudioTap({
    id: 'track-1',
    label: 'Built-in',
    readyState: 'live',
    muted: false,
    enabled: true,
    getSettings: () => ({
      deviceId: 'mic-a',
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: false,
      sampleRate: 48000,
      channelCount: 1
    })
  }, { role: 'local-capture', sink: 'analyser' })
  assert.equal(tap.trackId, 'track-1')
  assert.equal(tap.echoCancellation, true)
  assert.equal(tap.autoGainControl, false)
  assert.equal(tap.rawRecording, false)
  assert.equal(Object.hasOwn(tap, 'samples'), false)
  assert.deepEqual(describeAudioTap(null), {
    role: 'unknown',
    sink: 'analyser',
    trackId: null,
    label: '',
    readyState: 'none',
    muted: false,
    enabled: false,
    deviceId: null,
    echoCancellation: null,
    noiseSuppression: null,
    autoGainControl: null,
    sampleRate: null,
    channelCount: null,
    rawRecording: false
  })
})

test('readSpectrum adds bands only when a diagnostic asks', () => {
  const analyser = analyserAt(80)
  const time = new Uint8Array(2048)
  const freq = new Float32Array(1024)
  const plain = readSpectrum(analyser, analyser, time, freq)
  assert.equal(Object.hasOwn(plain, 'bands'), false)
  assert.ok(plain.peakHz > 0)
  assert.ok(plain.rms > 0)
  const probed = readSpectrum(analyser, analyser, time, freq, { bands: true })
  assert.equal(probed.bands.length, 7)
  assert.equal(probed.peakHz, plain.peakHz)
  assert.equal(probed.peakToMedian, plain.peakToMedian)
})
