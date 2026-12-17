// Windows are disjoint in the final transcript. A preview always contains
// the whole unfinished window, so a correction cannot repeat a committed word.
const rate = 16000
export function liveBuffer(emit) {
  const buf = new Int16Array(13 * rate)
  // Track a few seconds of level statistics, never a second audio stream.
  // A stationary tone has no contrast and must not count as a pause.
  const levels = new Float32Array(500)
  let seen = 0, threshold = 32, dip = 0
  function loudness(rms) {
    levels[seen++ % levels.length] = rms
    if (seen < 50 || seen % 25) return
    const q = levels.slice(0, Math.min(seen, levels.length)).sort()
    const background = q[Math.floor(q.length * 0.1)]
    const speech = q[Math.floor(q.length * 0.9)]
    threshold = Math.max(32, Math.min(background * 2, speech * 0.36))
  }
  let size = 0, first, meta, quiet = 0, active = false, boundary = false, next = 0
  function reset() {
    buf.fill(0, 0, size)
    size = quiet = dip = 0
    next = 0.8 * rate
    active = false
  }
  function flush(forced = false) {
    if (size) emit({ first, pcm: buf.slice(0, size), meta, boundary: boundary || forced })
    reset()
    boundary = forced
  }
  return {
    flush, discard: reset,
    push(frame, samples, source) {
      if (size && (frame !== first + size || meta !== source)) flush()
      if (source !== meta) {
        seen = 0
        threshold = 32
      }
      if (!size) { first = frame; meta = source; next = 0.8 * rate }
      buf.set(samples, size)
      size += samples.length
      let power = 0
      for (const x of samples) power += x * x
      const rms = Math.sqrt(power / samples.length)
      loudness(rms)
      dip = rms < threshold ? dip + samples.length : 0
      if (rms >= 32) {
        if (!active) next = size - samples.length + 0.8 * rate
        quiet = 0
        active = true
      } else quiet += samples.length
      // A low-energy interval is only a cut hint. It is still submitted,
      // even if *all* samples were below threshold (distant speech).
      if ((active && quiet >= 0.72 * rate) || (size >= 5 * rate && dip >= 0.2 * rate)) flush()
      else if (size >= 9 * rate && dip >= 0.12 * rate) flush()
      else if (size >= 12 * rate) flush(true)
      else if (size >= next && active && quiet < 0.32 * rate) {
        next = size + 0.56 * rate
        emit({ first, pcm: buf.slice(0, size), meta, partial: true })
      }
    }
  }
}

