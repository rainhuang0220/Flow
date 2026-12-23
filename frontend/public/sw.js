/* Flow Service Worker —— 安全、轻量的应用壳缓存（手写，无 workbox 运行时）。
 *
 * 实时会议工具的铁律：
 *  - 绝不缓存或拦截 API / 信令 / WebSocket：/api /sfu /ws 一律放行到网络，
 *    会议状态永远来自服务器，杜绝陈旧房间/参与者。
 *  - 导航网络优先。断网回退到内嵌曲谱和采样的故障页，不缓存带邀请参数的导航。
 *  - 带哈希的静态资源缓存优先（不可变）+ 后台更新。
 *  - 更新由用户触发：install 不 skipWaiting；页面在用户确认后才 postMessage
 *    SKIP_WAITING。会中绝不自动刷新（门控见 src/utils/pwa.js + PwaUpdate.vue）。
 *
 * 壳结构变更时递增 VERSION；activate 清理旧版本缓存。
 */
const VERSION = 'flow-shell-v2'
const SURF = '/surf.html'
const SURF_MARKER = '<html lang="zh-CN" data-surf data-flow>'

self.addEventListener('install', (event) => {
  // Install atomically. A proxy's SPA fallback or truncated HTML must never
  // replace a working offline instrument.
  event.waitUntil((async () => {
    const page = await fetch(SURF, { cache: 'reload' })
    const html = await page.clone().text()
    if (!page.ok || page.redirected || !html.includes(SURF_MARKER) ||
        !html.includes('const pianoKeys') || !html.trimEnd().endsWith('</html>')) {
      throw new Error('Incomplete Flow offline page')
    }
    await (await caches.open(VERSION)).put(SURF, page)
  })())
  // 不 skipWaiting：等待用户确认，避免会中被替换。
})

async function navigate(req) {
  let response
  try {
    response = await fetch(req)
    // Preserve branded errors and the original status from Flow's gateway.
    if (![403, 404, 500, 502, 503, 504].includes(response.status)) return response
    if (response.headers.get('content-type')?.startsWith('text/html') &&
        (await response.clone().text()).includes('data-flow>')) return response
  } catch { /* Network unavailable. */ }

  const cached = await (await caches.open(VERSION)).match(SURF)
  if (!cached) return response || Response.error()
  if (!response) return cached
  // An intermediary may have supplied a plain HTML or text error.
  const template = await cached.text()
  return new Response(template.replace(SURF_MARKER,
    '<html lang="zh-CN" data-error="' + response.status + '" data-flow>'), {
    status: response.status,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }
  })
}

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys()
    await Promise.all(
      keys.filter((k) => k.startsWith('flow-') && k !== VERSION).map((k) => caches.delete(k))
    )
    await self.clients.claim()
  })())
})

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting()
})

self.addEventListener('fetch', (event) => {
  const req = event.request
  if (req.method !== 'GET') return
  const url = new URL(req.url)
  if (url.origin !== self.location.origin) return
  // 实时通路：放行，绝不缓存
  if (/^\/(api|sfu|ws|internal|downloads)(\/|$)/.test(url.pathname)) return
  // SW 自身与 manifest 交给浏览器协商更新，不进运行时缓存
  if (url.pathname === '/sw.js' || url.pathname === '/manifest.webmanifest') return

  if (req.mode === 'navigate') {
    event.respondWith(navigate(req))
    return
  }

  // 同源静态资源（脚本/样式/字体/图片，或 /assets/ /icons/ 产物）：缓存优先 + 后台更新
  const dest = req.destination
  const isStatic = dest === 'script' || dest === 'style' || dest === 'font' || dest === 'image' ||
    url.pathname.startsWith('/assets/') || url.pathname.startsWith('/icons/')
  if (isStatic) {
    event.respondWith((async () => {
      const cache = await caches.open(VERSION)
      const cached = await cache.match(req)
      if (cached) {
        fetch(req).then((r) => { if (r && r.ok) cache.put(req, r.clone()) }).catch(() => {})
        return cached
      }
      const fresh = await fetch(req)
      if (fresh && fresh.ok) cache.put(req, fresh.clone())
      return fresh
    })())
  }
})
function meetingInvite(data) {
  const validId = value => typeof value === 'string' && /^[1-9][0-9]{0,18}$/.test(value)
  return data?.type === 'meeting_invite' && validId(data.inviteId) && validId(data.recipient)
    && typeof data.inviter === 'string'
}

self.addEventListener('push', (event) => {
  let data
  try { data = event.data?.json() } catch { return }
  if (!meetingInvite(data)) return
  event.waitUntil(self.registration.showNotification(data.inviter.slice(0, 60) + ' 邀请你加入会议', {
    body: '点按通知进入 Flow',
    icon: '/icons/icon-192.png',
    tag: 'flow-invite-' + data.inviteId,
    data
  }))
})

self.addEventListener('notificationclick', (event) => {
  const data = event.notification.data
  if (!meetingInvite(data)) return
  event.notification.close()
  event.waitUntil((async () => {
    try {
      const cache = await caches.open('invite-clicks-v1')
      await cache.put('/_flow-invite-click', new Response(JSON.stringify({
        inviteId: data.inviteId, recipient: data.recipient, expires: Date.now() + 120000
      })))
    } catch {
      // The invitation page still allows manual confirmation.
    }
    const url = new URL('/invite/' + data.inviteId, self.location.origin)
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    const existing = windows.find(client => client.url === url.href)
    if (existing) return existing.navigate(url.href).then(client => (client || existing).focus())
    return self.clients.openWindow(url.href)
  })())
})
