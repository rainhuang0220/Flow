// Workers are per session. No microphone data, transcripts or credentials
// enter the cache. All runtime and model requests stay on the Flow origin.
import { loadRuntime, wasmBytes } from './runtime.js'
import { recognize } from './sense.js'
import { checkedTranslation, translationUnits } from './text.js'

const root = new URL('/captions-v1/', self.location.origin).href
const nativeFetch = self.fetch.bind(self)
const modelUrl = name => root + 'models/' + name
let ort, voice, config, pipeline
const translators = new Map()

async function unpack(response, key) {
  const stream = response.body.pipeThrough(new DecompressionStream('gzip'))
  const array = await new Response(stream).arrayBuffer()
  const hash = await crypto.subtle.digest('SHA-256', array)
  const digest = Array.from(new Uint8Array(hash), n => n.toString(16).padStart(2, '0')).join('')
  if (digest !== key) throw Error('模型校验失败')
  return new Uint8Array(array)
}

async function loadPart(cache, key) {
  const url = root + key + '.bin'
  const cached = await cache?.match(url).catch(() => null)
  if (cached) {
    try { return await unpack(cached, key) } catch { await cache.delete(url).catch(() => {}) }
  }
  for (let i = 0; i < 3; i++) {
    try {
      const res = await nativeFetch(url, { credentials: 'omit', redirect: 'error',
        signal: AbortSignal.timeout(120000), cache: i ? 'reload' : 'default' })
      if (!res.ok) throw Error()
      const copy = cache && res.clone()
      const data = await unpack(res, key)
      if (copy) await cache.put(url, copy).catch(() => {})
      return data
    } catch {
      if (i === 2) throw Error('模型分块下载或校验失败，请检查网络后重试')
    }
  }
}

async function init(target) {
  const manifest = await nativeFetch(root + 'manifest.json', { signal: AbortSignal.timeout(20000) }).then(r => r.json())
  const cache = import.meta.env.VITE_PACKAGED === '1' ? null : await self.caches?.open('caption-models-v1').catch(() => null)
  const directions = target === 'auto' ? ['en-zh', 'zh-en'] : target ? [target === 'zh' ? 'en-zh' : 'zh-en'] : []
  const models = directions.map(dir => 'Xenova/opus-mt-' + dir)
  const keys = Object.keys(manifest).filter(k => k.startsWith('voice.') || models.some(m => k.startsWith(m + '/')))
  const total = wasmBytes + keys.flatMap(k => manifest[k].parts).reduce((n, [, size]) => n + size, 0)
  let loaded = 0
  const report = () => postMessage({ progress: { loaded, total } })
  report()
  async function file(name) {
    const { size, parts } = manifest[name]
    const output = new Uint8Array(size)
    let i = 0
    async function load() {
      while (i < parts.length) {
        const index = i++
        const [key, bytes] = parts[index]
        output.set(await loadPart(cache, key), index * 4194304)
        loaded += bytes
        report()
      }
    }
    await Promise.all([load(), load(), load()])
    return output
  }

  ort = await import(/* @vite-ignore */ root + 'ort.wasm.min.js')
  ort.env.wasm.numThreads = 1
  ort.env.wasm.wasmPaths = root
  config = JSON.parse(new TextDecoder().decode(await file('voice.json')))
  const model = await file('voice.onnx')
  ort.env.wasm.wasmBinary = await loadRuntime(cache, nativeFetch)
  loaded += wasmBytes
  report()
  voice = await ort.InferenceSession.create(model, { executionProviders: ['wasm'] })
  ort.env.wasm.wasmBinary = undefined
  if (!target) return

  // Transformers.js asks for individual files. Only serve pinned model
  // objects here, without constructing third-party URLs or caching speech.
  const lib = await import(/* @vite-ignore */ root + 'transformers.js')
  lib.env.allowLocalModels = true
  lib.env.allowRemoteModels = false
  lib.env.useBrowserCache = false
  lib.env.localModelPath = modelUrl('')
  lib.env.backends.onnx.wasm.wasmPaths = root
  lib.env.backends.onnx.wasm.numThreads = 1
  pipeline = lib.pipeline
  self.fetch = async (input, options) => {
    const url = new URL(input.url ?? input, root).href
    if (!url.startsWith(modelUrl(''))) {
      if (!url.startsWith(root)) throw Error('模型来源不受支持')
      return nativeFetch(input, options)
    }
    const key = url.slice(modelUrl('').length)
    if (!keys.includes(key)) return new Response(null, { status: 404 })
    return new Response(await file(key), { headers: { 'Content-Length': String(manifest[key].size) } })
  }
  for (const [i, model] of models.entries()) {
    translators.set(directions[i], await pipeline('translation', model, { device: 'wasm', dtype: 'q8' }))
  }
}

async function translate({ text, target }) {
  const chinese = /[\u3400-\u9fff]/.test(text)
  const lang = target === 'auto' ? (chinese ? 'en' : 'zh') : target
  if ((lang === 'zh') === chinese) return { text, target: lang, alerts: [] }
  const mt = translators.get(lang === 'zh' ? 'en-zh' : 'zh-en')
  if (!mt || text.length > 768) throw Error('译文不可用')
  const parts = lang === 'en' ? translationUnits(text) : [text]
  if (!parts.length || parts.length > 12) throw Error('内容过长')
  const results = []
  for (const part of parts) {
    const [answer] = await mt(part, { num_beams: 3, no_repeat_ngram_size: 3, max_new_tokens: 192 })
    results.push(checkedTranslation(part, answer.translation_text, lang).text)
  }
  return checkedTranslation(text, results.join(' '), lang)
}

self.onmessage = async ({ data: { id, type, payload } }) => {
  try {
    let value
    if (type === 'init') await init(payload)
    if (type === 'translate') value = await translate(payload)
    if (type === 'speech') {
      try { value = await recognize(ort, voice, config, payload) }
      finally { payload.fill(0) }
    }
    postMessage({ id, value })
  } catch (error) {
    const message = type === 'init' ? '加载字幕模型失败，请检查网络和设备可用内存后重试。' : '本段未能处理'
    postMessage({ id, error: message })
  }
}
