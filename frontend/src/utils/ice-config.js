import { api } from '@/stores/auth'

export function toRtcIceServers(list) {
  if (!Array.isArray(list)) return []
  return list.filter(server => server && server.urls).map(server => {
    const out = { urls: server.urls }
    if (server.username) out.username = server.username
    if (server.credential) out.credential = server.credential
    return out
  })
}

export async function fetchIceServers() {
  const response = await api.get('/meeting/ice')
  if (response.data?.code !== 200) {
    throw new Error(response.data?.message || '无法获取网络配置')
  }
  return toRtcIceServers(response.data.data?.iceServers)
}
