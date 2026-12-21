// Sampling interval is 2s. Unknown metrics cannot be used as evidence of recovery.
export function createVoicePriority() {
  let level = 0, bad = 0, good = 0, last = null
  let lowEstimate = false
  let prior = new Map()
  let highLatency = false, recoveredPath = false, normalEstimates = 0
  function reset() {
    prior.clear()
    last = null
    level = bad = good = 0
    highLatency = false
    recoveredPath = false
    normalEstimates = 0
  }
  function sample(now, rows, base) {
    const before = level
    const metrics = { lossPct:null, rttMs:null, concealedPct:null, frameGapMs:null }
    function observe(key, value) {
      if (Number.isFinite(value) && value >= 0) metrics[key] = Math.max(metrics[key] ?? 0, value)
    }
    if (!Number.isFinite(now) || last !== null && (now <= last || now-last > 5000)) {
      bad = good = 0
      prior.clear()
      highLatency = false
      recoveredPath = false
      normalEstimates = 0
      rows = []
    }
    last = Number.isFinite(now) ? now : null
    const selected = rows.find(r => r.type === 'transport' && r.selectedCandidatePairId)?.selectedCandidatePairId
    let bandwidth = null, pathRtt = null, rising = false
    for (const row of rows) {
      const old = prior.get(row.id)
      const delta = k => row[k] - old?.[k]
      if (row.type === 'candidate-pair' && (selected ? row.id === selected : row.nominated && row.state === 'succeeded')) {
        pathRtt = Number.isFinite(row.currentRoundTripTime) ? row.currentRoundTripTime * 1000 : null
        observe('rttMs', pathRtt)
        rising = old?.availableOutgoingBitrate > 0 &&
          row.availableOutgoingBitrate > old.availableOutgoingBitrate * 1.08
        if (row.availableOutgoingBitrate > 0) bandwidth = row.availableOutgoingBitrate
      } else if (row.kind === 'audio' && row.type === 'remote-inbound-rtp') {
        observe('rttMs', row.roundTripTime * 1000)
        observe('lossPct', row.fractionLost * 100)
      } else if (row.kind === 'audio' && row.type === 'inbound-rtp') {
        const loss = delta('packetsLost'), received = delta('packetsReceived')
        if (received >= 0 && loss >= 0 && loss+received > 0) observe('lossPct', loss*100/(received+loss))
        const samples = delta('totalSamplesReceived')
        if (samples > 0) observe('concealedPct', delta('concealedSamples')*100/samples)
      } else if (row.kind === 'video' && row.type === 'inbound-rtp' && delta('framesDecoded') > 1) {
        observe('frameGapMs', delta('totalInterFrameDelay')*1000/delta('framesDecoded'))
      }
    }
    prior = new Map(rows.map(r => [r.id, r]))
    const { lossPct, rttMs, concealedPct } = metrics
    // Chrome's availableOutgoingBitrate can plateau just above our own
    // cap. After RTT recovers, probe one step at a time with clean audio.
    // Raising the ceiling does not force Chrome to send above its estimate.
    // After a successful probe, a low-content screen can remain below the
    // usual bandwidth threshold indefinitely. Hold while audio stays clean.
    // New impairment or sustained normal bandwidth re-arms the original thresholds.
    // The remote audio RTCP RTT can lag the selected ICE path. Let a
    // fresh low path RTT qualify only while audio is also healthy. Severe
    // remote latency still vetoes recovery, even if ICE has recovered.
    const audioKnown = Number.isFinite(lossPct) || Number.isFinite(concealedPct)
    const lowDelay = Number.isFinite(pathRtt) && pathRtt >= 0 && pathRtt < 100 && rttMs < 300
    const clean = lowDelay && audioKnown && lossPct < 1.5 && concealedPct < 2
    const impaired = lossPct >= 3 || rttMs >= 300 || concealedPct >= 4
    if (pathRtt >= 130) highLatency = true
    const probe = level > 0 && clean && highLatency && bandwidth >= 120000
    // A short estimate spike or one slightly jittery sample is common as
    // the encoder ramps up. Keep the probe result until the path settles.
    normalEstimates = bandwidth >= 900000 ? normalEstimates+1 : 0
    if (!audioKnown || !Number.isFinite(pathRtt) || normalEstimates >= 3 || bandwidth < 120000) recoveredPath = false
    const congested = impaired ||
      (bandwidth !== null && bandwidth < 650000 && !probe && !(recoveredPath && lowDelay))
    if (!level && !congested) highLatency = false
    const stable = [lossPct, rttMs, concealedPct, bandwidth].some(Number.isFinite) &&
      lossPct < 1.5 && rttMs < 200 && concealedPct < 2 && (bandwidth === null || bandwidth >= 900000)
    bad = congested ? bad+1 : 0
    if (!good) lowEstimate = false
    if (level === 1 && probe && bandwidth < 300000) lowEstimate = true
    good = stable || probe ? good+1 : 0
    if (bad >= 2) {
      // Just one bad sample must not turn two otherwise healthy intervals
      // into a downgrade. A real relapse still needs another recovery probe.
      if (recoveredPath) highLatency = true
      recoveredPath = false
      if (level === 1 && clean) highLatency = false
      level = Math.min(2, level + 1)
      bad = 0
    }
    // Two clean intervals suffice for the first, small probe if the
    // estimate itself is already climbing. Allow another clean
    // interval before a full probe on a low-content, capped estimate.
    const required = lowEstimate ? 4 : 3
    if (good >= required || (good >= 2 && level === 2 && probe && rising)) {
      if (probe) recoveredPath = true
      level = Math.max(0, level - 1)
      good = 0
    }
    const profile = { ...base }
    if (level) {
      profile.frameRate = Math.min(base.frameRate, level === 1 ? 8 : 6)
      profile.maxFrameRate = Math.min(base.maxFrameRate, profile.frameRate)
      profile.maxBitrate = Math.min(base.maxBitrate, level === 1 ? 320000 : 220000)
      if (level === 2) {
        const scale = Math.min(1, 960/base.width, 540/base.height)
        profile.width = Math.floor(base.width*scale)
        profile.height = Math.floor(base.height*scale)
      }
    }
    return { changed:before !== level, level, profile, metrics }
  }
  return { sample, reset }
}
