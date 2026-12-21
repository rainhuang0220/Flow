import { shallowRef } from 'vue'

export const pendingRoom = shallowRef(null)

export function waitForApproval(roomId, api) {
  pendingRoom.value?.cancel()
  const path = '/meeting/' + roomId + '/lobby'
  return new Promise((resolve, reject) => {
    let timer, done = false
    const finish = error => {
      if (done) return
      done = true
      clearTimeout(timer)
      pendingRoom.value = null
      error ? reject(error) : resolve()
    }
    pendingRoom.value = {
      roomId,
      cancel() {
        if (done) return
        api.delete(path).catch(() => {})
        finish(new Error('已取消等候'))
      }
    }
    async function poll() {
      try {
        const {data} = await api.get(path)
        if (done) return
        if (data.data === 'APPROVED') return finish()
        const reasons = { DENIED:'主持人拒绝了本次申请', LOCKED:'会议已锁定', BANNED:'主持人已禁止再次加入' }
        if (data.data !== 'WAITING') return finish(new Error(reasons[data.data] || '申请已过期，请重新加入'))
        timer = setTimeout(poll, 2000)
      } catch (e) { finish(e) }
    }
    poll()
  })
}
