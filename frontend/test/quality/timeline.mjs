const ALLOW = new Set(['click','auth','joined','media','firstFrame','playing','fault','networkBack','heard','blocked','micDenied','failed'])

export function createTimeline(clock = () => performance.now()) {
  const rows = []
  const seen = new Map()
  const gen = { a: -1, b: -1 }
  let origin, prev = -Infinity
  const k = (s, g, e) => s + '/' + g + '/' + e
  return {
    mark(side, generation, event) {
      if ((side !== 'a' && side !== 'b') || !Number.isSafeInteger(generation) || generation < 0 || !ALLOW.has(event) || generation < gen[side]) return false
      const t = clock()
      if (!Number.isFinite(t) || t < prev) return false
      prev = t
      if (origin === undefined) origin = t
      gen[side] = generation
      const id = k(side, generation, event)
      if (!seen.has(id)) {
        const rec = { side, generation, event, t }
        seen.set(id, rec)
        rows.push(rec)
      }
      return true
    },
    snapshot() {
      const events = rows.map(({ side, generation, event, t }) => ({ side, generation, event, ms: t - origin }))
      let click = null, networkBack = null
      for (const e of events) {
        if (e.event === 'click' && (click === null || e.ms < click)) click = e.ms
        if (e.event === 'networkBack' && (networkBack === null || e.ms > networkBack)) networkBack = e.ms
      }
      const start = networkBack !== null ? networkBack : click
      const ma = seen.get(k('a', gen.a, 'media'))
      const mb = seen.get(k('b', gen.b, 'media'))
      let media = null
      if (ma && mb) {
        let ta = ma.t - origin, tb = mb.t - origin
        if (networkBack !== null) {
          if (ta < networkBack) ta = networkBack
          if (tb < networkBack) tb = networkBack
        }
        media = Math.max(ta, tb)
      }
      let heardAB = null, heardBA = null
      if (media !== null) {
        for (const e of events) {
          if (e.generation !== gen[e.side] || e.event !== 'heard' || e.ms < media) continue
          if (e.side === 'b' && heardAB === null) heardAB = e.ms
          if (e.side === 'a' && heardBA === null) heardBA = e.ms
        }
      }
      return { events, attempt: { start, media, heardAB, heardBA } }
    }
  }
}
