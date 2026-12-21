<template>
  <main>
    <form @submit.prevent="enter">
      <h1>访客入会</h1>
      <p>会议号 {{ room }} · 仅本次有效</p>
      <label>参会称呼<input v-model.trim="name" autofocus required maxlength="40" /></label>
      <p>主持人批准后才能进入。不创建可登录账号，离会后需重新获取邀请。</p>
      <p v-if="error" role="alert">{{ error }}</p>
      <button :disabled="busy || !pass || !name">{{ busy ? '准备中…' : '申请加入' }}</button>
      <router-link to="/">返回首页</router-link>
    </form>
  </main>
</template>
<script setup>
import { ref } from 'vue'
import { useRoute } from 'vue-router'
import { api } from '@/stores/auth'
const route = useRoute()
const room = String(route.query.room || '')
const pass = route.hash.slice(1)
const name = ref('')
const busy = ref(false)
const error = ref(pass && /^[0-9]{9}$/.test(room) ? '' : '请使用主持人发送的完整链接')
async function enter() {
  if (busy.value || !name.value) return
  busy.value = true
  try {
    const {data} = await api.post('/guest/redeem',{room,pass,name:name.value})
    if (!data?.data?.token || data.data.role !== 'GUEST') throw new Error('此服务不支持访客入会')
    sessionStorage.setItem('flow.guest', JSON.stringify({...data.data,room}))
    location.replace('/meeting/' + room + '?guest=1&prepare=1')
  } catch (e) { error.value=e.message; busy.value=false }
}
</script>
<style scoped>
main{display:grid;place-items:center;height:100%;overflow:auto;color:var(--text-1);padding:16px}
form{width:min(100%,390px);display:grid;gap:18px;background:var(--ink-2);padding:26px;border-radius:16px}
h1{font-size:24px}p{font-size:14px;line-height:1.5;color:var(--text-2)}
button,input{font:inherit;display:block;width:100%;border:0;border-radius:9px;padding:14px}
input{background:var(--ink-3);color:inherit;margin-top:8px}
button{background:var(--signal);color:var(--ink-1);cursor:pointer}
button:disabled{opacity:.55}a{color:inherit;text-align:center}
</style>
