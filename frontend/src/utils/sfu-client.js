/**
 * SFU Client - 自研 SFU 的前端客户端
 * 真 SFU 单 PC 模型：每个客户端与 SFU 之间只有一条 RTCPeerConnection，
 * 发布与订阅复用它。远端流通过服务器设置的 streamID（= 发布者 peerID）关联参与者。
 */

import { createAudioProgressMonitor } from './peer-monitor.js'
import { createVoicePriority } from './voice-priority.js'
import { canRetryDirect, watchInitialIce } from './ice-retry.js'
import { fetchIceServers } from '@/utils/ice-config'
import {
  classifyInboundMedia,
  classifyPeerState,
  classifyPermission,
  classifyWebSocketClose,
  insecureContext
} from '@/utils/connection-diagnostics'
import {
  SCREEN_SHARE_AUDIO,
  applyOpenMic,
  audioCaptureConstraints,
  createMicGeneration,
  isExplicitDevice,
  loadAudioProfile,
  loadMicPreference,
  micSwitchFailure,
  saveAudioProfile,
  saveMicPreference,
  selectMicrophone,
  settingsDeviceId,
  switchCapturingMic,
  trackAlreadySent
} from './mic-preference.js'
import { createSendChain } from './audio-chain.js'
import { interpretChatError, wireChat } from './chat-state.js'

// 屏幕共享画质档位。用同一组约束控制首次采集和共享中切档。设备/网络
// 不足时浏览器自动降级，不硬性强求。屏幕共享是主讲内容，所有观看者都要最大清晰度，
// 因此发布单条全分辨率层（不做 simulcast 降层）：SFU 跨层切换会令接收端解码器停摆
// （见 docs/collab/changes.md），且低层会让小字糊掉。detail 内容优先保分辨率、降帧率。
export const SCREEN_SHARE_PROFILES = {
  auto: { width: 1920, height: 1080, frameRate: 30, maxFrameRate: 30, contentHint: 'detail', degradationPreference: 'maintain-resolution', maxBitrate: 3_500_000 },
  clear: { width: 2560, height: 1600, frameRate: 30, maxFrameRate: 30, contentHint: 'detail', degradationPreference: 'maintain-resolution', maxBitrate: 8_000_000 },
  smooth: { width: 1920, height: 1080, frameRate: 30, maxFrameRate: 30, contentHint: 'motion', degradationPreference: 'maintain-resolution', maxBitrate: 4_000_000 }
}

function captureConstraints(p) {
  return {
    width: { ideal: p.width, max: p.width },
    height: { ideal: p.height, max: p.height },
    frameRate: { ideal: p.frameRate, max: p.maxFrameRate }
  }
}

function browserStorage() {
  try {
    if (typeof localStorage !== 'undefined' && localStorage) return localStorage
  } catch { /* private mode or a non-browser test */ }
  return { getItem: () => null, setItem() {}, removeItem() {} }
}

