import { fingerprint } from '../utils/local-notes.js'
import { extractMinutes } from './text.js'

export async function browserEngine(target, lifetime, progress) {
  lifetime.throwIfAborted()
  const worker = new Worker(new URL('./engine.worker.js', import.meta.url), { type: 'module' })
  const requests = new Map()
  let seq = 0, closed = false
  function close() {
    closed = true
    worker.terminate()
    for (const request of requests.values()) request(null, '字幕引擎已停止')
    requests.clear()
  }
  lifetime.addEventListener('abort', close, { once: true })
  worker.onerror = close
  worker.onmessage = ({ data }) => {
    if (closed) return
    if (data.progress) progress(data.progress)
    else requests.get(data.id)?.(data.value, data.error)
  }
  function run(type, payload, signal) {
    signal.throwIfAborted()
    if (closed) throw Error('浏览器字幕不可用')
    return new Promise((resolve, reject) => {
      const id = ++seq
      const cancel = () => { requests.delete(id); reject(signal.reason) }
      requests.set(id, (value, error) => {
        requests.delete(id)
        signal.removeEventListener('abort', cancel)
        if (error) reject(Error(error))
        else resolve(value)
      })
      signal.addEventListener('abort', cancel, { once: true })
      worker.postMessage({ id, type, payload }, type === 'speech' ? [payload.buffer] : [])
    })
  }
  await run('init', target, lifetime)
  async function send(path, bytes, signal) {
    const textSha256 = await fingerprint(bytes)
    signal.throwIfAborted()
    const body = JSON.parse(new TextDecoder().decode(bytes))
    if (path === '/translate') return { ...await run('translate', body, signal), textSha256 }
    if (path === '/proofread') return { rows: body, textSha256 }
    if (path === '/minutes') return { ...extractMinutes(body.rows), textSha256 }
    throw Error('不支持的字幕操作')
  }
  send.recognize = (pcm, signal) => run('speech', pcm.slice(), signal)
  return send
}
