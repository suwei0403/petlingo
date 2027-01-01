// 多鏡頭合併：每支手機／筆電都是一個「攝影機環境觀察節點」，各自把資料存在自己的瀏覽器。
// 為了不用伺服器也能拼成同一張「毛孩生活熱區圖」，每個節點每天記下「哪幾分鐘」有動靜、在哪一區：
//   一天 1440 分鐘 → 一串 1440 個位元（bitmap），第 i 位＝第 i 分鐘。
// 合併時把各節點的位元做 OR（聯集）再數有幾個 1：
//   ・同一份資料匯入兩次 → 結果一樣（不會重複加）
//   ・兩支鏡頭同時拍到同一分鐘的活動 → 只算一分鐘
//   ・A 匯入 B、B 再匯入 A、C 又匯入 A 轉給 B… 怎麼轉都會收斂到同一個答案
// 骨架統計只是每個節點每天的累計數字（只會變多），合併時同一節點取較大值，不同節點相加。
// 手動輸入與 ESP32 USB 送來的分鐘數記在 extra，只留在這台裝置，不會被分享出去。
import { decodeData, encodeData } from './codec'
import { accountKey, addDays, dateOf, today, uid, type DayLog, type Pet, type State, type Zone } from './store'

export interface PoseCount { seen: number; lowHead: number; eat: number; pacing: number }
/** 一個節點在某天的觀察（位元串用 base64） */
export interface NodePart { name: string; at: number; act: string; zones: Record<string, string>; pose?: PoseCount }
export interface CamLog {
  extra: { activity: number; zones: Record<string, number>; pose?: PoseCount }
  nodes: Record<string, NodePart>
}

// ---------- 這台裝置的節點身分（跟資料分開存：載入示範、清除資料都不會換掉） ----------
const NODE_KEY = 'petlingo.node'
export interface NodeInfo { id: string; name: string }
function guessName() {
  const ua = navigator.userAgent
  const kind = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? (/Mobile/.test(ua) ? 'Android 手機' : 'Android 平板') : /Mac/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows 電腦' : '這台裝置'
  return `${kind}・${Math.random().toString(36).slice(2, 5).toUpperCase()}`
}
let node: NodeInfo | null = null
export function myNode(): NodeInfo {
  if (node) return node
  try { const raw = localStorage.getItem(accountKey(NODE_KEY)); if (raw) { const n = JSON.parse(raw); if (n?.id) return (node = { id: String(n.id), name: String(n.name || guessName()) }) } } catch { /* 重建 */ }
  node = { id: 'n' + uid(), name: guessName() }
  try { localStorage.setItem(accountKey(NODE_KEY), JSON.stringify(node)) } catch { /* 存不下就只用這次 */ }
  return node
}
export function renameNode(name: string) {
  node = { ...myNode(), name: name.trim().slice(0, 24) || myNode().name }
  try { localStorage.setItem(accountKey(NODE_KEY), JSON.stringify(node)) } catch { /* 忽略 */ }
}

// ---------- 外來資料要小心：只認自己的欄位，不吃 __proto__／constructor 這類名字 ----------
const own = <T,>(o: Record<string, T>, k: string): T | undefined => (Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined)
const BAD_KEY = /^(__proto__|constructor|prototype)$/
const safeKey = (k: unknown, max = 40): k is string => typeof k === 'string' && k.length > 0 && k.length <= max && !BAD_KEY.test(k)

// ---------- 位元串 ----------
const BYTES = 180 // 1440 / 8
const EMPTY = new Uint8Array(BYTES)
const ONES = Uint8Array.from({ length: 256 }, (_, i) => { let c = 0; for (let x = i; x; x >>= 1) c += x & 1; return c })
function bmDecode(s: string | undefined): Uint8Array {
  if (!s) return new Uint8Array(BYTES)
  try {
    const raw = atob(s)
    const out = new Uint8Array(BYTES)
    for (let i = 0; i < Math.min(BYTES, raw.length); i++) out[i] = raw.charCodeAt(i)
    return out
  } catch { return new Uint8Array(BYTES) }
}
function bmEncode(b: Uint8Array): string {
  let s = ''
  for (let i = 0; i < BYTES; i++) s += String.fromCharCode(b[i])
  return btoa(s)
}
const bmCount = (b: Uint8Array) => { let n = 0; for (let i = 0; i < BYTES; i++) n += ONES[b[i]]; return n }
const bmOr = (a: Uint8Array, b: Uint8Array) => { const o = new Uint8Array(BYTES); for (let i = 0; i < BYTES; i++) o[i] = a[i] | b[i]; return o }
function bmSet(s: string | undefined, minute: number) {
  const b = bmDecode(s)
  b[minute >> 3] |= 1 << (minute & 7)
  return bmEncode(b)
}
const minuteOfDay = (d: Date) => d.getHours() * 60 + d.getMinutes()

