// 毛語解碼的伺服器端（Vite 中介層）：呼叫 Claude。
// 金鑰只在這裡讀取（.env 的 ANTHROPIC_API_KEY），不會進到前端。
// 鐵則：只能根據前端檢索到的知識庫段落說明、每點都要標引用；不診斷、不猜病名。
import type { Plugin } from 'vite'
import { networkInterfaces } from 'node:os'
import Anthropic from '@anthropic-ai/sdk'

const MODEL = 'claude-opus-5-5'

const SYSTEM = `你是「毛語蒟蒻 PetLingo」寵物健康軌跡系統裡的「毛語解碼」說明員，對象是一般飼主（包含國小學生）。

你的工作：把飼主勾選的行為、情境，以及感測器發現的「和牠自己平常不一樣」的地方，用好懂的話整理說明。

必須遵守：
1. 只能使用使用者訊息裡提供的「知識庫段落」當作依據。每一個說明點都要在 cites 列出所根據的段落編號（例如 "K03"）。找不到依據的訊號，就直接說「知識庫沒有對應資料，先不解讀，只記錄」，cites 給空陣列。不可以引用沒提供的編號，不可以自己補充外部知識。
2. 絕對不做診斷、不猜病名、不說「牠得了／患有／一定是」。疾病判斷交給獸醫師。
3. 單一動作不等於生病；若某訊號已被日常情境解釋（例如剛吃完而舔嘴），要說明先不當成壓力訊號。
4. 提醒程度已由系統規則決定（會告訴你），suggestion 要和它一致，不可以更嚴重也不可以更輕微。
5. 用台灣繁體中文、口語、溫和、具體。summary 一到兩句（60 字內），points 2～5 點、每點 70 字內，suggestion 一到兩句。
6. 不要提到你是 AI 模型或任何公司名稱。`

interface DecodeTask {
  task: 'decode'
  species: string
  petName: string
  fgs: string
  signals: string[]
  explained: string[]
  context: string[]
  note: string
  baseline: string[]
  flags: string[]
  level: string
  passages: { id: string; title: string; text: string }[]
}

const schema = {
  type: 'object',
  properties: {
    summary: { type: 'string' },
    points: {
      type: 'array',
      items: {
        type: 'object',
        properties: { text: { type: 'string' }, cites: { type: 'array', items: { type: 'string' } } },
        required: ['text', 'cites'],
        additionalProperties: false,
      },
    },
    suggestion: { type: 'string' },
  },
  required: ['summary', 'points', 'suggestion'],
  additionalProperties: false,
}

function prompt(t: DecodeTask) {
  const kb = t.passages.map((p) => `[${p.id}] ${p.title}\n${p.text}`).join('\n\n')
  return `知識庫段落（只能用這些）：
${kb}

毛孩：${t.petName}（${t.species}）
飼主勾選的行為：${t.signals.join('、') || '（沒有）'}
其中被日常情境解釋得通、先不算的：${t.explained.join('、') || '（沒有）'}
當下情境：${t.context.join('、') || '（沒有）'}
FGS 表情評分：${t.fgs || '（沒有評）'}
感測器發現和平常不同的地方：${t.baseline.join('；') || '（沒有）'}
明確警訊：${t.flags.join('、') || '（沒有）'}
飼主補充：${t.note || '（沒有）'}
系統判定的提醒程度：${t.level}

請整理說明。`
}

/** 輸出把關：引用必須在提供的段落裡；不能有診斷字眼 */
const BANNED = /確診|診斷為|診斷出|一定是|得了|患有|罹患|罹病/
function check(out: { summary: string; points: { text: string; cites: string[] }[]; suggestion: string }, ids: Set<string>) {
  if (BANNED.test(JSON.stringify(out))) return false
  return out.points.every((p) => p.cites.every((c) => ids.has(c)))
}

let client: Anthropic | null = null
const getClient = () => (client ??= new Anthropic())

async function run(t: DecodeTask) {
  if (t.task !== 'decode') throw new Error('unknown task')
  const res = await getClient().beta.messages.create({
    model: MODEL,
    max_tokens: 8000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    output_config: { effort: 'low', format: { type: 'json_schema', schema } },
    system: SYSTEM,
    messages: [{ role: 'user', content: prompt(t) }],
  })
  if (res.stop_reason === 'refusal') throw new Error('refusal')
  const text = res.content.find((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text')?.text
  if (!text) throw new Error('empty')
  const out = JSON.parse(text)
  if (!check(out, new Set(t.passages.map((p) => p.id)))) throw new Error('guard')
  return out
}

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
    req.on('data', (c) => { raw += c; if (raw.length > 1_000_000) req.destroy() })
    req.on('end', async () => {
      try {
        send(200, await run(JSON.parse(raw) as DecodeTask))
      } catch (e) {
        let why = 'error'
        if (e instanceof Anthropic.AuthenticationError) why = 'auth'
        else if (e instanceof Anthropic.RateLimitError) why = 'rate_limit'
        else if (e instanceof Anthropic.APIConnectionError) why = 'offline'
        else if (e instanceof Anthropic.APIError) why = `api_${e.status}`
        else if (e instanceof Error) why = e.message.slice(0, 80)
        console.warn('[毛語解碼] 退回本機規則版：', why)
        send(503, { fallback: true, why })
      }
    })
  }
  return {
    name: 'petlingo-ai-api',
    configureServer(s) { s.middlewares.use(mw) },
    configurePreviewServer(s) { s.middlewares.use(mw) },
  }
}
