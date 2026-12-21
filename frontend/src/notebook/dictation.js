import { browserEngine } from '../captions/browser.js'

// Keep only the verified inference worker between short notes. No stream,
// audio context or pending recognition is shared. Cancelling discards the worker.
export function speechSession() {
  let engine, owner, expiry
  function close() {
    clearTimeout(expiry)
    owner?.abort()
    owner = engine = undefined
  }
  return {
    close,
    async acquire(signal, progress) {
      clearTimeout(expiry)
      signal.throwIfAborted()
      signal.addEventListener('abort', close, { once:true })
      if (!engine) {
        owner = new AbortController()
        engine = await browserEngine('', owner.signal, progress)
      }
      signal.throwIfAborted()
      return engine
    },
    idle(signal) {
      signal.removeEventListener('abort', close)
      if (engine) expiry = setTimeout(close, 60000)
    }
  }
}

// A private, bounded capture. Never attach this stream to the meeting peer.
export async function dictate(speech, signal, report, onFinish) {
  const context = new AudioContext({ sampleRate: 16000 })
  const pcm = new Int16Array(16000 * 30)
  let count = 0, stream, node, timer, finished = false
  function release() {
    clearTimeout(timer)
    stream?.getTracks().forEach(track => track.stop())
    if (node) { node.port.onmessage = null; node.disconnect() }
    if (context.state !== 'closed') void context.close().catch(() => {})
  }
  function discard() { release(); pcm.fill(0) }
  signal.addEventListener('abort', discard, { once: true })
  try {
    await context.resume()
    signal.throwIfAborted()
    const engine = await speech.acquire(signal, ({ loaded, total }) =>
      report('准备本机模型 ' + Math.floor(100 * loaded / total) + '%'))
    signal.throwIfAborted()
    await context.audioWorklet.addModule('/audio/notes-worklet.js')
    signal.throwIfAborted()
    report('等待麦克风授权')
    stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true }, video:false })
    signal.throwIfAborted()
    node = new AudioWorkletNode(context, 'flow-turn-pcm')
    node.port.onmessage = ({ data }) => {
      if (finished || signal.aborted) return
      const part = data.pcm.subarray(0, pcm.length-count)
      pcm.set(part, count)
      count += part.length
      if (count >= pcm.length) onFinish()
    }
    context.createMediaStreamSource(stream).connect(node)
    node.connect(context.destination) // worklet emits silence
    stream.getAudioTracks()[0].onended = onFinish
    timer = setTimeout(onFinish, 30000)
    return async () => {
      finished = true
      release()
      signal.throwIfAborted()
      try {
        if (count < 4000 || !pcm.some(x => Math.abs(x) > 64)) throw Error('没有听清，请再试一次')
        const text = await engine.recognize(pcm.subarray(0, count), AbortSignal.any([signal, AbortSignal.timeout(30000)]))
        if (!text?.trim()) throw Error('没有识别到发言，请再试一次')
        speech.idle(signal)
        return text.trim()
      } finally { pcm.fill(0) }
    }
  } catch (e) { discard(); throw e }
}
