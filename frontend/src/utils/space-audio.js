// A space exists only as the member ids someone listed.
// An address, a LAN, or an account is not a space, so an extra ip field is ignored.
// publishMic is always unchanged: this plan does not turn a microphone off.
// Same-space mix-minus is who to subscribe to, not an SFU decode or re-encode.
// A primaryId that is not in the space becomes the first member id there.
// The meeting UI must show that primary. It must not hide the fallback.

function asId(value) {
  if (typeof value === 'string') return value
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return ''
}

function uniqueIds(values) {
  const ids = []
  const seen = new Set()
  if (!Array.isArray(values)) return ids
  for (const value of values) {
    const id = asId(value)
    if (!id || seen.has(id)) continue
    seen.add(id)
    ids.push(id)
  }
  return ids
}

// The first space that lists a member keeps them. A later space does not.
// A space with nobody left in it is ignored.
function assignSpaces(spaces) {
  const claimed = new Set()
  const groups = []
  if (!Array.isArray(spaces)) return groups
  for (const space of spaces) {
    if (!space || typeof space !== 'object') continue
    const memberIds = []
    if (Array.isArray(space.memberIds)) {
      for (const value of space.memberIds) {
        const id = asId(value)
        if (!id || claimed.has(id) || memberIds.includes(id)) continue
        memberIds.push(id)
      }
    }
    if (memberIds.length === 0) continue
    for (const id of memberIds) claimed.add(id)
    const requested = asId(space.primaryId)
    groups.push({
      memberIds,
      primaryId: memberIds.includes(requested) ? requested : memberIds[0]
    })
  }
  return groups
}

export function spaceAudioPlan({ selfId, memberIds, spaces } = {}) {
  const self = asId(selfId)
  const roster = uniqueIds(memberIds)
  const mine = self
    ? assignSpaces(spaces).find((group) => group.memberIds.includes(self))
    : undefined
  const blocked = new Set(mine ? mine.memberIds : [])
  if (self) blocked.add(self)
  const receiveFrom = []
  for (const id of roster) {
    if (!blocked.has(id)) receiveFrom.push(id)
  }
  return {
    playRemote: mine ? mine.primaryId === self : true,
    publishMic: 'unchanged',
    receiveFrom
  }
}
