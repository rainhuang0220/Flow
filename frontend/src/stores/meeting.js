import { guestSession } from '@/utils/guest-session'
import { waitForApproval } from '@/utils/waiting-room'
import { deviceHeaders } from '@/devices/link'
import { defineStore } from 'pinia'
import { ref } from 'vue'
import { api } from './auth'

export const useMeetingStore = defineStore('meeting', () => {
  const currentRoom = ref(null)
  const participants = ref([])
  const isConnected = ref(false)
  const isMuted = ref(false)
  const isScreenSharing = ref(false)
  const localStream = ref(null)
  const remoteStreams = ref({})
  const transcriptions = ref([])
  const isRecording = ref(false)

  async function createRoom(roomName, password, maxParticipants = 20, mode = 'open', scheduledAt = null, waitingRoom = false) {
    const response = await api.post('/meeting/create', {
      roomName,
      password,
      maxParticipants,
      mode,
      ...(waitingRoom ? { waitingRoom } : {}),
      ...(scheduledAt != null ? { scheduledAt } : {})
    })
    if (response.data.code === 200) {
      return response.data.data
    }
    throw new Error(response.data.message)
  }

  // 主持式会议发言权/共享权快照（docs/product/floor-control.md）。open 房间也可读。
  async function getFloor(roomId) {
    const response = await api.get(`/meeting/${roomId}/floor`)
    if (response.data.code === 200) {
      return response.data.data
    }
    throw new Error(response.data.message)
  }

  // 发言权/共享权变更：subpath 如 floor/hand、floor/grant、screen/yield。
  // 响应 data 都是最新快照；动作方可直接信任本次 HTTP 返回。
  async function floorPost(roomId, subpath, body) {
    const response = await api.post(`/meeting/${roomId}/${subpath}`, body ?? {})
    if (response.data.code === 200) {
      return response.data.data
    }
    throw new Error(response.data.message)
  }

  // 后端参会者名单（participantId → displayName/state），用于解析持有者姓名。
  async function getParticipants(roomId) {
    if (guestSession) return []
    const response = await api.get(`/meeting/participants/${roomId}`)
    if (response.data.code === 200) {
      return response.data.data
    }
    throw new Error(response.data.message)
  }

  // 运行时切换模式（自由讨论 open / 主持会议 hosted）。服务端 c1124e0 已落地，
  // 契约见 docs/product/floor-control.md。动作方信任 HTTP 快照；服务端拒绝
  // （403 非主持人 / 409 自由讨论容量上限）时如实 surfaced，模式不变、不新建房间。
  async function setRoomMode(roomId, mode) {
    const response = await api.post(`/meeting/${roomId}/mode`, { mode })
    if (response.data.code === 200) {
      return response.data.data
    }
    throw new Error(response.data.message)
  }

  async function getRoom(roomId) {
    const response = await api.get(`/meeting/room/${roomId}`)
    if (response.data.code === 200) {
      return response.data.data
    }
    throw new Error(response.data.message)
  }

  async function getMyMeetings(page = 1, size = 10, status = null, sort = 'desc') {
    const params = { page, size, sort }
    if (status !== null && status !== undefined && status !== '') {
      params.status = status
    }
    const response = await api.get('/meeting/mine', { params })
    if (response.data.code === 200) {
      return response.data.data
    }
    throw new Error(response.data.message)
  }

  async function reissueTicket(roomId) {
    const response = await api.post('/meeting/ticket', { roomId }, { headers:deviceHeaders })
    if (response.data.code === 200) {
      return response.data.data
    }
    throw new Error(response.data.message)
  }

  async function joinRoom(roomId, guestName = null, password = null) {
    const attempt = () => api.post('/meeting/join', {roomId,guestName,password}, {headers:deviceHeaders})
    const response = await attempt().catch(async error => {
      if (error.response?.status !== 428) throw error
      await waitForApproval(roomId, api)
      return attempt()
    })
    if (response.data.code === 200) {
      return response.data.data
    }
    throw new Error(response.data.message)
  }

  async function leaveMeeting(participantId) {
    if (participantId) {
      await api.post('/meeting/leave', { participantId }, { headers:deviceHeaders })
    }
  }

  async function cancelSchedule(roomId) {
    await api.post(`/meeting/${roomId}/cancel-schedule`)
  }

  async function endMeeting(roomId) {
    await api.post(`/meeting/end/${roomId}`)
  }

  async function getTranscriptions(roomId) {
    const response = await api.get(`/transcription/room/${roomId}`)
    if (response.data.code === 200) {
      transcriptions.value = response.data.data
      return response.data.data
    }
    return []
  }

  function setLocalStream(stream) {
    localStream.value = stream
  }

  function addRemoteStream(userId, stream) {
    remoteStreams.value[userId] = stream
  }

  function removeRemoteStream(userId) {
    delete remoteStreams.value[userId]
  }

  function addParticipant(participant) {
    if (!participants.value.find(p => p.userId === participant.userId)) {
      participants.value.push(participant)
    }
  }

  function removeParticipant(userId) {
    participants.value = participants.value.filter(p => p.userId !== userId)
    removeRemoteStream(userId)
  }

  function updateParticipant(userId, data) {
    const index = participants.value.findIndex(p => p.userId === userId)
    if (index !== -1) {
      participants.value[index] = { ...participants.value[index], ...data }
    }
  }

  function addTranscription(text, speaker) {
    transcriptions.value.push({
      id: Date.now(),
      text,
      speaker,
      timestamp: new Date().toLocaleTimeString()
    })
  }

  function reset() {
    currentRoom.value = null
    participants.value = []
    isConnected.value = false
    isMuted.value = false
    isScreenSharing.value = false
    localStream.value = null
    remoteStreams.value = {}
    transcriptions.value = []
    isRecording.value = false
  }

  return {
    currentRoom,
    participants,
    isConnected,
    isMuted,
    isScreenSharing,
    localStream,
    remoteStreams,
    transcriptions,
    isRecording,
    createRoom,
    getRoom,
    getFloor,
    floorPost,
    getParticipants,
    setRoomMode,
    getMyMeetings,
    reissueTicket,
    joinRoom,
    leaveMeeting,
    cancelSchedule,
    endMeeting,
    getTranscriptions,
    setLocalStream,
    addRemoteStream,
    removeRemoteStream,
    addParticipant,
    removeParticipant,
    updateParticipant,
    addTranscription,
    reset
  }
})
