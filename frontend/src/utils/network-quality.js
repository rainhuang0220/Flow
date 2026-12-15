// Meeting-chip quality. Bars follow a settled grade only.
// Measuring, joining, reconnecting, failure, background, and blocked playback
// stay gray so a missing sample cannot look like a good link.

const PENDING = {
  measuring: '测量中',
  reconnecting: '正在重连',
  joining: '正在加入',
  failed: '连接失败',
  background: '已转入后台',
  'playback-blocked': '播放受限'
}

function pending(phase) {
  return {
    tier: 'pending',
    color: 'gray',
    bars: ['off', 'off', 'off'],
    filled: 0,
    pendingLabel: PENDING[phase] || '测量中'
  }
}

export function networkQualityView({ phase, grade, linkState } = {}) {
  let effective = phase || 'measuring'
  if (linkState === 'reconnecting') effective = 'reconnecting'
  else if (linkState === 'failed') effective = 'failed'
  else if (linkState === 'connecting' || linkState === 'new') effective = 'joining'

  if (effective !== 'connected' && effective !== 'unstable') return pending(effective)
  if (grade === 'poor' || effective === 'unstable') {
    return { tier: 'poor', color: 'red', bars: ['on', 'off', 'off'], filled: 1, pendingLabel: '较差' }
  }
  if (grade === 'fair') {
    return { tier: 'fair', color: 'amber', bars: ['on', 'on', 'off'], filled: 2, pendingLabel: '一般' }
  }
  if (grade === 'good' && effective === 'connected') {
    return { tier: 'good', color: 'green', bars: ['on', 'on', 'on'], filled: 3, pendingLabel: '良好' }
  }
  return pending('measuring')
}

function finite(value) {
  return typeof value === 'number' && Number.isFinite(value)
}

export function formatMillis(value) {
  return finite(value) ? `${Math.round(value)} ms` : '—'
}

export function formatLoss(value) {
  return finite(value) ? `${value.toFixed(1)}%` : '—'
}

export function formatKbps(value) {
  return finite(value) ? `${Math.round(value)} kbps` : '—'
}
