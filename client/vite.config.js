import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  server: {
    // Windows 上 localhost 会只绑 [::1]，而这条 IPv6 回环连接会被拒绝
    host: '127.0.0.1',
    proxy: {
      // 仅代理 API（`/uav/...`、`/library/...`），不要匹配页面路由 `/uav`
      // 否则刷新 `/uav?ip=&port=` 会拿到 server/public 的旧包并白屏
      '/library/': { target: 'http://127.0.0.1:3001', changeOrigin: true },
      '/uav/': { target: 'http://127.0.0.1:3001', changeOrigin: true },
    },
  },
  test: {
    environment: 'jsdom',
    setupFiles: './src/test/setup.ts',
  },
})
