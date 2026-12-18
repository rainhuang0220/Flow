import { onScopeDispose } from 'vue'

// Only a failed page load should replace the document. Background requests,
// meeting reconnects and inline validation keep their own recovery UI.
export function showFailure(error, path = location.pathname + location.search + location.hash) {
  if (import.meta.env.VITE_PACKAGED === '1') return false
  const status = error?.response?.status ?? error
  const code = navigator.onLine ? status : 'offline'
  if (![403, 404, 500, 502, 503, 504, 'offline'].includes(code)) return false
  try {
    // Keep invitations and login redirects out of the error page URL.
    sessionStorage.setItem('flow.retry', JSON.stringify({ code: String(code), path }))
  } catch { /* The standalone page also works with storage disabled. */ }
  location.replace('/surf.html#' + code)
  return true
}

// A late API failure from the previous page must not evict a new meeting.
export function usePageFailure() {
  let current = true
  onScopeDispose(() => { current = false })
  return error => current && showFailure(error)
}
