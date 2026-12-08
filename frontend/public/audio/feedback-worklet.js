// Same peaking-EQ and gain step as frontend/src/utils/feedback-suppressor.js.
// AudioWorklet cannot import that module. This file is not loaded by the meeting.
// A page that owns createFeedbackSuppressor can post { type: 'targets', notches, gain }.

const MAX_DEPTH_DB = 18

export function designPeaking(sampleRate, freq, q, gainDb) {
  const nyquist = sampleRate * 0.45
  const f0 = Math.min(Math.max(40, freq), nyquist)
  const depth = Math.max(-MAX_DEPTH_DB, Math.min(0, gainDb))
  const A = 10 ** (depth / 40)
  const w0 = (2 * Math.PI * f0) / sampleRate
  const cos = Math.cos(w0)
  const sin = Math.sin(w0)
  const alpha = sin / (2 * Math.max(0.5, q))
  const b0 = 1 + alpha * A
  const b1 = -2 * cos
  const b2 = 1 - alpha * A
  const a0 = 1 + alpha / A
  const a1 = -2 * cos
  const a2 = 1 - alpha / A
  return {
    b0: b0 / a0,
    b1: b1 / a0,
    b2: b2 / a0,
    a1: a1 / a0,
    a2: a2 / a0
  }
}

function biquadStep(state, x, coeff) {
  const y = coeff.b0 * x + state.z1
  state.z1 = coeff.b1 * x - coeff.a1 * y + state.z2
  state.z2 = coeff.b2 * x - coeff.a2 * y
  return y
}

export function createWorkletKernel(sampleRate) {
  const slots = []
  let gain = 1
  return {
    setTargets(notches, nextGain) {
      const next = []
      for (const notch of (notches || []).slice(0, 3)) {
        const depth = Math.max(-MAX_DEPTH_DB, Math.min(0, notch.depthDb || 0))
        const prev = slots.find((slot) => Math.abs(slot.hz - notch.hz) <= 30)
        next.push({
          hz: notch.hz,
          coeff: designPeaking(sampleRate, notch.hz, notch.q || 10, depth),
          z1: prev ? prev.z1 : 0,
          z2: prev ? prev.z2 : 0
        })
      }
      slots.length = 0
      for (const slot of next) slots.push(slot)
      const level = nextGain == null ? 1 : nextGain
      gain = Math.max(0.45, Math.min(1, level))
    },
    process(input) {
      const out = new Float32Array(input.length)
      for (let i = 0; i < input.length; i++) {
        let y = input[i]
        for (const slot of slots) y = biquadStep(slot, y, slot.coeff)
        out[i] = y * gain
      }
      return out
    }
  }
}

const root = globalThis
if (typeof root.AudioWorkletProcessor === 'function' && typeof root.registerProcessor === 'function') {
  class FlowFeedbackProcessor extends root.AudioWorkletProcessor {
    constructor() {
      super()
      this.kernel = createWorkletKernel(sampleRate)
      this.port.onmessage = (event) => {
        const data = event.data || {}
        if (data.type === 'targets') this.kernel.setTargets(data.notches || [], data.gain)
      }
    }

    process(inputs, outputs) {
      const output = outputs[0] && outputs[0][0]
      if (!output) return true
      const input = inputs[0] && inputs[0][0]
      if (!input) {
        output.fill(0)
        return true
      }
      output.set(this.kernel.process(input))
      return true
    }
  }

  root.registerProcessor('flow-feedback-suppressor', FlowFeedbackProcessor)
}
