<template>
  <div v-if="key && (ready || needsInstall)" class="invite-push">
    <p v-if="needsInstall">把 Flow 添加到主屏幕后，即可开启会议邀请通知。</p>
    <p v-else-if="blocked">通知权限已关闭，可在系统或浏览器设置里开启。</p>
    <button v-else type="button" data-testid="invite-push-toggle" :disabled="busy" @click="toggle">
      {{ enabled ? '关闭会议邀请通知' : '开启会议邀请通知' }}
    </button>
    <p v-if="message" role="status">{{ message }}</p>
  </div>
</template>

<script setup>
import { computed, onMounted, ref } from 'vue'
import { api, useAuthStore } from '@/stores/auth'
import { pwaState } from '@/utils/pwa'
import { decodeVapidKey, disableInvitePush, isEnabledFor, rememberPushOwner } from '@/utils/invite-push'

const auth = useAuthStore()
const key = ref('')
const ready = ref(false)
const enabled = ref(false)
const busy = ref(false)
const blocked = ref(false)
const message = ref('')
const needsInstall = computed(() => pwaState.isIosSafari && !pwaState.isStandalone)
let registration
let subscription

onMounted(async () => {
  if (!import.meta.env.PROD || !window.isSecureContext) return
  try {
    key.value = (await api.get('/push/config')).data.data.publicKey
    if (!key.value || !('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return
    registration = await navigator.serviceWorker.ready
    subscription = await registration.pushManager.getSubscription()
    enabled.value = isEnabledFor(auth.userId, subscription)
    blocked.value = Notification.permission === 'denied'
    ready.value = true
  } catch {
    // The in-app invitation inbox remains available.
  }
})

async function toggle() {
  const owner = auth.userId
  if (!owner || busy.value) return
  busy.value = true
  message.value = ''
  try {
    if (enabled.value) {
      await disableInvitePush(api, { force: true })
      enabled.value = false
      subscription = null
      return
    }
    if (registration.waiting) {
      message.value = '请先应用 Flow 更新，再开启通知。'
      return
    }
    const applicationServerKey = decodeVapidKey(key.value)
    const previousKey = new Uint8Array(subscription?.options.applicationServerKey || 0)
    if (subscription && (previousKey.length !== applicationServerKey.length ||
        previousKey.some((byte, index) => byte !== applicationServerKey[index]))) {
      await subscription.unsubscribe()
      subscription = null
      message.value = '通知配置已更新，请再点一次开启。'
      return
    }
    // Calling subscribe directly from the tap preserves Safari's user activation.
    subscription ||= await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey })
    if (auth.userId !== owner) {
      await subscription.unsubscribe()
      return
    }
    const { endpoint, keys } = subscription.toJSON()
    await api.put('/push/subscription', { endpoint, p256dh: keys.p256dh, auth: keys.auth })
    if (auth.userId !== owner) {
      await subscription.unsubscribe()
      return
    }
    rememberPushOwner(owner)
    enabled.value = true
  } catch (error) {
    blocked.value = Notification.permission === 'denied'
    if (!blocked.value) message.value = error?.response?.data?.message || '暂时无法更新通知设置，请重试。'
    if (!enabled.value && subscription) {
      await subscription.unsubscribe().catch(() => {})
      subscription = null
    }
  } finally {
    busy.value = false
  }
}
</script>

<style scoped>
.invite-push { margin-top: 12px; font-size: 13px; color: var(--text-2); }
.invite-push p { margin: 4px 0; }
.invite-push button {
  border: 1px solid var(--line);
  border-radius: 8px;
  padding: 6px 10px;
  color: var(--signal);
  background: transparent;
  font: inherit;
  cursor: pointer;
}
.invite-push button:disabled { opacity: .55; cursor: wait; }
</style>
