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
  /** 安全分享的密文暫存（KV）。沒綁就不提供分享功能 */
  SHARES?: KV
}

/** 只用到的 Cloudflare KV 方法（不另外裝 workers-types） */
interface KV {
  put(key: string, value: ArrayBuffer | string, opt?: { expirationTtl?: number; metadata?: unknown }): Promise<void>
  get<T>(key: string, type: 'json'): Promise<T | null>
  getWithMetadata<M>(key: string, opt: { type: 'arrayBuffer' }): Promise<{ value: ArrayBuffer | null; metadata: M | null }>
  delete(key: string): Promise<void>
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
    if (url.pathname === '/api/share' || url.pathname.startsWith('/api/share/')) return handleShare(req, env, url, okOrigin, cors)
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

// ---------------- 安全分享 ----------------
// 網頁先用 AES-GCM 加密，這裡只存密文；金鑰在網址 # 後面，伺服器拿不到，所以看不到內容。
// 資料：KV「s:<id>」＝密文（metadata：token 雜湊、是否開一次就銷毀），到期由 KV 自動刪除。
//      KV「t:<id>」＝墓碑（已被開啟／已撤銷），讓飼主查得到狀態。
// 限制：KV 是最終一致、邊緣節點會快取約 60 秒，所以「開一次」與「撤銷」在不同地區同時讀取時，
//      極短時間內可能還讀得到；要嚴格保證需改用 Durable Objects。
interface Meta { th: string; once: boolean; exp: number }
interface Tomb { th: string; state: 'opened' | 'revoked'; at: number }
const SHARE_MAX = 5_000_000
const rand = (n: number) => { const u = crypto.getRandomValues(new Uint8Array(n)); let s = ''; u.forEach((c) => (s += String.fromCharCode(c))); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') }
async function sha(s: string) { const h = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))); return [...h].map((b) => b.toString(16).padStart(2, '0')).join('') }

async function handleShare(req: Request, env: Env, url: URL, okOrigin: boolean, cors: Record<string, string>): Promise<Response> {
  // 讀取／查詢／撤銷不需要限制來源（獸醫手機可能從區網網址打開；內容是密文，撤銷要 token）
  const open: Record<string, string> = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type, X-PetLingo-Code, X-Share-Token, X-Share-Ttl, X-Share-Once', 'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS', 'Access-Control-Max-Age': '86400' }
  const h = url.pathname === '/api/share' && req.method === 'POST' ? cors : open
  const json = (code: number, body: unknown) => new Response(JSON.stringify(body), { status: code, headers: { ...h, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } })
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: url.pathname === '/api/share' ? { ...open, ...cors } : open })
  const kv = env.SHARES
  const parts = url.pathname.split('/').slice(3) // ['<id>', 'status'?]
  const id = parts[0] ?? ''

  if (!id) {
    if (req.method === 'GET') return json(200, { configured: !!kv && !!env.ACCESS_CODE })
    if (req.method !== 'POST') return json(405, { why: 'method' })
    if (!okOrigin) return json(403, { why: 'origin' })
    if (!kv || !env.ACCESS_CODE) return json(503, { why: 'not_configured' })
    if (!sameCode(req.headers.get('X-PetLingo-Code') ?? '', env.ACCESS_CODE)) return json(401, { why: 'code' })
    if (env.LIMITER && !(await env.LIMITER.limit({ key: 'share:' + (req.headers.get('CF-Connecting-IP') ?? 'unknown') })).success) return json(429, { why: 'too_many' })
    if (Number(req.headers.get('Content-Length') ?? 0) > SHARE_MAX) return json(413, { why: 'too_big' })
    const body = await req.arrayBuffer()
    if (body.byteLength > SHARE_MAX) return json(413, { why: 'too_big' })
    if (body.byteLength < 29) return json(400, { why: 'bad_body' })
    // 最短 5 分鐘，最長 7 天
    const ttl = Math.min(7 * 86400, Math.max(300, Number(req.headers.get('X-Share-Ttl')) || 86400))
    const once = req.headers.get('X-Share-Once') === '1'
    const sid = rand(16)
    const token = rand(24)
    const meta: Meta = { th: await sha(token), once, exp: Date.now() + ttl * 1000 }
    await kv.put('s:' + sid, body, { expirationTtl: ttl, metadata: meta })
    return json(200, { id: sid, token, exp: meta.exp })
  }

  if (!kv) return json(503, { why: 'not_configured' })
  if (!/^[A-Za-z0-9_-]{10,40}$/.test(id)) return json(404, { why: 'gone' })
  const { value, metadata } = await kv.getWithMetadata<Meta>('s:' + id, { type: 'arrayBuffer' })
  const tomb = value ? null : await kv.get<Tomb>('t:' + id, 'json')

  if (parts[1] === 'status' && req.method === 'GET') {
    const th = await sha(req.headers.get('X-Share-Token') ?? '')
    if (metadata && metadata.th === th) return json(200, { state: 'alive', exp: metadata.exp })
    if (tomb && tomb.th === th) return json(200, { state: tomb.state, openedAt: tomb.state === 'opened' ? tomb.at : undefined })
    return json(200, { state: 'expired' })
  }

  if (req.method === 'DELETE') {
    const th = await sha(req.headers.get('X-Share-Token') ?? '')
    if (!metadata) return json(404, { why: 'gone' })
    if (metadata.th !== th) return json(403, { why: 'token' })
    await kv.delete('s:' + id)
    await kv.put('t:' + id, JSON.stringify({ th, state: 'revoked', at: Date.now() } satisfies Tomb), { expirationTtl: Math.max(60, Math.ceil((metadata.exp - Date.now()) / 1000)) })
    return json(200, { ok: true })
  }

  if (req.method !== 'GET' || parts.length > 1) return json(405, { why: 'method' })
  if (!value || !metadata) return tomb ? json(410, { why: tomb.state === 'opened' ? 'opened' : 'gone' }) : json(404, { why: 'gone' })
  if (metadata.once) {
    await kv.delete('s:' + id)
    await kv.put('t:' + id, JSON.stringify({ th: metadata.th, state: 'opened', at: Date.now() } satisfies Tomb), { expirationTtl: Math.max(60, Math.ceil((metadata.exp - Date.now()) / 1000)) })
  }
  return new Response(value, { headers: { ...h, 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store' } })
}
