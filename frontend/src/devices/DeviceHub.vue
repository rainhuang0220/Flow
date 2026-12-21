<template>
  <section class="devices" v-if="enabled">
    <h3>多设备参会</h3>
    <p>用同一账号在另一台设备打开首页的「连接设备」。可看共享、批注、接听或接管整场会议。</p>
    <button type="button" v-if="!pairing && !moving && list.length < 2" @click="pair" :disabled="!ready">连接其他设备</button>
    <p v-if="pairing">配对码 <strong>{{ code || '准备中…' }}</strong> <span v-if="code">90 秒内有效，请勿转发</span>
      <button type="button" @click="cancel">取消</button></p>
    <p v-for="entry in list" :key="entry.id">设备 {{entry.id}} · {{ entry.audio ? '使用会议音频' : '仅观看' }}
      <button v-if="entry.audio" type="button" @click="release">收回音频</button>
      <button type="button" @click="remove(entry.id)" :disabled="moving">断开</button></p>
    <p role="status" v-if="notice">{{ notice }}</p>
  </section>
  <p v-else-if="ready" class="devices">本次会议仅支持单设备。换设备前请先离会，再用会议号加入。</p>
</template>
<script setup>
import { onBeforeUnmount, ref, watch } from 'vue'
import { bridge, describe, send, exchange, createMix } from './link'

