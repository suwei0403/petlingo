// USB 連線（Web Serial API）：讀 ESP32 每行送出的一段 JSON，直接變成 App 的量測資料。
// 只有電腦版 Chrome／Edge 支援；手機、Safari、Firefox 不支援。
//
// 通訊格式 v2：鮑率 115200，ESP32 每行送一段 JSON（結尾換行）；不是 JSON 的行當除錯訊息略過。
// 量測：
//   {"kind":"weight","value":4.21,"quality":"ok","reasons":[],"flags":[]}  體重 kg／食物 g（吃掉的量）／飲水 ml
//   可選欄位：
//     "pet":"蒟蒻"     寵物名字（韌體用體重認出是哪隻）；沒寫就記在目前選擇的寵物。名字要和設定裡一模一樣。
//     "reasons":[...]  中文原因
//     "flags":[...]    機器代碼，網頁換成中文：unstable 未站穩、out_of_range 不在秤上範圍、bowl_moved 移碗、
//                      spill 灑出、multi_pet 多寵共食、unknown_pet 認不出是哪隻；不認得的代碼原樣保留。
//     "dur":45         這次吃／喝用了幾秒（只顯示在紀錄）
//     "petKg":4.2      吃喝時秤上的體重（只顯示在紀錄）
//   quality 沒寫就當 ok；reasons＋flags 合併去重複，有任何一個就自動變成「待確認」。
// 環境：
//   {"kind":"zone","zone":"床底","minutes":1}                       某區停留分鐘（累加到今天）
//   {"kind":"activity","minutes":1}                                 活動分鐘（累加到今天）
// 裝置（不是量測）：
//   {"kind":"hello","fw":"2.0","mode":"real","sensors":{"weight":true,"food":true,"water":false,"tof":true},"pets":["蒟蒻"]}
//                                                                   開機、每 10 分鐘、收到 info 指令時送；顯示裝置狀態
//   {"kind":"refill","bowl":"food","value":120}                     主人加了食物／水（只記在紀錄，不算吃喝）
//   {"kind":"error","sensor":"tof","message":"沒偵測到"}            感測器有問題（顯示在裝置狀態）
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
export type Sensor = 'weight' | 'food' | 'water' | 'tof'
export const SENSORS: Sensor[] = ['weight', 'food', 'water', 'tof']
export interface DeviceInfo { fw: string; mode: string; sensors: Partial<Record<Sensor, boolean>>; pets: string[]; at: string }
export interface DeviceError { t: string; sensor: string; message: string }
interface Status { state: 'idle' | 'connecting' | 'connected' | 'error'; message: string; count: number; log: LogLine[]; device: DeviceInfo | null; errors: DeviceError[] }
let status: Status = { state: 'idle', message: '', count: 0, log: [], device: null, errors: [] }
const ls = new Set<() => void>()
const set = (p: Partial<Status>) => { status = { ...status, ...p }; ls.forEach((l) => l()) }
export const useSerial = () => useSyncExternalStore((l) => { ls.add(l); return () => ls.delete(l) }, () => status)

let port: Port | null = null
let reader: ReadableStreamDefaultReader<string> | null = null
let stopping = false

const METRICS: Metric[] = ['weight', 'food', 'water']
const UNIT: Record<Metric, string> = { weight: 'kg', food: 'g', water: 'ml' }
const NAME: Record<Metric, string> = { weight: '體重', food: '食物', water: '飲水' }
export const SENSOR_NAME: Record<Sensor, string> = { weight: '體重秤', food: '食物秤', water: '飲水秤', tof: 'ToF' }
export const sensorName = (k: string) => Object.hasOwn(SENSOR_NAME, k) ? SENSOR_NAME[k as Sensor] : k
export const MODE_NAME: Record<string, string> = { real: '實機', demo: '示範', mixed: '部分示範' }

/** 韌體的 flags 代碼 → 中文原因 */
export const FLAG_REASON: Record<string, string> = {
  unstable: '未站穩',
  out_of_range: '不在秤上範圍',
  bowl_moved: '移碗',
  spill: '灑出',
  multi_pet: '多寵共食',
  unknown_pet: '認不出是哪隻',
}
export const modeName = (m: string) => Object.hasOwn(MODE_NAME, m) ? MODE_NAME[m] : (m || '未知模式')
const strList = (v: unknown) => Array.isArray(v) ? v.map((x) => String(x).trim()).filter(Boolean) : []
const posNum = (v: unknown) => { const n = Number(v); return typeof v !== 'boolean' && v !== null && v !== '' && n > 0 && isFinite(n) ? n : null }

