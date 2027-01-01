import { accountKey } from './store'
// Raspberry Pi 連線：每 2 秒讀一次 Pi 主機程式（raspberrypi/petlingo_bridge.py）的 /api/readings，
// 每筆資料交給和 USB 一樣的 handleLine，所以格式、寵物、待確認規則都和 ESP32 USB 相同。
//
// 注意：https 的網站（GitHub Pages）不能讀 http 的 Pi（瀏覽器擋「混合內容」）。
// 能用的開法：手機／電腦開 Pi 自己提供的網頁 http://<Pi 的 IP>:8080/，或電腦上的本機版 http://localhost:5191/。
import { useSyncExternalStore } from 'react'
import { handleLine } from './serial'

const KEY = accountKey('petlingo.pi')
interface PiStatus { state: 'idle' | 'connecting' | 'connected' | 'error'; message: string; count: number; boards: string[]; level: number | null; low: boolean; approaches: number; camera: string | null; cameraSession: number; bowl: number | null; bowlFull: number | null; bowlLow: boolean; lowPercent: number; full: number | null }
let status: PiStatus = { state: 'idle', message: '', count: 0, boards: [], level: null, low: false, approaches: 0, camera: null, cameraSession: 0, bowl: null, bowlFull: null, bowlLow: false, lowPercent: 33, full: null }
const ls = new Set<() => void>()
const set = (p: Partial<PiStatus>) => { status = { ...status, ...p }; ls.forEach((l) => l()) }
export const usePi = () => useSyncExternalStore((l) => { ls.add(l); return () => ls.delete(l) }, () => status)

/** 網頁本身就是 Pi 提供的（http、不是 localhost）時，預設連自己 */
export const servedByPi = () => location.protocol === 'http:' && !['localhost', '127.0.0.1'].includes(location.hostname) && location.port === '8080'
export function savedPiUrl() {
  try { const v = localStorage.getItem(KEY); if (v) return v } catch { /* 無痕模式 */ }
  return servedByPi() ? location.origin : ''
}
export const blockedByHttps = (url: string) => location.protocol === 'https:' && /^http:/i.test(url)

