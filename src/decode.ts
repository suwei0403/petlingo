// 毛語解碼：先檢索知識庫 → 有 AI 就請 AI 依「檢索到的段落」說明，沒有就用規則版。
// 提醒程度一律由規則決定（不讓 AI 決定），AI 只負責把說明寫得好懂。
import { askAI } from './ai'
import { describe, type DayCheck } from './analysis'
import { retrieve, type Passage } from './kb'
import { expandQuery, hitToPassage, searchDocs } from './docs'
import type { DecodeResult, Pet } from './store'

export interface DecodeInput { pet: Pet; fgs: (number | null)[] | null; signals: string[]; context: string[]; note: string; check: DayCheck | null }

const CONTEXT_EXPLAINS: Record<string, string[]> = {
  舔嘴: ['剛吃完'], 打哈欠: ['剛睡醒或想睡'], 喘氣不停: ['剛玩完', '天氣熱'],
}

export function fgsTotal(fgs: (number | null)[] | null) {
  if (!fgs) return null
  const done = fgs.filter((v): v is number => v !== null)
  return done.length ? { total: done.reduce((a, b) => a + b, 0), done: done.length } : null
}

function concernTags(check: DayCheck | null): string[] {
  if (!check) return []
  const t: string[] = []
  for (const d of check.concerns) {
    if (d.key === 'food') t.push('食慾下降', 'food')
    else if (d.key === 'activity') t.push('活動減少')
    else if (d.key === 'weight') t.push('weight')
    else if (d.key === 'water') t.push('water')
    else if (d.key.startsWith('zone:')) t.push('躲藏增加')
    else if (d.key === 'pose:eat') t.push('食慾下降')
    else if (d.key === 'pose:lowHead') t.push('fgs')
  }
  if (t.length) t.push('trend')
  return t
}

export function plan(input: DecodeInput) {
  const f = fgsTotal(input.fgs)
  const tags = [...input.signals, ...input.context, ...concernTags(input.check)]
  if (f) tags.push('fgs')
  if (f && f.total >= 4) tags.push('fgs-high')
  const builtIn = retrieve(input.pet.species, tags, 6)
  // 使用者上傳的文件：用勾選的行為＋情境＋同義詞＋補充說明去查
  const query = expandQuery(tags.filter((t) => !['food', 'water', 'weight', 'trend', 'fgs-high'].includes(t))) + ' ' + input.note
  const userHits = query.trim() ? searchDocs(query, 3, input.pet.species) : []
  const userPassages = userHits.map(hitToPassage)
  const passages = [...builtIn, ...userPassages]
  // 被日常情境解釋得通的訊號，不列入計數
  const explained = input.signals.filter((s) => (CONTEXT_EXPLAINS[s] ?? []).some((c) => input.context.includes(c)))
  const effective = input.signals.filter((s) => !explained.includes(s))
  const concerns = input.check?.concerns ?? []
  const total = effective.length + concerns.length
  let level: DecodeResult['level'] = total >= 3 ? 2 : total >= 1 ? 1 : 0
  const fgsHigh = !!f && f.total >= 4
  const catNoFood = input.pet.species === 'cat' && (input.signals.includes('食慾下降') || concerns.some((d) => d.key === 'food'))
  if (fgsHigh || input.check?.level === 3 || (catNoFood && total >= 3)) level = 3
  return { passages, userPassages, query, explained, effective, level, f, fgsHigh }
}

const SUGGEST = [
  '目前看起來沒有特別的變化，照平常照顧就好。',
  '先記錄下來、持續觀察，暫時不用緊張。若一兩天內又出現其他變化，再回來看看。',
  '有幾項訊號同時出現，建議今明兩天多留意吃喝、活動與躲藏，並持續記錄。',
  '建議儘早諮詢獸醫師，並把 PetLingo 的「獸醫摘要」帶去或分享給醫師。',
]

