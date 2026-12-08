<template>
  <section class="dir" data-testid="friend-directory">
    <form class="row" @submit.prevent="submit">
      <label class="grow">
        <span class="lbl">精确用户名</span>
        <input
          v-model="username"
          class="fi"
          name="username"
          autocomplete="username"
          data-testid="friends-username"
          placeholder="输入对方用户名"
        />
      </label>
      <button class="btn" type="submit" data-testid="friends-request" :disabled="busy || !username.trim()">
        加好友
      </button>
    </form>

    <h3 class="h">收到的申请</h3>
    <ul v-if="inbound.length" class="list" data-testid="friend-inbound">
      <li v-for="item in inbound" :key="item.friendshipId">
        <span>{{ item.displayName }} <em>@{{ item.username }}</em></span>
        <span class="actions">
          <button type="button" @click="$emit('accept', { id: item.friendshipId })">接受</button>
          <button type="button" @click="$emit('reject', { id: item.friendshipId })">拒绝</button>
        </span>
      </li>
    </ul>
    <p v-else class="empty">没有待处理的申请</p>

    <h3 class="h">我发出的</h3>
    <ul v-if="outbound.length" class="list" data-testid="friend-outbound">
      <li v-for="item in outbound" :key="item.friendshipId">
        <span>{{ item.displayName }} <em>@{{ item.username }}</em></span>
        <button type="button" @click="$emit('cancel', { id: item.friendshipId })">取消</button>
      </li>
    </ul>
    <p v-else class="empty">没有发出的申请</p>

    <h3 class="h">好友</h3>
    <ul v-if="friends.length" class="list" data-testid="friend-list">
      <li v-for="item in friends" :key="item.friendshipId">
        <span>{{ item.displayName }} <em>@{{ item.username }}</em></span>
        <button type="button" @click="$emit('remove', { id: item.friendshipId })">解除</button>
      </li>
    </ul>
    <p v-else class="empty">还没有好友</p>
  </section>
</template>

<script setup>
import { ref } from 'vue'

defineProps({
  friends: { type: Array, default: () => [] },
  inbound: { type: Array, default: () => [] },
  outbound: { type: Array, default: () => [] },
  busy: { type: Boolean, default: false }
})

const emit = defineEmits(['request', 'accept', 'reject', 'cancel', 'remove'])
const username = ref('')

function submit() {
  const name = username.value.trim()
  if (!name) return
  emit('request', { username: name })
  username.value = ''
}
</script>

<style scoped>
.dir { display: flex; flex-direction: column; gap: 8px; }
.row { display: flex; gap: 8px; align-items: flex-end; }
.grow { flex: 1; display: flex; flex-direction: column; gap: 4px; }
.lbl, .h { font-size: 12px; color: var(--text-3); font-weight: 600; }
.h { margin-top: 8px; }
.fi {
  width: 100%; border: 1px solid var(--line); background: var(--ink-2); color: var(--text-1);
  border-radius: var(--radius-s); padding: 8px 10px; font: inherit;
}
.btn, .actions button, li > button {
  border: 0; background: var(--signal); color: #fff; border-radius: var(--radius-s);
  padding: 8px 12px; font: inherit; cursor: pointer;
}
.actions button:last-child, li > button { background: var(--ink-4); color: var(--text-1); }
.list { list-style: none; display: flex; flex-direction: column; gap: 6px; }
li { display: flex; justify-content: space-between; gap: 8px; align-items: center; font-size: 14px; }
em { color: var(--text-3); font-style: normal; font-family: var(--font-mono); font-size: 12px; }
.empty { color: var(--text-3); font-size: 13px; }
button:disabled { opacity: 0.5; cursor: default; }
</style>
