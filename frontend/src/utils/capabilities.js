/**
 * 运行环境能力探测 —— 跨平台兼容的唯一事实来源。
 * 原则：探测特性，不嗅探版本；每个能力都给出"不可用时的原因"，
 * UI 据此降级并解释（设计文档铁律 2：状态永远可见，用户不许猜）。
 */

function detectEngine(ua) {
  // iOS 上所有浏览器（含 CriOS/FxiOS/EdgiOS）都是 WebKit 引擎
  if (/iP(hone|ad|od)/.test(ua)) return 'webkit'
  if (/Firefox\//.test(ua)) return 'gecko'
  if (/Edg\//.test(ua)) return 'blink'
  if (/Chrome\/|Chromium\//.test(ua)) return 'blink'
  if (/AppleWebKit\//.test(ua)) return 'webkit'
  return 'unknown'
}

function detectPlatform(ua, touchPoints) {
  if (/iP(hone|ad|od)/.test(ua)) return 'ios'
  // iPadOS 13+ 桌面 UA 伪装成 Macintosh，用触点数区分
  if (/Macintosh/.test(ua) && touchPoints > 1) return 'ios'
  if (/Android/.test(ua)) return 'android'
  if (/Macintosh|Mac OS X/.test(ua)) return 'macos'
  if (/Windows/.test(ua)) return 'windows'
  if (/Linux/.test(ua)) return 'linux'
  return 'other'
}

function detectBrowser(ua, engine) {
  if (/EdgiOS\//.test(ua)) return 'edge-ios'
  if (/Edg\//.test(ua)) return 'edge'
  if (/CriOS\//.test(ua)) return 'chrome-ios'
  if (/FxiOS\//.test(ua)) return 'firefox-ios'
  if (/Firefox\//.test(ua)) return 'firefox'
  if (/Chrome\/|Chromium\//.test(ua)) return 'chrome'
  if (engine === 'webkit') return 'safari'
  return 'unknown'
}

function supportsKeepalive() {
  try {
    return 'keepalive' in new Request('about:blank', { keepalive: true })
  } catch {
    return false
  }
}

let cached = null

export function detectCapabilities() {
  if (cached) return cached
  const ua = navigator.userAgent || ''
  const touchPoints = navigator.maxTouchPoints || 0
  const engine = detectEngine(ua)
  const platform = detectPlatform(ua, touchPoints)
  const browser = detectBrowser(ua, engine)
  const md = navigator.mediaDevices

  const secureContext = !!window.isSecureContext
  const getUserMedia = !!md?.getUserMedia
  const getDisplayMedia = !!md?.getDisplayMedia

  // 屏幕共享不可用的原因（用于向用户解释，而不是静默藏按钮）
  let screenShareBlock = null
  if (!getDisplayMedia) {
    if (platform === 'ios' || platform === 'android') screenShareBlock = 'mobile'
    else if (!secureContext) screenShareBlock = 'insecure'
    else screenShareBlock = 'unsupported'
  }

  let micBlock = null
  if (!getUserMedia) {
    micBlock = !secureContext ? 'insecure' : 'unsupported'
  }

  cached = {
    engine,
    platform,
    browser,
    isMobile: platform === 'ios' || platform === 'android',
    isTouch: touchPoints > 0,
    secureContext,
    getUserMedia,
    getDisplayMedia,
    micBlock,
    screenShareBlock,
    webRTC: typeof RTCPeerConnection !== 'undefined',
    audioContext: !!(window.AudioContext || window.webkitAudioContext),
    enumerateDevices: !!md?.enumerateDevices,
    deviceChange: !!md && 'ondevicechange' in md,
    setSinkId: typeof HTMLMediaElement !== 'undefined' && 'setSinkId' in HTMLMediaElement.prototype,
    pointerEvents: 'PointerEvent' in window,
    coalescedEvents: typeof PointerEvent !== 'undefined' && 'getCoalescedEvents' in PointerEvent.prototype,
    resizeObserver: 'ResizeObserver' in window,
    visualViewport: !!window.visualViewport,
    dvh: typeof CSS !== 'undefined' && CSS.supports?.('height', '100dvh'),
    safeArea: typeof CSS !== 'undefined' && CSS.supports?.('padding', 'env(safe-area-inset-top)'),
    serviceWorker: 'serviceWorker' in navigator,
    sendBeacon: typeof navigator.sendBeacon === 'function',
    fetchKeepalive: supportsKeepalive(),
    standalone:
      window.matchMedia?.('(display-mode: standalone)').matches ||
      window.navigator.standalone === true,
    reducedMotion: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  }
  return cached
}

// 测试用：允许注入覆盖（e2e 模拟无 getDisplayMedia 的移动环境）
export function __resetCapabilitiesForTest() {
  cached = null
}