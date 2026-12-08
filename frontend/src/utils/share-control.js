// Dock copy for the existing share button. The click still goes through
// onShareButton; this only decides the words the person sees.

export function shareDockLabel({
  sharing = false,
  narrow = false,
  hosted = false,
  holdsScreen = false,
  isHost = false,
  requested = false,
  blocked = false,
  blockText = ''
} = {}) {
  if (sharing) return { visible: '停止共享', title: '停止共享' }
  if (blocked) {
    return { visible: narrow ? '共享' : '共享屏幕', title: blockText || '屏幕共享' }
  }
  if (hosted && !holdsScreen && !isHost) {
    return requested
      ? { visible: narrow ? '取消' : '取消申请', title: '取消共享申请' }
      : { visible: narrow ? '申请' : '申请共享', title: '申请共享' }
  }
  return { visible: narrow ? '共享' : '共享屏幕', title: '屏幕共享' }
}
