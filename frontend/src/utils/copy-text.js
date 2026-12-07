// The async clipboard rejects with NotAllowedError in current Chromium even
// when the document is focused. execCommand still writes during the click,
// so it goes first while the user gesture is valid.
export async function copyText(text) {
  const value = String(text ?? '')
  if (!value) return false
  if (copyWithCommand(value)) return true
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value)
      return true
    }
  } catch {
    // Permission or a missing gesture. The caller shows the visible text.
  }
  return false
}

function copyWithCommand(value) {
  if (typeof document === 'undefined' || typeof document.execCommand !== 'function') return false
  const area = document.createElement('textarea')
  area.value = value
  area.setAttribute('readonly', '')
  area.style.position = 'fixed'
  area.style.top = '0'
  area.style.left = '0'
  area.style.opacity = '0'
  document.body.appendChild(area)
  area.focus()
  area.select()
  let ok = false
  try {
    ok = document.execCommand('copy')
  } catch {
    ok = false
  }
  area.remove()
  return ok
}
