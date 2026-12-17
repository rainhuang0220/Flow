import { drainDeadline, liveBuffer } from './live-captions.js'

const rate = 16000

// Chrome can assign a fresh receiver track.id even when the SFU supplied
// a different track token in msid. Bind through the owning audio m-section.
export function remoteTrackId(pc, peerId, track) {
  const receivers = pc?.getTransceivers?.().filter(t => t.receiver?.track === track && !t.stopped)
  if (receivers?.length !== 1 || receivers[0].mid == null) return null
  const { mid, currentDirection } = receivers[0]
  if (currentDirection !== 'recvonly' && currentDirection !== 'sendrecv') return null
  // remoteDescription prefers an uncommitted offer. During renegotiation
  // the old receiver may still deliver audio, even if its msid has changed.
  const current = sourceToken(pc.currentRemoteDescription, mid, peerId)
  const pending = pc.pendingRemoteDescription
  if (pending && sourceToken(pending, mid, peerId) !== current) return null
  return current
}

function sourceToken(description, mid, peerId) {
  const sections = (description?.sdp || '').split(/^m=/m).filter(s =>
    /^audio [1-9]\d* /.test(s) && s.split(/\r?\n/).includes('a=mid:' + mid))
  if (sections.length !== 1) return null
  const ids = new Set()
  for (const line of sections[0].split(/\r?\n/)) {
    if (line === 'a=inactive' || line === 'a=recvonly') return null
    const match = /^a=(?:ssrc:\d+ )?msid:(\S+) (\S+)$/.exec(line)
    if (!match) continue
    if (match[1] !== peerId || !match[2].startsWith(peerId + '-')) return null
    const ssrc = match[2].slice(peerId.length + 1)
    if (!/^\d{1,10}$/.test(ssrc) || +ssrc > 0xffffffff) return null
    ids.add(match[2])
  }
  return ids.size === 1 ? [...ids][0] : null
}

// A grant never supplies an identity on its own. Use the single live source
// that matches both the authenticated room roster and the SFU peer binding.
export function resolveTurn(state) {
  const { floor } = state
  const id = floor?.floorParticipantId
  if (floor?.mode !== 'hosted' || floor.mediaApplied !== true || !Number.isSafeInteger(id) ||
      id <= 0 || !Number.isSafeInteger(floor.floorGen) || floor.floorGen < 0) return null
  return bindTrack(id, state)
}

// In open rooms each microphone retains its own source, buffer and clock.
// A room-wide mix cannot reliably label simultaneous utterances.
export function openTurns(state) {
  const { floor, localId, peers } = state
  if (floor?.mode !== 'open' || floor.you?.participantId !== localId || (!state.personal && floor.you.host !== true) ||
      !Number.isSafeInteger(floor.floorGen) || floor.floorGen < 0) return []
  const ids = [localId, ...peers.filter(p => !p.muted).map(p => p.participantId)]
  return ids.filter(id => Number.isSafeInteger(id) && id > 0).map(id => bindTrack(id, state)).filter(Boolean)
}

function bindTrack(id, { floor, localId, localPeer, sender, peers, members, streams, pc, personal = false }) {
  const matches = members.filter(p => p.id === id && p.state === 'CONNECTED' && !p.leaveTime)
  if (matches.length !== 1 || !matches[0].displayName?.trim()) return null
  const local = id === localId
  if (!Number.isSafeInteger(localId) || !localPeer || floor.you?.participantId !== localId ||
      (!personal && floor.you?.host !== true) || (floor.mode === 'hosted' && floor.you.holdsFloor !== local)) return null
  const candidates = peers.filter(p => p.participantId === id)
  if (candidates.length !== (local ? 0 : 1)) return null
  const peerId = local ? localPeer : candidates[0].userId
  if (!peerId || (!local && (peerId === localPeer || peers.filter(p => p.userId === peerId).length !== 1))) return null
  const stream = local ? null : streams[peerId]
  const tracks = local ? [sender?.track] : stream?.getAudioTracks() || []
  const track = tracks[0]
  if (tracks.length !== 1 || !track?.enabled || track.readyState !== 'live' || track.muted) return null
  if (!local && stream.id !== peerId) return null
  const trackId = local ? track.id : remoteTrackId(pc, peerId, track)
  if (!trackId) return null
  return {
    track,
    meta: {
      participantId: id, displayName: matches[0].displayName.trim(),
      floorParticipantId: floor.mode === 'hosted' ? id : null, floorGen: floor.floorGen, peerId, trackId, receiverTrackId: local ? undefined : track.id,
      origin: local ? 'local' : 'remote', streamId: stream?.id
    }
  }
}