const hms = () => {
  const d = new Date()
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`
}

function log(text: string, ok: boolean, note: string, counted = ok) {
  const t = hms()
  set({ log: [{ t, text: text.slice(0, 160), ok, note }, ...status.log].slice(0, 40), count: status.count + (counted ? 1 : 0) })
}

/** 處理一行；回傳給人看的說明。exported 給測試／模擬用 */
export function handleLine(line: string) {
  const text = line.trim()
  if (!text) return
  if (!text.startsWith('{')) { log(text, false, '不是 JSON，略過（ESP32 的除錯訊息）'); return }
  let m: Record<string, unknown>
  try { m = JSON.parse(text) } catch { log(text, false, 'JSON 格式錯誤，略過'); return }
  const kind = String(m.kind ?? '')

  if (kind === 'hello') {
    const sensors: DeviceInfo['sensors'] = {}
    if (m.sensors && typeof m.sensors === 'object') for (const k of SENSORS) { const v = (m.sensors as Record<string, unknown>)[k]; if (typeof v === 'boolean') sensors[k] = v }
    const device: DeviceInfo = { fw: String(m.fw ?? '?'), mode: String(m.mode ?? ''), sensors, pets: strList(m.pets), at: new Date().toISOString() }
    // 新的 hello 說某個感測器在了，就清掉它之前的錯誤
    set({ device, errors: status.errors.filter((e) => !sensors[e.sensor as Sensor]) })
    const have = SENSORS.filter((k) => sensors[k]).map((k) => SENSOR_NAME[k])
    log(text, true, `裝置：韌體 ${device.fw}・${modeName(device.mode)}・感測器 ${have.join('、') || '無'}${device.pets.length ? `・寵物 ${device.pets.join('、')}` : ''}`, false)
    return
  }
  if (kind === 'refill') {
    const bowl = m.bowl === 'water' ? 'water' : 'food'
    const v = posNum(m.value)
    log(text, true, `${bowl === 'water' ? '水碗加了' : '食物碗加了'}${v !== null ? ` ${Math.round(v)} ${bowl === 'water' ? 'ml' : 'g'}` : ''}（不算${bowl === 'water' ? '喝' : '吃'}）`, false)
    return
  }
  if (kind === 'error') {
    const sensor = String(m.sensor ?? '')
    const message = String(m.message ?? '').trim() || '感測器異常'
    const e: DeviceError = { t: hms(), sensor, message }
    set({ errors: [e, ...status.errors.filter((x) => !(x.sensor === sensor && x.message === message))].slice(0, 5) })
    log(text, false, `⚠️ ${sensorName(sensor) || '裝置'}：${message}`)
    return
  }

  const s = getState()
  const pet = typeof m.pet === 'string' ? s.pets.find((p) => p.name === m.pet || p.id === m.pet) : s.pets.find((p) => p.id === s.activePet) ?? s.pets[0]
  if (!pet) { log(text, false, typeof m.pet === 'string' ? `找不到名叫「${m.pet}」的寵物（名字要和設定裡一模一樣）` : '還沒有寵物，請先到設定新增'); return }

  if (METRICS.includes(kind as Metric)) {
    const value = Number(m.value)
    if (!(value > 0) || !isFinite(value)) { log(text, false, 'value 不是正數，略過'); return }
    const reasons = [...new Set([...strList(m.reasons), ...strList(m.flags).map((f) => (Object.hasOwn(FLAG_REASON, f) ? FLAG_REASON[f] : f))])]
    const quality: Reading['quality'] = m.quality === 'pending' || reasons.length ? 'pending' : 'ok'
    const k = kind as Metric
    const r: Reading = { id: uid(), petId: pet.id, ts: new Date().toISOString(), kind: k, value: k === 'weight' ? Math.round(value * 100) / 100 : Math.round(value), quality, reasons: quality === 'pending' && !reasons.length ? ['ESP32 標示待確認'] : reasons }
    setState((x) => ({ ...x, readings: [...x.readings, r] }))
    const dur = posNum(m.dur), petKg = posNum(m.petKg)
    const extra = [dur !== null ? `用時 ${Math.round(dur)} 秒` : '', petKg !== null ? `秤上 ${Math.round(petKg * 10) / 10} kg` : ''].filter(Boolean).join('・')
    log(text, true, `${pet.emoji}${pet.name} ${NAME[k]} ${r.value} ${UNIT[k]}${extra ? `・${extra}` : ''}${quality === 'pending' ? `（待確認：${r.reasons.join('、')}）` : ''}`)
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
  set({ state: 'connected', message: `已連線（鮑率 ${baudRate}），等待 ESP32 送資料…`, device: null, errors: [] })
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
