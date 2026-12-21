<template>
  <main class="invitation">
    <h1>会议邀请</h1>
    <p role="status">{{ message }}</p>
    <button v-if="canJoin" type="button" :disabled="busy" @click="join">{{ scheduled ? '接受并查看预定' : '接受并入会' }}</button>
    <p v-if="canJoin">需要登录受邀账号。可以先检查设备，准备好再入会。</p>
    <p v-if="embedded">请通过右上角菜单在系统浏览器中打开原邀请链接。</p>
    <router-link to="/">返回 Flow</router-link>
  </main>
</template>

<script setup>
import { usePageFailure } from '@/utils/failure'
import { ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { api, useAuthStore } from '@/stores/auth'
import { consumeInviteClick } from '@/utils/invite-push'
import { formatSchedule } from '@/utils/schedule'
import { joinPathOf } from '@/utils/friends-api'

const showFailure = usePageFailure()
const route = useRoute()
const router = useRouter()
const auth = useAuthStore()
const message = ref('正在核对邀请…')
const canJoin = ref(false)
const busy = ref(false)
const scheduled = ref(false)
const embedded = /MicroMessenger/i.test(navigator.userAgent)

async function join() {
  if (busy.value) return
  const id = route.params.id
  busy.value = true
  try {
    const response = await api.post('/invitations/' + id + '/accept')
    if (route.params.id !== id) return
    const path = joinPathOf(response.data.data)
    if (path) await router.replace({path,query:{prepare:'1'}})
    else {
      canJoin.value = false
      message.value = '这场会议已无法进入。'
    }
  } catch (error) {
    if (route.params.id !== id) return
    if (showFailure(error)) return
    const status = error?.response?.status
    canJoin.value = ![403, 404, 409].includes(status)
    message.value = error?.response?.data?.message || '暂时无法接受邀请，请重试。'
  } finally {
    if (route.params.id === id) busy.value = false
  }
}

watch(() => route.params.id, async (id, _, onCleanup) => {
  if (!id) return
  let active = true
  onCleanup(() => { active = false })
  canJoin.value = false
  busy.value = false
  message.value = '正在核对邀请…'
  try {
    const response = await api.get('/invitations/' + id)
    if (!active) return
    const card = response.data.data
    if (card.inviteeUsername !== auth.username && showFailure(403)) return
    if (!joinPathOf(card) || card.inviteeUsername !== auth.username) {
      message.value = '这份邀请已失效、会议已结束，或该邀请属于另一个账号。'
      return
    }
    canJoin.value = true
    message.value = (card.inviterUsername || '好友') + ' 邀请你加入 ' + (card.roomName || '会议') + '。'
    scheduled.value = card.scheduledAt > Date.now()
    if (scheduled.value) message.value += '开始时间为 ' + formatSchedule(card.scheduledAt) + '。'
    if (await consumeInviteClick(id, auth.userId) && active) await join()
  } catch (error) {
    if (active && !showFailure(error)) message.value = error?.response?.data?.message || '暂时无法读取邀请，请稍后再试。'
  }
}, { immediate: true })
</script>

<style scoped>
.invitation { max-width: 420px; margin: 12vh auto 0; padding: 24px; color: var(--text-1); }
.invitation h1 { font-size: 24px; }
.invitation p { margin: 12px 0 20px; }
.invitation button { margin-right: 12px; padding: 8px 14px; border: 0; border-radius: 8px; background: var(--signal); color: white; cursor: pointer; }
.invitation a { color: var(--signal); }
</style>
