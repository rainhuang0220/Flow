/**
 * 远端媒体播放韧性（Safari / iOS 自动播放策略）：
 * video.play() 在无手势时会被拒（NotAllowedError），声音就静默丢失——
 * 用户看到磁贴却听不到人，且没有任何提示。这里统一登记播放结果，
 * 被挡时给出"轻触恢复声音"的全局出口，并在手势/回到前台时逐个重试。
 */
import { ref, onUnmounted } from 'vue'
import { createPlaybackElements } from '../utils/playback-elements'

export function useMediaPlayback() {
  const blockedCount = ref(0)
  const playback = createPlaybackElements(blockedCount)

  function onVisibility() {
    if (document.visibilityState === 'visible') playback.retryAll()
  }

  window.addEventListener('pointerdown', playback.unlock)
  window.addEventListener('keydown', playback.unlock)
  document.addEventListener('visibilitychange', onVisibility)
  window.addEventListener('pageshow', playback.retryAll)

  onUnmounted(() => {
    window.removeEventListener('pointerdown', playback.unlock)
    window.removeEventListener('keydown', playback.unlock)
    document.removeEventListener('visibilitychange', onVisibility)
    window.removeEventListener('pageshow', playback.retryAll)
    playback.detachAll()
  })

  return {
    blockedCount,
    recount: playback.recount,
    attach: playback.attach,
    detach: playback.detach,
    unlock: playback.unlock,
    retryAll: playback.retryAll,
    nudge: playback.nudge,
    isBlocked: playback.isBlocked
  }
}
