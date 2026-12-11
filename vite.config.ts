import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import { aiApi } from './server/aiApi.ts'

export default defineConfig(({ mode }) => {
  // 讀 .env 的 ANTHROPIC_API_KEY 給伺服器端用（不加 VITE_ 前綴，所以不會進到前端）
  const env = loadEnv(mode, process.cwd(), 'ANTHROPIC_')
  for (const [k, v] of Object.entries(env)) if (!process.env[k]) process.env[k] = v
  return { plugins: [react(), aiApi()], base: './', server: { host: true } }
})
