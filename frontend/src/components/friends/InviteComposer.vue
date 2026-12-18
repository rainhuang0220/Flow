<template>
  <component :is="pickOnly ? 'div' : 'form'" class="composer" data-testid="invite-composer" @submit.prevent="submit">
    <div class="invite-section-title">
      <strong>{{ pickOnly ? '好友列表' : '邀请好友' }}</strong>
      <InviteSelection v-if="friends.length" v-model="selected" :people="filtered" :max="max" :disabled="sending || disabled" />
    </div>
    <template v-if="friends.length">
      <input v-model="query" @keydown.enter.prevent type="search" class="search" placeholder="搜索好友" aria-label="搜索好友" />
      <div class="people" role="group" aria-label="选择好友">
        <label v-for="person in filtered" :key="person.friendshipId" class="person">
          <span class="avatar">{{ (person.displayName || person.username).slice(0, 1).toUpperCase() }}</span>
          <span class="who"><strong>{{ person.displayName || person.username }}</strong><small v-if="person.displayName && person.displayName !== person.username">@{{ person.username }}</small></span>
          <input type="checkbox" v-model="selected" :value="person.username" :data-testid="'invite-person-' + person.username" :disabled="sending || disabled || (selected.length >= max && !selected.includes(person.username))" />
        </label>
        <p v-if="!filtered.length" class="empty">没有匹配的好友</p>
      </div>
      <button v-if="!pickOnly" class="btn" type="submit" data-testid="invite-send" :disabled="disabled || sending || !roomId || !selected.length">{{ sending ? '发送中…' : selected.length ? '邀请 ' + selected.length + ' 位好友' : '选择好友后发送' }}</button>
    </template>
    <p v-else class="empty">{{ disabled ? '正在加载…' : pickOnly ? '暂无好友，创建后可以复制链接邀请。' : '暂无好友，可复制上方会议号或链接邀请。' }}</p>
  </component>
</template>
<script setup>
import { computed, ref, watch } from 'vue'
import InviteSelection from './InviteSelection.vue'
import { newClientRequestId } from '@/utils/friends-api'
const props = defineProps({ pickOnly: Boolean, roomId: { type: String, default: '' }, friends: { type: Array, default: () => [] }, disabled: Boolean, sending: Boolean, max: { type: Number, default: 19 } })
const emit = defineEmits(['send'])
const selected = defineModel({ type: Array, default: () => [] })
const query = ref('')
const ids = new Map()
const filtered = computed(() => props.friends.filter(p => [p.displayName, p.username].some(v => String(v || '').toLowerCase().includes(query.value.trim().toLowerCase()))))
watch(() => props.roomId, () => { selected.value = []; ids.clear() })
watch(() => props.friends, friends => { selected.value = selected.value.filter(name => friends.some(p => p.username === name)) })
function keepFailed(names) {
  query.value = ''
  selected.value = names
  for (const name of ids.keys()) if (!names.includes(name)) ids.delete(name)
}
defineExpose({ keepFailed })
function submit() {
  if (!props.roomId || !selected.value.length || props.sending || props.disabled) return
  emit('send', selected.value.map(username => {
    if (!ids.has(username)) ids.set(username, newClientRequestId())
    return { username, roomId: props.roomId, clientRequestId: ids.get(username) }
  }))
}
</script>
<style scoped>
.composer { display: flex; flex-direction: column; gap: 10px; min-width: 0; }
.invite-section-title { display: flex; align-items: center; justify-content: space-between; font-size: 13px; color: var(--text-1); }
small { color: var(--text-3); font-size: 12px; }
.search { width: 100%; box-sizing: border-box; height: 36px; padding: 0 10px; border: 1px solid var(--line); border-radius: 8px; background: var(--ink-3); color: var(--text-1); font: inherit; font-size: 13px; }
.people { max-height: 192px; overflow: auto; }
.person { display: flex; align-items: center; gap: 10px; padding: 8px; min-height: 44px; border-radius: 8px; cursor: pointer; }
.person:hover, .person:has(input:checked) { background: var(--signal-soft); }
.avatar { flex: 0 0 32px; height: 32px; display: grid; place-items: center; border-radius: 50%; background: var(--ink-4); color: var(--text-2); font-weight: 600; font-size: 13px; }
.who { flex: 1; min-width: 0; display: grid; gap: 3px; font-size: 13px; }
.who strong, .who small { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.person input { width: 17px; height: 17px; flex-shrink: 0; accent-color: var(--signal); }
.btn { min-height: 40px; border: 0; background: var(--signal); color: white; border-radius: 8px; font: inherit; font-size: 13px; font-weight: 600; cursor: pointer; }
.btn:disabled { opacity: .5; cursor: default; }
.empty { margin: 4px 0 8px; color: var(--text-3); font-size: 13px; line-height: 1.5; }
</style>
