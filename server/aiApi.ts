// 毛語解碼的本機伺服器端（Vite 中介層）：呼叫 Claude（邏輯在 core.ts）。
// 金鑰只在這裡讀取（.env 的 ANTHROPIC_API_KEY），不會進到前端。
// 鐵則：只能根據前端檢索到的知識庫段落說明、每點都要標引用；不診斷、不猜病名。
import type { Plugin } from 'vite'
import { networkInterfaces } from 'node:os'
import Anthropic from '@anthropic-ai/sdk'
import { MODEL, runTask, why, type Task } from './core'

let client: Anthropic | null = null
const getClient = () => (client ??= new Anthropic())

function lanIps() {
  const ips: string[] = []
  for (const list of Object.values(networkInterfaces())) for (const n of list ?? []) if (n.family === 'IPv4' && !n.internal) ips.push(n.address)
  return ips
}

export function aiApi(): Plugin {
  const hasCred = () => !!(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN || process.env.ANTHROPIC_PROFILE)
  const mw = (req: import('http').IncomingMessage, res: import('http').ServerResponse, next: () => void) => {
    const send = (code: number, body: unknown) => {
      res.statusCode = code
      res.setHeader('Content-Type', 'application/json; charset=utf-8')
      res.end(JSON.stringify(body))
    }
    if (req.url?.startsWith('/api/lan')) return send(200, { ips: lanIps() })
    if (!req.url?.startsWith('/api/ai')) return next()
    if (req.method === 'GET') return send(200, { configured: hasCred(), model: MODEL })
    let raw = ''
    req.on('data', (c) => { raw += c; if (raw.length > 6_000_000) req.destroy() })
    req.on('end', async () => {
      try {
        send(200, await runTask(getClient(), JSON.parse(raw) as Task))
      } catch (e) {
        const w = why(e)
        console.warn('[毛語解碼] 退回本機規則版：', w)
        send(503, { fallback: true, why: w })
      }
    })
  }
  return {
    name: 'petlingo-ai-api',
    configureServer(s) { s.middlewares.use(mw) },
    configurePreviewServer(s) { s.middlewares.use(mw) },
  }
}
