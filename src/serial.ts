// USB 連線（Web Serial API）：讀 ESP32 每行送出的一段 JSON，直接變成 App 的量測資料。
// 只有電腦版 Chrome／Edge 支援；手機、Safari、Firefox 不支援。
//
// ESP32 每行送一段 JSON（結尾換行），支援三種：
//   {"kind":"weight","value":4.21,"quality":"ok","reasons":[]}      體重 kg／食物 g／飲水 ml
//   {"kind":"zone","zone":"床底","minutes":1}                       某區停留分鐘（累加到今天）
//   {"kind":"activity","minutes":1}                                 活動分鐘（累加到今天）
// 可選欄位 "pet":"蒟蒻"（寵物名字）；沒寫就記在目前選擇的寵物。
// quality 沒寫就當 ok；reasons 有內容就自動變成「待確認」。
import { useSyncExternalStore } from 'react'
import { getState, setState, today, uid, type Metric, type Reading } from './store'

interface Port {
  open(o: { baudRate: number }): Promise<void>
  close(): Promise<void>
  readable: ReadableStream<Uint8Array> | null
  getInfo(): { usbVendorId?: number; usbProductId?: number }
}
interface SerialApi { requestPort(): Promise<Port> }
const serialApi = (): SerialApi | undefined => (navigator as unknown as { serial?: SerialApi }).serial
export const serialSupported = () => !!serialApi()

export interface LogLine { t: string; text: string; ok: boolean; note: string }
interface Status { state: 'idle' | 'connecting' | 'connected' | 'error'; message: string; count: number; log: LogLine[] }
let status: Status = { state: 'idle', message: '', count: 0, log: [] }
const ls = new Set<() => void>()
const set = (p: Partial<Status>) => { status = { ...status, ...p }; ls.forEach((l) => l()) }
export const useSerial = () => useSyncExternalStore((l) => { ls.add(l); return () => ls.delete(l) }, () => status)

let port: Port | null = null
let reader: ReadableStreamDefaultReader<string> | null = null
let stopping = false

const METRICS: Metric[] = ['weight', 'food', 'water']
const UNIT: Record<Metric, string> = { weight: 'kg', food: 'g', water: 'ml' }
const NAME: Record<Metric, string> = { weight: '體重', food: '食物', water: '飲水' }

function log(text: string, ok: boolean, note: string) {
  const d = new Date()
  const t = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`
  set({ log: [{ t, text: text.slice(0, 160), ok, note }, ...status.log].slice(0, 40), count: status.count + (ok ? 1 : 0) })
}

/** 處理一行；回傳給人看的說明。exported 給測試／模擬用 */
export function handleLine(line: string) {
  const text = line.trim()
  if (!text) return
  if (!text.startsWith('{')) { log(text, false, '不是 JSON，略過（ESP32 的除錯訊息）'); return }
  let m: Record<string, unknown>
  try { m = JSON.parse(text) } catch { log(text, false, 'JSON 格式錯誤，略過'); return }
  const s = getState()
  const pet = typeof m.pet === 'string' ? s.pets.find((p) => p.name === m.pet || p.id === m.pet) : s.pets.find((p) => p.id === s.activePet) ?? s.pets[0]
  if (!pet) { log(text, false, typeof m.pet === 'string' ? `找不到名叫「${m.pet}」的寵物` : '還沒有寵物，請先到設定新增'); return }
  const kind = String(m.kind ?? '')

  if (METRICS.includes(kind as Metric)) {
    const value = Number(m.value)
    if (!(value > 0) || !isFinite(value)) { log(text, false, 'value 不是正數，略過'); return }
    const reasons = Array.isArray(m.reasons) ? m.reasons.map(String).filter((r) => r.trim()) : []
    const quality: Reading['quality'] = m.quality === 'pending' || reasons.length ? 'pending' : 'ok'
    const k = kind as Metric
    const r: Reading = { id: uid(), petId: pet.id, ts: new Date().toISOString(), kind: k, value: k === 'weight' ? Math.round(value * 100) / 100 : Math.round(value), quality, reasons: quality === 'pending' && !reasons.length ? ['ESP32 標示待確認'] : reasons }
    setState((x) => ({ ...x, readings: [...x.readings, r] }))
    log(text, true, `${pet.emoji}${pet.name} ${NAME[k]} ${r.value} ${UNIT[k]}${quality === 'pending' ? `（待確認：${r.reasons.join('、')}）` : ''}`)
    return
  }
  if (kind === 'zone' || kind === 'activity') {
    const minutes = Number(m.minutes)
    if (!(minutes > 0) || !isFinite(minutes)) { log(text, false, 'minutes 不是正數，略過'); return }
    const zone = String(m.zone ?? '')
    if (kind === 'zone' && !s.zones.some((z) => z.name === zone)) { log(text, false, `沒有「${zone}」這個區域，請到設定新增（名字要一模一樣）`); return }
    const T = today()
    setState((x) => {
      const cur = x.days.find((d) => d.petId === pet.id && d.date === T) ?? { petId: pet.id, date: T, activity: 0, zones: {} }
      const next = kind === 'activity' ? { ...cur, activity: cur.activity + minutes } : { ...cur, zones: { ...cur.zones, [zone]: (cur.zones[zone] ?? 0) + minutes } }
      return { ...x, days: [...x.days.filter((d) => !(d.petId === pet.id && d.date === T)), next] }
    })
    log(text, true, `${pet.emoji}${pet.name} ${kind === 'activity' ? '活動' : zone + '停留'} +${minutes} 分鐘`)
    return
  }
  log(text, false, `不認得的 kind「${kind}」，略過`)
}

export async function connect(baudRate = 115200) {
  const api = serialApi()
  if (!api) { set({ state: 'error', message: '這個瀏覽器不支援 USB 連線，請用電腦版 Chrome 或 Edge。' }); return }
  try {
    set({ state: 'connecting', message: '請在跳出的視窗選擇 ESP32 的序列埠…' })
    port = await api.requestPort()
    await port.open({ baudRate })
  } catch (e) {
    port = null
    const msg = e instanceof Error && e.name === 'NotFoundError' ? '沒有選擇裝置。' : '打不開序列埠：可能被 Arduino IDE 的序列埠監控視窗佔用，請先關掉它再試。'
    set({ state: 'error', message: msg })
    return
  }
  set({ state: 'connected', message: `已連線（鮑率 ${baudRate}），等待 ESP32 送資料…` })
  stopping = false
  readLoop()
}

async function readLoop() {
  if (!port?.readable) return
  const decoder = new TextDecoderStream()
  const done = port.readable.pipeTo(decoder.writable as WritableStream<Uint8Array>).catch(() => {})
  reader = decoder.readable.getReader()
  let buf = ''
  try {
    for (;;) {
      const { value, done: end } = await reader.read()
      if (end) break
      buf += value
      let i: number
      while ((i = buf.indexOf('\n')) >= 0) {
        handleLine(buf.slice(0, i))
        buf = buf.slice(i + 1)
      }
      if (buf.length > 4000) buf = ''
    }
  } catch {
    if (!stopping) set({ state: 'error', message: 'USB 連線中斷了（線被拔掉或 ESP32 重新開機）。請重新連線。' })
  } finally {
    reader?.releaseLock()
    reader = null
    await done
    try { await port?.close() } catch { /* 已關 */ }
    port = null
    if (stopping) set({ state: 'idle', message: '已中斷連線。' })
  }
}

export async function disconnect() {
  stopping = true
  try { await reader?.cancel() } catch { /* 忽略 */ }
}
