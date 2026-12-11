// 鏡頭觀察：用手機或電腦的鏡頭當「攝影機環境觀察節點」。
// 不做影像辨識模型，只用兩個簡單、看得懂的方法：
//   1. 動靜：前後兩張畫面差多少 → 有沒有在動（活動分鐘）
//   2. 在場：和「沒有毛孩的背景照」差多少 → 毛孩在不在這一區（停留分鐘）
// 每滿一分鐘結算一次，寫進今天的 DayLog。鏡頭在背景持續運作，切換到其他頁也不會停。
import { useSyncExternalStore } from 'react'
import { getState, setState, today } from './store'

const W = 64, H = 48
export interface MinuteMark { t: string; moving: boolean; present: boolean }
export interface CamState {
  running: boolean
  recording: boolean
  error: string
  petId: string
  zone: string
  hasBg: boolean
  motion: number // 0~100：這一刻有多少比例的畫面在變
  presence: number // 0~100：和背景不同的比例
  sensitivity: number // 1~5
  movingSec: number
  presentSec: number
  added: { activity: number; zone: number }
  marks: MinuteMark[]
  facing: 'environment' | 'user'
  devices: { id: string; label: string }[]
  deviceId: string
}
let st: CamState = {
  running: false, recording: false, error: '', petId: '', zone: '', hasBg: false, motion: 0, presence: 0, sensitivity: 3,
  movingSec: 0, presentSec: 0, added: { activity: 0, zone: 0 }, marks: [], facing: 'environment', devices: [], deviceId: '',
}
const ls = new Set<() => void>()
const set = (p: Partial<CamState>) => { st = { ...st, ...p }; ls.forEach((l) => l()) }
export const useCam = () => useSyncExternalStore((l) => { ls.add(l); return () => ls.delete(l) }, () => st)
export const camSupported = () => !!navigator.mediaDevices?.getUserMedia

let stream: MediaStream | null = null
const video = document.createElement('video')
video.muted = true
video.playsInline = true
const canvas = document.createElement('canvas')
canvas.width = W; canvas.height = H
const ctx = canvas.getContext('2d', { willReadFrequently: true })!
let prev: Uint8ClampedArray | null = null
let bg: Uint8ClampedArray | null = null
let timer = 0
let minuteStart = 0
let ticks = 0

export const getStream = () => stream

export async function startCam() {
  if (!camSupported()) { set({ error: '這個瀏覽器不能使用鏡頭。手機請用 Chrome／Safari 開啟 https 網址。' }); return }
  stopCam()
  try {
    const video0: MediaTrackConstraints = st.deviceId ? { deviceId: { exact: st.deviceId } } : { facingMode: st.facing }
    stream = await navigator.mediaDevices.getUserMedia({ video: { ...video0, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false })
  } catch (e) {
    const name = e instanceof Error ? e.name : ''
    set({ error: name === 'NotAllowedError' ? '沒有取得鏡頭權限。請在網址列左邊的圖示允許使用相機，再按一次開啟。' : name === 'NotFoundError' ? '找不到鏡頭。' : '鏡頭開啟失敗（可能正被其他程式使用）。' })
    return
  }
  video.srcObject = stream
  await video.play().catch(() => {})
  try {
    const ds = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput')
    set({ devices: ds.map((d, i) => ({ id: d.deviceId, label: d.label || `鏡頭 ${i + 1}` })) })
  } catch { /* 忽略 */ }
  const s = getState()
  prev = null
  minuteStart = Date.now(); ticks = 0
  set({ running: true, error: '', petId: st.petId || s.activePet || s.pets[0]?.id || '', zone: st.zone || s.zones[0]?.name || '', movingSec: 0, presentSec: 0 })
  timer = window.setInterval(tick, 500)
}

export function stopCam() {
  window.clearInterval(timer)
  stream?.getTracks().forEach((t) => t.stop())
  stream = null
  video.srcObject = null
  set({ running: false, recording: false, motion: 0, presence: 0 })
}

function gray(): Uint8ClampedArray | null {
  if (video.readyState < 2) return null
  ctx.drawImage(video, 0, 0, W, H)
  const d = ctx.getImageData(0, 0, W, H).data
  const g = new Uint8ClampedArray(W * H)
  let sum = 0
  for (let i = 0; i < W * H; i++) { g[i] = (d[i * 4] * 3 + d[i * 4 + 1] * 6 + d[i * 4 + 2]) / 10; sum += g[i] }
  // 亮度正規化：減少開燈、雲遮住太陽造成的整體變亮變暗
  const mean = sum / (W * H)
  for (let i = 0; i < g.length; i++) g[i] = Math.max(0, Math.min(255, g[i] - mean + 128))
  return g
}
function diffPct(a: Uint8ClampedArray, b: Uint8ClampedArray, th: number) {
  let n = 0
  for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > th) n++
  return (n * 100) / a.length
}

