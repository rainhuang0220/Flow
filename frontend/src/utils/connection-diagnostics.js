/**
 * Connection failures stay specific. A single "连接失败" hides whether the
 * API, the signaling socket, ICE, DTLS, or the media itself stopped.
 * These helpers are pure so a browser is not required to test them.
 */

export function problem(code, title, detail, fatal = true) {
  return { code, title, detail, fatal }
}

export function insecureContext(loc = globalThis.location, secure = globalThis.isSecureContext) {
  if (secure) return null
  const host = loc?.hostname || ''
  if (host === 'localhost' || host === '127.0.0.1' || host === '[::1]') return null
  return problem(
    'insecure_context',
    '这个地址不能打开麦克风',
    '手机和局域网访问需要 HTTPS。localhost 是浏览器允许的例外。',
    false
  )
}

export function classifyApiError(error) {
  const status = error?.response?.status
  if (error?.code === 'ECONNABORTED' || /timeout/i.test(error?.message || '')) {
    return problem('api_timeout', '业务服务没有及时响应', '登录或入会请求超时。请确认 Spring 已启动，反向代理能转到它。')
  }
  if (!error?.response) {
    return problem('api_unreachable', '连不上业务服务', '没有收到 API 响应。请确认地址、端口和反向代理，这还不是会议媒体故障。')
  }
  if (status === 401) {
    return problem('api_unauthorized', '登录状态无效', error.message || '请重新登录后再加入会议。')
  }
  if (status === 403) {
    return problem('api_forbidden', '没有权限完成这个操作', error.message || '当前账号不能执行这个操作。')
  }
  return problem('api_rejected', '业务服务拒绝了请求', error?.message || `HTTP ${status}`)
}

export function classifyWebSocketClose(event, opened) {
  if (!opened) {
    return problem(
      'websocket_closed',
      '信令通道没有建立',
      'WebSocket 在加入前就断开了。可能是地址不通、证书不受信任，或入会凭证被拒绝。'
    )
  }
  const code = event?.code
  return problem(
    'websocket_dropped',
    '信令通道中断',
    code ? `连接已关闭（代码 ${code}）。媒体是否还在，要看 ICE 状态。` : '连接已关闭。',
    false
  )
}

export function classifyPeerState({ ice, connection } = {}) {
  if (ice === 'failed') {
    return problem(
      'ice_failed',
      '媒体路径没有打通',
      'ICE 连接失败。信令已经连上，但 UDP 没到达对方。检查防火墙、公网候选地址，或配置 TURN。'
    )
  }
  if (connection === 'failed') {
    return problem(
      'dtls_failed',
      '媒体加密握手失败',
      'ICE 已连通，但 DTLS 没有完成。这不是登录失败。'
    )
  }
  return null
}

export function classifyInboundMedia({ ice, inboundAudioPackets, remoteAudioTracks, elapsedMs } = {}) {
  if (ice !== 'connected' && ice !== 'completed') return null
  if (!remoteAudioTracks) return null
  if ((elapsedMs || 0) < 8000) return null
  if ((inboundAudioPackets || 0) > 0) return null
  return problem(
    'media_silent',
    '已连接，但没有收到对方的声音',
    '链路是通的，入站音频包仍是 0。先确认对方没有静音，再看 SFU 是否在转发。',
    false
  )
}

export function classifyPermission(error) {
  const name = error?.name || ''
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    return problem('permission_denied', '麦克风权限被拒绝', '在浏览器地址栏允许麦克风后重试。拒绝权限不是网络故障。', false)
  }
  if (name === 'NotFoundError' || name === 'OverconstrainedError') {
    return problem('device_missing', '没有可用的麦克风', '系统没有找到可用的输入设备。', false)
  }
  if (name === 'NotReadableError') {
    return problem('device_busy', '麦克风被占用', '另一个应用正在使用麦克风。', false)
  }
  return problem('device_failed', '无法打开麦克风', error?.message || '浏览器没有提供本地音频。', false)
}
