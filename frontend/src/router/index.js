import { createRouter, createWebHistory } from 'vue-router'

const routes = [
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
    path: '/history',
    name: 'History',
    component: () => import('@/views/HistoryPage.vue')
  },
  {
    path: '/friends',
    name: 'Friends',
    component: () => import('@/views/FriendsPage.vue')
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
  const needsLogin = to.name === 'Meeting' || to.name === 'History' || to.name === 'Admin' || to.name === 'Friends'
  if (needsLogin && !localStorage.getItem('token')) {
    return { name: 'Login', query: { redirect: to.fullPath } }
  }
})

export default router
