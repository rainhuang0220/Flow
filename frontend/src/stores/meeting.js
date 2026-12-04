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

  async function createRoom(roomName, password, maxParticipants = 50) {
    const response = await api.post('/meeting/create', {
      roomName,
      password,
      maxParticipants
    })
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
    const response = await api.post('/meeting/ticket', { roomId })
    if (response.data.code === 200) {
      return response.data.data
    }
    throw new Error(response.data.message)
  }

  async function joinRoom(roomId, guestName = null, password = null) {
    const response = await api.post('/meeting/join', {
      roomId,
      guestName,
      password // 私密会议凭密码加入（公开会议为 null，后端跳过校验）
    })
    if (response.data.code === 200) {
      return response.data.data
    }
    throw new Error(response.data.message)
  }

  async function leaveMeeting(participantId) {
    if (participantId) {
      await api.post('/meeting/leave', { participantId })
    }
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
    getMyMeetings,
    reissueTicket,
    joinRoom,
    leaveMeeting,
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
