<template>
  <!-- PWA 更新提示（mandate §6）：用户触发刷新，会中绝不出现（避免掉线）。
       沿用 ON AIR 胶囊语言：呼吸灯 + 简短文案 + 主行动。 -->
  <teleport to="body">
    <transition name="pwa-u">
      <div v-if="visible" class="pwa-update" role="status">
        <span class="onair-dot"></span>
        <span class="pwa-update-msg">新版本已就绪</span>
        <button class="pwa-update-btn" @click="applyUpdate">刷新</button>
        <button class="pwa-update-x" @click="dismissUpdate">稍后</button>
      </div>
      <div v-else-if="offline && canPlay && route.name !== 'Meeting'" class="pwa-update" role="status">
        <span class="pwa-update-msg">网络已断开</span>
        <a href="/surf.html" class="pwa-update-btn">声波冲浪</a>
      </div>
    </transition>
  </teleport>
</template>

<script setup>
import { computed, ref, onMounted, onUnmounted } from 'vue'
import { showFailure } from '@/utils/failure'
import { useRoute } from 'vue-router'
import { pwaState, applyUpdate, dismissUpdate } from '@/utils/pwa'

const route = useRoute()
const offline = ref(false)
const canPlay = ref(false)
async function updateConnection() {
  offline.value = !navigator.onLine
  if (!offline.value || !navigator.serviceWorker?.controller) return
  // Preserve ongoing calls, unfinished forms, local transcripts and dialogs.
  try {
    canPlay.value = !!(await caches.match('/surf.html'))
  } catch { canPlay.value = false }
  if (canPlay.value && offline.value && ['Home', 'Login', 'Admin', 'InviteLink'].includes(route.name) &&
      !document.querySelector('[role="dialog"], input:focus, textarea:focus') &&
      !Array.from(document.querySelectorAll('input, textarea')).some(el => el.value)) {
    showFailure('offline')
  }
}
onMounted(() => {
  if (import.meta.env.VITE_PACKAGED === '1') return
  updateConnection()
  window.addEventListener('online', updateConnection)
  window.addEventListener('offline', updateConnection)
})
onUnmounted(() => {
  window.removeEventListener('online', updateConnection)
  window.removeEventListener('offline', updateConnection)
})
// 会中（/meeting/*）隐藏：刷新会断开实时连接，更新提示只在非会议页出现
const visible = computed(() => !offline.value && pwaState.updateReady && !String(route.path).startsWith('/meeting'))
</script>

<style scoped>
.pwa-update {
  position: fixed;
  left: 50%;
  bottom: calc(24px + env(safe-area-inset-bottom, 0px));
  transform: translateX(-50%);
  z-index: 2900;
  display: flex;
  align-items: center;
  gap: 12px;
  background: rgba(255, 255, 255, 0.92);
  backdrop-filter: blur(16px);
  border: 1px solid var(--line);
  border-radius: 999px;
  padding: 9px 10px 9px 16px;
  box-shadow: var(--dock-shadow);
  max-width: calc(100vw - 32px);
}
.pwa-update-msg { font-size: 13px; color: var(--text-1); white-space: nowrap; }
.pwa-update-btn {
  text-decoration: none;
  border: none;
  background: var(--signal);
  color: #fff;
  border-radius: 999px;
  padding: 7px 16px;
  font-size: 13px;
  font-weight: 600;
  font-family: var(--font-body);
  cursor: pointer;
  transition: background 0.2s;
}
.pwa-update-btn:hover { background: #3b74f0; }
.pwa-update-x {
  border: none;
  background: transparent;
  color: var(--text-3);
  border-radius: 999px;
  padding: 7px 12px;
  font-size: 13px;
  font-family: var(--font-body);
  cursor: pointer;
  transition: color 0.2s;
}
.pwa-update-x:hover { color: var(--text-1); }

.pwa-u-enter-active, .pwa-u-leave-active {
  transition: opacity 0.2s ease, transform 0.25s cubic-bezier(0.22, 1, 0.36, 1);
}
.pwa-u-enter-from, .pwa-u-leave-to {
  opacity: 0;
  transform: translateX(-50%) translateY(12px);
}
@media (prefers-reduced-motion: reduce) {
  .pwa-u-enter-active, .pwa-u-leave-active { transition: opacity 0.05s; }
}
</style>