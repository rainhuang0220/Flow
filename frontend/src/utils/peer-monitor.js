// Full snapshot, one row per peer. "expected" requires confirmed publishing.
// A stall is a packet-level observation, not proof of silence at the speaker.
export function createPeerMonitor(windowMs = 10000) {
  const state = new Map()
  let prevAt = null
  return function sample(atMs, rows) {
    if (!Number.isFinite(atMs) || atMs < 0 || (prevAt !== null && atMs <= prevAt) || !Array.isArray(rows)) {
      state.clear()
      prevAt = null
      return []
    }
    const gap = prevAt !== null && atMs - prevAt > 5000
    prevAt = atMs
    const present = new Set()
    const stalled = []
    for (const row of rows) {
      const peer = row && row.peer
      if (typeof peer !== 'string' || peer === '') continue
      present.add(peer)
      const stream = row.stream
      const packets = row.packets
      if (typeof stream !== 'string' || stream === '' || !Number.isSafeInteger(packets) || packets < 0 || row.expected !== true) {
        state.delete(peer)
        continue
      }
      const prev = state.get(peer)
      if (!prev || gap || prev.stream !== stream || packets !== prev.packets) {
        state.set(peer, { stream, packets, t: atMs })
      } else if (atMs - prev.t >= windowMs) {
        stalled.push(peer)
      }
    }
    for (const id of state.keys()) {
      if (!present.has(id)) state.delete(id)
    }
    return stalled
  }
}

// Require a fresh increase at the SFU. Silence suppression, revoked grants,
// unobservable stats and unsupported browsers do not establish a packet outage.
export function createAudioProgressMonitor() {
  const check = createPeerMonitor(6900)
  let previous = new Map()
  let last = null
  return (now, sources, stats, eligible) => {
    if (last !== null && (now <= last || now - last > 3000)) previous.clear()
    last = now
    const next = new Map()
    const rows = []
    const incoming = stats.filter(x => x.type === 'inbound-rtp' && x.kind === 'audio')
    const unknown = new Set()
    const seen = new Set()
    for (const source of sources) {
      const {peer, track, published, subscribed} = source
      if (seen.has(peer)) unknown.add(peer)
      seen.add(peer)
      next.set(track, published)
      const before = previous.get(track)
      if (!eligible(peer) || !Number.isSafeInteger(published) || !Number.isSafeInteger(before) || published <= before) continue
      const receiver = source.receiver ?? track
      const matches = incoming.filter(x => x.trackIdentifier === receiver)
      if (source.ambiguous || matches.length > 1 || incoming.some(x => !x.trackIdentifier)) {
        unknown.add(peer)
        continue
      }
      const metric = matches[0]
      if (metric && (!Number.isSafeInteger(metric.packetsReceived) || !metric.id)) {
        unknown.add(peer)
        continue
      }
      // A confirmed source that never acquired a subscription or first track
      // has a distinct baseline. Never reuse an earlier receiver counter.
      rows.push({peer, stream: JSON.stringify([track, receiver, subscribed, metric?.id ?? null]),
        packets: metric ? metric.packetsReceived : 0, expected: true})
    }
    previous = next
    return {stalled:check(now, rows.filter(x => !unknown.has(x.peer))), unknown:[...unknown]}
  }
}
