let cached = null

export async function loadPublicConfig() {
  if (cached) return cached
  try {
    const response = await fetch('/api/config/public')
    if (!response.ok) throw new Error(String(response.status))
    const body = await response.json()
    cached = body.data || {}
  } catch {
    cached = {}
  }
  return cached
}

export function inviteUrl(roomId, cfg, origin = globalThis.location?.origin || '') {
  const base = String(cfg?.publicBaseUrl || origin).replace(/\/$/, '')
  return `${base}/meeting/${roomId}`
}

export function resetPublicConfigForTests() {
  cached = null
}