const props = defineProps({
  enabled: Boolean, ready: Boolean, room: String, peer: String, source: Object, canTalk: Boolean,
  canListen: Boolean, canDraw: Boolean,
  streams: Function, silence: Function, input: Function, ink: Function, handover: Function
})
const emit = defineEmits(['audio'])
const pairing = ref(false)
const moving = ref(false)
const notice = ref('')
const code = ref('')
const list = ref([])
const links = new Map()
let seq = 0, revision = 0, candidate, active, mix, disposed = false
let operation = Promise.resolve()
function show() {
  list.value = [...links.values()].map(item => ({ id: item.id, audio: item === active }))
}
function enqueue(task) {
  operation = operation.then(task).catch(e => { notice.value = e.message || '音频切换失败' })
  return operation
}
function cancel() {
  revision++
  const pending = code.value
  if (pending) exchange('cancel', {code:pending}).catch(() => {})
  code.value = ''
  pairing.value = false
  if (candidate) destroy(candidate)
  candidate = null
  if (!links.size) { mix?.close(); mix = null }
}
function destroy(entry) {
  clearInterval(entry.timer)
  clearTimeout(entry.timeout)
  entry.channel.onclose = null
  entry.channel.close()
  entry.pc.close()
}
function remove(id) {
  const entry = links.get(id)
  if (!entry) return
  links.delete(id)
  if (active === entry) release()
  destroy(entry)
  if (!links.size && !candidate) { mix?.close(); mix = null }
  show()
}
async function pair() {
  if (pairing.value || moving.value || links.size >= 2 || !props.ready) return
  const version = ++revision
  pairing.value = true
  notice.value = ''
  try {
    mix ??= createMix()
    await mix.resume()
    const pc = await bridge()
    if (revision !== version) return pc.close()
    const channel = pc.createDataChannel('flow-device-v1')
    const audio = pc.addTransceiver('audio', {direction:'sendrecv'})
    const video = pc.addTransceiver('video', {direction:'sendonly'})
    const entry = candidate = {id: ++seq, pc, channel, audio, video, source:null}
    channel.onopen = () => {
      if (revision !== version || disposed) return destroy(entry)
      links.set(entry.id, entry)
      pairing.value = false
      candidate = null
      code.value = ''
      clearTimeout(entry.timeout)
      show()
      sync(entry)
      entry.timer = setInterval(() => sync(entry), 500)
    }
    channel.onclose = () => remove(entry.id)
    pc.onconnectionstatechange = () => {
      if (['failed','disconnected'].includes(pc.connectionState)) remove(entry.id)
    }
    channel.onmessage = event => {
      if (!links.has(entry.id) || !props.ready || moving.value || event.data.length > 32000) return
      const { type, data } = JSON.parse(event.data)
      if (type === 'transfer') return transfer(entry, data)
      if (type === 'audio') return grant(entry)
      if (type === 'ink' && props.canDraw && entry.source && data?.source === entry.source.id) {
        if (['anno-start','anno-points','anno-end'].includes(data.type)) props.ink(data.type, data.payload, entry)
      }
      if (entry !== active) return
      if (type === 'release') release()
      if (type === 'mic') enqueue(async () => {
        if (entry !== active) return
        let enabled = false
        try {
          const input = mix?.input(data && props.canTalk ? audio.receiver.track : null, () => {
            if (entry !== active) return
            notice.value = '无法接收副设备的声音，请重新接听后再开麦。'
            release()
          })
          enabled = await props.input(input)
        } finally {
          if (!enabled) mix?.clearInput()
          send(channel, 'mic', !!enabled)
        }
      })
    }
    const sdp = await describe(pc, await pc.createOffer())
    if (revision !== version) return
    const reply = await exchange('offer', {room:props.room,sdp})
    if (revision !== version) return
    code.value = reply.code
    entry.timeout = setTimeout(() => { cancel(); notice.value = '配对超时，请重试' }, 90000)
    while (revision === version && candidate === entry) {
      await new Promise(resolve => setTimeout(resolve,1000))
      if (revision !== version) return
      const answer = await exchange('poll', {code:reply.code})
      if (!answer.sdp) continue
      code.value = ''
      await pc.setRemoteDescription({type:'answer',sdp:answer.sdp})
      break
    }
  } catch (e) {
    if (revision === version) { cancel(); notice.value = e.message || '设备连接失败' }
  }
}
function sync(entry) {
  const source = props.ready ? props.source?.getVideoTracks().find(t => t.readyState === 'live') || null : null
  if (source !== entry.source) {
    entry.source = source
    entry.video.sender.replaceTrack(source).catch(() => remove(entry.id))
  }
  if (active === entry) mix?.sync(props.streams())
  send(entry.channel, 'state', {source:source?.id,peer:props.peer,canTalk:props.canTalk,
    canDraw:props.canDraw,canListen:props.canListen,room:props.room})
}
function release() {
  return enqueue(async () => {
    if (!active) return
    const entry = active
    active = null
    mix?.clearInput()
    send(entry.channel, 'audio', false)
    await entry.audio.sender.replaceTrack(null).catch(() => {})
    mix?.sync([])
    try { await props.input(null) } finally {
      emit('audio', false)
      show()
    }
  })
}
function grant(entry) {
  enqueue(async () => {
    if (active || !links.has(entry.id) || !props.ready || !props.canListen || moving.value) {
      send(entry.channel, 'busy')
      return
    }
    emit('audio', true)
    try {
      await props.silence()
      if (!links.has(entry.id) || !props.ready || !props.canListen || !mix) throw new Error('设备连接已断开')
      mix.sync(props.streams())
      await entry.audio.sender.replaceTrack(mix.track)
      if (!links.has(entry.id) || !props.ready || !props.canListen || moving.value) {
        await entry.audio.sender.replaceTrack(null)
        throw new Error('音频切换已取消')
      }
      active = entry
      show()
      send(entry.channel, 'audio', true)
    } catch (e) {
      emit('audio', false)
      send(entry.channel, 'busy')
      throw e
    }
  })
}
async function transfer(entry, next) {
  if (moving.value || !props.ready) return
  moving.value = true
  notice.value = '正在交接，等待新设备连接…'
  cancel()
  try {
    // Lock local capture before the first asynchronous step; a double click
    // must not reopen a microphone while the transfer request is in flight.
    props.handover('start')
    await release()
    await props.silence()
    if (!links.has(entry.id) || !props.ready || disposed) throw new Error('设备连接已断开')
    await exchange('transfer', { room: props.room, next })
    if (disposed) return
    send(entry.channel, 'transfer', props.room)
    const deadline = Date.now() + 30000
    while (!disposed) {
      await new Promise(resolve => setTimeout(resolve, 1200))
      if (disposed) return
      let result
      try {
        result = await exchange('status', { room:props.room })
      } catch (e) {
        // Never reconnect with an obsolete ticket on a single lost status response.
        if (!e.response || e.response.status >= 500) {
          if (Date.now() > deadline) notice.value = '无法确认接管结果，正在重试。请保持此页打开。'
          continue
        }
        throw e
      }
      if (result.state === 'pending') continue
      props.handover(result.state)
      notice.value = result.state === 'primary' ? '交接未完成，已恢复本机' : '会议已转移'
      break
    }
  } catch (e) {
    notice.value = e.message || '交接失败'
    props.handover('error')
  } finally { moving.value = false }
}
watch(() => props.ready, ready => {
  if (ready || moving.value) return
  cancel()
  for (const id of [...links.keys()]) remove(id)
}, {flush:'sync'})
watch(() => props.canTalk, value => {
  if (!value && active) {
    mix?.clearInput()
    send(active.channel,'mic',false)
    enqueue(() => props.input(null))
  }
})
watch(() => props.canListen, value => { if (!value) release() }, {flush:'sync'})
function relay(data, except) {
  for (const entry of links.values()) if (entry !== except) send(entry.channel,'ink',data)
}
defineExpose({ relay, release })
onBeforeUnmount(() => {
  disposed = true
  cancel()
  for (const id of [...links.keys()]) remove(id)
})
</script>
<style scoped>
.devices { padding: 14px 0; font-size: 13px; border-bottom: 1px solid #8883; line-height: 1.6 }
.devices h3 { font-size: 14px; margin: 0 0 6px }
.devices p { margin: 6px 0; overflow-wrap: anywhere }
.devices button { border:1px solid #64748b55; background:transparent; border-radius:8px; padding:6px 12px; cursor:pointer; color:inherit }
.devices strong { font-size: 18px; letter-spacing:2px; font-variant-numeric:tabular-nums }
</style>
