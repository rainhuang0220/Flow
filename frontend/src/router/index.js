import { createRouter, createWebHistory } from 'vue-router'
import { guestSession } from '@/utils/guest-session'
import { showFailure } from '@/utils/failure'
import { dismissToastScope } from '@/utils/feedback'

const routes = [
  { path:'/meeting/guest', name:'Guest', component:() => import('@/views/GuestPage.vue') },
  { path: '/meeting/companion', name: 'Companion', component: () => import('@/devices/CompanionPage.vue') },
  {
    path: '/',
    name: 'Home',
    component: () => import('@/views/HomePage.vue')
  },
  {
    path: '/login',
    name: 'Login',
    component: () => import('@/views/LoginPage.vue')
  },
  {
    path: '/meeting/:roomId',
    name: 'Meeting',
    component: () => import('@/views/MeetingPage.vue'),
    props: true
  },
  {
    path: '/invite/:id([1-9][0-9]{0,18})',
    name: 'InviteLink',
    component: () => import('@/views/InviteLinkPage.vue')
  },
  {
    path: '/history',
    name: 'History',
    component: () => import('@/views/HistoryPage.vue')
  },
  {
    path: '/friends',
    redirect: to => ({ path: '/', query: { ...to.query, friends: '1' } })
  },
  {
    path: '/admin',
    name: 'Admin',
    component: () => import('@/views/AdminPage.vue')
  }
]

const router = createRouter({
  history: createWebHistory(),
  routes
})

// 登录前置（设计文档 §1 决策）：会议页必须登录，未登录带 redirect 去登录页
router.beforeEach((to) => {
  if (!to.matched.length) {
    const status = /^\/(403|500|502|503|504)$/.test(to.path) ? Number(to.path.slice(1)) : 404
    if (showFailure(status, to.fullPath)) return false
    return { name: 'Home' }
  }
  const needsLogin = to.name === 'Companion' || to.name === 'Meeting' || to.name === 'InviteLink' || to.name === 'History' || to.name === 'Admin'
  if (guestSession) {
    if (to.name === 'Meeting' && to.params.roomId === guestSession.room) return
    sessionStorage.removeItem('flow.guest')
    location.replace('/')
    return false
  }
  if (needsLogin && !localStorage.getItem('token')) {
    return { name: 'Login', query: { redirect: to.fullPath } }
  }
})

router.onError((error, to) => {
  if (/dynamically imported module|module script|loading css chunk|preload CSS/i.test(error.message))
    showFailure(500, to.fullPath)
})

router.afterEach((to, from, failure) => {
  if (!failure && to.name === 'Meeting' && to.path !== from.path) dismissToastScope('meeting-end')
})

export default router