// ---------- 由各節點算出 DayLog 的總數 ----------
function union(parts: NodePart[], pick: (p: NodePart) => string | undefined) {
  return parts.reduce<Uint8Array>((acc, p) => { const s = pick(p); return s ? bmOr(acc, bmDecode(s)) : acc }, EMPTY)
}
/** 各節點的位元聯集後有幾分鐘 */
function nodeMinutes(cam: CamLog, key: string): number {
  const parts = Object.values(cam.nodes)
  return bmCount(union(parts, (p) => (key === '__activity' ? p.act : own(p.zones, key))))
}
function recompute(log: DayLog): DayLog {
  const cam = log.cam
  if (!cam) return log
  const parts = Object.values(cam.nodes)
  const names = new Set([...Object.keys(cam.extra.zones), ...parts.flatMap((p) => Object.keys(p.zones))])
  const zones: Record<string, number> = {}
  names.forEach((z) => { zones[z] = (own(cam.extra.zones, z) ?? 0) + nodeMinutes(cam, z) })
  // 骨架只有累計數字，沒有逐分鐘：多支鏡頭取最大值（同一段時間被兩支鏡頭看到不會加倍），再加上舊資料
  const nodePose = parts.reduce<PoseCount | undefined>((a, p) => maxPose(a, p.pose), undefined)
  const pose = nodePose || cam.extra.pose ? addPose(cam.extra.pose, nodePose ?? { seen: 0, lowHead: 0, eat: 0, pacing: 0 }) : undefined
  return { ...log, activity: cam.extra.activity + nodeMinutes(cam, '__activity'), zones, ...(pose ? { pose } : {}) }
}
/** 舊資料（還沒有 cam）：原本的分鐘數全部當成 extra，之後的鏡頭分鐘再疊上去 */
function withCam(log: DayLog): DayLog & { cam: CamLog } {
  if (log.cam) return log as DayLog & { cam: CamLog }
  return { ...log, cam: { extra: { activity: log.activity, zones: { ...log.zones }, ...(log.pose ? { pose: { ...log.pose } } : {}) }, nodes: {} } }
}

/** 手動輸入（看見變化頁）：只改「手動」那一份，鏡頭記錄的分鐘另外加上去 */
export function setManual(log: DayLog, key: string, v: number): DayLog {
  const n = Math.max(0, Number.isFinite(v) ? v : 0)
  if (!log.cam) return key === '__activity' ? { ...log, activity: n } : { ...log, zones: { ...log.zones, [key]: n } }
  const extra = { ...log.cam.extra, zones: { ...log.cam.extra.zones } }
  if (key === '__activity') extra.activity = n
  else extra.zones[key] = n
  return recompute({ ...log, cam: { ...log.cam, extra } })
}
/** 手動那一份與鏡頭那一份各是幾分鐘 */
export function splitOf(log: DayLog | undefined, key: string): { manual: number | undefined; cam: number } {
  if (!log) return { manual: undefined, cam: 0 }
  if (!log.cam) return { manual: key === '__activity' ? log.activity : own(log.zones, key), cam: 0 }
  return { manual: key === '__activity' ? log.cam.extra.activity : own(log.cam.extra.zones, key), cam: nodeMinutes(log.cam, key) }
}
/** 加上幾分鐘（ESP32 USB 送來的 zone／activity） */
export function addExtra(log: DayLog, key: string, minutes: number): DayLog {
  if (!log.cam) return key === '__activity' ? { ...log, activity: log.activity + minutes } : { ...log, zones: { ...log.zones, [key]: (log.zones[key] ?? 0) + minutes } }
  const extra = { ...log.cam.extra, zones: { ...log.cam.extra.zones } }
  if (key === '__activity') extra.activity += minutes
  else extra.zones[key] = (own(extra.zones, key) ?? 0) + minutes
  return recompute({ ...log, cam: { ...log.cam, extra } })
}

