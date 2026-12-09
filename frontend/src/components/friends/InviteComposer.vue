<template>
  <form class="composer" data-testid="invite-composer" @submit.prevent="submit">
    <label class="grow">
      <span class="lbl">邀请好友入会</span>
      <select v-model="username" data-testid="invite-username" :disabled="disabled || sending || !roomId">
        <option value="">选择好友</option>
        <option v-for="item in friends" :key="item.friendshipId" :value="item.username">
          {{ item.displayName }} (@{{ item.username }})
        </option>
      </select>
    </label>
    <button class="btn" type="submit" data-testid="invite-send" :disabled="disabled || sending || !roomId || !username">
      {{ sending ? '发送中…' : '发送邀请' }}
    </button>
  </form>
</template>

<script setup>
import { ref, watch } from 'vue'
import { newClientRequestId } from '@/utils/friends-api'

const props = defineProps({
  roomId: { type: String, default: '' },
  friends: { type: Array, default: () => [] },
  disabled: { type: Boolean, default: false },
  sending: { type: Boolean, default: false }
})

const emit = defineEmits(['send'])
const username = ref('')
let clientRequestId = newClientRequestId()

watch([() => props.roomId, username], () => {
  clientRequestId = newClientRequestId()
})

function submit() {
  if (!props.roomId || !username.value) return
  emit('send', { username: username.value, clientRequestId, roomId: props.roomId })
}
</script>

<style scoped>
.composer { display: flex; gap: 8px; align-items: flex-end; }
.grow { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 4px; }
.lbl { font-size: 12px; color: var(--text-3); font-weight: 600; }
select {
  width: 100%; border: 1px solid var(--line); background: var(--ink-2); color: var(--text-1);
  border-radius: var(--radius-s); padding: 8px 10px; font: inherit;
}
.btn {
  border: 0; background: var(--signal); color: #fff; border-radius: var(--radius-s);
  padding: 8px 12px; font: inherit; cursor: pointer;
}
button:disabled, select:disabled { opacity: 0.5; }
</style>
