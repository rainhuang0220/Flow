/**
 * Flow PWA 客户端（mandate §6：安全、轻量）。
 *  - 仅生产注册 Service Worker（开发态 Vite HMR 与 SW 缓存冲突）。
 *  - 更新由用户触发，且会中绝不弹刷新（PwaUpdate.vue 按路由门控），避免掉线。
 *  - 安装：Chromium 走 beforeinstallprompt；iOS Safari 无此事件，走"添加到主屏幕"指引。
 *  - 任何失败都静默降级，绝不影响会议主通路。
 */
import { reactive } from 'vue'

export const pwaState = reactive({
  updateReady: false,
  canInstall: false,
  isStandalone: false,
  isIosSafari: false,
  installDismissed: false
})

let registration = null
let waitingWorker = null
let deferredPrompt = null

function detectStandalone() {
  return window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true
}
function detectIosSafari() {
  const ua = navigator.userAgent
  const isIos = /iphone|ipad|ipod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  const isSafari = /safari/i.test(ua) && !/crios|fxios|edgios|chrome|android/i.test(ua)
  return isIos && isSafari
}

export function initPwa() {
  pwaState.isStandalone = detectStandalone()
  pwaState.isIosSafari = detectIosSafari()

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault()
    deferredPrompt = e
    pwaState.canInstall = true
  })
  window.addEventListener('appinstalled', () => {
    deferredPrompt = null
    pwaState.canInstall = false
    pwaState.isStandalone = true
  })

  if (!import.meta.env.PROD || !('serviceWorker' in navigator) || !window.isSecureContext) return

  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js', { scope: '/' }).then((reg) => {
      registration = reg
      if (reg.waiting && navigator.serviceWorker.controller) {
        waitingWorker = reg.waiting
        pwaState.updateReady = true
      }
      reg.addEventListener('updatefound', () => {
        const nw = reg.installing
        if (!nw) return
        nw.addEventListener('statechange', () => {
          // 已有 controller 才算"更新"；首次安装不打扰
          if (nw.state === 'installed' && navigator.serviceWorker.controller) {
            waitingWorker = nw
            pwaState.updateReady = true
          }
        })
      })
    }).catch((e) => console.warn('SW 注册失败（不影响会议）:', e))
  })
}

// 用户点击"刷新"后才监听 controllerchange → reload；首次安装的 claim 不会触发刷新
export function applyUpdate() {
  const w = waitingWorker || registration?.waiting
  if (!w) { pwaState.updateReady = false; return }
  navigator.serviceWorker.addEventListener('controllerchange', () => window.location.reload(), { once: true })
  w.postMessage({ type: 'SKIP_WAITING' })
  pwaState.updateReady = false
}

export function dismissUpdate() {
  pwaState.updateReady = false
}

export async function promptInstall() {
  if (!deferredPrompt) return false
  deferredPrompt.prompt()
  const choice = await deferredPrompt.userChoice
  deferredPrompt = null
  pwaState.canInstall = false
  return choice.outcome === 'accepted'
}

export function dismissInstall() {
  pwaState.installDismissed = true
  pwaState.canInstall = false
}