export function ruleDecode(input: DecodeInput): DecodeResult {
  const { passages, userPassages, query, explained, effective, level, f, fgsHigh } = plan(input)
  const points: DecodeResult['points'] = []
  if (f) {
    points.push({
      text: `FGS 表情評分合計 ${f.total} / 10 分${f.done < 5 ? `（${5 - f.done} 項還沒評）` : ''}。${fgsHigh ? '已達研究提出的參考切點（4 分），建議請獸醫評估是否有疼痛。' : '未達研究提出的參考切點（4 分）。'}`,
      cites: ['K01', 'K02'],
    })
  }
  if (explained.length) {
    points.push({ text: `「${explained.join('、')}」在你勾選的情境（${input.context.join('、')}）下很常見，先不當成壓力訊號。`, cites: ['K09'] })
  }
  const used = new Set<string>()
  for (const p of passages) {
    if (p.id === 'K16' || p.id === 'K09' || p.id === 'K01' || p.id === 'K02') continue
    const hit = effective.filter((s) => p.tags.includes(s) && !used.has(s))
    if (!hit.length) continue
    hit.forEach((s) => used.add(s))
    points.push({ text: `你觀察到「${hit.join('、')}」── ${p.title}：${firstSentence(p.text)}`, cites: [p.id] })
  }
  for (const p of userPassages) {
    points.push({ text: `你的文件${p.title}提到：「${excerpt(p.text, query)}」`, cites: [p.id] })
  }
  const left = effective.filter((s) => !used.has(s))
  if (left.length) points.push({ text: `「${left.join('、')}」目前知識庫裡沒有對應的資料，所以先不解讀，只記錄下來。`, cites: [] })
  const concerns = input.check?.concerns ?? []
  if (concerns.length) {
    const ctx = passages.find((p) => p.id === 'K05') && input.context.includes('家裡有變動')
    points.push({
      text: `感測資料也顯示今天和牠自己的平常不同：${concerns.map(describe).join('；')}。${ctx ? '不過家裡最近有變動，躲藏增加也可能是適應環境。' : ''}`,
      cites: ['K16', ...(ctx ? ['K05'] : [])],
    })
  }
  if (input.pet.species === 'cat' && concerns.some((d) => d.key === 'food') && passages.some((p) => p.id === 'K06')) {
    points.push({ text: '貓咪食量明顯下降時不宜在家長時間觀望，若持續下去應儘早與獸醫聯絡。', cites: ['K06'] })
  }
  if (input.check?.flags.length) points.push({ text: `需要注意：${input.check.flags.join('、')}。`, cites: input.pet.species === 'cat' ? ['K06'] : ['K14'] })
  const n = effective.length + concerns.length
  const summary = n === 0 && !fgsHigh
    ? `目前沒有偵測到明顯偏離 ${input.pet.name} 平常的訊號。`
    : `共有 ${n} 項訊號${fgsHigh ? '，且 FGS 達參考切點' : ''}。單一動作不等於生病，重點是「多項變化同時出現」。`
  return { by: 'rule', summary, points, suggestion: SUGGEST[level], level }
}

/** 從段落裡挑出和查詢最相關的一句（最多 120 字） */
export function excerpt(text: string, query: string) {
  const q = query.toLowerCase().split(/\s+/).filter((w) => w.length >= 2)
  const sents = text.replace(/\n/g, ' ').split(/(?<=[。！？.!?；;])\s*/).filter((x) => x.trim().length > 4)
  let best = sents[0] ?? text, bestScore = -1
  for (const st of sents) {
    const l = st.toLowerCase()
    const sc = q.reduce((a, w) => a + (l.includes(w) ? w.length : 0), 0)
    if (sc > bestScore) { best = st; bestScore = sc }
  }
  best = best.trim()
  return best.length > 120 ? best.slice(0, 118) + '…' : best
}

const firstSentence = (t: string) => { const i = t.indexOf('。'); return i > 0 ? t.slice(0, i + 1) : t }

export async function decode(input: DecodeInput): Promise<DecodeResult> {
  const base = ruleDecode(input)
  const { passages, explained, level, f } = plan(input)
  const out = await askAI<{ summary: string; points: { text: string; cites: string[] }[]; suggestion: string }>({
    task: 'decode',
    species: input.pet.species === 'cat' ? '貓' : '狗',
    petName: input.pet.name,
    fgs: f ? `${f.total}/10（評了 ${f.done} 項）` : '',
    signals: input.signals,
    explained,
    context: input.context,
    note: input.note,
    baseline: (input.check?.concerns ?? []).map(describe),
    flags: input.check?.flags ?? [],
    level: ['沒有特別變化', '持續觀察', '多留意', '建議諮詢獸醫師'][level],
    passages: passages.map((p: Passage) => ({ id: p.id, title: p.title, text: p.text })),
  })
  if (!out) return base
  return { by: 'ai', summary: out.summary, points: out.points, suggestion: out.suggestion || base.suggestion, level }
}
