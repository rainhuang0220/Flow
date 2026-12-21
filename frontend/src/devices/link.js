import { api } from '@/stores/auth'
import { fetchIceServers } from '@/utils/ice-config'

// Ephemeral per-document seat. Reloads may recover the same browser's seat,
// but a new tab opening a copied invitation never inherits permission to join.
function freshKey() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2,'0')).join('')
}
const storageKey = 'flow.active.device'
export const canPair = typeof RTCPeerConnection !== 'undefined' &&
  typeof RTCPeerConnection.prototype.addTransceiver === 'function' &&
  typeof RTCRtpSender !== 'undefined' && typeof RTCRtpSender.prototype.replaceTrack === 'function' &&
  typeof AudioContext !== 'undefined' && !!globalThis.crypto?.getRandomValues
function documentKey() {
  try {
    const saved = sessionStorage.getItem(storageKey)
    if (/^[0-9a-f]{32}$/.test(saved) && performance.getEntriesByType('navigation')[0]?.type === 'reload') return saved
  } catch { /* ephemeral only */ }
  return freshKey()
}
export const device = canPair ? documentKey() : null
try { if (device) sessionStorage.setItem(storageKey, device) } catch { /* ephemeral only */ }
export const deviceHeaders = device ? { 'X-Flow-Device': device } : {}

// Only a data channel from an explicitly paired, logged-in primary can set this.
let incoming = null
export function acceptTransfer(room) { incoming = room }
export function takeTransfer(room) {
  if (room !== incoming) return false
  incoming = null
  return true
}

export async function exchange(action, payload) {
  const res = await api.post('/meeting/devices/v1/' + action, { device, ...payload }).catch(error => {
    if ([404,405].includes(error.response?.status)) throw new Error('服务端未开启接力，请返回首页使用会议号单端入会')
    throw error
  })
  if (res.data?.code !== 200 || !res.data.data) throw new Error('服务端暂不支持多设备接力')
  return res.data.data
}

export async function bridge() {
  const iceServers = await fetchIceServers().catch(() => [])
  return new RTCPeerConnection({ iceServers })
}

// Non-trickle negotiation. SDP is kept only for one pairing on the server.
export async function describe(pc, description) {
  await pc.setLocalDescription(description)
  if (pc.iceGatheringState !== 'complete') {
    await new Promise(resolve => {
      const finish = () => {
        clearTimeout(timer)
        pc.removeEventListener('icegatheringstatechange', changed)
        resolve()
      }
      const changed = () => { if (pc.iceGatheringState === 'complete') finish() }
      const timer = setTimeout(finish, 4000)
      pc.addEventListener('icegatheringstatechange', changed)
    })
  }
  if (pc.signalingState === 'closed') throw new Error('设备连接已取消')
  return pc.localDescription.sdp
}

export function send(channel, type, data) {
  if (channel?.readyState !== 'open') return false
  try {
    channel.send(JSON.stringify({ type, data }))
    return true
  } catch { return false }
}

// No connection to ctx.destination. Only authorized SFU downlinks enter the mix.
export function createMix() {
  const ctx = new AudioContext()
  const output = ctx.createMediaStreamDestination()
  const sources = new Map()
  // A cloned remote track may stay live without producing any decoded audio.
  // Pull the companion mic through an independent Web Audio graph. Keep it
  // completely separate from the downlink mix and the device speakers.
  let upstream
  function clearInput() {
    if (!upstream) return
    upstream.player.pause()
    upstream.player.srcObject = null
    upstream.source.disconnect()
    upstream.track.stop()
    upstream = null
  }
  return {
    clearInput,
    input(remote, onBlocked) {
      clearInput()
      if (!remote || remote.readyState !== 'live') return null
      // Chromium can receive packets without pulling any samples until a
      // media element consumes this receiver. Never render on the primary.
      const player = new Audio()
      player.muted = true
      player.srcObject = new MediaStream([remote])
      const source = ctx.createMediaStreamSource(player.srcObject)
      const sink = ctx.createMediaStreamDestination()
      source.connect(sink)
      upstream = { source, player, track:sink.stream.getAudioTracks()[0] }
      player.play().catch(() => {
        if (upstream?.player !== player) return
        clearInput()
        onBlocked()
      })
      return upstream.track
    },
    track: output.stream.getAudioTracks()[0],
    resume: () => ctx.resume(),
    sync(streams) {
      const tracks = new Set(streams.flatMap(s => s.getAudioTracks()).filter(t => t.readyState === 'live'))
      for (const [track,node] of sources) {
        if (!tracks.has(track)) {
          node.disconnect()
          sources.delete(track)
        }
      }
      for (const track of tracks) {
        if (sources.has(track)) continue
        const node = ctx.createMediaStreamSource(new MediaStream([track]))
        node.connect(output)
        sources.set(track,node)
      }
    },
    close() {
      clearInput()
      this.sync([])
      this.track.stop()
      ctx.close().catch(() => {})
    }
  }
}
