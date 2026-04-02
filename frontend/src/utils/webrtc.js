/**
 * WebRTC 工具类
 * 处理音视频通话的信令交换
 */

export class WebRTCManager {
  constructor() {
    this.peerConnections = new Map()
    this.localStream = null
    this.onRemoteStream = null
    this.onConnectionStateChange = null
    this.onIceCandidate = null

    this.config = {
      iceServers: [
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: 'stun:stun1.l.google.com:19302' }
      ]
    }
  }

  async initLocalStream(videoEnabled = false, audioEnabled = true) {
    try {
      const constraints = {
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true
        },
        video: videoEnabled ? true : false
      }

      this.localStream = await navigator.mediaDevices.getUserMedia(constraints)
      return this.localStream
    } catch (error) {
      console.error('Failed to get local stream:', error)
      throw error
    }
  }

  async initScreenShare() {
    try {
      const screenStream = await navigator.mediaDevices.getDisplayMedia({
        video: {
          cursor: 'always'
        },
        audio: false
      })
      return screenStream
    } catch (error) {
      console.error('Failed to get screen share stream:', error)
      throw error
    }
  }

  createPeerConnection(userId) {
    if (this.peerConnections.has(userId)) {
      return this.peerConnections.get(userId)
    }

    const pc = new RTCPeerConnection(this.config)

    pc.onicecandidate = (event) => {
      if (event.candidate) {
        this.onIceCandidate?.(userId, event.candidate)
      }
    }

    pc.ontrack = (event) => {
      this.onRemoteStream?.(userId, event.streams[0])
    }

    pc.onconnectionstatechange = () => {
      this.onConnectionStateChange?.(userId, pc.connectionState)
    }

    if (this.localStream) {
      this.localStream.getTracks().forEach(track => {
        pc.addTrack(track, this.localStream)
      })
    }

    this.peerConnections.set(userId, pc)
    return pc
  }

  async createOffer(userId) {
    const pc = this.createPeerConnection(userId)
    const offer = await pc.createOffer()
    await pc.setLocalDescription(offer)
    return offer
  }

  async createAnswer(userId, offer) {
    const pc = this.createPeerConnection(userId)
    await pc.setRemoteDescription(new RTCSessionDescription(offer))
    const answer = await pc.createAnswer()
    await pc.setLocalDescription(answer)
    return answer
  }

  async handleAnswer(userId, answer) {
    const pc = this.peerConnections.get(userId)
    if (pc) {
      await pc.setRemoteDescription(new RTCSessionDescription(answer))
    }
  }

  async addIceCandidate(userId, candidate) {
    const pc = this.peerConnections.get(userId)
    if (pc) {
      await pc.addIceCandidate(new RTCIceCandidate(candidate))
    }
  }

  replaceTrack(userId, newTrack) {
    const pc = this.peerConnections.get(userId)
    if (pc) {
      const sender = pc.getSenders().find(s => s.track?.kind === newTrack.kind)
      if (sender) {
        sender.replaceTrack(newTrack)
      }
    }
  }

  closePeerConnection(userId) {
    const pc = this.peerConnections.get(userId)
    if (pc) {
      pc.close()
      this.peerConnections.delete(userId)
    }
  }

  closeAll() {
    this.peerConnections.forEach((pc) => pc.close())
    this.peerConnections.clear()

    if (this.localStream) {
      this.localStream.getTracks().forEach(track => track.stop())
      this.localStream = null
    }
  }

  toggleMute(muted) {
    if (this.localStream) {
      this.localStream.getAudioTracks().forEach(track => {
        track.enabled = !muted
      })
    }
  }

  toggleVideo(enabled) {
    if (this.localStream) {
      this.localStream.getVideoTracks().forEach(track => {
        track.enabled = enabled
      })
    }
  }
}

/**
 * 音频录制器
 * 用于采集音频并发送给转写服务
 */
export class AudioRecorder {
  constructor() {
    this.mediaRecorder = null
    this.audioChunks = []
    this.stream = null
  }

  async start(stream, onDataAvailable) {
    this.stream = stream
    this.audioChunks = []

    const audioTrack = stream.getAudioTracks()[0]
    if (!audioTrack) {
      throw new Error('No audio track available')
    }

    const audioContext = new AudioContext()
    const source = audioContext.createMediaStreamSource(stream)
    const processor = audioContext.createScriptProcessor(4096, 1, 1)

    processor.onaudioprocess = (event) => {
      const inputData = event.inputBuffer.getChannelData(0)
      onDataAvailable?.(inputData)
    }

    source.connect(processor)
    processor.connect(audioContext.destination)

    return {
      context: audioContext,
      source,
      processor
    }
  }

  stop() {
    if (this.processor) {
      this.processor.disconnect()
    }
    if (this.context) {
      this.context.close()
    }
  }
}

export function base64ToArrayBuffer(base64) {
  const binaryString = atob(base64)
  const bytes = new Uint8Array(binaryString.length)
  for (let i = 0; i < binaryString.length; i++) {
    bytes[i] = binaryString.charCodeAt(i)
  }
  return bytes.buffer
}

export function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer)
  let binary = ''
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i])
  }
  return btoa(binary)
}
