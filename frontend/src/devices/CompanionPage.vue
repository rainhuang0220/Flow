<template>
  <main class="companion">
    <header><b>FLOW · 连接设备</b><router-link to="/">返回首页</router-link></header>
    <section v-show="!connected" class="join">
      <h1>接入正在进行的会议</h1>
      <p v-if="!canPair">此浏览器不支持设备接力，请返回首页使用会议号单端入会。</p>
      <p v-else>在主设备点「设置 → 通用 → 连接其他设备」，然后输入配对码。两台设备须登录同一个账号。</p>
      <form v-if="canPair" @submit.prevent="pair">
        <input aria-label="配对码" v-model="code" inputmode="numeric" autocomplete="off" maxlength="8" pattern="[0-9]{8}" placeholder="8 位配对码" required>
        <button class="primary" :disabled="busy">连接</button>
      </form>
    </section>
    <section v-show="connected" class="meeting">
      <h2>会议 {{ room }} · {{ audio ? '本机接听' : '仅观看' }}</h2>
      <div class="screen">
        <video ref="video" muted autoplay playsinline v-show="source"></video>
        <p v-if="!source">等待主设备传来共享画面</p>
        <AnnotationLayer v-if="source" :active="drawing" :session="ink" :broadcast="draw"
          :owner-id="peer" :allow-clear="false" :allow-undo="false" @done="drawing = false" />
      </div>
      <audio ref="player" playsinline></audio>
      <nav>
        <button v-if="source && canDraw" :aria-pressed="drawing" @click="drawing = !drawing">批注</button>
        <button v-if="!audio" :disabled="!canListen" @click="requestAudio">{{ canListen ? '本机接听' : '主设备仅观看' }}</button>
        <button v-if="audio" @click="release">断开音频</button>
        <button v-if="audio && blocked" @click="play">恢复播放</button>
        <button v-if="audio" :disabled="!canTalk" @click="toggleMic">{{ micOn ? '闭麦' : canTalk ? '开麦' : '等待发言权' }}</button>
        <button class="primary" @click="confirming = true" :disabled="busy">接管会议</button>
        <button @click="close">断开设备</button>
      </nav>
      <div v-if="confirming" class="confirm">
        在此设备继续会议？原设备会退出，共享会停止，新设备默认关闭麦克风和扬声器。
        <button class="primary" @click="takeover">确认接管</button>
        <button @click="confirming = false">取消</button>
      </div>
    </section>
    <p role="status" v-if="notice">{{ notice }}</p>
  </main>
</template>
<script setup>
import { onBeforeUnmount, ref, shallowRef } from 'vue'
import { useRouter } from 'vue-router'
import { bridge, canPair, describe, send, exchange, device, acceptTransfer } from './link'
import AnnotationLayer from '@/components/AnnotationLayer.vue'
import { createAnnotationSession } from '@/utils/annotation-session'

const router = useRouter()
const code = ref(''), room = ref(''), notice = ref(''), busy = ref(false)
const connected = ref(false), audio = ref(false), micOn = ref(false), canTalk = ref(false)
const canDraw = ref(false), canListen = ref(false)
const video = ref(null), player = ref(null), blocked = ref(false), confirming = ref(false)
const drawing = ref(false), source = ref(''), peer = ref('me')
const ink = shallowRef(createAnnotationSession())
let pc, channel, mic, timer, generation = 0, micEpoch = 0

