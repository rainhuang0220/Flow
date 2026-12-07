import createRNNWasmModuleSync from './rnnoise-sync.js'
import { createResampler } from './resample.js'

const FRAME = 480
const MODEL_RATE = 48000

class FlowNoiseProcessor extends AudioWorkletProcessor {
  constructor() {
    super()
    this.muted = false
    this.released = false
    this.port.onmessage = (event) => {
      if (event.data?.type === 'mute') this.muted = !!event.data.muted
      if (event.data?.type === 'release') this.released = true
    }
    const wasm = createRNNWasmModuleSync()
    this.wasm = wasm
    this.state = wasm._rnnoise_create()
    this.ptr = wasm._malloc(FRAME * 4)
    this.index = this.ptr >> 2
    this.toModel = createResampler(sampleRate, MODEL_RATE)
    this.fromModel = createResampler(MODEL_RATE, sampleRate)
    this.modelPending = new Float32Array(0)
    this.playPending = new Float32Array(0)
  }

  denoise(frame) {
    const heap = this.wasm.HEAPF32
    for (let i = 0; i < FRAME; i++) heap[this.index + i] = frame[i] * 32768
    this.wasm._rnnoise_process_frame(this.state, this.ptr, this.ptr)
    const out = new Float32Array(FRAME)
    for (let i = 0; i < FRAME; i++) {
      const value = heap[this.index + i] / 32768
      out[i] = value > 1 ? 1 : value < -1 ? -1 : value
    }
    return out
  }

  append(left, right) {
    if (!left.length) return right
    if (!right.length) return left
    const out = new Float32Array(left.length + right.length)
    out.set(left, 0)
    out.set(right, left.length)
    return out
  }

  process(inputs, outputs) {
    const output = outputs[0] && outputs[0][0]
    if (!output) return !this.released
    if (this.released) {
      try { this.wasm._rnnoise_destroy(this.state) } catch { /* already gone */ }
      try { this.wasm._free(this.ptr) } catch { /* already gone */ }
      output.fill(0)
      return false
    }
    const input = inputs[0] && inputs[0][0]
    if (!input || this.muted) {
      this.modelPending = new Float32Array(0)
      this.playPending = new Float32Array(0)
      output.fill(0)
      return true
    }
    this.modelPending = this.append(this.modelPending, this.toModel.push(input))
    while (this.modelPending.length >= FRAME) {
      const clean = this.denoise(this.modelPending.subarray(0, FRAME))
      this.playPending = this.append(this.playPending, this.fromModel.push(clean))
      this.modelPending = new Float32Array(this.modelPending.subarray(FRAME))
    }
    if (this.playPending.length < output.length) {
      output.fill(0)
      return true
    }
    output.set(this.playPending.subarray(0, output.length))
    this.playPending = new Float32Array(this.playPending.subarray(output.length))
    return true
  }
}

registerProcessor('flow-noise-suppressor', FlowNoiseProcessor)
