import { createApp, h, ref, onMounted } from 'vue'
import ChatPanel from './components/ChatPanel.vue'
import { SFUClient } from './utils/sfu-client.js'
import './styles/global.css'
import './chat-harness.css'

const params = new URLSearchParams(location.search)
const pid = Number(params.get('pid') || 0)
const ticket = params.get('ticket') || ''
const sfuUrl = params.get('sfu') || ''
const preset = (params.get('members') || '').split(',').filter(Boolean).map((item) => {
  const splitAt = item.indexOf(':')
  const id = Number(item.slice(0, splitAt))
  const name = decodeURIComponent(item.slice(splitAt + 1) || item)
  return { participantId: id, name, present: true }
}).filter((member) => member.participantId && member.participantId !== pid)

createApp({
  setup() {
    const members = ref(preset)
    const supported = ref(false)
    const ready = ref(false)
    const failed = ref('')
    let panelApi = null
    let client = null

    function upsert(participantId, name, present) {
      const id = Number(participantId)
      if (!id || id === pid) return
      const index = members.value.findIndex((member) => Number(member.participantId) === id)
      if (index === -1) {
        members.value = [...members.value, { participantId: id, name: name || '参会者', present }]
        return
      }
      const next = members.value.slice()
      next[index] = { ...next[index], name: name || next[index].name, present }
      members.value = next
    }

    function onSend(payload) {
      const result = client?.sendChat(payload)
      if (result && result.status !== 'sent') panelApi?.result({ ...result, scope: payload.scope })
    }

    function onAck(payload) {
      client?.sendChatAck(payload)
    }

    onMounted(() => {
      if (!ticket || !sfuUrl) {
        ready.value = true
        return
      }
      client = new SFUClient({
        roomId: params.get('room') || '',
        name: params.get('name') || '参会者',
        ticket,
        sfuUrl,
        skipIce: true,
        signalOnly: true,
        onJoined(data) {
          supported.value = data?.chat === 1
          for (const person of data?.participants || []) upsert(person.participantId, person.name, true)
          ready.value = true
        },
        onRoster(event) {
          upsert(event.participantId, event.name, event.type !== 'left')
        },
        onChatMessage(data) {
          panelApi?.receive(data)
        },
        onChatResult(data) {
          if (data?.status === 'unsupported') supported.value = false
          panelApi?.result(data)
        },
        onChatReceipt(data) {
          panelApi?.receipt(data)
        },
        onMessage(from, data) {
          if (data?.type === 'chat') panelApi?.legacy({ text: data.text, message: data.message, fromPeerId: from })
        },
        onError(error) {
          failed.value = error?.message || '连接失败'
        }
      })
      window.__flowChat = {
        client,
        members,
        get panel() { return panelApi }
      }
      client.connect().catch((error) => {
        failed.value = error?.message || '连接失败'
        ready.value = true
      })
    })

    return () => h('div', {
      class: 'chat-shell',
      'data-ready': ready.value ? '1' : '0',
      'data-error': failed.value
    }, [
      h('main', { class: 'chat-stage' }, [h('p', { class: 'chat-stage-label' }, params.get('name') || '会中')]),
      h('aside', { class: 'chat-side', 'aria-label': '会议侧栏' }, [
        h(ChatPanel, {
          ref: (value) => { panelApi = value },
          members: members.value,
          selfParticipantId: pid,
          supported: supported.value,
          onSend,
          onAck
        })
      ])
    ])
  }
}).mount('#app')
