// 鏡頭觀察：用手機或電腦的鏡頭當「攝影機環境觀察節點」。
// 不做影像辨識模型，只用兩個簡單、看得懂的方法：
//   1. 動靜：前後兩張畫面差多少 → 有沒有在動（活動分鐘）
//   2. 在場：和「沒有毛孩的背景照」差多少 → 毛孩在不在這一區（停留分鐘）
// 每滿一分鐘結算一次，寫進今天的 DayLog。鏡頭在背景持續運作，切換到其他頁也不會停。
// 另外可開啟「骨架點」（src/pose.ts）：每秒找一次貓狗的 17 個關鍵點，統計低頭、進食姿勢、徘徊分鐘。
import { useSyncExternalStore } from 'react'
import { loadPose, runPose, type PoseResult } from './pose'
import { getState, setState, today, type DayLog } from './store'

const W = 64, H = 48
export interface MinuteMark { t: string; moving: boolean; present: boolean; low?: boolean; pacing?: boolean }
export type PoseStatus = 'off' | 'loading' | 'on' | 'error'
/** 這一分鐘的骨架統計（秒） */
interface PoseMin { seen: number; low: number; xs: number[]; lens: number[] }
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
  pose: PoseStatus
  poseErr: string
  last: PoseResult | null // 最近一次骨架結果（座標是影片原始像素）
  vw: number; vh: number
  pm: { seen: number; low: number } // 這一分鐘到目前為止（秒）
  poseAdded: { low: number; eat: number; pacing: number }
}
let st: CamState = {
  running: false, recording: false, error: '', petId: '', zone: '', hasBg: false, motion: 0, presence: 0, sensitivity: 3,
  movingSec: 0, presentSec: 0, added: { activity: 0, zone: 0 }, marks: [], facing: 'environment', devices: [], deviceId: '',
  pose: 'off', poseErr: '', last: null, vw: 0, vh: 0, pm: { seen: 0, low: 0 }, poseAdded: { low: 0, eat: 0, pacing: 0 },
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
export const videoEl = () => video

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
  minuteStart = Date.now(); ticks = 0; pm = newPm()
  set({ running: true, error: '', petId: st.petId || s.activePet || s.pets[0]?.id || '', zone: st.zone || s.zones[0]?.name || '', movingSec: 0, presentSec: 0, pm: { seen: 0, low: 0 } })
  timer = window.setInterval(tick, 500)
  if (st.pose === 'on') poseLoop()
}

export function stopCam() {
  window.clearInterval(timer)
  stream?.getTracks().forEach((t) => t.stop())
  stream = null
  video.srcObject = null
  set({ running: false, recording: false, motion: 0, presence: 0, last: null })
}

// ---------- 骨架點 ----------
const newPm = (): PoseMin => ({ seen: 0, low: 0, xs: [], lens: [] })
let pm: PoseMin = newPm()
let looping = false

export async function setPoseOn(on: boolean) {
  if (!on) { set({ pose: 'off', last: null }); return }
  set({ pose: 'loading', poseErr: '' })
  try {
    await loadPose()
  } catch (e) {
    set({ pose: 'error', poseErr: '骨架點模型載入失敗：' + (e instanceof Error ? e.message.slice(0, 80) : '未知錯誤') + '。請確認網路後重試。' })
    return
  }
  set({ pose: 'on' })
  if (st.running) poseLoop()
}

/** 大約每秒跑一次；跑完一次才排下一次，電腦慢也不會塞車 */
async function poseLoop() {
  if (looping) return
  looping = true
  let prevT = performance.now()
  try {
    while (st.pose === 'on' && st.running) {
      const t0 = performance.now()
      if (video.readyState >= 2) {
        const vw = video.videoWidth, vh = video.videoHeight
        let r: PoseResult | null = null
        try { r = await runPose(video, vw, vh) } catch { /* 單次失敗就跳過 */ }
        if (st.pose !== 'on' || !st.running) break
        const dt = Math.min(2, (performance.now() - prevT) / 1000)
        prevT = performance.now()
        if (r) {
          pm.seen += dt
          if (r.m.headLow) pm.low += dt
          pm.xs.push(r.m.center[0]); pm.lens.push(r.m.bodyLen)
        }
        set({ last: r, vw, vh, pm: { seen: Math.round(pm.seen), low: Math.round(pm.low) } })
      }
      await new Promise((res) => setTimeout(res, Math.max(150, 1000 - (performance.now() - t0))))
    }
  } finally { looping = false }
}

/** 徘徊：一分鐘內左右來回折返 2 次以上，而且走的路超過身體長度 4 倍 */
function isPacing(p: PoseMin) {
  if (p.xs.length < 8) return false
  const len = [...p.lens].sort((a, b) => a - b)[p.lens.length >> 1] || 1
  const hyst = len * 0.5
  let dir = 0, turns = 0, path = 0, anchor = p.xs[0]
  for (let i = 1; i < p.xs.length; i++) {
    path += Math.abs(p.xs[i] - p.xs[i - 1])
    const d = p.xs[i] - anchor
    if (Math.abs(d) >= hyst) {
      const nd = Math.sign(d)
      if (dir && nd !== dir) turns++
      dir = nd; anchor = p.xs[i]
    }
  }
  return turns >= 2 && path >= len * 4
}
const isBowl = (zone: string) => /餐碗|碗|飲水|主機/.test(zone)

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
  // 骨架：看得到 10 秒以上才算數；低頭 20 秒以上 → 低頭 +1；在餐碗區低頭 15 秒以上 → 進食姿勢 +1
  const poseOn = st.pose === 'on' && pm.seen >= 10
  const lowMin = poseOn && pm.low >= 20
  const eatMin = poseOn && isBowl(st.zone) && pm.low >= 15
  const pacingMin = poseOn && isPacing(pm)
  const d = new Date()
  const mark: MinuteMark = { t: `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`, moving: movingMin, present: presentMin, low: lowMin, pacing: pacingMin }
  const added = { ...st.added }
  const poseAdded = { ...st.poseAdded }
  if (st.recording && st.petId && (movingMin || presentMin || poseOn)) {
    const T = today()
    setState((x) => {
      const cur: DayLog = x.days.find((y) => y.petId === st.petId && y.date === T) ?? { petId: st.petId, date: T, activity: 0, zones: {} }
      const p = cur.pose ?? { seen: 0, lowHead: 0, eat: 0, pacing: 0 }
      const next: DayLog = {
        ...cur, activity: cur.activity + (movingMin ? 1 : 0), zones: { ...cur.zones, ...(presentMin && st.zone ? { [st.zone]: (cur.zones[st.zone] ?? 0) + 1 } : {}) },
        ...(poseOn ? { pose: { seen: p.seen + 1, lowHead: p.lowHead + (lowMin ? 1 : 0), eat: p.eat + (eatMin ? 1 : 0), pacing: p.pacing + (pacingMin ? 1 : 0) } } : {}),
      }
      return { ...x, days: [...x.days.filter((y) => !(y.petId === st.petId && y.date === T)), next] }
    })
    if (movingMin) added.activity++
    if (presentMin && st.zone) added.zone++
    if (lowMin) poseAdded.low++
    if (eatMin) poseAdded.eat++
    if (pacingMin) poseAdded.pacing++
  }
  minuteStart = Date.now(); ticks = 0; pm = newPm()
  set({ marks: [...st.marks, mark].slice(-120), movingSec: 0, presentSec: 0, added, poseAdded, pm: { seen: 0, low: 0 } })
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