// Never use a name or persistent account ID as recording consent.
export function approvedTurns(turns, state, now = performance.now()) {
  if (!state?.owner || state.state !== 'active' || !Number.isFinite(state.received) ||
      now - state.received >= 9000) return []
  return turns.filter(({ meta }) => state.allowed?.[meta.peerId] === meta.participantId)
}

export function pairing(code) {
  const parts = /^([1-9]\d{3,4})\.([a-zA-Z0-9_-]{32})$/.exec(code.trim())
  if (!parts || +parts[1] > 65535 || +parts[1] < 1024) throw Error('请粘贴本机程序显示的完整配对码')
  return async (path, body, signal) => {
    const url = 'http://127.0.0.1:' + parts[1] + path
    // Cancelling fetch cannot interrupt a GPU kernel. The loopback server
    // returns 409 before reading the body. Only retry idempotent inference
    // with the same bytes and receipt, within the caller's original deadline.
    const delays = ['/transcribe', '/translate'].includes(path) ? [150, 350, 750, 1500] : []
    for (let attempt = 0; ; attempt++) {
      signal.throwIfAborted()
      const res = await fetch(url, {
        method: 'POST', signal, body, credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer',
        headers: { 'X-Flow-Key': parts[2], 'Content-Type': 'application/octet-stream' }
      })
      if (res.ok) return res.json()
      if (res.status !== 409) throw Error('本机程序拒绝了请求，请检查配对码和音轨来源')
      if (attempt >= delays.length) throw Error('本机模型仍在处理上一项请求')
      await new Promise((resolve, reject) => {
        const cancel = () => { clearTimeout(timer); reject(signal.reason) }
        const timer = setTimeout(() => {
          signal.removeEventListener('abort', cancel)
          resolve()
        }, delays[attempt])
        if (signal.aborted) cancel()
        else signal.addEventListener('abort', cancel, { once: true })
      })
    }
  }
}

export async function fingerprint(bytes) {
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(digest), x => x.toString(16).padStart(2, '0')).join('')
}

export async function packRecording(pcm, turns, localPeerId, saveLocal = false) {
  const pcmSha256 = await fingerprint(pcm)
  const header = new TextEncoder().encode(JSON.stringify({
    format: 'flow-hosted-1', consent: true, saveLocal, localPeerId, turns, frames: pcm.length, pcmSha256
  }))
  const size = new DataView(new ArrayBuffer(4))
  size.setUint32(0, header.length, true)
  const body = new Blob([size, header, pcm])
  return { body, pcmSha256, captureSha256: await fingerprint(await body.arrayBuffer()) }
}

// One bounded slice per voice source. Prefer a pause near the target;
// never splice the following speaker into the previous window.
export function turnBuffer(emit) {
  const buf = new Int16Array(rate * 28)
  let size = 0, start, meta, quiet = 0, boundary = false
  function flush(forced = false) {
    if (size) emit({ first: start, pcm: buf.slice(0, size), meta, boundary: boundary || forced })
    buf.fill(0, 0, size)
    size = quiet = 0
    boundary = forced
  }
  return {
    flush,
    discard() { buf.fill(0); size = quiet = 0 },
    push(frame, samples, source) {
      if (size && (start + size !== frame || meta !== source)) flush()
      if (!size) { start = frame; meta = source }
      buf.set(samples, size)
      size += samples.length
      quiet = samples.every(x => Math.abs(x) < 90) ? quiet + samples.length : 0
      if (size >= rate * 20 && quiet >= rate / 4) flush()
      else if (size >= rate * 27) flush(true)
    }
  }
}

