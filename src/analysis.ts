// Personal Baseline 個體日常狀態基準＋多訊號判讀。
// 原則：只有一項改變 → 先記錄不提醒；多項同時偏離 → 才提高提醒程度；疾病診斷交給獸醫師。
import { addDays, type DayLog, type Pet, type Reading, type State, type Zone } from './store'

export type Key = string // weight | food | water | activity | zone:床底 | pose:lowHead | pose:eat | pose:pacing
export interface DayValues { date: string; values: Record<Key, number | undefined>; pending: number }

export const LABEL: Record<string, string> = { weight: '體重', food: '食量', water: '飲水', activity: '活動', 'pose:lowHead': '低頭時間', 'pose:eat': '進食姿勢', 'pose:pacing': '徘徊' }
export const POSE_KEYS = ['pose:lowHead', 'pose:eat', 'pose:pacing'] as const
export const UNIT: Record<string, string> = { weight: 'kg', food: 'g', water: 'ml', activity: '分鐘' }
export const labelOf = (k: Key) => (k.startsWith('zone:') ? `${k.slice(5)}停留` : LABEL[k])
export const unitOf = (k: Key) => (k.startsWith('zone:') || k.startsWith('pose:') ? '分鐘' : UNIT[k])
export const fmt = (k: Key, v: number | undefined) => (v === undefined ? '—' : k === 'weight' ? v.toFixed(2) : String(Math.round(v)))

/** 把一天的量測整理成一組數字；「待確認」與「已捨棄」不納入 */
let cacheFor: State | null = null
let cache = new Map<string, DayValues>()
let byDay = new Map<string, Reading[]>()
export function dayValues(s: State, petId: string, date: string): DayValues {
  if (cacheFor !== s) {
    cacheFor = s
    cache = new Map()
    byDay = new Map()
    for (const r of s.readings) {
      const k = r.petId + '|' + localDate(r.ts)
      const a = byDay.get(k)
      if (a) a.push(r)
      else byDay.set(k, [r])
    }
  }
  const ck = petId + '|' + date
  const hit = cache.get(ck)
  if (hit) return hit
  const out = computeDay(s, petId, date)
  cache.set(ck, out)
  return out
}
function computeDay(s: State, petId: string, date: string): DayValues {
  const rs = byDay.get(petId + '|' + date) ?? []
  const ok = rs.filter((r) => r.quality === 'ok')
  const sum = (k: string) => { const a = ok.filter((r) => r.kind === k); return a.length ? a.reduce((t, r) => t + r.value, 0) : undefined }
  const ws = ok.filter((r) => r.kind === 'weight').sort((a, b) => a.ts.localeCompare(b.ts))
  const log = s.days.find((d) => d.petId === petId && d.date === date)
  const values: Record<Key, number | undefined> = {
    weight: ws.length ? ws[ws.length - 1].value : undefined,
    food: sum('food'),
    water: sum('water'),
    activity: log?.activity,
  }
  for (const z of s.zones) values['zone:' + z.name] = log ? log.zones[z.name] ?? 0 : undefined
  // 骨架點：那天有開骨架（看得到 30 分鐘以上）才算一筆，避免只開一下就被當成「平常很少」
  const p = log?.pose && log.pose.seen >= 30 ? log.pose : undefined
  values['pose:lowHead'] = p?.lowHead
  values['pose:eat'] = p?.eat
  values['pose:pacing'] = p?.pacing
  return { date, values, pending: rs.filter((r) => r.quality === 'pending').length }
}
const localDate = (iso: string) => { const d = new Date(iso); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }

export function series(s: State, petId: string, end: string, n: number): DayValues[] {
  return Array.from({ length: n }, (_, i) => dayValues(s, petId, addDays(end, i - n + 1)))
}

const median = (a: number[]) => { const b = [...a].sort((x, y) => x - y); const m = b.length >> 1; return b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2 }