export function normalizePiUrl(raw: string) {
  let u = raw.trim().replace(/\/+$/, '')
  if (!u) return ''
  if (!/^https?:\/\//i.test(u)) u = 'http://' + u
  if (!/:\d+$/.test(u.replace(/^https?:\/\//i, ''))) u += ':8080'
  return u
}

let timer: ReturnType<typeof setTimeout> | null = null
let since = 0
let base = ''
let gen = 0

async function getJson(url: string) {
  const r = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(5000) })
  if (!r.ok) throw new Error('HTTP ' + r.status)
  return r.json() as Promise<Record<string, unknown>>
}

const LAN_IP = /^(10|172|192)(\.\d{1,3}){3}$/
const num = (v: unknown) => (typeof v === 'number' && isFinite(v) ? v : null)
/** 目前狀態：鏡頭位址、碗裡剩多少、提醒設定（舊版主機程式沒有的欄位就留空） */
async function refresh(my: number) {
  try {
    const [cam, today, cfg] = await Promise.all([getJson(base + '/api/camera'), getJson(base + '/api/today'), getJson(base + '/api/settings')])
    if (my !== gen) return
    const camera = cam.online && typeof cam.ip === 'string' && LAN_IP.test(cam.ip) ? cam.ip : null
    set({ camera, cameraSession: num(cam.session) ?? 0, bowl: num(today.bowl), bowlFull: num(today.bowl_full), bowlLow: !!today.bowl_low, lowPercent: num(cfg.low_percent) ?? 33, full: num(cfg.full) })
  } catch { /* 下一輪再試 */ }
}

/** 食物剩滿碗的百分之幾要提醒；full 是滿碗重量，null = 自動（看過最重的一次） */
export async function piSettings(lowPercent: number, full: number | null) {
  if (!base) return '還沒連上 Pi'
  try {
    const r = await fetch(base + '/api/settings', { method: 'POST', body: JSON.stringify({ low_percent: lowPercent, full }), signal: AbortSignal.timeout(5000) })
    const j = await r.json() as { error?: string }
    if (r.ok) await refresh(gen)
    return r.ok ? '已儲存' : (j.error ?? `儲存失敗（HTTP ${r.status}）`)
  } catch { return '儲存失敗：連不上 Pi' }
}

export async function connectPi(raw: string) {
  const url = normalizePiUrl(raw)
  if (!url) { set({ state: 'error', message: '請輸入 Pi 的 IP，例如 192.168.1.23' }); return }
  if (blockedByHttps(url)) { set({ state: 'error', message: '這個網站是 https，瀏覽器不讓它讀 http 的 Pi。請改開 Pi 提供的網頁：' + url + '/' }); return }
  disconnectPi(true)
  const my = ++gen
  set({ state: 'connecting', message: '連線中…', count: 0, level: null, low: false, approaches: 0, camera: null, bowl: null, bowlFull: null, bowlLow: false })
  try {
    const info = await getJson(url + '/api')
    if (info.name !== 'PetLingo bridge') throw new Error('不是 PetLingo 主機程式')
    // 從現在開始收，不重複匯入 Pi 上舊的資料
    const latest = await getJson(url + '/api/latest')
    if (my !== gen) return
    since = Number(latest.next) || 0
    base = url
    try { localStorage.setItem(KEY, url) } catch { /* 無痕模式 */ }
    const boards = Array.isArray(info.boards) ? info.boards.map(String) : []
    set({ state: 'connected', message: `已連上 ${url}，等待 Arduino 送資料…`, boards })
    poll(my)
  } catch (e) {
    if (my !== gen) return
    set({ state: 'error', message: `連不上 ${url}：請確認 Pi 已開機、在同一個 Wi-Fi，且主機程式在執行（${e instanceof Error ? e.message : e}）` })
  }
}

async function poll(my: number) {
  if (my !== gen) return
  try {
    const r = await getJson(`${base}/api/readings?since=${since}`)
    if (my !== gen) return
    const next = Number(r.next) || 0
    if (next < since) { since = 0; set({ message: 'Pi 重新開機了，繼續接收新資料…' }) } // Pi 重開機後編號從 0 開始
    else {
      const items = Array.isArray(r.items) ? r.items as Record<string, unknown>[] : []
      let { level, low, approaches } = status
      for (const m of items) {
        // Arduino 才有的水位／事件／狀態：只顯示在這一區，不進量測紀錄
        if (m.kind === 'level') { level = typeof m.percent === 'number' ? m.percent : null; low = !!m.low }
        else if (m.kind === 'event') { if (m.type === 'approach') approaches++ }
        else if (m.kind !== 'status' && m.kind !== 'camera' && m.kind !== 'bowl') handleLine(JSON.stringify(m))
      }
      if (items.length) set({ level, low, approaches })
      since = next
      if (items.length) set({ count: status.count + items.length, message: `已連上 ${base}` })
      else if (status.state !== 'connected') set({ message: `已連上 ${base}` })
    }
    if (status.state !== 'connected') set({ state: 'connected' })
    await refresh(my)
  } catch {
    if (my !== gen) return
    set({ state: 'error', message: '暫時讀不到 Pi，會自動重試…' })
  }
  if (my === gen) timer = setTimeout(() => poll(my), 2000)
}

export function disconnectPi(silent = false) {
  gen++
  if (timer) clearTimeout(timer)
  timer = null
  if (!silent) set({ state: 'idle', message: '已中斷連線。' })
}

/** 送指令給 Arduino（例如 TEASE 逗貓棒、TARE 歸零） */
export async function piCmd(cmd: string) {
  if (!base) return '還沒連上 Pi'
  try {
    const r = await fetch(base + '/api/cmd', { method: 'POST', body: JSON.stringify({ cmd }), signal: AbortSignal.timeout(5000) })
    const j = await r.json() as { sent_to?: string[]; error?: string }
    return r.ok ? `已送出 ${cmd}` : (j.error ?? `送出失敗（HTTP ${r.status}）`)
  } catch { return '送出失敗：連不上 Pi' }
}
