// SenseVoiceSmall expects Kaldi-style log filterbanks in signed PCM units.
// 25 ms Hamming frames, 10 ms stride, 80 triangular filters on a mel scale.
const window = Float64Array.from({ length: 400 }, (_, i) => 0.54 - 0.46 * Math.cos(2 * Math.PI * i / 399))
const mel = hz => 1127 * Math.log1p(hz / 700)
const filters = Array.from({ length: 80 }, () => [])
for (let i = 1; i < 256; ++i) {
  const pos = (mel(i * 16000 / 512) - mel(20)) * 81 / (mel(8000) - mel(20))
  const left = Math.floor(pos)
  filters[left - 1]?.push([i, 1 + left - pos])
  filters[left]?.push([i, pos - left])
}

const reverse = Uint16Array.from({ length: 512 }, (_, i) => {
  let r = 0
  for (let k = 0; k < 9; k++) { r = r * 2 + (i & 1); i >>= 1 }
  return r
})
const cos = Float64Array.from({ length: 256 }, (_, i) => Math.cos(i * Math.PI / 256))
const sin = Float64Array.from({ length: 256 }, (_, i) => -Math.sin(i * Math.PI / 256))

function spectrum(pcm, offset, re, im) {
  let mean = 0
  for (let i = 0; i < 400; i++) mean += pcm[offset + i]
  mean /= 400
  re.fill(0)
  im.fill(0)
  let prev = pcm[offset] - mean
  for (let i = 0; i < 400; i++) {
    const x = pcm[offset + i] - mean
    re[reverse[i]] = (x - 0.97 * prev) * window[i]
    prev = x
  }
  for (let step = 1; step < 512; step *= 2) {
    for (let start = 0; start < 512; start += 2 * step) {
      for (let j = 0; j < step; j++) {
        const a = start + j, b = a + step, k = j * 256 / step
        const r = cos[k] * re[b] - sin[k] * im[b]
        const v = sin[k] * re[b] + cos[k] * im[b]
        re[b] = re[a] - r
        im[b] = im[a] - v
        re[a] += r
        im[a] += v
      }
    }
  }
  for (let i = 0; i < 256; ++i) re[i] = re[i] ** 2 + im[i] ** 2
}

export function features(pcm, { mean, scale }) {
  const count = Math.floor((pcm.length - 400) / 160) + 1
  if (count < 1) return new Float32Array()
  const frames = new Float32Array(80 * count)
  const re = new Float64Array(512), im = new Float64Array(512)
  for (let i = 0; i < count; ++i) {
    spectrum(pcm, i * 160, re, im)
    for (let j = 0; j < 80; j++) {
      let total = 0
      for (const [k, weight] of filters[j]) total += re[k] * weight
      frames[80 * i + j] = Math.log(Math.max(1.1920929e-7, total))
    }
  }
  // Stack seven consecutive frames every six steps, repeating edge samples.
  const stacked = new Float32Array(Math.ceil(count / 6) * 560)
  for (let i = 0; i * 6 < count; i++) {
    for (let j = 0; j < 7; j++) {
      const frame = Math.max(0, Math.min(count - 1, 6 * i + j - 3))
      for (let k = 0; k < 80; k++) {
        const n = j * 80 + k
        stacked[i * 560 + n] = (frames[frame * 80 + k] + mean[n]) * scale[n]
      }
    }
  }
  return stacked
}

export function decode(logits, tokens) {
  let text = '', prev = -1
  const size = tokens.length
  // Skip the four control tokens (language, emotion, event, normalization).
  for (let i = 4 * size; i < logits.length; i += size) {
    let best = 0
    for (let j = 1; j < size; ++j) if (logits[i + j] > logits[i + best]) best = j
    if (best && best !== prev) text += tokens[best]
    prev = best
  }
  return text.replace(/<\|[^|]*\|>/g, '').replace(/▁/g, ' ').trim()
}

export async function recognize(ort, session, config, pcm) {
  const x = features(pcm, config)
  if (x.length < 4 * 560) return ''
  const scalar = n => new ort.Tensor('int32', Int32Array.of(n), [1])
  const { logits } = await session.run({
    x: new ort.Tensor('float32', x, [1, x.length / 560, 560]),
    x_length: scalar(x.length / 560), language: scalar(0), text_norm: scalar(14)
  })
  return decode(logits.data, config.tokens)
}
