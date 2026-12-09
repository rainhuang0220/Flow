// People in the room are SFU peers. A display name is a label.
// The media stream is optional and is attached later by the same peer id.

export function createRosterSession() {
  let epoch = 0
  return {
    begin() {
      epoch += 1
      return epoch
    },
    isCurrent(token) {
      return token === epoch
    }
  }
}

function peerId(person) {
  if (!person) return ''
  return String(person.id || person.userId || '')
}

function peerName(person) {
  if (!person) return ''
  return String(person.name || person.displayName || '')
}

function rosterEntry(person, previous, id) {
  const participantId = Number(person.participantId)
  const entry = {
    ...previous,
    userId: id,
    displayName: peerName(person) || previous?.displayName || '参会者'
  }
  if (Number.isSafeInteger(participantId) && participantId > 0) entry.participantId = participantId
  return entry
}

export function rosterFromSnapshot(raw, selfId, previous = []) {
  const prior = new Map(previous.map((person) => [person.userId, person]))
  const seen = new Set()
  const next = []
  for (const person of raw || []) {
    const id = peerId(person)
    if (!id || id === selfId || seen.has(id)) continue
    seen.add(id)
    next.push(rosterEntry(person, prior.get(id), id))
  }
  return next
}

export function rosterUpsert(list, person) {
  const id = peerId(person)
  if (!id) return list
  const index = list.findIndex((item) => item.userId === id)
  const current = list[index]
  const entry = rosterEntry(person, current, id)
  if (!current) return [...list, entry]
  if (current.displayName === entry.displayName && current.participantId === entry.participantId) return list
  const next = list.slice()
  next[index] = entry
  return next
}

export function rosterRemove(list, id) {
  if (!id || !list.some((person) => person.userId === id)) return list
  return list.filter((person) => person.userId !== id)
}

// The snapshot is applied before the first await. Events during that wait
// change the live list. A stale connection must not put its snapshot back.
export async function settleRoster({ session, selfId, snapshot, previous = [], wait, apply }) {
  const token = session.begin()
  let roster = rosterFromSnapshot(snapshot, selfId, previous)
  await wait(async (event) => {
    if (!session.isCurrent(token)) return
    if (event.type === 'joined') roster = rosterUpsert(roster, event)
    if (event.type === 'left') roster = rosterRemove(roster, event.id)
  })
  if (!session.isCurrent(token)) return roster
  if (apply) roster = apply(roster)
  return roster
}
