// Streaming linear resampler. RNNoise frames are 480 samples at 48 kHz.
// An AudioContext often runs at that rate on this product's machines, and
// when it does not, the worklet converts before and after the model.

export function createResampler(fromRate, toRate) {
  if (!(fromRate > 0) || !(toRate > 0)) throw new Error('bad sample rate')
  if (fromRate === toRate) {
    return { push(chunk) { return new Float32Array(chunk) } }
  }
  const step = fromRate / toRate
  let prev = 0
  let pos = 0
  return {
    push(chunk) {
      if (!chunk.length) return new Float32Array(0)
      const out = []
      let i = 0
      while (pos < chunk.length) {
        const left = Math.floor(pos)
        const frac = pos - left
        const a = left < 0 ? prev : chunk[left]
        const right = left + 1
        const b = right < 0 ? prev : (right < chunk.length ? chunk[right] : chunk[chunk.length - 1])
        out.push(a + (b - a) * frac)
        pos += step
        i += 1
        if (i > chunk.length * (toRate / fromRate) + 4) break
      }
      pos -= chunk.length
      prev = chunk[chunk.length - 1]
      return Float32Array.from(out)
    }
  }
}