/** 鏡頭每分鐘結算：在這台裝置的節點標上這一分鐘 */
export function recordMinute(log: DayLog, at: Date, m: { moving: boolean; zone: string | null; pose: PoseCount | null }): DayLog {
  const me = myNode()
  const l = withCam(log)
  const minute = minuteOfDay(at)
  const prev: NodePart = own(l.cam.nodes, me.id) ?? { name: me.name, at: 0, act: '', zones: {} }
  const part: NodePart = {
    ...prev, name: me.name, at: Date.now(),
    act: m.moving ? bmSet(prev.act, minute) : prev.act,
    zones: m.zone ? { ...prev.zones, [m.zone]: bmSet(own(prev.zones, m.zone), minute) } : prev.zones,
    ...(m.pose ? { pose: addPose(prev.pose, m.pose) } : {}),
  }
  return recompute({ ...l, cam: { ...l.cam, nodes: { ...l.cam.nodes, [me.id]: part } } })
}
const addPose = (a: PoseCount | undefined, b: PoseCount): PoseCount => ({ seen: (a?.seen ?? 0) + b.seen, lowHead: (a?.lowHead ?? 0) + b.lowHead, eat: (a?.eat ?? 0) + b.eat, pacing: (a?.pacing ?? 0) + b.pacing })
const maxPose = (a: PoseCount | undefined, b: PoseCount | undefined): PoseCount | undefined =>
  !a ? b : !b ? a : { seen: Math.max(a.seen, b.seen), lowHead: Math.max(a.lowHead, b.lowHead), eat: Math.max(a.eat, b.eat), pacing: Math.max(a.pacing, b.pacing) }

/** 同一個節點的兩份資料：位元聯集、骨架取大、名字用比較新的（同時間就用字串比較，順序不影響結果） */
function mergePart(a: NodePart | undefined, b: NodePart): NodePart {
  if (!a) return { ...b, zones: { ...b.zones } }
  const zones: Record<string, string> = { ...a.zones }
  for (const [z, s] of Object.entries(b.zones)) { const x = own(a.zones, z); zones[z] = x ? bmEncode(bmOr(bmDecode(x), bmDecode(s))) : s }
  const pose = maxPose(a.pose, b.pose)
  const name = b.at !== a.at ? (b.at > a.at ? b.name : a.name) : (a.name < b.name ? a.name : b.name)
  return {
    name, at: Math.max(a.at, b.at),
    act: a.act && b.act ? bmEncode(bmOr(bmDecode(a.act), bmDecode(b.act))) : a.act || b.act,
    zones, ...(pose ? { pose } : {}),
  }
}

// ---------- 匯出／匯入 ----------
export interface Bundle {
  t: 'petlingo-merge'
  v: 1
  from: NodeInfo
  at: number
  pets: Pet[]
  zones: Zone[]
  days: { p: string; d: string; n: Record<string, NodePart> }[]
}
/** 打包最近 n 天各節點的鏡頭資料（包含之前從別台合併進來的，方便轉傳） */
export function buildBundle(s: State, n: number): Bundle {
  const end = today()
  const start = addDays(end, -n + 1)
  const days = s.days
    .filter((d) => d.date >= start && d.date <= end && d.cam && Object.keys(d.cam.nodes).length)
    .map((d) => ({ p: d.petId, d: d.date, n: d.cam!.nodes }))
  const petIds = new Set(days.map((d) => d.p))
  const zoneNames = new Set(days.flatMap((d) => Object.values(d.n).flatMap((p) => Object.keys(p.zones))))
  return { t: 'petlingo-merge', v: 1, from: myNode(), at: Date.now(), pets: s.pets.filter((p) => petIds.has(p.id)), zones: s.zones.filter((z) => zoneNames.has(z.name)), days }
}