export class SFUClient {
  constructor(options = {}) {
    this.roomId = options.roomId
    this.name = options.name || 'Anonymous'
    this.ticket = options.ticket || ''
    this.refreshTicket = options.refreshTicket || null
    // 默认同源相对路径 /sfu/ws（dev 经 vite 代理到 SFU，prod 由反向代理承接）
    const proto = location.protocol === 'https:' ? 'wss' : 'ws'
    this.sfuUrl = options.sfuUrl || `${proto}://${location.host}/sfu/ws`

    this.ws = null
    this.pc = null
    this.localStream = null
    this.localPeerId = null
    this.remoteStreams = new Map()
    this.videoSender = null // 视频轨 sender（屏幕共享）
    this.audioSender = null // 音频轨 sender（主持式按需采集，获权不自动开麦）
    this.storage = options.storage || browserStorage()
    this._audioChain = options.audioChain || createSendChain()
    this._reopenOnUnmute = false
    this._micGen = createMicGeneration()
    this._bindMeter = options.bindMeter || null
    // 旧的 preferredMic 没有来源标记。进会时迁移一次：回到跟随默认，不把本次轨道写回去。
    try { loadMicPreference(this.storage) } catch { /* storage unavailable */ }
    this.screenShareProfile = SCREEN_SHARE_PROFILES.auto
    // 远端 description 设置之前收到的下行 ICE 候选先排队
    this.pendingCandidates = []

    this.onJoined = options.onJoined || (() => {})
    this.onLeft = options.onLeft || (() => {})
    this.onPeerJoined = options.onPeerJoined || (() => {})
    this.onPeerLeft = options.onPeerLeft || (() => {})
    this.onRemoteStream = options.onRemoteStream || (() => {})
    this.onError = options.onError || (() => {})
    this.onMessage = options.onMessage || (() => {})
    this.onBoard = options.onBoard || (() => {})
    this.onChatMessage = options.onChatMessage || (() => {})
    this.onChatResult = options.onChatResult || (() => {})
    this.onChatReceipt = options.onChatReceipt || (() => {})
    this.onRoster = options.onRoster || (() => {})
    this.chatVersion = 0
    this.skipIce = options.skipIce === true
    // Chat checks can stay on the signaling socket. Answering an early server
    // offer gathers ICE on the page thread and is not needed to exchange text.
    this.signalOnly = options.signalOnly === true
    this.onReconnecting = options.onReconnecting || (() => {})
    this.onMediaConnected = options.onMediaConnected || (() => {})
    this.onReconnected = options.onReconnected || (() => {})
    this.onReconnectFailed = options.onReconnectFailed || (() => {})
    this.onDiagnostic = options.onDiagnostic || (() => {})
    this.onMicPreference = options.onMicPreference || (() => {})
    // 业务侧预期音频发送者计数（在会 ∧ 已订阅 ∧ 未静音 ∧ 有发言权）。
    // 缺省回退到媒体态：remoteStreams 里有 live 音轨的 peer 数。
    this.audioEligible = options.audioEligible || (() => true)
    this.onProgress = options.onProgress || (() => {})
    this.voice = createVoicePriority()
    this.onAdapt = options.onAdapt || (() => {})
    this.expectedAudioSenders = options.expectedAudioSenders || null

    // 断线重连状态
    this._intentionalClose = false
    this._reconnectAttempts = 0
    this._maxReconnectAttempts = 5

    this.config = {
      iceServers: [
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: 'stun:stun1.l.google.com:19302' }
      ]
    }
  }

  async connect() {
    if (this._intentionalClose) {
      throw new Error('连接已关闭')
    }
    if (this._reconnectAttempts > 0) {
      if (!this.refreshTicket) {
        throw new Error('无法刷新入会凭证')
      }
      this.ticket = await this.refreshTicket()
    }
    if (this._intentionalClose) {
      throw new Error('连接已关闭')
    }
    if (!this.ticket) {
      throw new Error('缺少入会凭证')
    }
    const blocked = insecureContext()
    if (blocked) this.onDiagnostic(blocked)
    await this.ensureIceServers()
    if (this._intentionalClose) throw new Error('连接已关闭')
    return new Promise((resolve, reject) => {
      let settled = false
      let opened = false

      try {
        const url = `${this.sfuUrl}?ticket=${encodeURIComponent(this.ticket)}`
        const ws = new WebSocket(url)
        this.ws = ws
        const deadline = setTimeout(() => {
          if (this.ws !== ws || settled) return
          settled = true
          this.ws = null
          ws.close()
          reject(this.report(classifyWebSocketClose(null, opened), { throwBack: true }))
        }, 10000)
        this._signalDeadline = deadline

        ws.onopen = () => {
          opened = true
          console.log('SFU WebSocket connected')
        }

        ws.onmessage = async (event) => {
          if (this.ws !== ws) return
          try {
            const msg = JSON.parse(event.data)
            await this.handleMessage(msg, () => {
              clearTimeout(deadline)
              if (!settled) {
                settled = true
                resolve()
              }
            })
          } catch (e) {
            console.error('Failed to handle message:', e)
          }
        }

        ws.onerror = () => {
          if (this.ws !== ws || !settled) return
          this.report(classifyWebSocketClose(null, opened))
        }

        ws.onclose = (event) => {
          // A replaced socket belongs to the previous peer. Its close must
          // not start a second reconnect against the socket that replaced it.
          if (this.ws !== ws) return
          clearTimeout(deadline)
          console.log('SFU WebSocket closed')
          if (!settled) {
            settled = true
            reject(this.report(classifyWebSocketClose(event, opened), { throwBack: true }))
            return
          }
          this.onLeft()
          if (!this._intentionalClose) {
            this.scheduleReconnect()
          }
        }
      } catch (error) {
        reject(error)
      }
    })
  }

  async handleMessage(msg, onJoinedReceived = () => {}) {
    switch (msg.type) {
      case 'audio-progress':
        if (this.hasQuality && Array.isArray(msg.data)) {
          this._lastReport = performance.now()
          await this.sampleInboundMedia(msg.data)
        }
        break
      case 'joined':
        this.hasQuality = msg.data?.quality === 1
        this._lastReport = performance.now()
        this.checkAudio = createAudioProgressMonitor()
        this.localPeerId = msg.data.peer_id
        this.chatVersion = msg.data?.chat === 1 ? 1 : 0
        // Joining restores the roster, not ICE/DTLS. A missing answer can
        // leave a PC in "new" forever without an ICE failure event.
        if (!this.signalOnly && this.refreshTicket) {
          clearTimeout(this._mediaDeadline)
          this._mediaDeadline = setTimeout(() => {
            if (!this._everMediaConnected) this.scheduleReconnect()
          }, 15000)
        }
        this.onJoined(msg.data)
        onJoinedReceived()
        break

      case 'peer-joined':
        this.onPeerJoined(msg.data)
        this.onRoster({ type: 'joined', ...msg.data })
        break

      case 'peer-left':
        this.handlePeerLeft(msg.data)
        break

      case 'offer':
        // 服务端为新订阅 track 发起的重协商
        await this.handleOffer(msg.data)
        break

      case 'answer':
        await this.handleAnswer(msg.data)
        break

      case 'ice-candidate':
        await this.handleIceCandidate(msg.data)
        break

      case 'broadcast':
        this.onMessage(msg.from, msg.data)
        break

      case 'board':
        this.onBoard(msg.data)
        break

      case 'chat-message':
        this.onChatMessage(msg.data)
        break

      case 'chat-result':
        this.onChatResult(msg.data)
        break

      case 'chat-receipt':
        this.onChatReceipt(msg.data)
        break

      case 'layer-changed':
        // 服务端确认已切换转发层（协议 v1.1 回执）
        console.log('layer-changed:', msg.data?.publisher, '->', msg.data?.layer)
        break

      case 'error': {
        const message = msg.data?.message || 'SFU error'
        console.error('SFU server error:', message)
        this.onError(new Error(message))
        const failure = interpretChatError(message, 'direct')
        if (failure.status === 'unsupported') {
          this.chatVersion = 0
          this.onChatResult({ status: 'unsupported', scope: 'direct', fallback: 'none' })
        }
        break
      }

      default:
        console.log('Unknown message type:', msg.type)
    }
  }

  preference() {
    return loadMicPreference(this.storage)
  }

  audioProfile() {
    return loadAudioProfile(this.storage)
  }

  audioConstraints() {
    return audioCaptureConstraints(this.preference(), this.audioProfile())
  }

  captureTrack() {
    return this._audioChain.captureTrack() || this.localStream?.getAudioTracks?.().find((track) => track.readyState === 'live') || null
  }

  setSendGain(value) {
    this._audioChain.setGain(value)
  }

  setFeedbackTargets(notches) {
    return this._audioChain.setFeedback?.(notches) === true
  }

  async setAudioProfile(profile) {
    saveAudioProfile(this.storage, profile)
    const live = this.localStream?.getAudioTracks?.().find((track) => track.readyState === 'live')
    if (!live) return null
    return this._openAndInstall(this.audioConstraints(), { enabled: live.enabled !== false })
  }

  isCapturing() {
    return !!this.localStream?.getAudioTracks?.().some((track) => track.readyState === 'live' && track.enabled)
  }

  needsReopen() {
    return this._reopenOnUnmute
  }

  async initLocalStream(videoEnabled = false, audioEnabled = true) {
    try {
      const constraints = {
        audio: audioEnabled ? this.audioConstraints() : false,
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
      error.diagnostic = classifyPermission(error)
      throw error
    }
  }

  // 选择器和实际轨道分开。闭麦只记偏好；开麦时用同一套约束替换唯一音频 sender。
  get preferredMicId() {
    const pref = this.preference()
    return pref.mode === 'explicit' ? pref.deviceId : ''
  }
  get preferredMicLabel() {
    const pref = this.preference()
    return pref.mode === 'explicit' ? pref.label : ''
  }

  async switchMic(deviceId, label) {
    const choice = isExplicitDevice(deviceId)
      ? { mode: 'explicit', deviceId, label: String(label || '').replace(/（未连接）$/, '') }
      : { mode: 'default' }
    const capturing = this.isCapturing()
    const heldWhileMuted = !capturing && !!this.localStream?.getAudioTracks?.().some((track) => track.readyState === 'live')
    if (!capturing) {
      await selectMicrophone({
        storage: this.storage,
        capturing: false,
        choice,
        openTrack: async () => null
      })
      this._reopenOnUnmute = heldWhileMuted
      this.onMicPreference()
      return null
    }
    const oldTrack = this.localStream.getAudioTracks().find((track) => track.readyState === 'live')
    const requestedId = choice.mode === 'explicit' ? choice.deviceId : ''
    const token = this._micGen.issue()
    try {
      await switchCapturingMic({
        requestedId,
        wantedLabel: choice.label || '',
        oldTrack,
        sender: this._resolveAudioSender(),
        localStream: this.localStream,
        constraints: audioCaptureConstraints(choice, this.audioProfile()),
        token,
        isCurrent: (issued) => this._micGen.current(issued),
        open: (constraints) => this._openedTrack(constraints, oldTrack.enabled),
        bindMeter: (stream) => this._meterTrack(stream)
      })
      saveMicPreference(this.storage, choice)
      this._reopenOnUnmute = false
      this.onMicPreference()
      return this.localStream
    } catch (error) {
      this.onMicPreference()
      throw error
    }
  }

  async _openedTrack(constraints, enabled) {
    const stream = await this._getMicStream(constraints)
    const track = stream.getAudioTracks()[0]
    if (!track) {
      stream.getTracks().forEach((item) => item.stop())
      throw new Error('该输入设备没有音频轨道')
    }
    const profile = this.audioProfile()
    const send = await this._audioChain.prepare(track, profile)
    if (!send) {
      track.stop()
      throw new Error('该输入设备没有音频轨道')
    }
    send.enabled = enabled !== false
    this._audioChain.setMuted(enabled === false)
    return send
  }

  _meterTrack(stream) {
    if (!this._bindMeter) return stream?.getAudioTracks?.()[0] || null
    const bound = this._bindMeter(stream)
    return bound || null
  }

  async _getMicStream(constraints) {
    try {
      return await navigator.mediaDevices.getUserMedia({ audio: constraints, video: false })
    } catch (error) {
      error.diagnostic = classifyPermission(error)
      throw error
    }
  }

  _resolveAudioSender() {
    if (this.audioSender) return this.audioSender
    const found = this.pc?.getSenders().find((sender) => sender.track?.kind === 'audio')
    if (found) this.audioSender = found
    return this.audioSender || null
  }

  // 已有活轨时走 switchCapturingMic，避免 ideal 回退后把旧轨停掉。
  // 没有活轨时才新建 sender。返回的 deviceId 必须等于显式请求。
  async _openAndInstall(constraints, { enabled } = {}) {
    const old = this.localStream?.getAudioTracks?.().find((track) => track.readyState === 'live')
    const pref = this.preference()
    const requestedId = pref.mode === 'explicit' ? pref.deviceId : ''
    if (old) {
      const token = this._micGen.issue()
      await switchCapturingMic({
        requestedId,
        wantedLabel: pref.label || '',
        oldTrack: old,
        sender: this._resolveAudioSender(),
        localStream: this.localStream,
        constraints,
        token,
        isCurrent: (issued) => this._micGen.current(issued),
        open: (next) => this._openedTrack(next, enabled == null ? old.enabled : enabled),
        bindMeter: (stream) => this._meterTrack(stream)
      })
      this._audioChain.commit()
      return this.localStream
    }
    const token = this._micGen.issue()
    const opened = await this._getMicStream(constraints)
    if (!this._micGen.current(token)) {
      opened.getTracks().forEach((track) => track.stop())
      const stale = new Error('stale mic open')
      stale.code = 'mic_stale'
      throw stale
    }
    const raw = opened.getAudioTracks()[0]
    if (!raw) {
      opened.getTracks().forEach((track) => track.stop())
      throw new Error('该输入设备没有音频轨道')
    }
    if (requestedId && settingsDeviceId(raw) !== requestedId) {
      raw.stop()
      throw Object.assign(new Error(micSwitchFailure(pref.label || '', '')), { code: 'mic_mismatch' })
    }
    const send = await this._audioChain.prepare(raw, this.audioProfile())
    if (!this._micGen.current(token)) {
      this._audioChain.abandon()
      try { raw.stop() } catch { /* abandon already stopped a processed capture */ }
      const stale = new Error('stale mic open')
      stale.code = 'mic_stale'
      throw stale
    }
    send.enabled = enabled !== false
    this._audioChain.setMuted(enabled === false)
    if (!this.localStream) this.localStream = new MediaStream()
    try {
      const applied = await applyOpenMic({
        audioSender: this._resolveAudioSender(),
        pc: this.pc,
        localStream: this.localStream,
        open: async () => send,
        renegotiate: () => this.renegotiate(),
        publish: async () => {
          await this.publish()
          return this.audioSender
        }
      })
      if (!this._micGen.current(token)) throw Object.assign(new Error('stale mic open'), { code:'mic_stale' })
      this.audioSender = applied.audioSender || this.audioSender
      this._audioChain.commit()
    } catch (error) {
      this._audioChain.abandon()
      try { send.stop() } catch { /* already stopped */ }
      if (this.localStream?.getAudioTracks?.().includes(send)) this.localStream.removeTrack(send)
      if (!this.localStream?.getTracks?.().length) this.localStream = null
      throw error
    }
    const bound = this._meterTrack(this.localStream)
    if (this._bindMeter && bound !== send) {
      this._audioChain.release()
      try { send.stop() } catch { /* already stopped */ }
      if (this.localStream?.getAudioTracks().includes(send)) this.localStream.removeTrack(send)
      throw Object.assign(new Error(micSwitchFailure(pref.label || '', '')), { code: 'mic_mismatch' })
    }
    return this.localStream
  }

  // 重试、开麦、换麦共用 audioConstraints。已有 sender 只 replaceTrack；
  // 有连接但没有 sender 时加一条 sendonly；都没有才 publish。
  async retryMic() {
    this._reopenOnUnmute = false
    return this._openAndInstall(this.audioConstraints(), { enabled: null })
  }

  // 主持式：持有发言权后由用户主动开麦。getUserMedia → 复用 audioSender replaceTrack
  // （无 sender 则加轨重协商）。获权本身不会调用这里——授权不等于远程开麦。
  async enableMic() {
    this._reopenOnUnmute = false
    // 新建 sendonly 收发器，不用 addTrack：addTrack 会复用收听用的 inactive
    // 通道并翻转其方向，触发 SFU 服务端 offer 与本端相撞（glare），发送轨悬空
    // 发不出声音。独立 m-line 只发不收，收听通道保持不变。applyOpenMic 走这条路径。
    return this._openAndInstall(this.audioConstraints(), { enabled: true })
  }

  // 闭麦期间换过设备：取消静音时按当前偏好重开，仍是同一个 sender。
  async reopenMic() {
    const stream = await this._openAndInstall(this.audioConstraints(), { enabled: true })
    this._reopenOnUnmute = false
    return stream
  }

  // 主持式：关麦或发言权被撤销 → 停止采集并撤下发送轨，不保留 live 麦克风。
  async disableMic() {
    this._micGen.issue()
    this._audioChain.release()
    if (this.audioSender) {
      try { await this.audioSender.replaceTrack(null) } catch (_) {}
    }
    const t = this.localStream?.getAudioTracks?.()[0]
    if (t) {
      t.onended = null
      t.stop()
      this.localStream.removeTrack(t)
    }
  }

  createPeerConnection() {
    if (this.pc) {
      return this.pc
    }

    const eligible = this.refreshTicket && !this.skipIce && canRetryDirect(this.config)
    const direct = eligible && this._directIceNext
    this._directIceNext = false
    const pc = new RTCPeerConnection(direct ? { ...this.config, iceServers: [] } : this.config)
    this.pc = pc
    if (eligible && !this._directIceTried) {
      this._stopIceTrial = watchInitialIce(pc, () => {
        if (this.pc !== pc || this._intentionalClose || this._reconnecting ||
            this._reconnectTimer || this._everMediaConnected) return
        this._directIceTried = true
        this._directIceNext = true
        this.scheduleReconnect()
      })
    }

    pc.onicecandidate = (event) => {
      if (this.pc !== pc || this._intentionalClose) return
      if (event.candidate) {
        this.send({
          type: 'ice-candidate',
          data: {
            candidate: event.candidate
          }
        })
      }
    }

    pc.ontrack = (event) => {
      if (this.pc !== pc || this._intentionalClose) return
      // 服务器为每个转发 track 设置 streamID = 发布者 peerID
      const stream = event.streams[0]
      const peerId = stream?.id
      if (!peerId) {
        console.warn('Received track without stream id, cannot map to peer')
        return
      }
      this.remoteStreams.set(peerId, stream)
      this.onRemoteStream(peerId, stream)
    }

    const noteMedia = () => {
      if (this.pc !== pc || this._intentionalClose || this._reconnectTimer) return
      const ice = pc.iceConnectionState
      const connection = pc.connectionState
      // Peer connection "connected" means ICE and DTLS both finished.
      // ICE connected alone is not enough: DTLS can still fail after that.
      if (connection === 'connected' && (ice === 'connected' || ice === 'completed')) {
        const first = !this._everMediaConnected
        this._everMediaConnected = true
        clearTimeout(this._mediaDeadline)
        if (first) {
          const recovering = this._reconnectAttempts > 0
          this._reconnectAttempts = 0
          this.onMediaConnected()
          if (recovering) this.onReconnected()
        }
        if (direct) this._directIceNext = true
        clearTimeout(this._mediaGrace)
        this._mediaGrace = null
      }
      if (connection === 'connected' || ice === 'connected' || ice === 'completed') {
        this.armMediaWatch()
      }
      const found = classifyPeerState({
        ice,
        connection,
        everConnected: this._everMediaConnected
      })
      if (found?.code === 'dtls_failed' || found?.code === 'ice_failed') this.report(found)
      else if (found?.code === 'media_path_lost') this.onDiagnostic(found)
      const dead = ice === 'failed' || connection === 'failed'
      const quiet = ice === 'disconnected' || connection === 'disconnected'
      if (dead) {
        clearTimeout(this._mediaGrace)
        this._mediaGrace = null
        this.scheduleReconnect()
        return
      }
      if (quiet && this._everMediaConnected) {
        clearTimeout(this._mediaGrace)
        this._mediaGrace = setTimeout(() => {
          if (this.pc !== pc || this._intentionalClose) return
          const still = pc.iceConnectionState === 'disconnected'
            || pc.iceConnectionState === 'failed'
            || pc.connectionState === 'disconnected'
            || pc.connectionState === 'failed'
          if (still) this.scheduleReconnect()
        }, 3000)
      }
    }

    pc.oniceconnectionstatechange = () => noteMedia()

    pc.onconnectionstatechange = () => {
      console.log(`SFU connection state: ${pc.connectionState}`)
      noteMedia()
      if (this.pc === pc && pc.connectionState === 'closed') {
        this.remoteStreams.clear()
      }
    }

    return pc
  }

  // 初始发布：把本地 track 加入唯一 PC 并发送 offer。
  // 视频轨（屏幕共享）发布单条全分辨率层，SFU 直接转发，无跨层切换。
  async publish() {
    const pc = this.createPeerConnection()

    if (this.localStream) {
      const senders = pc.getSenders()
      for (const track of this.localStream.getTracks()) {
        if (trackAlreadySent(senders, track)) continue
        if (track.kind === 'video') {
          // 屏幕共享单条全分辨率层（不 simulcast 降层），见 replaceVideoTrack 说明。
          const transceiver = pc.addTransceiver(track, {
            direction: 'sendonly',
            streams: [this.localStream]
          })
          this.videoSender = transceiver.sender
          await this.applyScreenShareParams()
        } else {
          this.audioSender = pc.addTrack(track, this.localStream)
        }
      }
    }

    // 主持式默认收听：无本地轨时仍须给出含 m-line 的 offer——pion 拒绝无 ice-ufrag 的空
    // offer（SetRemoteDescription called with no ice-ufrag）。用 inactive 而非 recvonly：
    // recvonly 会让 SFU 答出一条无轨的 sendonly 通道，pion 的 negotiationneeded 反复空转
    // 刷服务端 offer，与本端后续开麦 offer 相撞（glare）致发送轨悬空。inactive 既满足
    // m-line 要求又不留空 sendonly；持有者发布时 SFU AddTrack 激活该通道推来媒体。
    if (pc.getTransceivers().length === 0) {
      pc.addTransceiver('audio', { direction: 'inactive' })
    }

    const offer = await pc.createOffer()
    await pc.setLocalDescription(offer)

    if (this.pc !== pc || this._intentionalClose) return
    this.send({
      type: 'offer',
      data: {
        sdp: pc.localDescription
      }
    })
  }

  // 协议 v1.1：请求切换某发布者的转发层（'q'|'h'|'f'）
  setLayer(publisherID, layer) {
    this.send({ type: 'set-layer', data: { publisher: publisherID, layer } })
  }

  async handleOffer(data) {
    if (this.signalOnly) return
    const pc = this.createPeerConnection()
    await pc.setRemoteDescription(new RTCSessionDescription(data.sdp))
    if (this.pc !== pc) return
    await this.flushPendingCandidates(pc)

    const answer = await pc.createAnswer()
    await pc.setLocalDescription(answer)

    if (this.pc !== pc || this._intentionalClose) return
    this.send({
      type: 'answer',
      data: {
        sdp: pc.localDescription
      }
    })
  }

  async handleAnswer(data) {
    const pc = this.pc
    if (!pc) return
    await pc.setRemoteDescription(new RTCSessionDescription(data.sdp))
    if (this.pc === pc) await this.flushPendingCandidates(pc)
  }

  async handleIceCandidate(data) {
    if (this.signalOnly) return
    const candidate = data.candidate
    if (!candidate) return

    if (this.pc && this.pc.remoteDescription) {
      await this.pc.addIceCandidate(new RTCIceCandidate(candidate))
    } else {
      this.pendingCandidates.push(candidate)
    }
  }

  async flushPendingCandidates(pc = this.pc) {
    while (pc && this.pc === pc && this.pendingCandidates.length > 0) {
      const candidate = this.pendingCandidates.shift()
      await this.pc.addIceCandidate(new RTCIceCandidate(candidate))
    }
  }

  handlePeerLeft(data) {
    const peerId = data.id || data
    this.remoteStreams.delete(peerId)
    this.onPeerLeft(peerId)
    if (data && typeof data === 'object') this.onRoster({ type: 'left', ...data })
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

  // sendChat never rewrites a private message as a room broadcast.
  // A server that does not advertise chat version 1 can still carry a public
  // message on the old broadcast path. That path has no acceptance receipt.
  sendChat(body) {
    if (body?.scope === 'direct' && this.chatVersion !== 1) {
      const failure = interpretChatError('unknown message type: chat', 'direct')
      return { ...failure, clientMessageId: body.clientMessageId, scope: 'direct' }
    }
    if (body?.legacy || (body?.scope !== 'direct' && this.chatVersion !== 1)) {
      this.broadcast('chat', { text: body.text, message: body.text })
      return { status: 'legacy', fallback: 'legacy-room', clientMessageId: body.clientMessageId, scope: 'room' }
    }
    const wire = wireChat(body)
    if (!wire) return { status: 'rejected', fallback: 'none', clientMessageId: body?.clientMessageId, scope: body?.scope }
    this.send(wire)
    return { status: 'sent', fallback: 'none', clientMessageId: body.clientMessageId, scope: body.scope }
  }

  sendChatAck(message) {
    if (this.chatVersion !== 1 || message?.scope !== 'direct') return
    this.send({
      type: 'chat-ack',
      data: {
        v: 1,
        clientMessageId: message.clientMessageId,
        senderParticipantId: message.senderParticipantId
      }
    })
  }

  toggleMute(muted) {
    this._audioChain.setMuted(!!muted)
    if (this.localStream) {
      this.localStream.getAudioTracks().forEach(track => {
        track.enabled = !muted
      })
    }
  }

  async disableVideo() {
    if (this.videoSender) {
      await this.videoSender.replaceTrack(null) // 保留 m-line，不再发帧
    }
    const t = this.localStream?.getVideoTracks()[0]
    if (t) {
      t.stop()
      this.localStream.removeTrack(t)
    }
  }

  // 客户端发起的重协商（等服务端进行中的 offer 落定，防 glare）
  async renegotiate() {
    const pc = this.createPeerConnection()
    for (let i = 0; i < 30 && pc.signalingState !== 'stable'; i++) {
      await new Promise(r => setTimeout(r, 100))
    }
    const check = () => {
      if (this.pc !== pc || this._intentionalClose || this._reconnectTimer) throw new Error('连接已替换')
    }
    check()
    const offer = await pc.createOffer()
    check()
    await pc.setLocalDescription(offer)
    check()
    this.send({ type: 'offer', data: { sdp: pc.localDescription } })
  }

  async replaceVideoTrack(track) {
    // 屏幕共享独立于麦克风：未开麦的主持式成员 localStream===null。必须先建一个真实
    // MediaStream 承载共享轨——否则 addTransceiver 的 streams:[null] 触发原生
    // "Failed to convert value to 'MediaStream'"，且共享轨无处挂载，disableVideo
    // 无法定位停止它（采集泄漏）。绝不为了共享而强开麦克风。
    if (!this.localStream) {
      this.localStream = new MediaStream()
    }
    const oldTrack = this.localStream.getVideoTracks()[0]
    if (oldTrack && oldTrack !== track) {
      this.localStream.removeTrack(oldTrack)
      oldTrack.stop()
    }
    if (!this.localStream.getVideoTracks().includes(track)) {
      this.localStream.addTrack(track)
    }

    if (this.videoSender) {
      await this.videoSender.replaceTrack(track)
      await this.applyScreenShareParams()
      return
    }
    const pc = this.createPeerConnection()
    const sender = pc.getSenders().find(s => s.track?.kind === 'video')
    if (sender) {
      this.videoSender = sender
      await sender.replaceTrack(track)
      await this.applyScreenShareParams()
    } else {
      // 纯音频入会后再开共享：无视频 sender，需加轨 + 重协商。屏幕共享发布单条
      // 全分辨率层（不 simulcast 降层），避免 SFU 跨层切换令接收端解码停摆。
      const transceiver = pc.addTransceiver(track, {
        direction: 'sendonly',
        streams: [this.localStream]
      })
      this.videoSender = transceiver.sender
      await this.applyScreenShareParams()
      await this.renegotiate()
    }
  }

  // 屏幕共享编码参数：detail 内容保分辨率降帧率，给全分辨率层稳定码率预算。
  async applyScreenShareParams(p = this.screenShareProfile) {
    if (!this.videoSender) return
    const params = this.videoSender.getParameters()
    params.degradationPreference = p.degradationPreference
    if (params.encodings && params.encodings.length) {
      params.encodings[0].maxBitrate = p.maxBitrate
      params.encodings[0].maxFramerate = p.maxFrameRate
    }
    try { await this.videoSender.setParameters(params) } catch (_) { /* 协商前 encodings 可能为空 */ }
  }

  // 提高编码上限不能恢复采集时已丢弃的像素和帧。复用获准的同一条轨，
  // 让浏览器从原始共享源重新采样，不重复弹出选择器。
  async setScreenShareProfile(key) {
    const p = SCREEN_SHARE_PROFILES[key]
    const track = this.videoSender?.track
    if (!p || !track || track.readyState !== 'live') return false
    if (this._adapting) await this._adapting
    await track.applyConstraints(captureConstraints(p))
    this.voice.reset()
    this.onAdapt(0)
    if (track !== this.videoSender?.track || track.readyState !== 'live') return false
    this.screenShareProfile = p
    try { track.contentHint = p.contentHint } catch (_) {}
    await this.applyScreenShareParams()
    return track === this.videoSender?.track && track.readyState === 'live'
  }

  // The user's preferred capture profile remains the recovery target.
  adaptShare(now, rows) {
    const sender = this.videoSender
    const track = sender?.track
    if (!track || track.readyState !== 'live' || this._adapting) return
    if (this._qualityTrack !== track) {
      this._qualityTrack = track
      this.voice.reset()
      this.onAdapt(0)
    }
    const next = this.voice.sample(now, rows, this.screenShareProfile)
    if (!next.changed) return
    this._adapting = (async () => {
      try {
        await track.applyConstraints(captureConstraints(next.profile))
      } catch { /* Limited browsers still accept a sender bitrate cap. */ }
      if (this.videoSender !== sender || sender.track !== track) return
      await this.applyScreenShareParams(next.profile)
      this.onAdapt(next.level)
    })().catch(() => this.voice.reset()).finally(() => { this._adapting = null })
  }

  async startScreenShare({ onEnded, profile = 'auto', publish = true } = {}) {
    let screenTrack = null
    try {
      const p = SCREEN_SHARE_PROFILES[profile] || SCREEN_SHARE_PROFILES.auto
      this.screenShareProfile = p
      const screenStream = await navigator.mediaDevices.getDisplayMedia({
        video: {
          cursor: 'always',
          displaySurface: 'monitor',
          ...captureConstraints(p)
        },
        audio: SCREEN_SHARE_AUDIO
      })

      screenTrack = screenStream.getVideoTracks()[0]
      // detail/text 提示编码器优先分辨率（静态文档/代码/PPT 小字清晰），motion 优先帧率。
      screenTrack.contentHint = p.contentHint
      // 采集一成功立即接线：原生停止栏可能在下方协商的异步窗口内触发 ended，
      // 晚接线会漏掉停止信号。结束策略由调用方（页面）唯一持有。
      if (onEnded) screenTrack.onended = () => onEnded()
      // publish=false：仅采集（保住 getDisplayMedia 的用户激活），发布交由调用方在
      // 自获授权之后做，避免在他人仍持有共享权时抢先发布造成重协商相撞。
      if (publish) await this.replaceVideoTrack(screenTrack)

      return screenStream
    } catch (error) {
      // 启动失败必须释放已采集的轨道：不留 live 采集，不恢复摄像头（无摄像头产品决策）
      if (screenTrack) {
        screenTrack.onended = null
        if (this.localStream?.getVideoTracks().includes(screenTrack)) {
          this.localStream.removeTrack(screenTrack)
        }
        if (this.videoSender?.track === screenTrack) {
          try { await this.videoSender.replaceTrack(null) } catch (_) {}
        }
        screenTrack.stop()
      }
      console.error('Screen share failed:', error)
      throw error
    }
  }

  async stopScreenShare() {
    // 无摄像头（产品决策）：共享结束即回到无视频发布状态，绝不请求摄像头
    await this.disableVideo()
  }

  // 意外断线 → 指数退避重连（重进房 = 新 peer，信令与媒体面随之重建）
  scheduleReconnect() {
    if (this._intentionalClose || this._reconnecting || this._reconnectTimer) return
    clearTimeout(this._mediaDeadline)
    if (this._reconnectAttempts >= this._maxReconnectAttempts) {
      const stage = this.ws?.readyState === WebSocket.OPEN ? 'media' : 'signaling'
      // Late answers from the exhausted attempt must not dismiss the retry UI.
      const pc = this.pc
      const ws = this.ws
      this.pc = null
      this.ws = null
      this.disarmMediaWatch()
      pc?.close()
      ws?.close()
      this.onReconnectFailed(stage)
      return
    }
    const delay = Math.min(1000 * 2 ** this._reconnectAttempts, 8000)
    this._micGen.issue()
    this._reconnectAttempts++
    this.onReconnecting(this._reconnectAttempts, delay)
    this._reconnectTimer = setTimeout(() => {
      this._reconnectTimer = null
      this.reconnect(false)
    }, delay)
  }

  async reconnect(manual = true) {
    if (this._intentionalClose || this._reconnecting) return
    if (manual) this._reconnectAttempts = 1
    clearTimeout(this._mediaDeadline)
    this._reconnecting = true
    clearTimeout(this._reconnectTimer)
    this._reconnectTimer = null
    clearTimeout(this._mediaGrace)
    this._mediaGrace = null
    this._iceReady = false
    this._everMediaConnected = false
    this._stopIceTrial?.()
    this._stopIceTrial = null
    this.disarmMediaWatch()
    const oldPc = this.pc
    const oldWs = this.ws
    // Drop the references before close, so the old socket's onclose cannot
    // schedule another reconnect while this one is still dialing.
    this.pc = null
    this.ws = null
    this.videoSender = null
    this.audioSender = null
    this.remoteStreams.clear()
    this.pendingCandidates = []
    try { oldPc?.close() } catch (_) {}
    try { oldWs?.close() } catch (_) {}

    let failed = false
    try {
      // connect 会在 joined 时触发页面 onJoined，由它完成 initLocalStream + publish，
      // 这里不要再 publish，否则双 offer 撞车
      await this.connect()
      if (this._intentionalClose) {
        this.pc?.close()
        this.ws?.close()
        return
      }
      if (this.signalOnly) {
        this._reconnectAttempts = 0
        this.onReconnected()
      }
    } catch (e) {
      console.error('Reconnect failed:', e)
      if ([401, 403].includes(e?.response?.status)) {
        this.onReconnectFailed('permission')
        return
      }
      failed = true
    } finally {
      this._reconnecting = false
    }
    if (failed && !this._intentionalClose) this.scheduleReconnect()
  }

  networkAvailable() {
    if (this._intentionalClose || this._reconnecting) return
    if (this._reconnectTimer) return this.reconnect(false)
    if (this.pc && ['disconnected','failed'].includes(this.pc.connectionState)) this.scheduleReconnect()
  }

  resumeAfterHandover() {
    this._intentionalClose = false
    if (this.ws?.readyState !== WebSocket.OPEN || this.pc?.connectionState !== 'connected') return false
    this.armMediaWatch()
    return true
  }

  suppressReconnect() {
    this._micGen.issue()
    clearTimeout(this._signalDeadline)
    clearTimeout(this._mediaDeadline)
    this._stopIceTrial?.()
    this._stopIceTrial = null
    this._intentionalClose = true
    this._reconnecting = false
    clearTimeout(this._reconnectTimer)
    this._reconnectTimer = null
    clearTimeout(this._mediaGrace)
    this._mediaGrace = null
    this.disarmMediaWatch()
  }

  report(found, options = {}) {
    if (!found) return null
    const error = new Error(found.title)
    error.diagnostic = found
    if (options.throwBack) return error
    if (found.fatal) this.onError(error)
    else this.onDiagnostic(found)
    return null
  }

  async ensureIceServers() {
    if (this._iceReady || this.skipIce) return
    this._iceReady = true
    try {
      const servers = await fetchIceServers()
      if (servers.length > 0) this.config = { iceServers: servers }
    } catch {
      this.onDiagnostic({
        code: 'ice_config',
        title: '没有拿到 TURN 配置',
        detail: '继续使用默认 STUN。受限网络里的媒体可能失败。',
        fatal: false
      })
    }
  }

  // 媒体观测：ICE 连通后每 2s 采样，预期发送者持续存在且满窗零包才报静默。
  // 预期归零（单人/全静音/无发言权）或媒体恢复时主动清除已报的 media_silent。
  armMediaWatch() {
    if (this._mediaWatch || !this.pc) return
    this._mediaWindow = null
    this._mediaWatch = setInterval(() => this.sampleInboundMedia(), this.hasQuality ? 1000 : 2000)
  }

  disarmMediaWatch() {
    clearInterval(this._mediaWatch)
    this.onProgress({ stalled: [], unknown: [] })
    this._lastReport = 0
    this.clearMediaSilent()
    this._mediaWatch = null
    this._mediaWindow = null
  }

  defaultExpectedAudioSenders() {
    let n = 0
    for (const stream of this.remoteStreams.values()) {
      if (stream.getAudioTracks().some(t => t.readyState === 'live')) n++
    }
    return n
  }

  async sampleInboundMedia(sources = null) {
    if (!this.pc || this._intentionalClose) return
    const ice = this.pc.iceConnectionState
    if (ice !== 'connected' && ice !== 'completed') {
      this._mediaWindow = null
      return
    }
    const pc = this.pc
    if (this.hasQuality && sources === null) {
      this.send({ type: 'audio-progress' })
      if (performance.now() - this._lastReport < 3000) return
      this.onProgress({stalled:[], unknown:[...this.remoteStreams.keys()]})
      if (!this.videoSender?.track) return
    }
    if (this.hasQuality || this.videoSender?.track) {
      if (this._sampling === pc) return
      this._sampling = pc
      try {
        const stats = await pc.getStats()
        if (pc !== this.pc || this._intentionalClose || this._reconnectTimer) return
        const now = performance.now()
        const rows = Array.from(stats.values())
        if (this.videoSender?.track && (!this._adaptAt || now - this._adaptAt >= 1800)) {
          this._adaptAt = now
          this.adaptShare(now, rows)
        }
        if (this.hasQuality) {
          if (sources) {
            // The negotiated browser track id can differ from the Pion local
            // track id. The SFU assigns the publisher's peer id as stream id.
            const mapped = sources.map(source => {
              const tracks = this.remoteStreams.get(source.peer)?.getAudioTracks().filter(t => t.readyState === 'live') || []
              return { ...source, receiver:tracks[0]?.id, ambiguous:tracks.length > 1 }
            })
            this.onProgress(this.checkAudio(now, mapped, rows, this.audioEligible))
          }
          return
        }
      } catch {
        if (this.hasQuality) {
          if (pc === this.pc) this.onProgress({stalled:[],unknown:[...this.remoteStreams.keys()]})
          return
        }
      } finally {
        if (this._sampling === pc) this._sampling = null
      }
    }
    let expected
    try {
      expected = this.expectedAudioSenders ? this.expectedAudioSenders() : this.defaultExpectedAudioSenders()
    } catch {
      return
    }
    if (!(expected > 0)) {
      this._mediaWindow = null
      this.clearMediaSilent()
      return
    }
    let packets = 0
    try {
      const stats = await this.pc.getStats()
      if (pc !== this.pc || this._intentionalClose) return
      stats.forEach(row => {
        if (row.type === 'inbound-rtp' && row.kind === 'audio') packets += row.packetsReceived || 0
      })
    } catch {
      // Stats are a hint. A thrown getter must not end the meeting.
      return
    }
    const now = Date.now()
    if (!this._mediaWindow || packets < this._mediaWindow.packets) {
      this._mediaWindow = { since: now, packets }
      return
    }
    const delta = packets - this._mediaWindow.packets
    if (this._mediaSilentReported && delta > 0) this.clearMediaSilent()
    const found = classifyInboundMedia({
      ice,
      expectedAudioSenders: expected,
      inboundAudioPackets: delta,
      elapsedMs: now - this._mediaWindow.since
    })
    if (found) {
      this._mediaSilentReported = true
      this.report(found)
      return
    }
    if (now - this._mediaWindow.since >= 10000) {
      this._mediaWindow = { since: now, packets }
    }
  }

  clearMediaSilent() {
    if (!this._mediaSilentReported) return
    this._mediaSilentReported = false
    this.onDiagnostic(null)
  }

  disconnect() {
    this.suppressReconnect()
    this._audioChain.release()
    this.send({ type: 'leave' })

    if (this.pc) {
      this.pc.close()
      this.pc = null
    }
    this.remoteStreams.clear()
    this.pendingCandidates = []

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
