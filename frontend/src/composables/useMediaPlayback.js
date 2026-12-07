/**
 * 远端媒体播放韧性（Safari / iOS 自动播放策略）：
 * video.play() 在无手势时会被拒（NotAllowedError），声音就静默丢失——
 * 用户看到磁贴却听不到人，且没有任何提示。这里统一登记播放结果，
 * 被挡时给出"轻触恢复声音"的全局出口，并在手势/回到前台时逐个重试。
 */
import { ref, onUnmounted } from 'vue'

export function useMediaPlayback() {
  const blockedCount = ref(0)
  const els = new Map() // key -> { el, blocked, muted, onPause }

  // 只有承载声音的元素（unmuted）被挡才算"声音被拦截"：
  // 远端视频/本地共享预览都是 muted，画面被挡不影响声音，不该误报。
  function recount() {
    blockedCount.value = [...els.values()].filter(r => r.blocked && !r.muted).length
  }

  function mark(key, blocked) {
    const rec = els.get(key)
    if (!rec || rec.blocked === blocked) return
    rec.blocked = blocked
    recount()
  }

  function tryPlay(key) {
    const rec = els.get(key)
    if (!rec) return
    const p = rec.el.play()
    if (p && typeof p.then === 'function') {
      p.then(() => mark(key, false)).catch(() => mark(key, true))
    }
  }

  // 登记一个媒体元素并接管 srcObject / 播放。localScreen 静音防回授。
  function attach(key, el, stream, { muted = false } = {}) {
    if (!el) return
    detach(key)
    el.srcObject = stream || null
    el.muted = muted
    const onPause = () => {
      // 非用户主动暂停（iOS 来电中断、系统休眠）→ 视为被挡，等待恢复
      if (!el.paused) return
      if (els.get(key)?.el === el) mark(key, true)
    }
    el.addEventListener('pause', onPause)
    els.set(key, { el, blocked: false, muted, onPause })
    if (stream) tryPlay(key)
  }

  function detach(key) {
    const rec = els.get(key)
    if (rec) {
      rec.el.removeEventListener('pause', rec.onPause)
      els.delete(key)
      recount()
    }
  }

  // 用户手势 / 回到前台：重试所有被挡的元素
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

  function onVisibility() {
    if (document.visibilityState === 'visible') retryAll()
  }

  window.addEventListener('pointerdown', unlock)
  window.addEventListener('keydown', unlock)
  document.addEventListener('visibilitychange', onVisibility)
  window.addEventListener('pageshow', retryAll)

  onUnmounted(() => {
    window.removeEventListener('pointerdown', unlock)
    window.removeEventListener('keydown', unlock)
    document.removeEventListener('visibilitychange', onVisibility)
    window.removeEventListener('pageshow', retryAll)
    for (const key of [...els.keys()]) detach(key)
  })

  return { blockedCount, attach, detach, unlock, retryAll, nudge }
}