export const encodeBundle = (b: Bundle) => encodeData(b)
export async function decodeBundle(code: string): Promise<Bundle> {
  if (code.length > 400_000) throw new Error('too big')
  return sanitizeBundle(await decodeData<unknown>(code, 3_000_000))
}
const MAX_DAYS = 400, MAX_NODES = 30, MAX_ZONES = 30, MAX_PETS = 20
const str = (v: unknown, max: number, def = '') => (typeof v === 'string' ? v.slice(0, max) : def)
const num = (v: unknown) => { const n = Number(v); return Number.isFinite(n) && n >= 0 ? Math.min(n, 1e13) : 0 }
const realDate = (d: unknown): d is string => {
  if (typeof d !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(d)) return false
  const [y, m, dd] = d.split('-').map(Number)
  return dateOf(new Date(y, m - 1, dd)) === d
}
/** 位元串一律重新編碼成固定 240 字，太長、亂碼都會被整理掉 */
const cleanBm = (v: unknown) => (typeof v === 'string' && v.length <= 400 ? bmEncode(bmDecode(v)) : '')
function cleanPart(v: unknown): NodePart | null {
  if (!v || typeof v !== 'object') return null
  const x = v as Record<string, unknown>
  const zones: Record<string, string> = {}
  if (x.zones && typeof x.zones === 'object') {
    for (const [z, s] of Object.entries(x.zones as Record<string, unknown>).slice(0, MAX_ZONES)) if (safeKey(z)) zones[z] = cleanBm(s)
  }
  const p = x.pose as Record<string, unknown> | undefined
  const pose = p && typeof p === 'object' ? { seen: Math.min(1440, num(p.seen)), lowHead: Math.min(1440, num(p.lowHead)), eat: Math.min(1440, num(p.eat)), pacing: Math.min(1440, num(p.pacing)) } : undefined
  return { name: str(x.name, 24, '鏡頭') || '鏡頭', at: num(x.at), act: cleanBm(x.act), zones, ...(pose ? { pose } : {}) }
}
function cleanPet(v: unknown): Pet | null {
  if (!v || typeof v !== 'object') return null
  const x = v as Record<string, unknown>
  if (!safeKey(x.id, 60) || !str(x.name, 30)) return null
  const species = x.species === 'dog' ? 'dog' : 'cat'
  return {
    id: x.id as string, name: str(x.name, 30), species, breed: str(x.breed, 40), birth: /^\d{4}-\d{2}$/.test(String(x.birth)) ? String(x.birth) : '',
    sex: x.sex === '母' ? '母' : '公', neutered: x.neutered === true, brachy: x.brachy === true,
    coat: x.coat === '長毛' || x.coat === '厚毛' ? x.coat : '短毛',
    conditions: Array.isArray(x.conditions) ? x.conditions.filter((c): c is string => typeof c === 'string').slice(0, 20).map((c) => c.slice(0, 30)) : [],
    emoji: str(x.emoji, 8) || (species === 'dog' ? '🐶' : '🐱'),
  }
}
/** 收到的資料先整理一遍：欄位型別不對、日期不存在、奇怪的名字一律丟掉，避免弄壞這台的資料 */
export function sanitizeBundle(v: unknown): Bundle {
  const x = v as Record<string, unknown>
  if (!x || typeof x !== 'object' || x.t !== 'petlingo-merge' || x.v !== 1 || !Array.isArray(x.days)) throw new Error('not a bundle')
  const from = (x.from ?? {}) as Record<string, unknown>
  if (!safeKey(from.id, 60)) throw new Error('not a bundle')
  const seen = new Set<string>()
  const pets = (Array.isArray(x.pets) ? x.pets : []).slice(0, MAX_PETS).map(cleanPet).filter((p): p is Pet => !!p && !seen.has(p.id) && !!seen.add(p.id))
  const zones = (Array.isArray(x.zones) ? x.zones : []).slice(0, MAX_ZONES)
    .filter((z): z is Zone => !!z && safeKey((z as Zone).name)).map((z) => ({ name: z.name, hide: z.hide === true }))
  const days: Bundle['days'] = []
  for (const d of x.days.slice(0, MAX_DAYS) as Record<string, unknown>[]) {
    if (!d || typeof d !== 'object' || !seen.has(d.p as string) || !realDate(d.d) || !d.n || typeof d.n !== 'object') continue
    const n: Record<string, NodePart> = {}
    for (const [id, part] of Object.entries(d.n as Record<string, unknown>).slice(0, MAX_NODES)) { const c = safeKey(id, 60) ? cleanPart(part) : null; if (c) n[id] = c }
    if (Object.keys(n).length) days.push({ p: d.p as string, d: d.d, n })
  }
  return { t: 'petlingo-merge', v: 1, from: { id: from.id as string, name: str(from.name, 24, '鏡頭') || '鏡頭' }, at: num(x.at), pets, zones, days }
}
/** 貼上的文字：可以是整個連結、#merge=… 或匯出的 JSON */
export async function parseInput(text: string): Promise<Bundle> {
  const t = text.trim()
  if (t.length > 3_000_000) throw new Error('too big')
  if (t.startsWith('{')) return sanitizeBundle(JSON.parse(t))
  const m = t.match(/merge=([A-Za-z0-9_-]+)/)
  return decodeBundle(m ? m[1] : t)
}

