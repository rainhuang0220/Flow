<template>
  <dialog ref="dialog" aria-labelledby="lobby-title" @cancel.prevent="pendingRoom?.cancel()">
    <h2 id="lobby-title">正在等候主持人批准</h2>
    <p>会议 {{ pendingRoom?.roomId }} · 允许加入后将自动进入。</p>
    <button type="button" autofocus @click="pendingRoom?.cancel()">取消等候</button>
  </dialog>
</template>
<script setup>
import { ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { pendingRoom } from '@/utils/waiting-room'
const route = useRoute()
const dialog = ref(null)
watch(pendingRoom, value => value ? dialog.value?.showModal() : dialog.value?.close(), {flush:'post'})
watch(() => route.path, () => pendingRoom.value?.cancel())
</script>
<style scoped>
dialog{margin:auto;width:min(380px,92vw);padding:24px;color:var(--text-1);background:var(--ink-2);border:0;border-radius:14px}
dialog::backdrop{background:#0009}
h2{font-size:19px}p{margin:16px 0;color:var(--text-2)}
button{font:inherit;width:100%;padding:12px;border:0;cursor:pointer;border-radius:8px}
</style>