// Serialize local inference. On overload show an explicit missing interval
// instead of retaining unbounded audio or silently discarding earlier text.
export function transcriptionQueue(send, localPeer, signal, progress = () => {}, timeoutMs = 90000, live = null) {
  let lost = 0
  function notify() {
    if (!signal.aborted) progress({ seconds: Math.ceil(pending / rate), count, lostSeconds: Math.ceil(lost / rate) })
  }
  const rows = []
  const buffers = new Set()
  let sequence = 0, last = 0, pending = 0, count = 0, chain = Promise.resolve()
  let activeRequest, deadline, expired = false
  function add(item, firstFrame, endFrame) {
    if (endFrame <= firstFrame || signal.aborted) return
    const row = { ...item, id: 's' + (++sequence), firstFrame, endFrame,
      startMs: Math.round(firstFrame / 16), endMs: Math.round(endFrame / 16) }
    if (!live?.ephemeral) rows.push(row)
    last = Math.max(last, endFrame)
    live?.update(row, false)
  }
  function gap(to, text) {
    add({ kind: 'gap', speaker: '', text }, last, to)
  }
  async function decode({ first, pcm, meta, boundary, partial }) {
    const request = new AbortController()
    const cancel = () => request.abort()
    let timer
    try {
      if (signal.aborted) return
      if (!partial && !send.recognize) gap(first, '没有可确认的发言音轨')
      if (expired) { cancel(); throw Error() }
      activeRequest = request
      if (send.recognize) {
        signal.addEventListener('abort', cancel, { once: true })
        timer = setTimeout(cancel, timeoutMs)
        const text = await send.recognize(pcm, request.signal)
        request.signal.throwIfAborted()
        if (signal.aborted) return
        const row = { ...meta, kind: 'segment', text, boundary, window: true,
          speaker: meta.displayName + '（#' + meta.participantId + '）' }
        if (partial) {
          if (text) live.update({ ...row, firstFrame: first, endFrame: first + pcm.length }, true)
        } else {
          deadline?.progress()
          if (text) add(row, first, first + pcm.length)
          else live.update({ kind: 'gap' }, false)
        }
        return
      }
      const turn = { ...meta, first: 0, end: pcm.length }
      if (live) { turn.receipt = crypto.randomUUID(); turn.partial = !!partial }
      const { body, captureSha256 } = await packRecording(pcm, [turn], localPeer)
      if (signal.aborted) return
      if (request.signal.aborted) throw Error()
      signal.addEventListener('abort', cancel, { once: true })
      timer = setTimeout(cancel, timeoutMs)
      const reply = await send('/transcribe', body, request.signal)
      if (request.signal.aborted) throw Error()
      if (signal.aborted) return
      let cursor = 0
      if (reply.captureSha256 !== captureSha256 || !Array.isArray(reply.rows)) throw Error()
      for (const r of reply.rows) {
        if (!Number.isSafeInteger(r.endFrame) || r.firstFrame !== cursor || r.endFrame <= cursor ||
            r.endFrame > pcm.length || !['segment', 'gap'].includes(r.kind) || !r.text?.trim() ||
            (r.kind === 'segment' && (r.participantId !== meta.participantId ||
             r.floorGen !== meta.floorGen || r.trackId !== meta.trackId || r.peerId !== meta.peerId ||
             r.speaker !== meta.displayName + '（#' + meta.participantId + '）'))) throw Error()
        cursor = r.endFrame
      }
      if (cursor !== pcm.length || (live && reply.rows.length !== 1)) throw Error()
      if (partial) {
        live.update({ ...reply.rows[0], firstFrame: first, endFrame: first + pcm.length }, true)
        return
      }
      deadline?.progress()
      for (const r of reply.rows) add({ ...r, boundary }, first + r.firstFrame, first + r.endFrame)
    } catch {
      if (partial) return
      lost += pcm.length
      add({ kind: 'gap', speaker: '', text: request.signal.aborted ? '本机转写超时' : '本机转写失败或音轨校验未通过' }, first, first + pcm.length)
    } finally {
      clearTimeout(timer)
      activeRequest = null
      signal.removeEventListener('abort', cancel)
      pcm.fill(0)
      buffers.delete(pcm)
      pending -= pcm.length
      count--
      notify()
    }
  }
  signal.addEventListener('abort', () => {
    rows.length = 0
    for (const pcm of buffers) pcm.fill(0)
    buffers.clear()
    progress({ seconds: 0, count: 0, lostSeconds: 0 })
  }, { once: true })
  return {
    append(part) {
      if (signal.aborted || (part.partial && (!live || live.finalOnly || count))) { part.pcm.fill(0); return }
      if (send.recognize && (part.pcm.length < 4000 || !part.pcm.some(x => Math.abs(x) > 64))) {
        part.pcm.fill(0)
        return
      }
      if (pending + part.pcm.length > (live?.bufferSeconds || 90) * rate || count >= (live?.bufferLimit || 128)) {
        const end = part.first + part.pcm.length
        lost += part.pcm.length
        notify()
        part.pcm.fill(0)
        chain = chain.then(() => add({ kind: 'gap', speaker: '', text: '本机转写积压，未保留音频' }, part.first, end))
        return
      }
      buffers.add(part.pcm)
      pending += part.pcm.length
      count++
      notify()
      chain = chain.then(() => decode(part))
    },
    async finish(end) {
      // A stalled local server must not keep a finished meeting waiting
      // for the full timeout of every queued window. Journal the gaps.
      if (live) deadline = drainDeadline(timeoutMs, live.bufferSeconds ? Math.max(90000, pending / rate * 1000) : 90000, () => {
        expired = true
        activeRequest?.abort()
      })
      try {
        await chain
        if (send.recognize) {
          // A shorter overlapping utterance can finish first. Derive uncovered
          // intervals from the union afterwards, without moving the row IDs.
          let cursor = 0
          for (const row of [...rows].sort((a, b) => a.firstFrame - b.firstFrame)) {
            if (row.firstFrame > cursor) add({ kind: 'gap', speaker: '', text: '静音或未能转写' }, cursor, row.firstFrame)
            cursor = Math.max(cursor, row.endFrame)
          }
          if (end > cursor) add({ kind: 'gap', speaker: '', text: '静音或未能转写' }, cursor, end)
          return rows.sort((a, b) => a.firstFrame - b.firstFrame)
        }
        gap(end, '没有可确认的发言音轨')
        return rows
      } finally {
        deadline?.close()
      }
    }
  }
}

