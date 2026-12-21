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
  const index = { actions: [], decisions: [], questions: [], cautions: [] }
  const candidates = []
  for (const row of rows) {
    if (row.kind !== 'segment') continue
    const text = row.reading || row.text
    // Surface limits and corrections without inferring the opposite action.
    const caution = /先别|暂缓|取消|作废|撤销|不要|不再|不同意|不确定|没通过|未通过|不通过|禁止|别改|不动|改口|\b(?:cancelled|rejected|never|do not|don't|not approved)\b/i.test(text)
    const question = /[?？]|是否|待定|确认一下|\b(?:why|when|how|pending)\b/i.test(text)
    const decision = /确定|决定|通过|同意|就按|最终|改到|改成|改为|换成|\b(?:agreed|approved|decided|instead)\b/i.test(text)
    const action = /请|负责|跟进|截止|提交|需要|我来|发给|交一版|交付|只测|只改|\b(?:please|must|need to|will|by|send|deliver)\b/i.test(text)
    const deadline = /周[一二三四五六日天]|星期[一二三四五六日天]|明天|[0-9]+月[0-9]+日|[0-9]+[:：][0-9]{2}|\b(?:tomorrow|friday|deadline)\b/i.test(text)
    const check = /(?:能|可以)(?:看到|听到)|看得见|听得到|听得见|can you (see|hear)/i.test(text)
    if (caution) index.cautions.push(row.id)
    if (question) index.questions.push(row.id)
    if (!caution && !question) {
      if (action) index.actions.push(row.id)
      if (decision) index.decisions.push(row.id)
    }
    const score = caution ? 5 : check && question && !decision && !deadline ? 0 : question ? 1 : decision || deadline ? 4 : action ? 3 : 0
    if (score) candidates.push({ id:row.id, score, order:candidates.length })
  }
  // Keep late revisions ahead of earlier remarks, then restore chronological order.
  const highlights = candidates.sort((a,b) => b.score-a.score || b.order-a.order)
    .slice(0,12).sort((a,b) => a.order-b.order).map(r => r.id)
  return { rows, index, highlights, summary:'extract' }
}
