// Some NATs never answer the SFU's connectivity checks while the same UDP
// socket is gathering STUN mappings. Only retry when the actual first path
// shows that failure. Do not drop TURN servers or relay-only policies.
export function canRetryDirect(config) {
  if (config?.iceTransportPolicy === 'relay' || !config?.iceServers?.length) return false
  return config.iceServers.every(server => {
    const urls = [server.urls].flat()
    return urls.length > 0 && urls.every(url => typeof url === 'string' && /^stuns?:/i.test(url))
  })
}

export function unansweredHostChecks(stats) {
  let unanswered = false
  for (const pair of stats.values()) {
    if (pair.type !== 'candidate-pair') continue
    if (pair.state === 'succeeded' || pair.nominated || pair.responsesReceived > 0 ||
        pair.requestsReceived > 0 || pair.bytesReceived > 0) return false
    const remote = stats.get(pair.remoteCandidateId)
    if (pair.state === 'in-progress' && pair.requestsSent >= 5 && pair.responsesReceived === 0 &&
        remote?.candidateType === 'host' && remote.protocol === 'udp') unanswered = true
  }
  return unanswered
}

export function watchInitialIce(pc, retry, clock = globalThis) {
  let timer, finished = false
  function stop() {
    finished = true
    clock.clearTimeout(timer)
    pc.removeEventListener('iceconnectionstatechange', observe)
  }
  async function check() {
    if (finished || pc.iceConnectionState !== 'checking') return
    let stats
    try { stats = await pc.getStats() } catch { return }
    if (finished || pc.iceConnectionState !== 'checking') return
    stop()
    if (unansweredHostChecks(stats)) retry()
  }
  function observe() {
    if (pc.iceConnectionState === 'checking') {
      timer ??= clock.setTimeout(check, 4000)
    } else if (pc.iceConnectionState !== 'new') stop()
  }
  pc.addEventListener('iceconnectionstatechange', observe)
  return stop
}
