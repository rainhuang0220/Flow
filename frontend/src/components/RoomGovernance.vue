<template>
  <template v-if="compact && panel?.moderator">
    <button v-if="panel.synced === false" type="button" class="sync-alert"
      aria-live="polite" @click="emit('open')">媒体权限尚未同步，部分限制可能未生效 · 查看</button>
    <button v-if="panel.requests.length" type="button" class="lobby-alert"
      aria-live="polite" @click="emit('open')">{{ panel.requests.length }} 人申请加入 · 查看等候室</button>
  </template>
  <section v-else-if="!compact && panel?.moderator" aria-label="会议管理" class="governance" data-testid="governance">
    <h3>会议管理 <small v-if="!panel.host">联席主持人</small></h3>
    <p v-if="panel.synced === false" role="status">媒体权限正在同步，部分操作尚未生效</p>
    <div v-if="panel.host" class="buttons">
      <button v-for="s in switches" :key="s.key" type="button" :aria-pressed="panel[s.key]" :disabled="busy"
        @click="act(s.action, null, !panel[s.key])">{{ s.label }} · {{ panel[s.key] ? '开' : '关' }}</button>
    </div>
    <p v-if="panel.host && !panel.paused">暂停将限制成员发言、共享、公屏、批注和白板，保留私聊。</p>
    <p v-if="panel.locked">会议已锁定，新成员暂时不能加入。</p>
    <p v-if="panel.paused && panel.synced">暂停期间，成员无法发言、共享、发公屏、批注或修改白板。仍可收听和私聊。</p>
    <h4>等候中（{{ panel.requests.length }}）</h4>
    <div v-for="r in panel.requests" :key="r.userId" class="person">
      <span>{{ r.name }}</span>
      <button type="button" :disabled="busy || panel.locked" @click="act('approve',r.userId)">允许加入</button>
      <button type="button" :disabled="busy" @click="act('deny',r.userId)">拒绝</button>
    </div>
    <template v-if="panel.host">
      <template v-if="panel.guestAvailable">
        <div class="buttons">
          <button type="button" :disabled="busy" :aria-pressed="panel.guestEnabled"
            @click="guestSwitch">{{ panel.guestEnabled ? '关闭访客并撤销邀请' : '允许访客申请' }}</button>
          <button type="button" v-if="panel.guestEnabled" :disabled="busy || panel.locked" @click="invite">生成访客链接</button>
        </div>
        <p v-if="panel.guestEnabled">链接 15 分钟内可用一次，访客须经批准。私密会议还需单独提供密码。</p>
        <input v-if="link && panel.guestEnabled" readonly aria-label="一次性访客链接" :value="link" @focus="$event.target.select()" />
      </template>
      <h4>成员与交接</h4>
      <div v-for="p in targets" :key="p.id" class="person">
        <span>{{ p.name }}{{ panel.cohostPid === p.id ? '（联席）' : '' }}</span>
        <select aria-label="选择管理操作" :disabled="busy" @change="member($event.target,p)">
          <option value="">管理</option>
          <template v-if="p.role !== 'GUEST'">
            <option value="cohost">{{ panel.cohostPid === p.id ? '取消联席' : '设为联席' }}</option>
            <option value="transfer">转交主持</option>
          </template>
          <option value="remove">移出会议</option>
          <option value="ban">移出并禁止再入</option>
        </select>
      </div>
      <p>联席主持人可处理等候申请。主持人离开或掉线超过两分钟，在线联席优先接任。转交后清除联席设置。</p>
    </template>
    <p v-if="notice" role="status">{{ notice }}</p>
  </section>
</template>

<script setup>
import { computed, onMounted, onBeforeUnmount, ref } from 'vue'
import { api, useAuthStore } from '@/stores/auth'
import { copyText } from '@/utils/copy-text'
const props = defineProps({ compact:Boolean, roomId: {type:[String,Number],required:true} })
const emit = defineEmits(['changed','open'])
const auth = useAuthStore()
const panel = ref(null)
const busy = ref(false)
const notice = ref('')
const link = ref('')
const base = '/meeting/' + props.roomId
const switches = [
  { key:'waitingRoom', action:'waiting', label:'等候室' },
  { key:'locked', action:'lock', label:'锁定会议' },
  { key:'paused', action:'pause', label:'暂停成员互动' }
]
const targets = computed(() => panel.value?.members.filter(p => !Number(p.isHost)) || [])
let timer, stopped = false, seq = 0
async function refresh() {
  if (stopped || auth.role === 'GUEST') return
  const current = ++seq
  try {
    const {data} = await api.get(base + '/governance')
    if (!stopped && current === seq && data.data?.requests) {
      panel.value = data.data
      if (!panel.value.guestEnabled || !panel.value.host) link.value = ''
    }
  } catch (e) { if (panel.value) notice.value = e.message }
}
onMounted(() => {
  refresh()
  timer = setInterval(() => { if (!busy.value && !document.hidden) refresh() }, 4000)
})
onBeforeUnmount(() => { stopped=true; clearInterval(timer) })
async function act(action,target,enabled) {
  busy.value = true
  notice.value = ''
  try {
    await api.post(base + '/governance',{ action,target,enabled })
    emit('changed')
  } catch (e) { notice.value = e.message }
  finally { await refresh(); busy.value = false }
}
function member(el,p) {
  const action = el.value
  const label = el.selectedOptions[0]?.textContent
  el.value = ''
  if (action && window.confirm('对「'+p.name+'」执行「'+label+'」？')) {
    act(action,p.id,panel.value.cohostPid !== p.id)
  }
}
function guestSwitch() {
  if (!panel.value.guestEnabled || window.confirm('关闭访客将撤销链接并移出所有访客。继续？'))
    act('guests',null,!panel.value.guestEnabled)
}
async function invite() {
  busy.value=true
  try {
    const {data} = await api.post(base + '/guest-pass')
    link.value = location.origin + '/meeting/guest?room=' + props.roomId + '#' + data.data
    notice.value = await copyText(link.value) ? '访客链接已复制' : '请手动复制链接'
  } catch (e) { notice.value=e.message }
  finally { busy.value=false }
}
</script>

<style scoped>
.sync-alert{margin:4px auto;max-width:100%;color:var(--text-1);border-color:var(--signal)}
.lobby-alert{margin:4px auto;padding:8px 16px;color:var(--ink-1);background:var(--signal);border:0;border-radius:12px;cursor:pointer;font:inherit}
.governance{display:grid;gap:10px;color:var(--text-1);padding:16px 0;border-top:1px solid var(--ink-3)}
h3,h4{font-size:14px}p{font-size:12px;color:var(--text-2);line-height:1.6}
.buttons,.person{display:flex;align-items:center;flex-wrap:wrap;gap:6px}
.person span{flex:1;overflow-wrap:anywhere}
button,input,select{font:inherit;font-size:13px;color:var(--text-1);background:var(--ink-3);border:1px solid transparent;border-radius:7px;padding:8px;min-height:40px}
input{width:100%;min-width:0}button,select{cursor:pointer}button[aria-pressed=true]{border-color:var(--signal);color:var(--signal)}
button:disabled{opacity:.55}
</style>
