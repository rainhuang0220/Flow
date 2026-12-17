import { browserEngine } from './browser.js'
import { newTranscript, persist, temporary } from './archive.js'
import { recorder, transcriptionQueue } from '../utils/local-notes.js'

// Start the capture clock on the host acknowledgement. A cold browser can
// take minutes to load ASR. Buffer approved speech only, in bounded RAM.
export function meetingRecorder({ account, room, name, peer, read, report, interrupt }) {
  const doc = newTranscript(account, room, name)
  const controller = new AbortController()
  const { signal } = controller
  const buffer = []
  const limit = 1800 * 16000
  let frames = 0, queue, stopped, capture, problem = '', lastWrite = 0
  const status = { loaded: 0, total: 0, lostSeconds: 0, count: 0 }
  function notify() { report({ ...status, sentences: doc.rows.length, temporary: temporary(doc.key) }) }
  function checkpoint(row) {
    if (row.kind === 'segment' || row.kind === 'gap') {
      doc.rows.push(row)
      if (Date.now() - lastWrite > 2500) { lastWrite = Date.now(); void persist(doc) }
    }
  }
  function append(part) {
    if (part.partial || signal.aborted || problem) return part.pcm.fill(0)
    if (queue) return queue.append(part)
    if (part.pcm.length < 4000 || !part.pcm.some(x => Math.abs(x) > 64)) return part.pcm.fill(0)
    if (frames + part.pcm.length > limit || buffer.length >= 2400) {
      part.pcm.fill(0)
      problem = '等待模型期间暂存已满，转录已停止。'
      queueMicrotask(interrupt)
      return
    }
    buffer.push(part)
    frames += part.pcm.length
  }
  const setup = browserEngine('', signal, info => { Object.assign(status, info); notify() }).then(send => {
    if (signal.aborted) return
    queue = transcriptionQueue(send, peer, signal, info => { Object.assign(status, info); notify() },
      30000, { finalOnly: true, bufferSeconds: 1800, bufferLimit: 2400, update: checkpoint })
    for (const part of buffer) queue.append(part)
    buffer.length = 0
    status.total = 0
    notify()
  }).catch(() => {
    if (!signal.aborted) {
      problem = '语音模型无法加载，未处理的语音已清除。请检查网络与可用内存。'
      interrupt()
    }
  })
  const warn = event => { event.preventDefault(); event.returnValue = true }
  window.addEventListener('beforeunload', warn)
  return {
    key: doc.key,
    async begin() {
      capture = recorder(read, append, () => {
        problem = '音频处理被中断，请重新开启转录。'
        queueMicrotask(interrupt)
      }, undefined, true)
      await capture.begin()
      if (!stopped) { void persist(doc); notify() }
    },
    stop(reason = '') {
      if (stopped) return stopped
      const end = capture?.finish() || 0
      doc.stopped = Date.now()
      if (!queue && !buffer.length) controller.abort()
      stopped = (async () => {
        try {
          await setup
          if (queue) doc.rows = (await queue.finish(end)).map(r => ({ ...r }))
        } catch { problem = '部分发言未能处理，已保留完成的内容。' }
        finally {
          for (const part of buffer) part.pcm.fill(0)
          buffer.length = 0
          controller.abort()
          doc.warning = problem || reason
          doc.complete = true
          await persist(doc, true)
          window.removeEventListener('beforeunload', warn)
        }
        return doc
      })()
      return stopped
    }
  }
}
