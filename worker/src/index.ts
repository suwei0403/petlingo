// Cloudflare Worker：讓 GitHub Pages 上的網頁版也能用 Claude。
// 1. 金鑰（ANTHROPIC_API_KEY）只存在 Cloudflare，網頁看不到。
// 2. 只接受允許的網頁來源（ALLOWED_ORIGINS）。
// 3. 必須帶正確的「AI 通行碼」（ACCESS_CODE），陌生人拿到網址也不能用。
// 4. 每個 IP 每分鐘有次數上限（LIMITER）。
// Prompt 與輸出把關和本機版完全相同（server/core.ts）。
import Anthropic from '@anthropic-ai/sdk'
import { MODEL, runTask, why, type Task } from '../../server/core'

interface Env {
  ANTHROPIC_API_KEY?: string
  ACCESS_CODE?: string
  ALLOWED_ORIGINS: string
  LIMITER?: { limit(o: { key: string }): Promise<{ success: boolean }> }
}

const MAX_BODY = 6_000_000

function sameCode(a: string, b: string) {
  if (a.length !== b.length) return false
  let d = 0
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return d === 0
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const origin = req.headers.get('Origin') ?? ''
    const allowed = env.ALLOWED_ORIGINS.split(',').map((s) => s.trim())
    const okOrigin = allowed.includes(origin)
    const cors: Record<string, string> = okOrigin
      ? { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Headers': 'Content-Type, X-PetLingo-Code', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Max-Age': '86400', Vary: 'Origin' }
      : {}
    const json = (code: number, body: unknown) => new Response(JSON.stringify(body), { status: code, headers: { ...cors, 'Content-Type': 'application/json; charset=utf-8' } })

    const url = new URL(req.url)
    if (url.pathname !== '/api/ai') return json(404, { error: 'not found' })
    if (req.method === 'OPTIONS') return new Response(null, { status: okOrigin ? 204 : 403, headers: cors })
    if (!okOrigin) return json(403, { fallback: true, why: 'origin' })
    if (req.method === 'GET') return json(200, { configured: !!env.ANTHROPIC_API_KEY && !!env.ACCESS_CODE, needCode: true, model: MODEL })
    if (req.method !== 'POST') return json(405, { error: 'method' })

    if (!env.ANTHROPIC_API_KEY || !env.ACCESS_CODE) return json(503, { fallback: true, why: 'not_configured' })
    if (!sameCode(req.headers.get('X-PetLingo-Code') ?? '', env.ACCESS_CODE)) return json(401, { fallback: true, why: 'code' })
    if (env.LIMITER) {
      const ip = req.headers.get('CF-Connecting-IP') ?? 'unknown'
      if (!(await env.LIMITER.limit({ key: ip })).success) return json(429, { fallback: true, why: 'too_many' })
    }
    const len = Number(req.headers.get('Content-Length') ?? 0)
    if (len > MAX_BODY) return json(413, { fallback: true, why: 'too_big' })

    let task: Task
    try {
      const raw = await req.text()
      if (raw.length > MAX_BODY) return json(413, { fallback: true, why: 'too_big' })
      task = JSON.parse(raw) as Task
    } catch {
      return json(400, { fallback: true, why: 'bad_json' })
    }
    if ((task as { task?: string }).task === 'ping') return json(200, { pong: true })
    try {
      const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY })
      return json(200, await runTask(client, task))
    } catch (e) {
      const w = why(e)
      console.warn('PetLingo AI fallback:', w)
      return json(503, { fallback: true, why: w })
    }
  },
}
