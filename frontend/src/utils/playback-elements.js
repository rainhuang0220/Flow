// Element bookkeeping for remote playback. No Vue so node --test can drive it.
// blockedCount is a { value } holder; the composable passes a Vue ref.

export function createPlaybackElements(blockedCount = { value: 0 }) {
  const els = new Map() // key -> { el, token, blocked, muted, onPause }
  let generation = 0

  // 只有承载声音的元素（unmuted）被挡才算"声音被拦截"：
  // 远端视频/本地共享预览都是 muted，画面被挡不影响声音，不该误报。
  function recount() {
    blockedCount.value = [...els.values()].filter((r) => r.blocked && !r.el.muted).length
  }

  function current(key, token, el) {
    const rec = els.get(key)
    return rec && rec.token === token && rec.el === el ? rec : null
  }

  function mark(key, blocked, token, el) {
    const rec = current(key, token, el)
    if (!rec || rec.blocked === blocked) return
    rec.blocked = blocked
    recount()
  }

  function tryPlay(key) {
    const rec = els.get(key)
    if (!rec) return
    // Attachment generation, captured here. detach() drops the record and a
    // replacement attach mints a new token, so this settle cannot mark it.
    // The handler does not assign srcObject.
    const token = rec.token
    const el = rec.el
    const pending = el.play()
    if (pending && typeof pending.then === 'function') {
      pending.then(() => {
        if (!current(key, token, el)) {
          if (els.get(key)?.el !== el) {
            try { el.pause() } catch { /* the element was already stopped */ }
          }
          return
        }
        mark(key, false, token, el)
      }).catch(() => {
        if (!current(key, token, el)) return
        mark(key, true, token, el)
      })
    }
  }

  // 登记一个媒体元素并接管 srcObject / 播放。localScreen 静音防回授。
  function attach(key, el, stream, { muted = false } = {}) {
    if (!el) return
    detach(key)
    const token = ++generation
    el.srcObject = stream || null
    el.muted = muted
    const onPause = () => {
      // 非用户主动暂停（iOS 来电中断、系统休眠）→ 视为被挡，等待恢复
      if (!el.paused) return
      mark(key, true, token, el)
    }
    el.addEventListener('pause', onPause)
    els.set(key, { el, token, blocked: false, muted, onPause })
    if (stream) tryPlay(key)
  }

  function detach(key) {
    const rec = els.get(key)
    if (!rec) return
    rec.el.removeEventListener('pause', rec.onPause)
    els.delete(key)
    recount()
    // Pause only after the record is gone, so this pause cannot publish a
    // blocked count, and the in-flight play() token no longer matches.
    rec.el.pause()
    rec.el.srcObject = null
  }

  function unlock() {
    for (const key of els.keys()) tryPlay(key)
  }

  function retryAll() {
    unlock()
  }

  // 远端音轨晚到或从静音恢复时再试一次，不重挂 srcObject。
  function nudge(key) {
    tryPlay(key)
  }

  function detachAll() {
    for (const key of [...els.keys()]) detach(key)
  }

  function isBlocked(key) {
    return Boolean(els.get(key)?.blocked)
  }

  return { blockedCount, recount, attach, detach, unlock, retryAll, nudge, detachAll, isBlocked }
}
