/* Flow Service Worker —— 安全、轻量的应用壳缓存（手写，无 workbox 运行时）。
 *
 * 实时会议工具的铁律：
 *  - 绝不缓存或拦截 API / 信令 / WebSocket：/api /sfu /ws 一律放行到网络，
 *    会议状态永远来自服务器，杜绝陈旧房间/参与者。
 *  - 导航网络优先：在线永远取最新 HTML；离线回退到缓存的壳，让应用能启动
 *    并显示它自身的"连接失败"态（会议本就无法离线进行）。
 *  - 带哈希的静态资源缓存优先（不可变）+ 后台更新。
 *  - 更新由用户触发：install 不 skipWaiting；页面在用户确认后才 postMessage
 *    SKIP_WAITING。会中绝不自动刷新（门控见 src/utils/pwa.js + PwaUpdate.vue）。
 *
 * 壳结构变更时递增 VERSION；activate 清理旧版本缓存。
 */
const VERSION = 'flow-shell-v1'
const SHELL = '/'

self.addEventListener('install', () => {
  // 不预缓存固定列表：Vite 哈希文件名每次构建变化，改为运行时按需缓存。
  // 不 skipWaiting：等待用户确认，避免会中被替换。
})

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
  if (url.pathname.startsWith('/api') || url.pathname.startsWith('/sfu') || url.pathname.startsWith('/ws')) return
  // SW 自身与 manifest 交给浏览器协商更新，不进运行时缓存
  if (url.pathname === '/sw.js' || url.pathname === '/manifest.webmanifest') return

  // 导航：网络优先，离线回退缓存壳
  if (req.mode === 'navigate') {
    event.respondWith((async () => {
      const cache = await caches.open(VERSION)
      try {
        const fresh = await fetch(req)
        if (fresh && fresh.ok) cache.put(req, fresh.clone())
        return fresh
      } catch (_) {
        const cached = (await cache.match(req)) || (await cache.match(SHELL)) || (await cache.match('/index.html'))
        return cached || Response.error()
      }
    })())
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
