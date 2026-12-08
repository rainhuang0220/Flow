// A remote meeting track is audible only when a player is actually producing it.
// Speaker-mute flags are not enough: autoplay can leave the element paused.

export function liveAudioTrack(stream) {
  const tracks = typeof stream?.getAudioTracks === 'function' ? stream.getAudioTracks() : []
  return tracks.find((track) => track && track.readyState === 'live') || null
}

export function remoteAudible({ element, track, blocked = false } = {}) {
  if (blocked) return false
  if (!element) return false
  if (element.ended) return false
  if (element.paused) return false
  if (element.muted) return false
  if (!(Number(element.volume) > 0)) return false
  if (!track || track.readyState !== 'live' || track.enabled === false || track.muted) return false
  return true
}