export interface MergePlan {
  from: NodeInfo
  nodes: { id: string; name: string; zones: string[]; days: number }[]
  dates: string[]
  newPets: Pet[]
  newZones: Zone[]
  petMap: Record<string, string> // 對方的毛孩 id → 這台的 id
}
/** 先看看要合併什麼（毛孩用 id 對應，找不到再用名字＋物種，都沒有就新增） */
export function planMerge(s: State, b: Bundle): MergePlan {
  const petMap: Record<string, string> = {}
  const newPets: Pet[] = []
  for (const p of b.pets) {
    const pool = [...s.pets, ...newPets]
    const hit = pool.find((x) => x.id === p.id) ?? pool.find((x) => x.name === p.name && x.species === p.species)
    if (hit) petMap[p.id] = hit.id
    else { newPets.push(p); petMap[p.id] = p.id }
  }
  const zoneNames = new Set(b.days.flatMap((d) => Object.values(d.n).flatMap((p) => Object.keys(p.zones))))
  const newZones = [...zoneNames].filter((z) => !s.zones.some((x) => x.name === z)).map((z) => b.zones.find((x) => x.name === z) ?? { name: z, hide: false })
  const byNode = new Map<string, { id: string; name: string; zones: Set<string>; days: Set<string>; at: number }>()
  for (const d of b.days) for (const [id, p] of Object.entries(d.n)) {
    const e = byNode.get(id) ?? { id, name: p.name, zones: new Set<string>(), days: new Set<string>(), at: 0 }
    Object.keys(p.zones).forEach((z) => e.zones.add(z))
    e.days.add(d.d)
    if (p.at > e.at) { e.at = p.at; e.name = p.name }
    byNode.set(id, e)
  }
  return {
    from: b.from,
    nodes: [...byNode.values()].map((e) => ({ id: e.id, name: e.name, zones: [...e.zones], days: e.days.size })),
    dates: [...new Set(b.days.map((d) => d.d))].sort(),
    newPets, newZones, petMap,
  }
}

export interface MergeResult { state: State; added: { activity: number; zone: number }; days: number }
/** 合併：可重複執行，結果不變 */
export function applyMerge(s: State, b: Bundle): MergeResult {
  const plan = planMerge(s, b)
  let days = [...s.days]
  let addAct = 0, addZone = 0
  const touched = new Set<string>()
  for (const d of b.days) {
    const petId = own(plan.petMap, d.p)
    if (!petId) continue
    const i = days.findIndex((x) => x.petId === petId && x.date === d.d)
    const before = i >= 0 ? days[i] : undefined
    const base = withCam(before ?? { petId, date: d.d, activity: 0, zones: {} })
    const nodes = { ...base.cam.nodes }
    for (const [id, p] of Object.entries(d.n)) nodes[id] = mergePart(own(nodes, id), p)
    const next = recompute({ ...base, cam: { ...base.cam, nodes } })
    const sumZ = (l?: DayLog) => (l ? Object.values(l.zones).reduce((a, v) => a + v, 0) : 0)
    addAct += next.activity - (before?.activity ?? 0)
    addZone += sumZ(next) - sumZ(before)
    touched.add(petId + '|' + d.d)
    if (i >= 0) days[i] = next
    else days = [...days, next]
  }
  return {
    state: { ...s, pets: [...s.pets, ...plan.newPets], zones: [...s.zones, ...plan.newZones], days, activePet: s.activePet || plan.newPets[0]?.id || '' },
    added: { activity: addAct, zone: addZone }, days: touched.size,
  }
}

/** 雲端同步：同一天在兩台裝置各有一份時合併。鏡頭節點做聯集（可重複執行），手動那一份用 prefer 的 */
export function mergeDayLogs(prefer: DayLog, other: DayLog): DayLog {
  if (!prefer.cam && !other.cam) return prefer
  const a = withCam(prefer), b = withCam(other)
  const nodes = { ...b.cam.nodes }
  for (const [id, p] of Object.entries(a.cam.nodes)) nodes[id] = mergePart(own(nodes, id), p)
  return recompute({ ...a, cam: { extra: a.cam.extra, nodes } })
}

/** 某天的熱區分別來自哪些鏡頭（看見變化頁顯示用） */
export function sourcesOf(log: DayLog | undefined): { id: string; name: string; zones: { name: string; min: number }[]; act: number; mine: boolean; at: number }[] {
  if (!log?.cam) return []
  const me = myNode().id
  return Object.entries(log.cam.nodes).map(([id, p]) => ({
    id, name: p.name, mine: id === me, at: p.at, act: bmCount(bmDecode(p.act)),
    zones: Object.entries(p.zones).map(([name, s]) => ({ name, min: bmCount(bmDecode(s)) })).filter((z) => z.min > 0),
  })).sort((a, b) => Number(b.mine) - Number(a.mine) || b.at - a.at)
}

/** 下載用的檔名 */
export const bundleFileName = (b: Bundle) => `petlingo-camera-${b.from.id.replace(/[^A-Za-z0-9]/g, '').slice(-6)}-${dateOf(new Date(b.at))}.json`