export function recorder(read, append, onInvalid, onSource = () => {}, live = false) {
  const context = new AudioContext({ sampleRate: rate })
  const active = new Map()
  let timer, start, done = false, end = 0
  function detach(track, discard = false) {
    const current = active.get(track)
    if (!current) return
    active.delete(track)
    current.node.port.onmessage = null
    current.node.port.close()
    current.node.disconnect()
    current.source.disconnect()
    if (discard) current.buffer.discard()
    else current.buffer.flush()
  }
  function close() {
    if (done) return
    done = true
    clearInterval(timer)
    for (const track of active.keys()) detach(track, true)
    void context.close().catch(() => {})
  }
  function sources() {
    const value = read()
    return Array.isArray(value) ? value : value ? [value] : []
  }
  function attach({ track, meta }) {
    const node = new AudioWorkletNode(context, 'flow-turn-pcm')
    const source = context.createMediaStreamSource(new MediaStream([track]))
    const buffer = live ? liveBuffer(append) : turnBuffer(append)
    const key = JSON.stringify(meta)
    let last = 0
    active.set(track, { node, source, key, buffer })
    node.port.onmessage = ({ data: { frame, pcm: samples } }) => {
      if (done || node !== active.get(track)?.node) return
      let current
      try { current = sources().find(t => t.track === track) } catch { return onInvalid() }
      if (!current || JSON.stringify(current.meta) !== key) return detach(track)
      const first = frame - start
      if (first < last) return
      buffer.push(first, samples, meta)
      last = first + samples.length
      end = Math.max(last, end)
    }
    source.connect(node).connect(context.destination)
  }
  function sync() {
    if (done) return
    if (context.state !== 'running') return onInvalid()
    const entries = sources()
    onSource(entries.length > 0)
    for (const [track, { key }] of active) {
      const next = entries.find(t => t.track === track)
      if (!next || JSON.stringify(next.meta) !== key) detach(track)
    }
    for (const next of entries) if (!active.has(next.track)) attach(next)
  }
  return {
    async begin() {
      await context.resume()
      if (done) return
      await context.audioWorklet.addModule('/audio/notes-worklet.js')
      if (done) return
      start = Math.round(context.currentTime * rate)
      sync()
      if (!done) timer = setInterval(() => {
        try { sync() } catch { onInvalid() }
      }, 50)
    },
    finish() {
      const until = Math.max(end, Math.round(context.currentTime * rate) - start)
      for (const track of active.keys()) detach(track)
      close()
      return until
    },
    close
  }
}

// The watcher changes key when a different grant wins. Never allow a late
// response to restart a cancelled timer, including during route teardown.
export function retryNotesSync(refresh, clock = globalThis) {
  const delays = [80, 200, 500, 1200, 2500]
  let cancelled = false
  let timer
  function schedule() {
    if (cancelled || !delays.length) return
    timer = clock.setTimeout(async () => {
      if (cancelled) return
      try { await refresh() } finally { schedule() }
    }, delays.shift())
  }
  schedule()
  return () => {
    cancelled = true
    clock.clearTimeout(timer)
  }
}
