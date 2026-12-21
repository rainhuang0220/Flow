import { defineStore } from 'pinia'
import { ref, computed } from 'vue'
import { guestSession } from '@/utils/guest-session'
import axios from 'axios'
import { disableInvitePush } from '@/utils/invite-push'

const api = axios.create({
  baseURL: '/api',
  timeout: 10000
})

function dropStaleSession() {
  if (guestSession) {
    sessionStorage.removeItem('flow.guest')
    location.replace('/')
    return
  }
  for (const key of ['token', 'userId', 'username', 'displayName', 'role']) {
    localStorage.removeItem(key)
  }
  delete api.defaults.headers.common['Authorization']
  if (!location.pathname.startsWith('/login')) {
    const next = location.pathname + location.search
    location.assign(`/login?redirect=${encodeURIComponent(next)}`)
  }
}

api.interceptors.response.use(
  (response) => response,
  (error) => {
    const message = error?.response?.data?.message
    if (typeof message === 'string' && message) {
      error.message = message
    }
    const url = error?.config?.url || ''
    const sessionRejected = error?.response?.status === 401
      && message === '请先登录'
      && !url.includes('/auth/login')
      && !url.includes('/auth/register')
    if (sessionRejected) dropStaleSession()
    return Promise.reject(error)
  }
)

export const useAuthStore = defineStore('auth', () => {
  const token = ref(guestSession?.token || localStorage.getItem('token') || null)
  if (token.value) api.defaults.headers.common['Authorization'] = `Bearer ${token.value}`
  const userId = ref(guestSession?.userId || localStorage.getItem('userId') || null)
  const username = ref(guestSession?.username || localStorage.getItem('username') || null)
  const displayName = ref(guestSession?.displayName || localStorage.getItem('displayName') || null)
  const role = ref(guestSession?.role || localStorage.getItem('role') || 'USER')

  const isLoggedIn = computed(() => !!token.value)

  async function login(uname, pwd) {
    // 参数名不可叫 username/password：会遮蔽同名 ref，username.value 会写到字符串上
    const response = await api.post('/auth/login', { username: uname, password: pwd })
    if (response.data.code === 200) {
      const data = response.data.data
      token.value = data.token
      userId.value = data.userId
      username.value = data.username
      displayName.value = data.displayName
      role.value = data.role || 'USER'

      localStorage.setItem('token', data.token)
      localStorage.setItem('userId', data.userId)
      localStorage.setItem('username', data.username)
      localStorage.setItem('displayName', data.displayName)
      localStorage.setItem('role', role.value)

      api.defaults.headers.common['Authorization'] = `Bearer ${data.token}`
      return true
    }
    throw new Error(response.data.message)
  }

  async function register(username, password, displayName) {
    const response = await api.post('/auth/register', { username, password, displayName })
    if (response.data.code === 200) {
      return true
    }
    throw new Error(response.data.message)
  }

  async function logout() {
    await disableInvitePush(api).catch(() => {})
    token.value = null
    userId.value = null
    username.value = null
    displayName.value = null
    role.value = 'USER'
    // Keep consent markers and explicitly browser-local, per-account pocket data across logout.
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith('flow.push.prompted.') && !key.startsWith('flow.pocket.')) localStorage.removeItem(key)
    }
    delete api.defaults.headers.common['Authorization']
  }

  function initAuth() {
    if (token.value) {
      api.defaults.headers.common['Authorization'] = `Bearer ${token.value}`
    }
  }

  return {
    token,
    userId,
    username,
    displayName,
    role,
    isLoggedIn,
    login,
    register,
    logout,
    initAuth
  }
})

export { api }
