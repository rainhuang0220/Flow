export const INBOX_POLL_MS = 15000
export const PAGE_LIMIT = 20

const CLIENT_ID = /^[A-Za-z0-9._-]{1,64}$/

export function normalizeUsername(value) {
  return String(value ?? '').trim()
}

export function friendRequestBody(username) {
  const name = normalizeUsername(username)
  if (!name || name.length > 50) throw new Error('参数不合法')
  return { username: name }
}

export function newClientRequestId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID()
  return `req-${Date.now().toString(36)}`
}

export function invitationBody({ roomId, username, clientRequestId }) {
  const room = String(roomId ?? '').trim()
  const name = normalizeUsername(username)
  const id = String(clientRequestId ?? '').trim()
  if (!room || !name || name.length > 50 || !CLIENT_ID.test(id)) throw new Error('参数不合法')
  return { roomId: room, username: name, clientRequestId: id }
}

// Keep a slow recipient from blocking the rest without starting 19 requests at once.
export async function sendInvitations(api, payloads) {
  const delivered = new Set()
  const pending = payloads.values()
  async function worker() {
    for (const payload of pending) {
      try {
        const { data } = await api.post('/invitations', invitationBody(payload))
        if (data.data.status === 'PENDING' && data.data.enterable) delivered.add(payload)
      } catch {
        // Leave this recipient selected for a retry with the same request ID.
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, payloads.length) }, worker))
  const failures = payloads.filter(item => !delivered.has(item)).map(item => item.username)
  return { sent: delivered.size, failures }
}

export function historyMeetingBody({ sourceRoomId, roomName, usernames, clientRequestId, password, maxParticipants }) {
  const source = String(sourceRoomId ?? '').trim()
  const name = String(roomName ?? '').trim()
  const id = String(clientRequestId ?? '').trim()
  const people = [...new Set((usernames || []).map(normalizeUsername).filter(Boolean))]
  if (!source || !name || name.length > 100 || !CLIENT_ID.test(id) || people.length < 1 || people.length > 20) {
    throw new Error('参数不合法')
  }
  const body = { sourceRoomId: source, roomName: name, usernames: people, clientRequestId: id }
  if (password) body.password = String(password)
  if (maxParticipants) body.maxParticipants = maxParticipants
  return body
}

export function joinPathOf(card) {
  if (!card || card.enterable !== true || typeof card.joinPath !== 'string' || !card.joinPath.startsWith('/meeting/')) {
    return null
  }
  return card.joinPath
}
