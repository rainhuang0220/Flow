function percentile(values, p) {
  const n = values.length
  if (!n) return null
  values.sort((a, b) => a - b)
  return values[Math.ceil(n * p) - 1]
}

// Times must share one monotonic clock. heardAB / heardBA are the observer's
// confirmations of correct speech, never packet counts or playback start.
export function summarizeAttempts(attempts) {
  const failures = { invalid: 0, media: 0, ab: 0, ba: 0, both: 0 }
  const mediaTimes = []
  const duplexTimes = []
  let passed = 0
  for (const item of attempts) {
    if (!item || typeof item !== 'object') {
      failures.invalid++
      continue
    }
    const { start, media, heardAB, heardBA } = item
    if (!Number.isFinite(start) || start < 0) {
      failures.invalid++
      continue
    }
    if (media == null) {
      failures.media++
      continue
    }
    const later = [heardAB, heardBA].filter(t => t != null)
    if (![media, ...later].every(Number.isFinite) || media < start || later.some(t => t < media)) {
      failures.invalid++
      continue
    }
    mediaTimes.push(media - start)
    const missAB = heardAB == null
    const missBA = heardBA == null
    if (missAB && missBA) failures.both++
    else if (missAB) failures.ab++
    else if (missBA) failures.ba++
    else {
      passed++
      duplexTimes.push(Math.max(heardAB, heardBA) - start)
    }
  }
  return {
    total: attempts.length,
    passed,
    failed: attempts.length - passed,
    mediaP95Ms: percentile(mediaTimes, 0.95),
    duplexP50Ms: percentile(duplexTimes, 0.5),
    duplexP95Ms: percentile(duplexTimes, 0.95),
    failures
  }
}
