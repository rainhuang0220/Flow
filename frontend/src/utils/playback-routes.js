// 远端语音只有 remote-audio 这一条不静音的出口。
// 画面、本地共享预览和全屏都静音，避免同一条远端流被放两次。

export function remoteAudioElement({ speakerMuted = false, watchMode = false, howlGain = 1 } = {}) {
  if (speakerMuted || watchMode) return { muted: true, volume: 0 }
  const volume = howlGain > 0 && howlGain < 1 ? howlGain : 1
  return { muted: false, volume }
}

export function routeMuted(route) {
  switch (route) {
    case 'remote-audio':
      return false
    case 'remote-video':
    case 'local-screen':
    case 'fullscreen':
      return true
    default:
      throw new Error('unknown playback route: ' + route)
  }
}

// 转写只抄输入去做识别。输出缓冲清零，再经增益 0 接出去，节点才能被拉起来，
// 但扬声器收不到这份本地麦克风。
export function onTranscriptionAudioProcess(event, state) {
  const output = event.outputBuffer?.getChannelData?.(0)
  if (output) output.fill(0)
  if (!state?.recording) return
  const input = event.inputBuffer.getChannelData(0)
  state.chunks.push(new Float32Array(input))
}

export function transcriptionSinkGain() {
  return 0
}

export function stopTranscriptionGraph(graph) {
  if (!graph) return
  try { graph.source?.disconnect() } catch { /* already disconnected */ }
  try { graph.processor?.disconnect() } catch { /* already disconnected */ }
  try { graph.sink?.disconnect() } catch { /* already disconnected */ }
  try { graph.context?.close() } catch { /* already closed */ }
}