/** 靈敏度 1~5 → 「在動」的門檻（%） */
const moveTh = () => [0, 6, 4, 2.5, 1.5, 0.8][st.sensitivity]
const PRESENT_TH = 3 // 毛孩在畫面裡通常只佔一小塊

function tick() {
  const g = gray()
  if (!g) return
  const motion = prev ? diffPct(g, prev, 22) : 0
  prev = g
  const presence = bg ? diffPct(g, bg, 32) : 0
  ticks++
  const moving = motion >= moveTh()
  const present = bg ? presence >= PRESENT_TH : moving
  set({ motion: Math.round(motion * 10) / 10, presence: Math.round(presence), movingSec: st.movingSec + (moving ? 0.5 : 0), presentSec: st.presentSec + (present ? 0.5 : 0) })
  if (Date.now() - minuteStart >= 60_000) settleMinute()
}

/** 每分鐘結算：動了 10 秒以上 → 活動 +1 分鐘；在場 30 秒以上（沒有背景照時以「有動靜」代替）→ 停留 +1 分鐘 */
function settleMinute() {
  const movingMin = st.movingSec >= 10
  const presentMin = st.hasBg ? st.presentSec >= 30 : movingMin
  const d = new Date()
  const mark: MinuteMark = { t: `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`, moving: movingMin, present: presentMin }
  const added = { ...st.added }
  if (st.recording && st.petId && (movingMin || presentMin)) {
    const T = today()
    setState((x) => {
      const cur = x.days.find((y) => y.petId === st.petId && y.date === T) ?? { petId: st.petId, date: T, activity: 0, zones: {} }
      const next = { ...cur, activity: cur.activity + (movingMin ? 1 : 0), zones: { ...cur.zones, ...(presentMin && st.zone ? { [st.zone]: (cur.zones[st.zone] ?? 0) + 1 } : {}) } }
      return { ...x, days: [...x.days.filter((y) => !(y.petId === st.petId && y.date === T)), next] }
    })
    if (movingMin) added.activity++
    if (presentMin && st.zone) added.zone++
  }
  minuteStart = Date.now(); ticks = 0
  set({ marks: [...st.marks, mark].slice(-120), movingSec: 0, presentSec: 0, added })
}

export function setBackground() { const g = gray(); if (g) { bg = g; set({ hasBg: true }) } }
export function clearBackground() { bg = null; set({ hasBg: false }) }
export function camSet(p: Partial<Pick<CamState, 'recording' | 'petId' | 'zone' | 'sensitivity' | 'facing' | 'deviceId'>>) { set(p) }

/** 擷取目前畫面（JPEG dataURL，長邊 max 像素） */
export function snapshot(max = 800): string | null {
  if (!stream || video.readyState < 2) return null
  const k = Math.min(1, max / Math.max(video.videoWidth, video.videoHeight))
  const c = document.createElement('canvas')
  c.width = Math.round(video.videoWidth * k); c.height = Math.round(video.videoHeight * k)
  c.getContext('2d')!.drawImage(video, 0, 0, c.width, c.height)
  return c.toDataURL('image/jpeg', 0.8)
}

// 鏡頭頁 → 毛語解碼：帶過去的照片與 AI 整理的觀察
export interface Prefill { photo: string; seen?: string; signals?: string[]; fgs?: (number | null)[]; note?: string; by: 'ai' | 'manual' }
let prefill: Prefill | null = null
export function setPrefill(p: Prefill) { prefill = p }
export function takePrefill() { const p = prefill; prefill = null; return p }