// Only translate complete tokens confirmed by two consecutive hypotheses.
// Chinese has no word spaces, so compare by character there.
export function confirmedPrefix(previous, current) {
  if (!previous || previous.firstFrame !== current.firstFrame || previous.participantId !== current.participantId) return ''
  const tokens = text => text.match(/[a-z0-9]+(?:['’.-][a-z0-9]+)*|./giu) ?? []
  const before = tokens(previous.text)
  const after = tokens(current.text)
  let i = 0
  while (i < before.length && before[i].toLowerCase() === after[i]?.toLowerCase()) i++
  return after.slice(0, i).join('').trim()
}

export async function translateCaption(send, signal, target, fingerprint, text) {
  const body = new TextEncoder().encode(JSON.stringify({ text, target, id: crypto.randomUUID() }))
  const digest = await fingerprint(body)
  if (signal.aborted) throw Error()
  const reply = await send('/translate', body, signal)
  if (signal.aborted || reply.textSha256 !== digest || !['en','zh'].includes(reply.target) ||
      (target !== 'auto' && reply.target !== target) || typeof reply.text !== 'string' ||
      !reply.text.trim() || reply.text.length > 4096 || !Array.isArray(reply.alerts) ||
      !reply.alerts.every(s => typeof s === 'string' && s.length <= 120)) throw Error()
  return { text: reply.text, target: reply.target, alerts: reply.alerts }
}

// Retry missing originals serially, even when a separate edited reading
// exists. Never bind a translation of an edit to an original sentence.
export async function retryMissingTranslations(rows, send, signal, target, fingerprint, progress) {
  const todo = rows.filter(row => row.kind === 'segment' && !row.translation?.text)
  for (const [index, row] of todo.entries()) {
    if (signal.aborted) return
    progress(row.id, index + 1, todo.length)
    try {
      const request = AbortSignal.any([signal, AbortSignal.timeout(16000)])
      const tr = await translateCaption(send, request, target, fingerprint, row.text)
      if (!signal.aborted) row.translation = tr
    } catch {
      if (!signal.aborted) row.translation = { failed: true }
    }
  }
}

// Keep draining a healthy backlog. Count only verified progress and cap the
// entire wait so a failing model cannot hold the page open per queued row.
export function drainDeadline(idle, total, expire) {
  let timer, done = false
  const end = performance.now() + total
  function progress() {
    if (done) return
    clearTimeout(timer)
    timer = setTimeout(() => {
      done = true
      expire()
    }, Math.max(0, Math.min(idle, end - performance.now())))
  }
  progress()
  return { progress, close() { done = true; clearTimeout(timer) } }
}

// Translation cannot block transcription. Keep a single pending preview,
// prioritize finals and bind each reply to the exact source and revision.
export function liveCaptions(send, signal, target, fingerprint, display, timeout = 8000, ephemeral = false) {
  let draft, running, active, deadline, revision = 0, finishing = false
  const retried = new WeakSet()
  const finals = []
  const translations = new Map()
  const recent = []
  function publish() {
    if (signal.aborted) return
    display([...recent, ...(draft ? [draft] : [])].map(r => ({ ...r })))
  }
  function nextJob() {
    if (signal.aborted) return
    if (finals.length) return finals.shift()
    if (draft?.pending) {
      draft.pending = false
      return draft
    }
  }
  async function drain() {
    let row
    while ((row = nextJob())) {
      const ctrl = active = new AbortController()
      const cancel = () => ctrl.abort()
      // A long final may need a second pass for names or amounts.
      // Stopping the meeting still shares one short deadline across all work.
      const timer = setTimeout(cancel, row.partial ? timeout : 2 * timeout)
      signal.addEventListener('abort', cancel, { once: true })
      try {
        row.translation = await translateCaption(send, ctrl.signal, target, fingerprint,
          row.partial ? row.prefix : row.text)
      } catch {
        if (ctrl.signal.aborted && !signal.aborted && !finishing && !row.partial &&
            finals.length < 24 && !retried.has(row)) {
          retried.add(row)
          finals.push(row)
          continue
        }
        row.translation = { failed: true }
      } finally {
        active = null
        clearTimeout(timer)
        signal.removeEventListener('abort', cancel)
      }
      if (signal.aborted) return
      if (row.partial && row !== draft) {
        if (row.translation.text && draft?.firstFrame === row.firstFrame && draft.participantId === row.participantId &&
            draft.prefix.startsWith(row.prefix) && !draft.translation) {
          draft.translation = row.translation
          publish()
        }
        continue
      }
      if (!row.partial) {
        if (!ephemeral) translations.set(row.id, row.translation)
        if (row.translation?.text) deadline?.progress()
      }
      publish()
    }
  }
  function start() {
    if (!running) running = drain().finally(() => {
      running = null
      if (!signal.aborted && (finals.length || draft?.pending)) start()
    })
  }
  signal.addEventListener('abort', () => {
    recent.length = finals.length = 0
    draft = null
    translations.clear()
    display([])
  }, { once: true })
  return {
    ephemeral,
    update(row, partial) {
      if (signal.aborted) return
      if (partial) {
        if (row.kind !== 'segment') return
        const previous = draft
        const prefix = confirmedPrefix(previous, row)
        if (previous?.text === row.text && previous.firstFrame === row.firstFrame && previous.participantId === row.participantId && previous.prefix === prefix) return
        draft = { ...row, id: 'p' + ++revision, partial: true, prefix, pending: !!(target && prefix) }
        if (previous?.translation?.text && previous.firstFrame === row.firstFrame && previous.participantId === row.participantId &&
            prefix.startsWith(previous.prefix)) {
          draft.translation = previous.translation
          if (prefix === previous.prefix) draft.pending = false
        }
      } else {
        if (row.kind === 'gap' && !draft) return
        draft = null
        if (row.kind === 'segment') {
          const item = { ...row }
          recent.push(item)
          if (recent.length > 2) recent.shift()
          if (target) {
            if (finals.length < 24) finals.push(item)
            else {
              item.translation = { failed: true }
              if (!ephemeral) translations.set(item.id, item.translation)
            }
          }
        }
      }
      publish()
      if (target) start()
    },
    async finish() {
      finishing = true
      draft = null
      // A stalled translator must not delay access to the original for
      // one timeout per queued sentence.
      deadline = drainDeadline(timeout, 60000, () => {
        for (const row of finals.splice(0)) translations.set(row.id, { failed: true })
        active?.abort()
      })
      try {
        while (running) await running
        return translations
      } finally {
        deadline.close()
      }
    }
  }
}

export function captionTime(ms) {
  return String(Math.floor(ms / 3600000)).padStart(2, '0') + new Date(ms).toISOString().slice(13, 23)
}

export function transcriptText(rows, bilingual = false) {
  return rows.map(r => {
    const stamp = '[' + captionTime(r.startMs) + '–' + captionTime(r.endMs) + ']'
    if (r.kind === 'gap') return stamp + ' 〔未覆盖〕' + r.text
    const lines = [stamp + ' ' + r.speaker, r.text]
    if (r.correction && r.correction !== r.text) lines.push('〔校对〕' + r.correction)
    if (bilingual) {
      const tr = r.translation
      if (!tr?.text) lines.push('〔未译出〕')
      else {
        lines.push((tr.target === 'zh' ? '〔中文' : '〔英文') + ' · 机器翻译〕' + tr.text)
        if (tr.alerts.length) lines.push('〔请复核〕' + tr.alerts.join('、'))
      }
      if (r.correction && r.correctedTranslation?.text) {
        lines.push('〔校对稿译文〕' + r.correctedTranslation.text)
        if (r.correctedTranslation.alerts.length) lines.push('〔请复核〕' + r.correctedTranslation.alerts.join('、'))
      }
    }
    return lines.join('\n')
  }).join('\n\n') + '\n'
}
