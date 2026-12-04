/**
 * 动态视口（移动端真实适配的地基）：
 * - 100vh 在 iOS Safari 会被工具栏遮挡 → 用 visualViewport 实测高度写 --vvh；
 * - 软键盘弹起时 visualViewport 收缩 → --kbd 给出键盘侵占高度，
 *   密码门/抽屉据此上移，输入框不被键盘盖住；
 * - 横竖屏与断点作为响应式状态暴露给 JS（布局算法、批注画布重绘）。
 * CSS 侧优先 100dvh + env(safe-area-inset-*)，本 composable 只补 JS 需要实测的部分。
 */
import { ref, computed, onMounted, onUnmounted } from 'vue'

export function useViewport() {
  const width = ref(window.innerWidth)
  const height = ref(window.innerHeight)
  const vvHeight = ref(window.visualViewport?.height || window.innerHeight)
  const vvTop = ref(window.visualViewport?.offsetTop || 0)

  const keyboardInset = computed(() => Math.max(0, Math.round(height.value - vvHeight.value)))
  const keyboardOpen = computed(() => keyboardInset.value > 120)
  const isLandscape = computed(() => width.value > height.value)
  const isCompact = computed(() => width.value < 768)
  const isMedium = computed(() => width.value < 1200)

  function sync() {
    width.value = window.innerWidth
    height.value = window.innerHeight
    const vv = window.visualViewport
    vvHeight.value = vv ? vv.height : window.innerHeight
    vvTop.value = vv ? vv.offsetTop : 0
    const root = document.documentElement
    root.style.setProperty('--vvh', `${Math.round(vvHeight.value)}px`)
    root.style.setProperty('--vvtop', `${Math.round(vvTop.value)}px`)
    root.style.setProperty('--kbd', `${keyboardInset.value}px`)
  }

  let raf = 0
  function scheduleSync() {
    if (raf) return
    raf = requestAnimationFrame(() => {
      raf = 0
      sync()
    })
  }

  onMounted(() => {
    sync()
    window.addEventListener('resize', scheduleSync)
    window.addEventListener('orientationchange', scheduleSync)
    window.visualViewport?.addEventListener('resize', scheduleSync)
    window.visualViewport?.addEventListener('scroll', scheduleSync)
  })

  onUnmounted(() => {
    if (raf) cancelAnimationFrame(raf)
    window.removeEventListener('resize', scheduleSync)
    window.removeEventListener('orientationchange', scheduleSync)
    window.visualViewport?.removeEventListener('resize', scheduleSync)
    window.visualViewport?.removeEventListener('scroll', scheduleSync)
  })

  return { width, height, vvHeight, vvTop, keyboardInset, keyboardOpen, isLandscape, isCompact, isMedium }
}