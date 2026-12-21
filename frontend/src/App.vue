<template>
  <div id="app">
    <router-view />
    <WaitingRoom />
    <MeetingInvites
      v-if="auth.isLoggedIn && auth.role !== 'GUEST' && route.name && !['Login', 'InviteLink'].includes(route.name)"
      :key="auth.userId"
    />
    <FeedbackHost />
    <PwaUpdate />
  </div>
</template>

<script setup>
import { useRoute } from 'vue-router'
import { useAuthStore } from '@/stores/auth'
import MeetingInvites from '@/components/friends/MeetingInvites.vue'
import WaitingRoom from '@/components/WaitingRoom.vue'
import FeedbackHost from '@/components/FeedbackHost.vue'
import PwaUpdate from '@/components/PwaUpdate.vue'

const auth = useAuthStore()
const route = useRoute()
</script>

<style>
* {
  margin: 0;
  padding: 0;
  box-sizing: border-box;
}

html, body, #app {
  width: 100%;
  height: 100%;
}

#app {
  background: var(--ink-1);
}
</style>