export interface Base { med: number; spread: number; n: number }
/** 地板值：避免平常很穩定時，一點點波動就被當成偏離 */
const FLOOR: Record<string, number> = { weight: 0.04, food: 4, water: 12, activity: 8, zone: 6, pose: 5 }
/** 至少要變化這麼多（相對值）才算偏離 */
const REL: Record<string, number> = { weight: 0.02, food: 0.2, water: 0.25, activity: 0.25, zone: 0.5, pose: 0.5 }
const fam = (k: Key) => (k.startsWith('zone:') ? 'zone' : k.startsWith('pose:') ? 'pose' : k)

export const MIN_DAYS = 7
export const BASE_DAYS = 21

/** 基準＝目標日之前（不含）的 21 天，用中位數與 MAD，不受少數怪值影響 */
export function baseline(s: State, petId: string, date: string, key: Key, before = 1): Base | null {
  const vals = series(s, petId, addDays(date, -before), BASE_DAYS).map((d) => d.values[key]).filter((v): v is number => v !== undefined)
  if (vals.length < MIN_DAYS) return null
  const med = median(vals)
  const mad = median(vals.map((v) => Math.abs(v - med))) * 1.4826
  const f = fam(key)
  return { med, spread: Math.max(mad, FLOOR[f], f === 'zone' ? 0 : med * 0.03), n: vals.length }
}

export type Dir = 'down' | 'up' | 'both'
/** 哪個方向的改變值得在意 */
export function concernDir(key: Key, zones: Zone[]): Dir {
  if (key === 'water') return 'both' // 喝太多、喝太少都值得留意
  if (key === 'pose:lowHead' || key === 'pose:pacing') return 'up' // 低頭、徘徊變多才在意
  if (key.startsWith('zone:')) return zones.find((z) => 'zone:' + z.name === key)?.hide ? 'up' : 'both'
  return 'down'
}

export interface Dev { key: Key; value: number; base: Base; z: number; rel: number; flagged: boolean; concern: boolean }
export function deviation(key: Key, value: number | undefined, base: Base | null, zones: Zone[]): Dev | null {
  if (value === undefined || !base) return null
  const z = (value - base.med) / base.spread
  const rel = base.med ? (value - base.med) / base.med : value > 0 ? 1 : 0
  const f = fam(key)
  const bigEnough = f === 'zone' ? Math.abs(value - base.med) >= 15 && Math.abs(rel) >= REL.zone : f === 'pose' ? Math.abs(value - base.med) >= 10 && Math.abs(rel) >= REL.pose : Math.abs(rel) >= REL[f]
  const flagged = Math.abs(z) >= 2.5 && bigEnough
  const d = concernDir(key, zones)
  const concern = flagged && (d === 'both' || (d === 'down' ? z < 0 : z > 0))
  return { key, value, base, z, rel, flagged, concern }
}

export const LEVELS = [
  { name: '穩定', color: 'var(--ok)', bg: '#e4f3ec', text: '和自己的平常差不多。' },
  { name: '已記錄', color: '#4f7398', bg: '#e6eef7', text: '只有一項改變，先記錄、持續觀察，暫不提醒。' },
  { name: '多留意', color: 'var(--warn)', bg: '#fbf0d9', text: '多項訊號同時偏離平常，建議今明兩天多觀察。' },
  { name: '建議諮詢獸醫', color: 'var(--bad)', bg: '#fbe3df', text: '多項訊號持續偏離，建議諮詢獸醫師。' },
] as const

export interface DayCheck { date: string; level: 0 | 1 | 2 | 3; devs: Dev[]; concerns: Dev[]; flags: string[]; ready: boolean; baseDays: number; pending: number }

