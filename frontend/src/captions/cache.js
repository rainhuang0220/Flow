import { wasmPath } from './runtime.js'

// This check is a download hint only. The inference worker still verifies
// each decompressed block before passing anything to the runtime.
export async function hasCaptionFiles(storage = globalThis.caches, request = fetch) {
  const name = 'caption-models-v1'
  if (!storage || !await storage.has(name)) return false
  const files = await (await storage.open(name)).keys()
  const paths = new Set(files.map(f => new URL(f.url).pathname))
  if (!paths.has(wasmPath)) return false
  const res = await request('/captions-v1/manifest.json', { signal: AbortSignal.timeout(10000) })
  if (!res.ok) return false
  const manifest = await res.json()
  const keys = Object.keys(manifest)
  return ['voice.onnx', 'Xenova/opus-mt-zh-en/', 'Xenova/opus-mt-en-zh/'].every(
    prefix => keys.some(k => k.startsWith(prefix))
  ) && keys.every(k => manifest[k].parts.length && manifest[k].parts.every(
    ([hash]) => paths.has('/captions-v1/' + hash + '.bin')
  ))
}
