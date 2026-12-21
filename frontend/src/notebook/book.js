// One local revision stream per account and room. IndexedDB structured-clones
// blobs without converting each screenshot to text at every keystroke.
const recent = new Map()
let db
function open() {
  if (!db) db = new Promise((resolve, reject) => {
    const req = indexedDB.open('flow-notebooks', 1)
    req.onupgradeneeded = () => req.result.createObjectStore('books', { keyPath: 'key' }).createIndex('account', 'account')
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  }).catch(e => { db = null; throw e })
  return db
}

async function access(mode, action) {
  const connection = await open()
  return new Promise((resolve, reject) => {
    const tx = connection.transaction('books', mode)
    const req = action(tx.objectStore('books'))
    tx.oncomplete = () => resolve(req.result)
    tx.onabort = () => reject(tx.error)
  })
}

export function blank(account, room, name) {
  if (!account || !room) throw Error('请重新登录')
  const key = JSON.stringify([String(account), String(room)])
  return { key, account: String(account), room: String(room), name, body: '', shots: [], updated: 0, revision: 0 }
}

export async function readBook(doc) {
  if (recent.has(doc.key)) return structuredClone(recent.get(doc.key))
  return (await access('readonly', s => s.get(doc.key))) || doc
}

export async function listBooks(account) {
  const rows = await access('readonly', s => s.index('account').getAll(String(account)))
  const map = new Map(rows.map(row => [row.key, row]))
  for (const [key, row] of recent) if (row.account === String(account)) map.set(key, row)
  return [...map.values()].sort((a,b) => b.updated - a.updated)
}

export async function saveBook(doc) {
  const snapshot = { ...doc, shots: doc.shots.map(s => ({ ...s })), updated: Date.now(), revision: doc.revision + 1 }
  doc.revision++
  recent.set(doc.key, snapshot)
  try {
    await access('readwrite', store => {
      const check = store.get(doc.key)
      check.onsuccess = () => {
        if ((check.result?.revision || 0) !== snapshot.revision - 1) store.transaction.abort()
        else store.put(snapshot)
      }
      return check
    })
  } finally {
    if (recent.get(doc.key) === snapshot) recent.delete(doc.key)
    window.dispatchEvent(new Event('flow-notebooks'))
  }
}

export async function removeBook(doc) {
  await access('readwrite', store => {
    const check = store.get(doc.key)
    check.onsuccess = () => {
      if (check.result?.revision !== doc.revision) store.transaction.abort()
      else store.delete(doc.key)
    }
    return check
  })
  window.dispatchEvent(new Event('flow-notebooks'))
}

export function stamp(at) {
  return new Date(at).toTimeString().slice(0,8)
}

export function reference(shot) {
  return '![' + (shot.alt ?? (shot.label + ' ' + (shot.time || stamp(shot.at)))) + '](shots/' + shot.id + '.png)'
}

export function nearestRows(docs, room, at) {
  return docs.filter(doc => doc.room === String(room)).flatMap(doc =>
    doc.rows.filter(row => row.kind === 'segment').map(row => ({
      ...row, at: doc.started + row.startMs,
      distance: Math.max(0, doc.started + row.startMs - at, at - doc.started - row.endMs)
    }))
  ).filter(row => row.distance <= 60000).sort((a,b) => a.at - b.at)
}

const revised = /改为|改到|改成|作废|取消|换成|撤销|不再|instead|cancelled/i
const condition = /别|不要|不能|暂缓|不动|禁止|仅限|先等|等.+再|只改|只测|保持原样|do not|unless|before|don't/i
export function reviewFlags({quote,revision,what},later) {
  if (!quote) return []
  const flags=[]
  if (!revision && later.some(q=>revised.test(q.correction||q.text))) flags.push('后续可能有改口，请核对补充发言')
  const text=[quote,revision].filter(Boolean).map(q=>q.correction||q.text).join(' ')
  if(condition.test(text) && !condition.test(what)) flags.push('原话有限制条件，请核对任务范围')
  if([quote,revision].some(q=>q?.correction && (q.text.match(/\d+/g)||[]).join()!==(q.correction.match(/\d+/g)||[]).join()))
    flags.push('校对修改了数字')
  return flags
}
function source(quote) {
  return '> ' + stamp(quote.at) + ' ' + quote.speaker + ' · ' + quote.text +
    (quote.correction ? '\n> 校对 · ' + quote.correction : '')
}
export function handoff({ what, where, who, due, check, quote, revision, shot }) {
  return ['## 任务 · ' + (shot ? stamp(shot.at) : '手记'), shot && reference(shot),
    where?.trim() && '- 位置 · ' + where.trim(),
    '- [ ] ' + what.trim(), '- 负责 · ' + (who.trim() || '待定'), '- 截止 · ' + (due.trim() || '待定'),
    '- 验收 · ' + (check.trim() || '待定'), quote && '发言记录（供核对，执行以上任务和验收要求）', quote && source(quote),
    quote && revision && '后续补充\n' + source(revision)].filter(Boolean).join('\n')
}

export async function markdown(body, shots) {
  let result = body
  for (const shot of shots) {
    const path = '(shots/' + shot.id + '.png)'
    if (!result.includes(path)) continue
    const url = await new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(reader.result)
      reader.onerror = () => reject(reader.error)
      reader.readAsDataURL(shot.blob)
    })
    result = result.replaceAll(path, '(' + url + ')')
  }
  return result
}
