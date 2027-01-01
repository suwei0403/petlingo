// 資料層：存在這台裝置的瀏覽器（localStorage）。登入後由 src/cloud.ts 自動和雲端同步；訪客模式不上傳。
import { useSyncExternalStore } from 'react'
import type { CamLog } from './merge'

export type Species = 'cat' | 'dog'
export type Metric = 'weight' | 'food' | 'water'

export interface Pet {
  id: string
  name: string
  species: Species
  breed: string
  birth: string // YYYY-MM
  sex: '公' | '母'
  neutered: boolean
  brachy: boolean // 短吻
  coat: '短毛' | '長毛' | '厚毛'
  conditions: string[] // 心臟病、呼吸道、關節、過重…
  emoji: string
}

/** 主機（ESP32-S3 Sense＋HX711＋ToF）送進來的一筆量測 */
export interface Reading {
  id: string
  petId: string
  ts: string // ISO
  kind: Metric
  value: number // 體重 kg；食物 g；飲水 ml
  quality: 'ok' | 'pending' | 'discarded'
  reasons: string[] // 未站穩、移碗、灑出、多寵共食
}

/** 攝影機環境觀察節點：每天每區停留分鐘＋活動分鐘 */
export interface DayLog {
  petId: string
  date: string // YYYY-MM-DD
  activity: number // 活動分鐘
  zones: Record<string, number> // 區域 → 停留分鐘
  /** 骨架點（鏡頭觀察開啟骨架時才有）：看得到的分鐘、低頭分鐘、進食姿勢分鐘、徘徊分鐘 */
  pose?: { seen: number; lowHead: number; eat: number; pacing: number }
  /** 多鏡頭合併用：各節點每分鐘的觀察（src/merge.ts）。有它時上面的數字＝手動＋各鏡頭聯集 */
  cam?: CamLog
}

export interface Observation {
  id: string
  petId: string
  ts: string
  fgs: (number | null)[] | null // 貓：FGS 五項 0/1/2
  signals: string[]
  context: string[]
  note: string
  result?: DecodeResult
  photo?: string
}

export interface DecodeResult {
  by: 'ai' | 'rule'
  summary: string
  points: { text: string; cites: string[] }[]
  suggestion: string
  level: 0 | 1 | 2 | 3
}

export type RecordType = '疫苗' | '用藥' | '檢查' | '回診' | '排便' | '照片' | '生活紀錄'
export interface HealthRecord {
  id: string
  petId: string
  date: string
  type: RecordType
  title: string
  detail: string
  next?: string // 下次日期
  photo?: string // 縮小後的 JPEG dataURL
}

export interface Outing {
  id: string
  petId: string
  ts: string
  level: 0 | 1 | 2
  summary: string
}

export interface Zone { name: string; hide: boolean } // hide：躲藏型區域（床底、衣櫃）

export interface State {
  pets: Pet[]
  readings: Reading[]
  days: DayLog[]
  observations: Observation[]
  records: HealthRecord[]
  outings: Outing[]
  zones: Zone[]
  activePet: string
  settings: { cloudAI: boolean; city: string }
}

// 舊版只有一份本機資料。有同步紀錄時，原本的帳號繼續使用原位置。
// 新帳號與訪客分開存放，避免在共用電腦上合併不同人的毛孩。
let suffix = ''
export const accountKey = (base: string) => base + suffix
export function openAccount(id?: string) {
  const legacy = localStorage.getItem('petlingo.sync')
  let owner: string | undefined
  try { owner = legacy ? JSON.parse(legacy)?.uid : undefined } catch { /* 保留原資料 */ }
  const useOriginal = legacy === null ? !id : !!id && owner === id
  suffix = useOriginal ? '' : id ? '.user.' + id : '.guest'
  state = load()
}

export const DEFAULT_ZONES: Zone[] = [
  { name: '主機（餐碗）', hide: false },
  { name: '貓跳台', hide: false },
  { name: '休息區', hide: false },
  { name: '窗邊', hide: false },
  { name: '床底', hide: true },
]

function empty(): State {
  return { pets: [], readings: [], days: [], observations: [], records: [], outings: [], zones: DEFAULT_ZONES, activePet: '', settings: { cloudAI: true, city: '高雄' } }
}

function load(): State {
  try {
    const raw = localStorage.getItem(accountKey('petlingo.v1'))
    if (raw) return { ...empty(), ...JSON.parse(raw) }
  } catch { /* 壞掉就重來 */ }
  return empty()
}

let state: State = empty()
const listeners = new Set<() => void>()

export const getState = () => state
export function setState(fn: (s: State) => State) {
  state = fn(state)
  try {
    localStorage.setItem(accountKey('petlingo.v1'), JSON.stringify(state))
  } catch {
    alert('瀏覽器儲存空間滿了（照片太多）。請到健康護照刪掉幾張照片。')
  }
  listeners.forEach((l) => l())
}
export function replaceState(s: State) { setState(() => s) }
/** 資料有變動時通知（雲端同步用） */
export const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l) } }
export const useStore = () => useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l) }, () => state)

export const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4)

// ---- 日期小工具（一律用本地時間） ----
export const pad = (n: number) => String(n).padStart(2, '0')
export const dateOf = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
export const today = () => dateOf(new Date())
export function addDays(date: string, n: number) {
  const [y, m, d] = date.split('-').map(Number)
  return dateOf(new Date(y, m - 1, d + n))
}
export const md = (date: string) => `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}`
export const hm = (iso: string) => { const d = new Date(iso); return `${pad(d.getHours())}:${pad(d.getMinutes())}` }

export function ageText(birth: string) {
  const [y, m] = birth.split('-').map(Number)
  const now = new Date()
  const months = (now.getFullYear() - y) * 12 + (now.getMonth() + 1 - m)
  if (!y || months < 0) return ''
  return months < 12 ? `${months} 個月` : `${Math.floor(months / 12)} 歲${months % 12 ? ` ${months % 12} 個月` : ''}`
}
export function ageYears(birth: string) {
  const [y, m] = birth.split('-').map(Number)
  const now = new Date()
  return ((now.getFullYear() - y) * 12 + (now.getMonth() + 1 - m)) / 12
}
export const isSenior = (p: Pet) => ageYears(p.birth) >= (p.species === 'cat' ? 11 : 8)

export const usePet = () => {
  const s = useStore()
  return s.pets.find((p) => p.id === s.activePet) ?? s.pets[0]
}
/** ISO 時間 → 本地日期 YYYY-MM-DD（不能用 slice(0,10)，那是 UTC） */
export const dayOf = (iso: string) => dateOf(new Date(iso))