/** 某隻毛孩某一天的多訊號判讀 */
export function checkDay(s: State, pet: Pet, date: string): DayCheck {
  const dv = dayValues(s, pet.id, date)
  const devs: Dev[] = []
  let baseDays = 0
  for (const key of Object.keys(dv.values)) {
    const b = baseline(s, pet.id, date, key)
    if (b) baseDays = Math.max(baseDays, b.n)
    const d = deviation(key, dv.values[key], b, s.zones)
    if (d) devs.push(d)
  }
  const concerns = devs.filter((d) => d.concern).sort((a, b) => Math.abs(b.z) - Math.abs(a.z))
  const flags: string[] = []
  // 明確警訊（不必湊滿多項）：貓幾乎沒吃、體重掉很多
  const food = devs.find((d) => d.key === 'food')
  if (pet.species === 'cat' && food && food.value < food.base.med * 0.25) flags.push('貓咪今天幾乎沒進食')
  if (food && food.value < food.base.med * 0.5) {
    const y = dayValues(s, pet.id, addDays(date, -1)).values.food
    if (y !== undefined && y < food.base.med * 0.5) flags.push('連續兩天食量不到平常一半')
  }
  const w = devs.find((d) => d.key === 'weight')
  if (w && w.rel <= -0.05) flags.push(`體重比平常少 ${Math.round(-w.rel * 100)}%`)
  const ready = baseDays >= MIN_DAYS
  let level: DayCheck['level'] = 0
  if (concerns.length === 1) level = 1
  if (concerns.length === 2) level = 2
  if (concerns.length >= 3) {
    // 三項以上：若昨天也已偏離（持續），才到「建議諮詢獸醫」
    const yc = devsOnly(s, pet, addDays(date, -1)).filter((d) => d.concern).length
    level = yc >= 2 ? 3 : 2
  }
  if (flags.length) level = 3
  return { date, level: ready ? level : 0, devs, concerns, flags, ready, baseDays, pending: dv.pending }
}
function devsOnly(s: State, pet: Pet, date: string): Dev[] {
  const dv = dayValues(s, pet.id, date)
  return Object.keys(dv.values).map((k) => deviation(k, dv.values[k], baseline(s, pet.id, date, k), s.zones)).filter((d): d is Dev => !!d)
}

/** 一句話描述偏離（給人看的） */
export function describe(d: Dev) {
  const k = d.key
  const pct = Math.round(Math.abs(d.rel) * 100)
  const dir = d.value >= d.base.med ? '多' : '少'
  if (k.startsWith('zone:') || k.startsWith('pose:')) return `${labelOf(k)} ${fmt(k, d.value)} 分鐘（平常約 ${fmt(k, d.base.med)} 分鐘）`
  return `${labelOf(k)}比平常${dir} ${pct}%（${fmt(k, d.value)} vs 平常 ${fmt(k, d.base.med)} ${unitOf(k)}）`
}

/** 就醫摘要：近 N 天 vs 這段之前的基準，找出「和平常差異最大的 3 項」 */
export interface WinStat { key: Key; mean: number; base: Base; z: number; rel: number; concern: boolean; days: number }
export function windowStats(s: State, pet: Pet, end: string, n: number): WinStat[] {
  const win = series(s, pet.id, end, n)
  const start = addDays(end, -n + 1)
  const out: WinStat[] = []
  for (const key of Object.keys(win[0]?.values ?? {})) {
    const vals = win.map((d) => d.values[key]).filter((v): v is number => v !== undefined)
    // 取最近 3 天平均，才看得出「最近的變化」
    const recent = win.slice(-3).map((d) => d.values[key]).filter((v): v is number => v !== undefined)
    const base = baseline(s, pet.id, start, key)
    if (!vals.length || !recent.length || !base) continue
    const mean = recent.reduce((a, b) => a + b, 0) / recent.length
    const z = (mean - base.med) / base.spread
    const rel = base.med ? (mean - base.med) / base.med : 0
    const d = concernDir(key, s.zones)
    out.push({ key, mean, base, z, rel, days: vals.length, concern: d === 'both' || (d === 'down' ? z < 0 : z > 0) })
  }
  return out.sort((a, b) => Math.abs(b.z) - Math.abs(a.z))
}

export const logFor = (s: State, petId: string, date: string): DayLog | undefined => s.days.find((d) => d.petId === petId && d.date === date)
export const pendingOf = (s: State, petId?: string): Reading[] => s.readings.filter((r) => r.quality === 'pending' && (!petId || r.petId === petId))
