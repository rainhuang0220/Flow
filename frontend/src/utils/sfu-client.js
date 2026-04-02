/**
 * SFU Client - 自研 SFU 的前端客户端
 * 负责与 SFU 服务器通信，处理 WebRTC 信令
 */

export class SFUClient {
  constructor(options = {}) {
    this.roomId = options.roomId
    this.name = options.name || 'Anonymous'
    this.sfuUrl = options.sfuUrl || 'ws://localhost:7000/ws'

    this.ws = null
    this.pc = null
    this.localStream = null
    this.remoteStreams = new Map()
    this.pendingCandidates = new Map()

    this.onJoined = options.onJoined || (() => {})
    this.onLeft = options.onLeft || (() => {})
    this.onPeerJoined = options.onPeerJoined || (() => {})
    this.onPeerLeft = options.onPeerLeft || (() => {})
    this.onRemoteStream = options.onRemoteStream || (() => {})
    this.onError = options.onError || (() => {})
    this.onMessage = options.onMessage || (() => {})

    this.peerConnections = new Map()
    this.config = {
      iceServers: [
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: 'stun:stun1.l.google.com:19302' }
      ]
    }
  }

  async connect() {
    return new Promise((resolve, reject) => {
      try {
        const url = `${this.sfuUrl}?room=${this.roomId}&name=${encodeURIComponent(this.name)}`
        this.ws = new WebSocket(url)

        this.ws.onopen = () => {
          console.log('SFU WebSocket connected')
        }

        this.ws.onmessage = async (event) => {
          try {
            const msg = JSON.parse(event.data)
            await this.handleMessage(msg)
          } catch (e) {
            console.error('Failed to handle message:', e)
          }
        }

        this.ws.onerror = (error) => {
          console.error('WebSocket error:', error)
          this.onError(error)
        }

        this.ws.onclose = () => {
          console.log('SFU WebSocket closed')
          this.onLeft()
        }

        this.ws.on('joined', (data) => {
          this.localPeerId = data.peer_id
          this.onJoined(data)
          resolve()
        })
      } catch (error) {
        reject(error)
      }
    })
  }

  async handleMessage(msg) {
    switch (msg.type) {
      case 'joined':
        this.onJoined(msg.data)
        break

      case 'left':
        this.handlePeerLeft(msg.data)
        break

      case 'offer':
        await this.handleOffer(msg)
        break

      case 'answer':
        await this.handleAnswer(msg)
        break

      case 'ice-candidate':
        await this.handleIceCandidate(msg)
        break

      case 'track-added':
        this.handleTrackAdded(msg)
        break

      case 'track-removed':
        this.handleTrackRemoved(msg)
        break

      case 'broadcast':
        this.onMessage(msg.from, msg.data)
        break

      case 'participant':
        if (msg.event === 'joined') {
          this.onPeerJoined(msg.data)
        } else if (msg.event === 'left') {
          this.handlePeerLeft(msg.data)
        }
        break

      default:
        console.log('Unknown message type:', msg.type)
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
        video: videoEnabled ? {
          width: { ideal: 1280 },
          height: { ideal: 720 },
          frameRate: { ideal: 30 }
        } : false
      }

      this.localStream = await navigator.mediaDevices.getUserMedia(constraints)
      return this.localStream
    } catch (error) {
      console.error('Failed to get local stream:', error)
      throw error
    }
  }

  createPeerConnection(peerId) {
    if (this.peerConnections.has(peerId)) {
      return this.peerConnections.get(peerId)
    }

    const pc = new RTCPeerConnection(this.config)
    this.peerConnections.set(peerId, pc)

    if (this.localStream) {
      this.localStream.getTracks().forEach(track => {
        pc.addTrack(track, this.localStream)
      })
    }

    pc.onicecandidate = (event) => {
      if (event.candidate) {
        this.sendIceCandidate(peerId, event.candidate)
      }
    }

    pc.ontrack = (event) => {
      const [stream] = event.streams
      this.remoteStreams.set(peerId, stream)
      this.onRemoteStream(peerId, stream)
    }

    pc.onconnectionstatechange = () => {
      console.log(`Connection state with ${peerId}: ${pc.connectionState}`)
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
        this.peerConnections.delete(peerId)
        this.remoteStreams.delete(peerId)
      }
    }

    return pc
  }

  async createOffer(peerId) {
    const pc = this.createPeerConnection(peerId)
    const offer = await pc.createOffer()
    await pc.setLocalDescription(offer)

    this.send({
      type: 'offer',
      to: peerId,
      data: {
        sdp: offer
      }
    })

    return offer
  }

  async handleOffer(msg) {
    const { from, from_name, sdp } = msg.data

    const pc = this.createPeerConnection(from)
    await pc.setRemoteDescription(new RTCSessionDescription(sdp))

    const answer = await pc.createAnswer()
    await pc.setLocalDescription(answer)

    this.send({
      type: 'answer',
      to: from,
      data: {
        sdp: answer
      }
    })
  }

  async handleAnswer(msg) {
    const { from, sdp } = msg.data
    const pc = this.peerConnections.get(from)
    if (pc) {
      await pc.setRemoteDescription(new RTCSessionDescription(sdp))
    }
  }

  async sendIceCandidate(to, candidate) {
    this.send({
      type: 'ice-candidate',
      to,
      data: {
        candidate: candidate
      }
    })
  }

  async handleIceCandidate(msg) {
    const { from, candidate } = msg.data
    const pc = this.peerConnections.get(from)

    if (pc && pc.remoteDescription) {
      await pc.addIceCandidate(new RTCIceCandidate(candidate))
    } else {
      if (!this.pendingCandidates.has(from)) {
        this.pendingCandidates.set(from, [])
      }
      this.pendingCandidates.get(from).push(candidate)
    }
  }

  handlePeerLeft(data) {
    const peerId = data.id || data
    const pc = this.peerConnections.get(peerId)
    if (pc) {
      pc.close()
      this.peerConnections.delete(peerId)
    }
    this.remoteStreams.delete(peerId)
    this.onPeerLeft(peerId)
  }

  handleTrackAdded(data) {
    console.log('Track added:', data)
  }

  handleTrackRemoved(data) {
    console.log('Track removed:', data)
  }

  send(message) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(message))
    }
  }

  broadcast(type_, data) {
    this.send({
      type: 'broadcast',
      data: { type: type_, ...data }
    })
  }

  toggleMute(muted) {
    if (this.localStream) {
      this.localStream.getAudioTracks().forEach(track => {
        track.enabled = !muted
      })
    }
  }

  async replaceVideoTrack(track) {
    if (this.localStream) {
      const oldTrack = this.localStream.getVideoTracks()[0]
      if (oldTrack) {
        this.localStream.removeTrack(oldTrack)
        oldTrack.stop()
      }
      this.localStream.addTrack(track)
    }

    for (const [peerId, pc] of this.peerConnections) {
      const sender = pc.getSenders().find(s => s.track?.kind === 'video')
      if (sender) {
        await sender.replaceTrack(track)
      }
    }
  }

  async startScreenShare() {
    try {
      const screenStream = await navigator.mediaDevices.getDisplayMedia({
        video: {
          cursor: 'always',
          displaySurface: 'monitor'
        },
        audio: false
      })

      const screenTrack = screenStream.getVideoTracks()[0]
      await this.replaceVideoTrack(screenTrack)

      screenTrack.onended = () => {
        this.stopScreenShare()
      }

      return screenStream
    } catch (error) {
      console.error('Screen share failed:', error)
      throw error
    }
  }

  async stopScreenShare() {
    if (this.localStream) {
      const videoTrack = this.localStream.getVideoTracks()[0]
      if (videoTrack) {
        videoTrack.stop()
      }
    }

    const cameraStream = await navigator.mediaDevices.getUserMedia({
      video: {
        width: { ideal: 1280 },
        height: { ideal: 720 }
      }
    })

    const cameraTrack = cameraStream.getVideoTracks()[0]
    await this.replaceVideoTrack(cameraTrack)

    cameraStream.getTracks().forEach(t => t.stop())
  }

  disconnect() {
    for (const [peerId, pc] of this.peerConnections) {
      pc.close()
    }
    this.peerConnections.clear()
    this.remoteStreams.clear()

    if (this.localStream) {
      this.localStream.getTracks().forEach(track => track.stop())
      this.localStream = null
    }

    if (this.ws) {
      this.ws.close()
      this.ws = null
    }
  }
}
