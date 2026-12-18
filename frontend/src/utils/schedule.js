// datetime-local uses the device time zone. Only epoch milliseconds cross the API.
export function localMinute(timestamp) {
  const d = new Date(timestamp)
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
}

export function scheduleTime(value) {
  const timestamp = Date.parse(value)
  // Reject nonexistent wall times during a daylight-saving transition.
  return Number.isFinite(timestamp) && localMinute(timestamp) === value ? timestamp : null
}

export function formatSchedule(timestamp) {
  if (!timestamp) return ''
  const d = new Date(timestamp)
  const year = d.getFullYear() === new Date().getFullYear() ? '' : d.getFullYear() + '年'
  return `${year}${d.getMonth() + 1}月${d.getDate()}日 ${localMinute(timestamp).slice(11)}`
}

export function meetingStatus(room, now) {
  if (room.status === 2) return room.scheduledAt <= now ? '可入会' : '已预定'
  if (room.status === 1) return '进行中'
  return room.scheduledAt && !room.startTime ? '已取消' : '已结束'
}
