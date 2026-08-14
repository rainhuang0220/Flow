// 会议号 = 9 位数字（后端生成），UI 三段分组显示：123 456 789
// 输入框允许用户带空格粘贴/输入，提交前一律 normalize 成纯数字
export function formatRoomId(id) {
  const digits = String(id ?? '').replace(/\D/g, '')
  return digits.replace(/(\d{3})(?=\d)/g, '$1 ')
}

export function normalizeRoomId(input) {
  return String(input ?? '').replace(/\D/g, '').slice(0, 9)
}