function draw(type,payload) {
  send(channel, 'ink', {type,payload,source:source.value})
}
async function play() {
  if (!audio.value || !player.value) return
  try { await player.value.play(); blocked.value = false } catch { blocked.value = true }
}
function requestAudio() {
  notice.value = ''
  send(channel, 'audio')
}
function stopMic() {
  micEpoch++
  micOn.value = false
  mic?.stop()
  mic = null
  pc?.getTransceivers().find(t => t.receiver.track.kind === 'audio')?.sender.replaceTrack(null).catch(() => {})
}
function release() {
  stopMic()
  player.value?.pause()
  if (audio.value) send(channel, 'release')
  audio.value = false
  blocked.value = false
}
function outputChanged() {
  if (!audio.value) return
  release()
  notice.value = '音频设备发生变化，已暂停接听并闭麦。请确认输出设备后重新接听。'
}
async function toggleMic() {
  if (mic || micOn.value) { stopMic(); send(channel,'mic',false); return }
  const epoch = ++micEpoch
  try {
    const stream = await navigator.mediaDevices.getUserMedia({audio:true,video:false})
    const track = stream.getAudioTracks()[0]
    if (epoch !== micEpoch || !canTalk.value || !audio.value) return track.stop()
    mic = track
    track.onended = () => { stopMic(); send(channel,'mic',false) }
    await pc.getTransceivers().find(t => t.receiver.track.kind === 'audio').sender.replaceTrack(track)
    if (epoch === micEpoch) send(channel,'mic',true)
  } catch {
    stopMic()
    notice.value = '无法打开麦克风，请检查权限和设备'
  }
}
function takeover() {
  confirming.value = false
  busy.value = true
  release()
  send(channel, 'transfer', device)
  notice.value = '正在切换设备…'
  timer = setTimeout(() => { busy.value = false; notice.value = '交接超时，请查看主设备' }, 15000)
}
function receive({data: raw}) {
  const {type,data} = JSON.parse(raw)
  if (type === 'state') {
    if (source.value !== data.source) {
      source.value = data.source
      ink.value = createAnnotationSession()
      drawing.value = false
    }
    peer.value = data.peer
    canTalk.value = data.canTalk
    canListen.value = data.canListen
    canDraw.value = data.canDraw
    if (!canDraw.value) drawing.value = false
    if (!canListen.value && audio.value) release()
    if (!canTalk.value && mic) stopMic()
  } else if (type === 'ink') {
    ink.value.receive(data.stroke, data.from)
  } else if (type === 'audio') {
    if (!data) release()
    else if (canListen.value) { audio.value = true; play() }
  } else if (type === 'mic') {
    if (!data) stopMic()
    else micOn.value = !!mic && audio.value
  } else if (type === 'busy') {
    notice.value = '音频已由其他设备接听，或主设备正在切换。请先断开原设备音频。'
  } else if (type === 'transfer' && busy.value && data === room.value) {
    acceptTransfer(data)
    router.replace('/meeting/' + data)
  }
}
function close() {
  generation++
  clearTimeout(timer)
  release()
  if (channel) {
    channel.onmessage = null
    channel.onclose = null
    channel.close()
  }
  channel = null
  pc?.close()
  pc = null
  if (video.value) video.value.srcObject = null
  if (player.value) player.value.srcObject = null
  connected.value = busy.value = confirming.value = false
  canListen.value = canDraw.value = canTalk.value = drawing.value = false
  source.value = ''
  notice.value = '设备已断开'
}
async function pair() {
  if (busy.value) return
  busy.value = true
  notice.value = '正在建立设备连接…'
  const version = ++generation
  timer = setTimeout(close, 25000)
  try {
    const result = await exchange('read', {code:code.value})
    if (version !== generation) return
    room.value = result.room
    const connection = await bridge()
    if (version !== generation) return connection.close()
    pc = connection
    pc.ondatachannel = ({channel: link}) => {
      if (version !== generation || link.label !== 'flow-device-v1') return link.close()
      channel = link
      channel.onmessage = receive
      channel.onclose = close
      clearTimeout(timer)
      connected.value = true
      busy.value = false
      notice.value = '已连接。请保持主设备在线。'
    }
    pc.ontrack = ({track}) => {
      if (version !== generation) return
      const target = track.kind === 'audio' ? player.value : video.value
      target.srcObject = new MediaStream([track])
    }
    pc.onconnectionstatechange = () => {
      if (connection === pc && ['disconnected','failed'].includes(pc.connectionState)) close()
    }
    await pc.setRemoteDescription({type:'offer',sdp:result.sdp})
    if (version !== generation) return
    pc.getTransceivers().find(t => t.receiver.track.kind === 'audio').direction = 'sendrecv'
    const sdp = await describe(pc, await pc.createAnswer())
    if (version === generation) await exchange('answer', {code:code.value,sdp})
  } catch (e) {
    if (version !== generation) return
    close()
    notice.value = e.message || '配对失败'
  }
}
window.addEventListener('pagehide', close)
navigator.mediaDevices?.addEventListener('devicechange', outputChanged)
onBeforeUnmount(() => {
  window.removeEventListener('pagehide', close)
  navigator.mediaDevices?.removeEventListener('devicechange', outputChanged)
  close()
})
</script>
<style scoped>
.companion { color: #182139; background:#f6f8fc; min-height:100dvh; padding: clamp(14px,4vw,44px); font:15px/1.6 system-ui }
header,.join,.meeting,[role=status] { margin:auto; max-width:1100px }
header,nav,form { display:flex; gap:10px; flex-wrap:wrap; align-items:center }
header { justify-content:space-between; padding-bottom:24px }
a { color:#2959cf }
.join { max-width:480px; margin:10vh auto 0; border:1px solid #dfe6f3; background:white; border-radius:20px; padding:24px }
.join h1,h2 { font-size:20px; margin:0 0 12px }
.join p { color:#495875 }
input,button { color:inherit; background:white; border:1px solid #bfcbdd; padding:10px 14px; font:inherit; border-radius:10px }
input { flex:1; letter-spacing:.15em; min-width:140px; width:100% }
button { cursor:pointer }
button:disabled { opacity:.55 }
button[aria-pressed=true],.primary { background:#275dd8; color:white; border-color:transparent }
.screen { position:relative; height:58dvh; background:#141927; color:#e2e9f9; display:grid; place-items:center; border-radius:12px; overflow:hidden }
video { position:absolute; inset:0; width:100%; height:100%; object-fit:contain }
nav,.confirm,[role=status] { margin-top:16px }
[role=status] { text-align:center }
</style>
