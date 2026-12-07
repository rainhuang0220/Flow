// A sustained narrow tone is treated differently from speech.
// Speech moves. A howl sits on one frequency with a steady level.
// The reaction is a partial gain cut, never a hard mute, and quiet
// speech stays under the floor so it is not trimmed away.

export function createHowlGuard({
  rmsFloor = 0.08,
  peakFloor = 0.5,
  peakRatio = 40,
  spreadMax = 0.35,
  holdMs = 1000,
  releaseMs = 800,
  duckedGain = 0.3
} = {}) {
  const recent = []
  let hz = null
  let held = 0
  let clearFor = 0
  let ducked = false
  return {
    push({ rms = 0, peak = 0, peakHz = 0, peakToMedian = 0 } = {}, dtMs = 100) {
      recent.push(rms)
      if (recent.length > 8) recent.shift()
      const mean = recent.reduce((sum, value) => sum + value, 0) / recent.length
      const variance = recent.reduce((sum, value) => sum + (value - mean) ** 2, 0) / recent.length
      const spread = mean > 1e-4 ? Math.sqrt(variance) / mean : 1
      const loud = rms >= rmsFloor || peak >= peakFloor
      const tonal = loud && peakToMedian >= peakRatio && spread <= spreadMax && recent.length >= 6
      if (tonal && hz != null && Math.abs(peakHz - hz) <= 40) {
        held += dtMs
        clearFor = 0
      } else if (tonal) {
        hz = peakHz
        held = 0
        clearFor = 0
      } else {
        hz = null
        held = 0
        clearFor += dtMs
      }
      if (!ducked && held >= holdMs) ducked = true
      if (ducked && clearFor >= releaseMs) ducked = false
      return { ducked, gain: ducked ? duckedGain : 1, spread }
    }
  }
}
