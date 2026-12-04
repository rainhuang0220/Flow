import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import AutoImport from 'unplugin-auto-import/vite'
import Components from 'unplugin-vue-components/vite'
import { ElementPlusResolver } from 'unplugin-vue-components/resolvers'
import { fileURLToPath, URL } from 'node:url'

// 开发服务器与生产预览共用同一套代理，保证 preview 是可信的类生产环境（PWA 测试用）
const proxy = {
  '/api': {
    target: 'http://localhost:8080',
    changeOrigin: true
  },
  '/ws': {
    target: 'ws://localhost:8080',
    ws: true
  },
  // SFU（信令 WebSocket + HTTP API 同端口）：/sfu/ws → ws://localhost:7100/ws
  '/sfu': {
    target: 'http://localhost:7100',
    ws: true,
    changeOrigin: true,
    rewrite: (p) => p.replace(/^\/sfu/, '')
  }
}

export default defineConfig({
  plugins: [
    vue(),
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
