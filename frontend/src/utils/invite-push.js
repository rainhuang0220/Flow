const OWNER = 'flow.push.owner'
const CLICK_CACHE = 'invite-clicks-v1'
const CLICK_MARKER = '/_flow-invite-click'

// Remember per account and browser, including dismissal, to avoid repeated prompts.
export function claimInvitePushPrompt(user, storage = localStorage) {
  if (!user) return false
  try {
    const key = 'flow.push.prompted.' + String(user)
    if (storage.getItem(key)) return false
    storage.setItem(key, '1')
    return true
  } catch {
    // If storage is unavailable, leave the manual control rather than nag.
    return false
  }
}

export function decodeVapidKey(key) {
  const base64 = key.replace(/-/g, '+').replace(/_/g, '/')
  return Uint8Array.from(atob(base64), char => char.charCodeAt(0))
}

export function isEnabledFor(user, subscription) {
  return !!subscription && localStorage.getItem(OWNER) === String(user)
}

export function rememberPushOwner(user) {
  localStorage.setItem(OWNER, String(user))
}

export async function disableInvitePush(api, { force = false } = {}) {
  if (!('serviceWorker' in navigator) || (!force && !localStorage.getItem(OWNER))) return
  const reg = await navigator.serviceWorker.getRegistration()
  const sub = await reg?.pushManager?.getSubscription()
  if (sub) {
    const results = await Promise.allSettled([
      api.delete('/push/subscription', { data: { endpoint: sub.endpoint }, timeout: 2500 }),
      sub.unsubscribe()
    ])
    if (results.every(result => result.status === 'rejected')) throw new Error('无法关闭通知，请重试')
  }
  localStorage.removeItem(OWNER)
  const notifications = await reg?.getNotifications?.() || []
  for (const notification of notifications) {
    if (notification.tag.startsWith('flow-invite-')) notification.close()
  }
  if ('caches' in window) await caches.delete(CLICK_CACHE)
}

export async function consumeInviteClick(id, recipient) {
  try {
    const cache = await caches.open(CLICK_CACHE)
    const marker = await (await cache.match(CLICK_MARKER))?.json()
    if (marker?.inviteId !== id || marker.recipient !== String(recipient) || Date.now() >= marker.expires) return false
    return await cache.delete(CLICK_MARKER)
  } catch {
    return false
  }
}
