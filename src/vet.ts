// 獸醫端一分鐘摘要＋限時分享連結。
// 分享內容整包壓縮後放在網址 # 後面（不經過任何伺服器、不含照片），並帶到期時間。
import { checkDay, describe, fmt, labelOf, LEVELS, series, unitOf, windowStats } from './analysis'
import { addDays, ageText, dayOf, hm, today, type Pet, type State } from './store'

export interface VetSummary {
  v: 1
  pet: { name: string; species: string; breed: string; age: string; sex: string; neutered: boolean; brachy: boolean; conditions: string[] }
  end: string
  days: number
  top: { label: string; unit: string; now: string; base: string; pct: number; concern: boolean }[]
  daily: { d: string; w?: number; f?: number; wa?: number; a?: number; hide?: number; lv: number }[]
  alerts: { d: string; lv: number; items: string[] }[]
  obs: { d: string; text: string }[]
  meds: { d: string; title: string; detail: string; next?: string }[]
  records: { d: string; type: string; title: string; detail: string }[]
  outings: { d: string; level: string; summary: string }[]
  pending: number
  made: number
  exp?: number
}

export function buildSummary(s: State, pet: Pet, n: 7 | 14): VetSummary {
  const end = today()
  const start = addDays(end, -n + 1)
  const inWin = (d: string) => d >= start && d <= end
  const hideKeys = s.zones.filter((z) => z.hide).map((z) => 'zone:' + z.name)
  const stats = windowStats(s, pet, end, n)
  // 區域停留最多只列一項，避免同一件事（躲起來）佔滿前三名
  let zoneUsed = false
  const picked = stats.filter((x) => {
    if (Math.abs(x.z) < 1) return false
    if (!x.key.startsWith('zone:')) return true
    if (zoneUsed) return false
    zoneUsed = true
    return true
  })
  const top = picked.slice(0, 3).map((x) => ({
    label: labelOf(x.key), unit: unitOf(x.key), now: fmt(x.key, x.mean), base: fmt(x.key, x.base.med), pct: Math.round(x.rel * 100), concern: x.concern,
  }))
  const ser = series(s, pet.id, end, n)
  const daily = ser.map((d) => {
    const c = checkDay(s, pet, d.date)
    const hide = hideKeys.reduce<number | undefined>((t, k) => (d.values[k] === undefined ? t : (t ?? 0) + (d.values[k] as number)), undefined)
    return { d: d.date, w: d.values.weight, f: d.values.food, wa: d.values.water, a: d.values.activity, hide, lv: c.level }
  })
  const alerts = ser.map((d) => checkDay(s, pet, d.date)).filter((c) => c.level >= 2).map((c) => ({ d: c.date, lv: c.level, items: [...c.flags, ...c.concerns.map(describe)] }))
  const obs = s.observations.filter((o) => o.petId === pet.id && inWin(dayOf(o.ts))).map((o) => {
    const fgs = o.fgs?.some((v) => v !== null) ? `FGS ${o.fgs!.reduce<number>((a, b) => a + (b ?? 0), 0)}/10；` : ''
    return { d: `${dayOf(o.ts)} ${hm(o.ts)}`, text: `${fgs}${[...o.signals, ...o.context.map((c) => `情境：${c}`)].join('、')}${o.note ? `；飼主：${o.note}` : ''}` }
  })
  const mine = s.records.filter((r) => r.petId === pet.id)
  const meds = mine.filter((r) => r.type === '用藥').sort((a, b) => b.date.localeCompare(a.date)).map((r) => ({ d: r.date, title: r.title, detail: r.detail, next: r.next }))
  const records = mine.filter((r) => r.type !== '用藥' && (inWin(r.date) || r.type === '疫苗' || r.type === '檢查')).sort((a, b) => b.date.localeCompare(a.date)).slice(0, 8)
    .map((r) => ({ d: r.date, type: r.type, title: r.title, detail: r.detail }))
  const outings = s.outings.filter((o) => o.petId === pet.id && inWin(dayOf(o.ts))).map((o) => ({ d: `${dayOf(o.ts)} ${hm(o.ts)}`, level: ['適合', '注意', '不建議'][o.level], summary: o.summary }))
  const pending = s.readings.filter((r) => r.petId === pet.id && r.quality === 'pending' && inWin(dayOf(r.ts))).length
  return {
    v: 1,
    pet: { name: pet.name, species: pet.species === 'cat' ? '貓' : '狗', breed: pet.breed, age: ageText(pet.birth), sex: pet.sex, neutered: pet.neutered, brachy: pet.brachy, conditions: pet.conditions },
    end, days: n, top, daily, alerts, obs, meds, records, outings, pending, made: Date.now(),
  }
}

export const levelName = (lv: number) => LEVELS[lv]?.name ?? ''

// ---- 壓縮成網址 ----
const b64url = (u: Uint8Array) => { let s = ''; u.forEach((c) => (s += String.fromCharCode(c))); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') }
const unb64url = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))

async function pipe(data: Uint8Array, t: CompressionStream | DecompressionStream) {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(t)
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

export async function encodeShare(sum: VetSummary, hours: number) {
  const payload = { ...sum, exp: Date.now() + hours * 3600_000 }
  // 小數點縮短，網址才不會太長
  const json = JSON.stringify(payload, (_k, v) => (typeof v === 'number' && !Number.isInteger(v) ? Math.round(v * 100) / 100 : v))
  return b64url(await pipe(new TextEncoder().encode(json), new CompressionStream('deflate-raw')))
}
export async function decodeShare(code: string): Promise<VetSummary> {
  const raw = await pipe(unb64url(code), new DecompressionStream('deflate-raw'))
  return JSON.parse(new TextDecoder().decode(raw))
}
