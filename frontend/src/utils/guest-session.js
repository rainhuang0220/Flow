// The guest token lives only in this tab, scoped to this meeting. It must
// never overwrite the user's ordinary signed-in session.
function fromTab() {
  try {
    const saved = JSON.parse(sessionStorage.getItem('flow.guest'))
    if (saved?.role === 'GUEST' && saved.token && location.pathname === '/meeting/' + saved.room
        && new URLSearchParams(location.search).get('guest') === '1') return saved
  } catch {}
  return null
}
export const guestSession = fromTab()
