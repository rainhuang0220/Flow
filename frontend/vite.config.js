import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import AutoImport from 'unplugin-auto-import/vite'
import Components from 'unplugin-vue-components/vite'
import { ElementPlusResolver } from 'unplugin-vue-components/resolvers'
import { fileURLToPath, URL } from 'node:url'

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
    proxy: {
      '/api': {
        target: process.env.VITE_API_PROXY || 'http://127.0.0.1:8080',
        changeOrigin: true
      },
      '/ws': {
        target: (process.env.VITE_API_PROXY || 'http://127.0.0.1:8080').replace(/^http/, 'ws'),
        ws: true
      },
      // SFU（信令 WebSocket + HTTP API 同端口）：/sfu/ws → ws://127.0.0.1:7100/ws
      '/sfu': {
        target: process.env.VITE_SFU_PROXY || 'http://127.0.0.1:7100',
        ws: true,
        changeOrigin: true,
        rewrite: (p) => p.replace(/^\/sfu/, '')
      }
    }
  }
})
