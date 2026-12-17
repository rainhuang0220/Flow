import { createApp } from 'vue'
import { createPinia } from 'pinia'
// Element Plus 按需注册（设计文档 §7 包体纪律）：全量 app.use(ElementPlus)
// 会把全部组件与 300+ 图标打进主 chunk。登录页/创建弹窗/密码门全部自研后，
// 模板只剩 ElIcon 一个组件 + 下列 10 个图标；toast/确认弹窗走自研反馈层
// （@/utils/feedback，设计文档 §5.4），不依赖 EP。
import { ElIcon } from 'element-plus'
import {
  Check,
  Close,
  Document,
  Microphone,
  Monitor,
  Mute,
  Brush,
  View,
  Hide
} from '@element-plus/icons-vue'
import 'element-plus/dist/index.css'
import './styles/global.css'

import App from './App.vue'
import router from './router'
import { useAuthStore } from './stores/auth'
import { initPwa } from '@/utils/pwa'

const app = createApp(App)

const epComponents = {
  ElIcon,
  Check, Close, Document, Microphone, Monitor, Mute, Brush, View, Hide
}
for (const [name, component] of Object.entries(epComponents)) {
  app.component(name, component)
}

const pinia = createPinia()
app.use(pinia)
app.use(router)
useAuthStore().initAuth()

if (import.meta.env.VITE_PACKAGED !== '1') initPwa()

app.mount('#app')
