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

export function classifyPeerState({ ice, connection, everConnected = false } = {}) {
  // A selected pair that later stops answering STUN consent checks is an ICE
  // failure even when the peer connection is the object that surfaces it.
  if (ice === 'failed') {
    if (everConnected) {
      return problem(
        'media_path_lost',
        '媒体连接中断',
        'ICE 已经连通过。之后选中的候选对没有继续收到 UDP 保活，连接才失败。DTLS 握手当时已经完成。',
        false
      )
    }
    return problem(
      'ice_failed',
      '媒体路径没有打通',
      'ICE 连接失败。信令已经连上，但 UDP 没到达对方。检查防火墙、公网候选地址，或配置 TURN。'
    )
  }
  // DTLS never finished only when ICE is up and the connection has not been
  // connected before. A later failed/disconnected state is the live path dying.
  if ((connection === 'failed' || connection === 'disconnected' || ice === 'disconnected') && everConnected) {
    return problem(
      'media_path_lost',
      '媒体连接中断',
      '先前已经连通。UDP 保活中断后媒体面断开，信令通道可以仍然开着。',
      false
    )
  }
  if (connection === 'failed' && (ice === 'connected' || ice === 'completed')) {
    return problem(
      'dtls_failed',
      '媒体加密握手失败',
      'ICE 已连通，但 DTLS 没有完成。这不是登录失败。'
    )
  }
  return null
}

// 预期音频发送者：在会 ∧ 已订阅到 live 音轨 ∧ 未静音 ∧（有发言权约束时）持有发言权。
//  receiver 对象不等于预期发送者——本地 sendonly transceiver 也带 receiver，
//  数 receiver 会在单人房间里误报「没有收到对方的声音」。
export function countExpectedAudioSenders(peers) {
  if (!Array.isArray(peers)) return 0
  return peers.filter(p => p && p.hasAudioTrack && !p.muted && p.canSpeak !== false).length
}

// 只有「明确存在预期发送者 + 完整观测窗口内零入站包」才判定媒体静默。
//  packets 是窗口内的增量（非累计）：累计值会掩盖中途开始的静默。
export function classifyInboundMedia({ ice, expectedAudioSenders, inboundAudioPackets, elapsedMs, windowMs = 10000 } = {}) {
  if (ice !== 'connected' && ice !== 'completed') return null
  if (!(expectedAudioSenders > 0)) return null
  if ((elapsedMs || 0) < windowMs) return null
  if ((inboundAudioPackets || 0) > 0) return null
  return problem(
    'media_silent',
    '听不到对方的声音',
    '连接正常，但预期中的声音没有到达。请对方确认麦克风没有静音，或展开「测试 → 连接诊断」查看链路读数。',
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
