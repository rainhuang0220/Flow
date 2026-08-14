import { createApp } from 'vue'
import { createPinia } from 'pinia'
// Element Plus 按需注册（设计文档 §7 包体纪律）：全量 app.use(ElementPlus)
// 会把全部组件与 300+ 图标打进主 chunk。模板只用下列 8 个组件 + 8 个图标；
// toast/确认弹窗走自研反馈层（@/utils/feedback，设计文档 §5.4），不依赖 EP。
import {
  ElButton,
  ElCard,
  ElDialog,
  ElForm,
  ElFormItem,
  ElIcon,
  ElInput,
  ElInputNumber
} from 'element-plus'
import {
  Check,
  Close,
  Document,
  Microphone,
  Monitor,
  Mute,
  VideoCamera,
  VideoPause
} from '@element-plus/icons-vue'
import 'element-plus/dist/index.css'
import './styles/global.css'

import App from './App.vue'
import router from './router'

const app = createApp(App)

const epComponents = {
  ElButton, ElCard, ElDialog, ElForm, ElFormItem, ElIcon, ElInput, ElInputNumber,
  Check, Close, Document, Microphone, Monitor, Mute, VideoCamera, VideoPause
}
for (const [name, component] of Object.entries(epComponents)) {
  app.component(name, component)
}

app.use(createPinia())
app.use(router)

app.mount('#app')
