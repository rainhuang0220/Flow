// 会议号 = 9 位数字（后端生成），UI 三段分组显示：123 456 789
// 空格和连字符只是分组。多出来的数字、字母不会被裁成另一个会议号。
export function formatRoomId(id) {
  const digits = String(id ?? '').replace(/\D/g, '')
  return digits.replace(/(\d{3})(?=\d)/g, '$1 ')
}

export function inspectRoomId(input) {
  const raw = String(input ?? '').trim()
  if (!raw) return { ok: false, code: 'empty', id: '' }
  const compact = raw.replace(/[\s-]/g, '')
  if (!/^\d+$/.test(compact)) return { ok: false, code: 'invalid', id: '' }
  if (compact.length < 9) return { ok: false, code: 'short', id: compact }
  if (compact.length > 9) return { ok: false, code: 'long', id: '' }
  return { ok: true, code: 'ok', id: compact }
}

export function normalizeRoomId(input) {
  const found = inspectRoomId(input)
  return found.ok ? found.id : ''
}
