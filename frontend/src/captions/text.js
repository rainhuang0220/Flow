// Preserve a trailing negative imperative as a separate translation unit.
// Punctuation is often missing in ASR output. Never edit the source row.
export function translationUnits(text) {
  return text.split(/(?<=[\u3400-\u9fff，。！？])(?=(?:先别|请先不要|暂时不要|千万不要|切勿))/u)
    .map(t => t.trim()).filter(Boolean).map((t, i, all) =>
      i + 1 < all.length ? t.replace(/[，,]$/, '').replace(/([^。？！])$/, '$1。') : t)
}

export function checkedTranslation(source, answer, target) {
  const text = answer.trim()
  if (!text || /(.{3,32}?)\1{4}/iu.test(text) ||
      (target === 'zh' ? !/[\u3400-\u9fff]/.test(text) : !/[a-z]/i.test(text))) throw Error('无法确认翻译')
  const alerts = []
  const digits = s => (s.match(/\d+(?:[.,]\d+)*/g) ?? []).sort().join('|')
  if (digits(source) !== digits(text)) alerts.push('数字')
  if (/\b(not|never|no|cannot|unless)\b|n't\b|[不未别没]|禁止/i.test(source)) alerts.push('否定或条件')
  return { text, target, alerts }
}

// Extract references verbatim. A user edit can change its topic, but never
// changes what the original speaker was recorded as saying.
export function extractMinutes(rows) {
  const index = { actions: [], decisions: [], questions: [] }
  const ids = new Set()
  for (const row of rows) {
    if (row.kind !== 'segment') continue
    const text = row.reading || row.text
    if (/请|负责|跟进|截止|提交|需要|\b(please|must|need to|will|by|send)\b/i.test(text)) index.actions.push(row.id)
    if (/确定|决定|通过|同意|\b(agreed|approved|decided)\b/i.test(text)) index.decisions.push(row.id)
    if (/[?？]|是否|待定|确认一下|\b(why|when|how|pending)\b/i.test(text)) index.questions.push(row.id)
    if (Object.values(index).some(a => a.at(-1) === row.id)) ids.add(row.id)
  }
  return { rows, index, highlights: [...ids].slice(0, 12), summary: 'extract' }
}
