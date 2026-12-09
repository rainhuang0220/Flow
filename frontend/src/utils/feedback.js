/**
 * Flow 反馈层（设计文档 §5.4）—— 自研 toast / confirm，替代 Element Plus 默认样式。
 * 语气：冷静、简短、设备回显；视觉：令牌驱动，与房间 chip / 引导卡同一语言。
 *
 * 用法：
 *   import { toast, confirmBox } from '@/utils/feedback'
 *   toast.success('已复制') / toast.info(...) / toast.warning(...) / toast.error(...)
 *   await confirmBox({ title, message, confirmText, cancelText, danger }) // 取消 reject
 */
import { reactive } from 'vue'

let seq = 0

export const feedbackState = reactive({
  toasts: [], // { id, message, type }
  confirm: null // { title, message, confirmText, cancelText, danger, resolve, reject }
})

function dismiss(id) {
  const i = feedbackState.toasts.findIndex(t => t.id === id)
  if (i !== -1) feedbackState.toasts.splice(i, 1)
}

function show(message, type, scope) {
  const id = ++seq
  feedbackState.toasts.push({ id, message: String(message), type, scope })
  setTimeout(() => dismiss(id), 2600)
}

export const toast = {
  success: (m, scope) => show(m, 'success', scope),
  info: (m, scope) => show(m, 'info', scope),
  warning: (m, scope) => show(m, 'warning', scope),
  error: (m, scope) => show(m, 'error', scope)
}

export function dismissToastScope(scope) {
  for (const t of [...feedbackState.toasts]) {
    if (t.scope === scope) dismiss(t.id)
  }
}

export function confirmBox({ title, message, confirmText = '确定', cancelText = '取消', danger = false }) {
  return new Promise((resolve, reject) => {
    // 同时只允许一个确认框；新的请求顶掉旧的并按取消处理
    if (feedbackState.confirm) feedbackState.confirm.reject()
    feedbackState.confirm = { title, message, confirmText, cancelText, danger, resolve, reject }
  })
}

export function settleConfirm(ok) {
  const c = feedbackState.confirm
  if (!c) return
  feedbackState.confirm = null
  if (ok) c.resolve()
  else c.reject()
}
