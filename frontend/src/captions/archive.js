// One record per recording interval. Never write microphone samples or bearer
// tokens to disk. The account/room prefix also isolates multiple logins.
const memory = new Map()
const pending = new Set()
const failed = new Set()
let db
function open() {
  return db ||= new Promise((resolve, reject) => {
    const req = indexedDB.open('flow-transcripts-v1', 1)
    req.onupgradeneeded = () => {
      const store = req.result.createObjectStore('sessions', { keyPath: 'key' })
      store.createIndex('account', 'account')
    }
    req.onerror = () => reject(req.error)
    req.onblocked = () => reject(Error('本机存储被占用'))
    req.onsuccess = () => resolve(req.result)
  })
}
async function transact(mode, action) {
  const connection = await open()
  return new Promise((resolve, reject) => {
    const tx = connection.transaction('sessions', mode)
    const request = action(tx.objectStore('sessions'))
    tx.oncomplete = () => resolve(request.result)
    tx.onabort = () => reject(tx.error)
  })
}
export function newTranscript(account, room, name) {
  const key = crypto.randomUUID()
  pending.add(key)
  return { key, account: String(account), room: String(room), name, started: Date.now(), rows: [] }
}
function changed() { window.dispatchEvent(new Event('flow-transcripts')) }
export function inProgress(key) { return pending.has(key) }
export function temporary(key) { return failed.has(key) }
export async function persist(doc, finished = false) {
  const snapshot = JSON.parse(JSON.stringify(doc))
  memory.set(doc.key, snapshot)
  try {
    await transact('readwrite', store => store.put(snapshot))
    failed.delete(doc.key)
    if (memory.get(doc.key) === snapshot) memory.delete(doc.key)
  } catch { failed.add(doc.key) }
  if (finished) pending.delete(doc.key)
  changed()
}
export async function getTranscripts(account) {
  let docs = []
  try { docs = await transact('readonly', store => store.index('account').getAll(String(account))) } catch {}
  const all = new Map(docs.map(d => [d.key, d]))
  for (const [key, doc] of memory) if (doc.account === String(account)) all.set(key, doc)
  return [...all.values()].sort((a, b) => b.started - a.started)
}
export async function deleteTranscript(key) {
  if (pending.has(key)) return
  await transact('readwrite', store => store.delete(key))
  memory.delete(key)
  failed.delete(key)
  changed()
}
