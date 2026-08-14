<template>
  <!-- Toast 栈：顶栏下方居中，胶囊形，左状态点（设备回显） -->
  <teleport to="body">
    <div class="fb-toasts" aria-live="polite">
      <transition-group name="fb-t">
        <div v-for="t in feedbackState.toasts" :key="t.id" class="fb-toast" :class="t.type">
          <span class="fb-dot"></span>
          <span class="fb-msg">{{ t.message }}</span>
        </div>
      </transition-group>
    </div>

    <!-- 确认弹窗：居中 340px 卡片，L2 浮层 -->
    <div
      v-if="feedbackState.confirm"
      class="fb-overlay"
      @click.self="settleConfirm(false)"
      @keydown.esc="settleConfirm(false)"
    >
      <div class="fb-dialog rise" role="alertdialog" aria-modal="true" :aria-label="feedbackState.confirm.title">
        <p class="fb-title">{{ feedbackState.confirm.title }}</p>
        <p class="fb-body">{{ feedbackState.confirm.message }}</p>
        <div class="fb-actions">
          <button class="fb-btn ghost" @click="settleConfirm(false)">
            {{ feedbackState.confirm.cancelText }}
          </button>
          <button
            ref="confirmBtnRef"
            class="fb-btn"
            :class="feedbackState.confirm.danger ? 'danger' : 'primary'"
            @click="settleConfirm(true)"
          >
            {{ feedbackState.confirm.confirmText }}
          </button>
        </div>
      </div>
    </div>
  </teleport>
</template>

<script setup>
import { watch, nextTick, ref } from 'vue'
import { feedbackState, settleConfirm } from '@/utils/feedback'

const confirmBtnRef = ref(null)

// 打开时聚焦确认键；Enter 确认（按钮原生 keydown），Esc 由 overlay 捕获
watch(
  () => feedbackState.confirm,
  async (c) => {
    if (c) {
      await nextTick()
      confirmBtnRef.value?.focus()
    }
  }
)
</script>

<style scoped>
.fb-toasts {
  position: fixed;
  top: 70px;
  left: 50%;
  transform: translateX(-50%);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  z-index: 3000;
  pointer-events: none;
}
.fb-toast {
  display: flex;
  align-items: center;
  gap: 8px;
  background: var(--ink-2);
  border: 1px solid var(--line);
  border-radius: 999px;
  padding: 9px 16px;
  font-size: 13px;
  color: var(--text-1);
  box-shadow: 0 8px 28px rgba(15, 23, 42, 0.12);
  white-space: nowrap;
  max-width: 72vw;
}
.fb-msg {
  overflow: hidden;
  text-overflow: ellipsis;
}
.fb-dot { width: 7px; height: 7px; border-radius: 50%; flex-shrink: 0; }
.fb-toast.success .fb-dot { background: var(--green); }
.fb-toast.info .fb-dot { background: var(--text-3); }
.fb-toast.warning .fb-dot { background: var(--amber); }
.fb-toast.error .fb-dot { background: var(--signal); }

/* 入场 150ms / 出场 150ms（微交互规格） */
.fb-t-enter-active, .fb-t-leave-active {
  transition: opacity 0.15s ease, transform 0.15s cubic-bezier(0.22, 1, 0.36, 1);
}
.fb-t-enter-from { opacity: 0; transform: translateY(-8px); }
.fb-t-leave-to { opacity: 0; transform: translateY(-4px); }

.fb-overlay {
  position: fixed;
  inset: 0;
  background: rgba(15, 23, 42, 0.32);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 3100;
}
.fb-dialog {
  width: 340px;
  background: var(--ink-2);
  border: 1px solid var(--line);
  border-radius: var(--radius-m);
  box-shadow: 0 8px 28px rgba(15, 23, 42, 0.18);
  padding: 20px 20px 16px;
}
.fb-title {
  font-family: var(--font-display);
  font-size: 15px;
  font-weight: 600;
  margin-bottom: 8px;
}
.fb-body {
  font-size: 13px;
  color: var(--text-2);
  line-height: 1.6;
  margin-bottom: 18px;
}
.fb-actions { display: flex; justify-content: flex-end; gap: 10px; }
.fb-btn {
  border-radius: var(--radius-s);
  padding: 8px 18px;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  transition: background 0.15s, color 0.15s, border-color 0.15s;
}
.fb-btn.ghost {
  background: transparent;
  border: 1px solid var(--line);
  color: var(--text-2);
}
.fb-btn.ghost:hover { color: var(--text-1); border-color: var(--text-3); }
.fb-btn.primary {
  background: var(--signal);
  border: none;
  color: #fff;
}
.fb-btn.primary:hover { background: #3b74f0; }
.fb-btn.danger {
  background: var(--signal);
  border: none;
  color: #fff;
}
.fb-btn.danger:hover { background: #1d4fc4; }

@media (prefers-reduced-motion: reduce) {
  .fb-t-enter-active, .fb-t-leave-active { transition: opacity 0.05s; }
}
</style>
