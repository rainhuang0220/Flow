<template>
  <section data-testid="history-contacts">
    <label class="field">
      <span class="lbl">已结束的会议</span>
      <select :value="sourceRoomId" data-testid="history-meeting" @change="$emit('select-meeting', { roomId: $event.target.value })">
        <option value="">选择一场</option>
        <option v-for="item in meetings" :key="item.roomId" :value="item.roomId">
          {{ item.roomName }} · {{ item.roomId }}
        </option>
      </select>
    </label>
    <ul v-if="contacts.length" class="list">
      <li v-for="item in contacts" :key="item.username">
        <label>
          <input v-model="picked" type="checkbox" :value="item.username" />
          {{ item.displayName }} <em>@{{ item.username }}</em>
        </label>
      </li>
    </ul>
    <p v-else-if="sourceRoomId" class="empty">这场里没有可再邀请的好友</p>
    <form class="row" @submit.prevent="submit">
      <input v-model="roomName" class="fi" data-testid="history-room-name" placeholder="新会议名称" />
      <button class="btn" type="submit" data-testid="history-create" :disabled="creating || !sourceRoomId || picked.length === 0 || !roomName.trim()">
        {{ creating ? '创建中…' : '用这些好友开新会' }}
      </button>
    </form>
  </section>
</template>

<script setup>
import { ref, watch } from 'vue'
import { newClientRequestId } from '@/utils/friends-api'

const props = defineProps({
  meetings: { type: Array, default: () => [] },
  contacts: { type: Array, default: () => [] },
  sourceRoomId: { type: String, default: '' },
  creating: { type: Boolean, default: false }
})

const emit = defineEmits(['select-meeting', 'create'])
const picked = ref([])
const roomName = ref('')
let clientRequestId = newClientRequestId()

watch(() => props.sourceRoomId, () => {
  picked.value = []
  clientRequestId = newClientRequestId()
})

function submit() {
  emit('create', {
    sourceRoomId: props.sourceRoomId,
    roomName: roomName.value.trim(),
    usernames: [...picked.value],
    clientRequestId
  })
}
</script>

<style scoped>
.field, .row { display: flex; flex-direction: column; gap: 4px; }
.row { margin-top: 8px; }
.lbl { font-size: 12px; color: var(--text-3); font-weight: 600; }
select, .fi {
  width: 100%; border: 1px solid var(--line); background: var(--ink-2); color: var(--text-1);
  border-radius: var(--radius-s); padding: 8px 10px; font: inherit;
}
.list { list-style: none; margin-top: 8px; display: flex; flex-direction: column; gap: 4px; }
em { color: var(--text-3); font-style: normal; font-family: var(--font-mono); font-size: 12px; }
.empty { color: var(--text-3); font-size: 13px; margin-top: 8px; }
.btn {
  border: 0; background: var(--signal); color: #fff; border-radius: var(--radius-s);
  padding: 8px 12px; font: inherit; cursor: pointer;
}
button:disabled { opacity: 0.5; }
</style>
