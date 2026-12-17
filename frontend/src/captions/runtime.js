// Pin ONNX Runtime Web 1.22.0 as well as its model weights. Browsers may
// evict a large Wasm response from the HTTP cache between two sessions.
export const wasmPath = '/captions-v1/ort-wasm-simd-threaded.wasm'
export const wasmBytes = 11210254
const wasmHash = '71aef04959c5c1b6de461b6538e2058e306610034a85aad2742d0c7fd4533fe4'

async function verified(response) {
  if (!response.ok) throw Error('字幕引擎下载失败')
  const bytes = await response.arrayBuffer()
  if (bytes.byteLength !== wasmBytes) throw Error('字幕引擎不完整')
  const hash = await crypto.subtle.digest('SHA-256', bytes)
  if (Array.from(new Uint8Array(hash), n => n.toString(16).padStart(2, '0')).join('') !== wasmHash)
    throw Error('字幕引擎校验失败')
  return bytes
}

export async function loadRuntime(cache, request) {
  const cached = await cache?.match(wasmPath).catch(() => null)
  if (cached) {
    try { return await verified(cached) } catch { await cache.delete(wasmPath).catch(() => {}) }
  }
  const response = await request(wasmPath, {
    credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(300000)
  })
  const copy = cache && response.clone()
  const bytes = await verified(response)
  if (copy) await cache.put(wasmPath, copy).catch(() => {})
  return bytes
}
