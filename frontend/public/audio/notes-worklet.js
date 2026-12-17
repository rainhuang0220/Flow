// A node belongs to exactly one source. Never route input to the speakers.
class TurnPCM extends AudioWorkletProcessor {
  process(inputs) {
    const samples = inputs[0][0]
    if (samples) {
      const pcm = Int16Array.from(samples, x => Math.round(Math.max(-1, Math.min(1, x)) * 32767))
      this.port.postMessage({ frame: currentFrame, pcm }, [pcm.buffer])
    }
    return true
  }
}
registerProcessor('flow-turn-pcm', TurnPCM)
