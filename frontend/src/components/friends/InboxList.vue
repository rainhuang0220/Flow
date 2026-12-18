<template>
  <section data-testid="inbox-list">
    <ul v-if="items.length" class="list">
      <li v-for="item in items" :key="item.kind + ':' + item.id">
        <div>
          <strong>{{ item.displayName }}</strong>
          <em>@{{ item.username }}</em>
          <p v-if="item.kind === 'meeting_invite'">邀请你加入 {{ item.roomName }} · {{ item.roomId }} {{ formatSchedule(item.scheduledAt) }}</p>
          <p v-else>请求加你为好友</p>
        </div>
        <span class="actions">
          <button
            v-if="item.kind === 'friend_request'"
            type="button"
            data-testid="inbox-accept"
            @click="$emit('accept', { id: item.id, kind: item.kind })"
          >接受</button>
          <button
            v-if="item.kind === 'meeting_invite' && item.enterable"
            type="button"
            data-testid="inbox-accept"
            @click="$emit('accept', { id: item.id, kind: item.kind })"
          >接受</button>
          <button
            v-if="item.kind === 'meeting_invite' && item.enterable"
            type="button"
            data-testid="inbox-open"
            @click="$emit('open', { id: item.id, joinPath: item.joinPath })"
          >查看</button>
          <button type="button" @click="$emit('reject', { id: item.id, kind: item.kind })">拒绝</button>
        </span>
      </li>
    </ul>
    <p v-else class="empty">收件箱是空的</p>
    <button v-if="nextCursor" class="more" type="button" data-testid="inbox-more" :disabled="loading" @click="$emit('load-more', { cursor: nextCursor })">
      {{ loading ? '加载中…' : '更早的' }}
    </button>
  </section>
</template>

<script setup>
import { formatSchedule } from '@/utils/schedule'
defineProps({
  items: { type: Array, default: () => [] },
  nextCursor: { type: String, default: '' },
  loading: { type: Boolean, default: false }
})

defineEmits(['accept', 'reject', 'open', 'load-more'])
</script>

<style scoped>
.list { list-style: none; display: flex; flex-direction: column; gap: 8px; }
li { display: flex; justify-content: space-between; gap: 8px; align-items: center; }
p { margin: 2px 0 0; color: var(--text-2); font-size: 13px; }
em { color: var(--text-3); font-style: normal; font-family: var(--font-mono); font-size: 12px; margin-left: 4px; }
.actions { display: flex; gap: 6px; }
button {
  border: 0; background: var(--ink-4); color: var(--text-1); border-radius: var(--radius-s);
  padding: 6px 10px; font: inherit; cursor: pointer;
}
.actions button:first-child { background: var(--signal); color: #fff; }
.empty { color: var(--text-3); font-size: 13px; }
.more { margin-top: 8px; }
</style>
