<template>
  <div v-if="key && (ready || needsInstall)" class="invite-push">
    <p v-if="needsInstall">把 Flow 添加到主屏幕后，即可开启会议邀请通知。</p>
    <p v-else-if="blocked">通知权限已关闭，可在系统或浏览器设置里开启。</p>
    <button v-else type="button" data-testid="invite-push-toggle" :disabled="busy" @click="toggle">
      {{ enabled ? '关闭会议邀请通知' : '开启会议邀请通知' }}
    </button>
    <p v-if="message" role="status">{{ message }}</p>
    <Teleport to="body">
      <dialog ref="promptDialog" class="invite-push-prompt" aria-labelledby="push-prompt-title"
        aria-describedby="push-prompt-description" @cancel.prevent="dismissPrompt">
        <h2 id="push-prompt-title">开启会议邀请通知？</h2>
        <p id="push-prompt-description">即使 Flow 不在前台，也能收到好友的会议邀请，点击通知即可入会。仅发送会议邀请，可随时在首页关闭。</p>
        <div class="prompt-actions">
          <button type="button" autofocus data-testid="invite-push-later" @click="dismissPrompt">稍后再说</button>
          <button type="button" class="prompt-primary" data-testid="invite-push-allow" @click="acceptPrompt">开启通知</button>
        </div>
      </dialog>
    </Teleport>
  </div>
</template>

<script setup>
import { computed, nextTick, onMounted, ref } from 'vue'
import { api, useAuthStore } from '@/stores/auth'
import { pwaState } from '@/utils/pwa'
import { claimInvitePushPrompt, decodeVapidKey, disableInvitePush, isEnabledFor, rememberPushOwner } from '@/utils/invite-push'

const auth = useAuthStore()
const key = ref('')
const ready = ref(false)
const enabled = ref(false)
const busy = ref(false)
const blocked = ref(false)
const message = ref('')
const promptDialog = ref(null)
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
    await nextTick()
    if (promptDialog.value && !registration.waiting && !enabled.value && !blocked.value &&
        claimInvitePushPrompt(auth.userId)) {
      promptDialog.value.showModal()
    }
  } catch {
    // The in-app invitation inbox remains available.
  }
})

function dismissPrompt() {
  promptDialog.value?.close()
}

function acceptPrompt() {
  dismissPrompt()
  // Do not await anything before subscribing: Safari requires a direct tap.
  void toggle()
}

async function toggle() {
  const owner = auth.userId
  if (!owner || busy.value) return
  claimInvitePushPrompt(owner)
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
.invite-push-prompt {
  box-sizing: border-box;
  width: min(400px, calc(100% - 32px));
  padding: 24px;
  border: 1px solid var(--line, #bbb);
  border-radius: 16px;
  background: var(--ink-2, Canvas);
  color: var(--text-1, CanvasText);
  font: inherit;
}
.invite-push-prompt::backdrop { background: rgb(0 0 0 / 44%); }
.invite-push-prompt h2 { margin: 0 0 12px; font-size: 20px; }
.invite-push-prompt p { margin: 0; line-height: 1.6; font-size: 14px; }
.prompt-actions { display: flex; justify-content: flex-end; flex-wrap: wrap; gap: 10px; margin-top: 22px; }
.prompt-actions button {
  border: 1px solid var(--line, #bbb);
  padding: 10px 14px;
  border-radius: 8px;
  font: inherit;
  font-size: 14px;
  color: inherit;
  background: transparent;
  cursor: pointer;
}
.prompt-actions .prompt-primary { background: var(--signal, #2563eb); color: #fff; border-color: transparent; }
</style>
