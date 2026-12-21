// One WebRTC stats sample, diffed by stats id.
//
// RTCTransportStats.selectedCandidatePairId is the pair the browser is using
// (W3C WebRTC Stats, https://www.w3.org/TR/webrtc-stats/#dom-rtctransportstats-selectedcandidatepairid).
// RTCIceCandidatePairStats.selected is only a fallback for reports that omit it.
// currentRoundTripTime is that pair's latest RTT in seconds: this browser to the
// SFU, not the other participant.
// packetsReceived, packetsLost and bytesReceived are totals. Subtract the previous
// sample of the same stats id. A new id, a backwards counter, or a gap over 5s
// starts a baseline and is not loss.

const BAD_RTT = 350
const GOOD_RTT = 150
const BAD_LOSS = 6
const GOOD_LOSS = 2
const GAP_MS = 5000

const PATH_LABEL = {
  host: '局域网直连',
  srflx: '公网映射',
  prflx: '公网映射',
  relay: '中继转发'
}

export function emptyNetworkBook() {
  return { at: 0, inbound: {}, grade: 'unknown', badStreak: 0, goodStreak: 0 }
}

function num(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function byId(rows) {
  const map = new Map()
  for (const row of rows || []) {
    if (row && row.id) map.set(row.id, row)
  }
  return map
}

export function selectCandidatePair(rows) {
  const map = byId(rows)
  const transports = (rows || []).filter(row => row.type === 'transport' && row.selectedCandidatePairId)
  if (transports.length) {
    for (const transport of transports) {
      const pair = map.get(transport.selectedCandidatePairId)
      if (pair && pair.type === 'candidate-pair') {
        return { pair, source: 'selectedCandidatePairId' }
      }
    }
    return { pair: null, source: 'missing' }
  }
  const selected = (rows || []).find(row => row.type === 'candidate-pair' && row.selected)
  if (selected) return { pair: selected, source: 'pair.selected' }
  const nominated = (rows || []).find(row => row.type === 'candidate-pair' && row.nominated && row.state === 'succeeded')
  if (nominated) return { pair: nominated, source: 'nominated' }
  return { pair: null, source: 'none' }
}

function pathOf(pair, map) {
  if (!pair) return { pathType: '', pathProto: '' }
  const remote = map.get(pair.remoteCandidateId)
  const local = map.get(pair.localCandidateId)
  const cand = remote || local
  return { pathType: cand?.candidateType || '', pathProto: cand?.protocol || '' }
}

function diffInbound(rows, book, now) {
  const dt = book.at ? now - book.at : 0
  const gap = !book.at || dt <= 0 || dt > GAP_MS
  const prev = book.inbound || {}
  const inbound = {}
  const streams = []
  for (const row of rows || []) {
    if (row.type !== 'inbound-rtp' || (row.kind !== 'audio' && row.kind !== 'video')) continue
    const current = {
      packetsReceived: num(row.packetsReceived),
      packetsLost: num(row.packetsLost),
      bytesReceived: num(row.bytesReceived)
    }
    inbound[row.id] = current
    const before = prev[row.id]
    const base = {
      id: row.id, kind: row.kind, ssrc: row.ssrc, codecId: row.codecId,
      jitterMs: num(row.jitter) == null ? null : row.jitter * 1000
    }
    if (!before || gap || current.packetsReceived == null) {
      streams.push({ ...base, status: gap && before ? 'gap' : 'first', lossPct: null, kbps: null, packets: null, lost: null })
      continue
    }
    const dRecv = current.packetsReceived - before.packetsReceived
    const dLost = (current.packetsLost ?? 0) - (before.packetsLost ?? 0)
    const dBytes = (current.bytesReceived ?? 0) - (before.bytesReceived ?? 0)
    if (dRecv < 0 || dLost < 0 || dBytes < 0) {
      streams.push({ ...base, status: 'reset', lossPct: null, kbps: null, packets: null, lost: null })
      continue
    }
    const moved = dRecv > 0 || dLost > 0 || dBytes > 0
    if (!moved) {
      streams.push({ ...base, status: 'idle', lossPct: null, kbps: null, packets: 0, lost: 0 })
      continue
    }
    const total = dRecv + Math.max(0, dLost)
    streams.push({
      ...base,
      status: 'active',
      lossPct: total > 0 ? (Math.max(0, dLost) / total) * 100 : null,
      kbps: dt > 0 ? Math.max(0, (dBytes * 8) / (dt / 1000) / 1000) : null,
      packets: dRecv,
      lost: Math.max(0, dLost)
    })
  }
  return { streams, inbound, dt, gap }
}

function aggregate(streams, kind) {
  const active = streams.filter(stream => stream.kind === kind && stream.status === 'active')
  if (!active.length) return { lossPct: null, kbps: null, jitterMs: null, worst: null }
  let recv = 0
  let lost = 0
  let kbps = 0
  let kbpsKnown = false
  let jitter = null
  let worst = null
  for (const stream of active) {
    if (stream.packets != null) recv += stream.packets
    if (stream.lost != null) lost += stream.lost
    if (stream.kbps != null) { kbps += stream.kbps; kbpsKnown = true }
    if (stream.jitterMs != null) jitter = jitter == null ? stream.jitterMs : Math.max(jitter, stream.jitterMs)
    if (stream.lossPct == null) continue
    if (!worst || stream.lossPct > worst.lossPct || (stream.lossPct === worst.lossPct && (stream.jitterMs || 0) > (worst.jitterMs || 0))) {
      worst = stream
    }
  }
  const total = recv + lost
  return {
    lossPct: total > 0 ? (lost / total) * 100 : null,
    kbps: kbpsKnown ? kbps : null,
    jitterMs: jitter,
    worst: worst ? { id: worst.id, kind: worst.kind, lossPct: worst.lossPct, jitterMs: worst.jitterMs } : null
  }
}

function judge({ rtt, loss, hasActiveAudio, audioPending, hasAudio }) {
  if (hasAudio && audioPending && !hasActiveAudio) return 'unknown'
  if (rtt == null && !hasActiveAudio) return 'unknown'
  if (hasActiveAudio && loss == null && rtt == null) return 'unknown'
  const bad = (rtt != null && rtt >= BAD_RTT) || (hasActiveAudio && loss != null && loss >= BAD_LOSS)
  if (bad) return 'bad'
  if (rtt == null) return 'unknown'
  if (hasActiveAudio && loss == null) return 'unknown'
  const goodRtt = rtt < GOOD_RTT
  const goodLoss = !hasActiveAudio || loss < GOOD_LOSS
  if (goodRtt && goodLoss) return 'good'
  return 'fair'
}

function step(book, kind, reset) {
  if (reset) return { grade: 'unknown', badStreak: 0, goodStreak: 0 }
  let grade = book.grade || 'unknown'
  let badStreak = book.badStreak || 0
  let goodStreak = book.goodStreak || 0
  if (kind === 'bad') {
    badStreak += 1
    goodStreak = 0
    if (badStreak >= 2) grade = 'poor'
  } else if (kind === 'good') {
    goodStreak += 1
    badStreak = 0
    grade = grade === 'poor' ? (goodStreak >= 2 ? 'good' : grade) : 'good'
  } else if (kind === 'fair') {
    badStreak = 0
    goodStreak = 0
    if (grade !== 'poor') grade = 'fair'
  }
  return { grade, badStreak, goodStreak }
}

function blank(extra) {
  return {
    rttMs: null,
    lossPct: null,
    jitterMs: null,
    audioKbps: null,
    videoKbps: null,
    audioCodec: '',
    pathType: '',
    pathProto: '',
    pathSource: 'none',
    worst: null,
    grade: 'unknown',
    pill: '测量中',
    tone: 'idle',
    ...extra
  }
}

function codecOf(rows, streams) {
  const map = byId(rows)
  const active = streams.find(stream => stream.kind === 'audio' && stream.codecId)
  const codec = active ? map.get(active.codecId) : null
  return String(codec?.mimeType || '').replace(/^audio\//i, '').toUpperCase()
}

// Only screen sharing publishes video in Flow. A static slide can stop
// producing frames. Don't report an old size/rate as a current measurement.
function shareRates(rows, previous, dt) {
  const counts = {}
  const rates = {}
  for (const row of rows) {
    if (row.kind !== 'video' || !row.id) continue
    const sending = row.type === 'outbound-rtp'
    if (!sending && row.type !== 'inbound-rtp') continue
    const count = num(sending ? row.framesSent : row.framesDecoded)
    if (count == null) continue
    counts[row.id] = count
    const before = previous?.[row.id]
    if (before == null || count <= before || !dt || !row.frameWidth || !row.frameHeight) continue
    const fps = (count - before) * 1000 / dt
    const side = sending ? 'sent' : 'received'
    if (!rates[side] || rates[side].fps < fps) {
      rates[side] = { width:row.frameWidth, height:row.frameHeight, fps }
    }
  }
  return { counts, rates }
}

function present(stepped, measured, extra) {
  const grade = stepped.grade
  let phase = 'measuring'
  let label = '测量中'
  let pill = '测量中'
  let tone = 'idle'
  if (grade === 'poor') { phase = 'unstable'; label = '网络不稳'; pill = '较差'; tone = 'poor' }
  else if (grade === 'good') { phase = 'connected'; label = '已连接'; pill = '良好'; tone = 'good' }
  else if (grade === 'fair') { phase = 'connected'; label = '已连接'; pill = '一般'; tone = 'fair' }
  let explain = measured.explain
  if (extra.playbackBlocked && phase !== 'unstable') {
    phase = 'playback-blocked'
    label = '播放受限'
    pill = '播放受限'
    tone = 'fair'
    explain = '浏览器拦住了播放。这不是网络丢包。轻触页面即可恢复声音。' + (explain ? ' ' + explain : '')
  } else if (extra.playbackBlocked) {
    explain = '网络不稳。浏览器也拦住了播放，播放拦截没有算进丢包。' + (explain ? ' ' + explain : '')
  }
  return blank({
    ...measured,
    phase, label, pill, tone, explain, grade,
    book: {
      at: extra.now,
      inbound: extra.inbound,
      frameCounts: extra.frameCounts,
      grade: stepped.grade,
      badStreak: stepped.badStreak,
      goodStreak: stepped.goodStreak
    }
  })
}

export function foldNetworkSample(rows, book, ctx) {
  const now = ctx.now
  const connection = ctx.connectionState || ''
  const ice = ctx.iceState || ''
  const current = book || emptyNetworkBook()

  if (ctx.hidden) {
    return blank({
      phase: 'background',
      label: '已转入后台',
      pill: '暂停',
      tone: 'idle',
      explain: '页面在后台。这段间隔不计入丢包或时延。',
      book: emptyNetworkBook()
    })
  }
  if (connection === 'failed' || ice === 'failed') {
    return blank({
      phase: 'failed',
      label: '连接失败',
      pill: '未连接',
      tone: 'idle',
      explain: '媒体连接失败。',
      book: emptyNetworkBook()
    })
  }
  if (connection === 'disconnected' || connection === 'reconnecting' || ice === 'disconnected') {
    return blank({
      phase: 'reconnecting',
      label: '正在重连',
      pill: '重连',
      tone: 'fair',
      explain: '连接中断。重连后的第一拍只建立基线，不把计数回退当成丢包。',
      book: emptyNetworkBook()
    })
  }
  if (connection === '' || connection === 'new' || connection === 'connecting') {
    return blank({
      phase: 'joining',
      label: '正在加入',
      pill: '加入中',
      tone: 'idle',
      explain: '还没有选中的候选对。',
      book: emptyNetworkBook()
    })
  }

  const map = byId(rows)
  const selected = selectCandidatePair(rows)
  const route = pathOf(selected.pair, map)
  const diff = diffInbound(rows, current, now)
  const audio = aggregate(diff.streams, 'audio')
  const video = aggregate(diff.streams, 'video')
  const share = shareRates(rows, current.frameCounts, diff.gap ? 0 : diff.dt)
  const rtt = selected.pair && num(selected.pair.currentRoundTripTime) != null
    ? selected.pair.currentRoundTripTime * 1000
    : null
  const audioRows = diff.streams.filter(stream => stream.kind === 'audio')
  const audioPending = audioRows.some(stream => stream.status === 'first' || stream.status === 'reset' || stream.status === 'gap')
  const hasActiveAudio = audio.lossPct != null || audioRows.some(stream => stream.status === 'active' && stream.lossPct != null)
  const kind = judge({
    rtt,
    loss: audio.lossPct,
    hasActiveAudio: audioRows.some(stream => stream.status === 'active'),
    audioPending,
    hasAudio: audioRows.length > 0
  })
  const reset = audioRows.length > 0 && audioPending && !audioRows.some(stream => stream.status === 'active')
  const stepped = step(current, diff.gap ? 'unknown' : kind, reset || diff.gap)
  const pathName = PATH_LABEL[route.pathType] || route.pathType || '未知通路'
  const explain = selected.pair
    ? `往返时延 ${rtt == null ? '还没有' : Math.round(rtt) + ' ms'}，是本机到 SFU 这一跳（${pathName}），不是两端之间的时延。`
    : '这一拍没有选中的候选对，不把缺失的时延当成 0。'
  return present(stepped, {
    rttMs: rtt,
    lossPct: audio.lossPct,
    jitterMs: audio.jitterMs,
    audioKbps: audio.kbps,
    videoKbps: video.kbps,
    share: share.rates,
    audioCodec: codecOf(rows, diff.streams),
    pathType: route.pathType,
    pathProto: route.pathProto,
    pathSource: selected.source,
    worst: audio.worst,
    explain
  }, { now, inbound: diff.inbound, frameCounts: share.counts, playbackBlocked: !!ctx.playbackBlocked })
}
