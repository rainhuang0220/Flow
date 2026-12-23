import { defineConfig } from 'vite'
import { clientDownloads } from './scripts/installers.mjs'
import { offlineSurf } from './scripts/surf.mjs'
import { companionDownload } from './scripts/companion.mjs'
import vue from '@vitejs/plugin-vue'
import AutoImport from 'unplugin-auto-import/vite'
import Components from 'unplugin-vue-components/vite'
import { ElementPlusResolver } from 'unplugin-vue-components/resolvers'
import { fileURLToPath, URL } from 'node:url'

// 开发服务器与生产预览共用同一套代理，保证 preview 是可信的类生产环境（PWA 测试用）
// 代理目标可由环境变量覆盖，便于各协作会话指向自己的 Spring/SFU 端口
const apiTarget = process.env.VITE_API_PROXY || 'http://127.0.0.1:8080'
const sfuTarget = process.env.VITE_SFU_PROXY || 'http://127.0.0.1:7100'
const proxy = {
  '/api': {
    target: apiTarget,
    changeOrigin: true
  },
  '/ws': {
    target: apiTarget.replace(/^http/, 'ws'),
    ws: true
  },
  // SFU（信令 WebSocket + HTTP API 同端口）：/sfu/ws → ws://127.0.0.1:7100/ws
  '/sfu': {
    target: sfuTarget,
    ws: true,
    changeOrigin: true,
    rewrite: (p) => p.replace(/^\/sfu/, '')
  }
}

export default defineConfig({
  // Vue 插件转换模板后才引入这些模块。预先打包，避免冷启动打开会议页时
  // 重建依赖并重载，尤其是关闭 HMR 的自动化与本地联调。
  optimizeDeps: {
    include: ['element-plus/es', 'element-plus/es/components/base/style/css', 'element-plus/es/components/icon/style/css']
  },
  plugins: [
    vue(),
    companionDownload(),
    clientDownloads(),
    process.env.VITE_PACKAGED !== '1' && offlineSurf(),
    AutoImport({
      resolvers: [ElementPlusResolver()],
      imports: ['vue', 'vue-router', 'pinia'],
      dts: 'src/auto-imports.d.ts'
    }),
    Components({
      resolvers: [ElementPlusResolver()],
      dts: 'src/components.d.ts'
    })
  ],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url))
    }
  },
  server: {
    port: 3000,
    proxy
  },
  preview: {
    port: 4173,
    proxy
  }
})
