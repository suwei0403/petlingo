// 獸醫端一分鐘摘要＋限時分享連結。
// 分享方式見 share.ts：離線限時連結不含照片；安全分享（加密暫存）可附照片。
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
  /** 期間內的照片（新到舊，最多 8 張）；舊版分享連結沒有這欄，請當成 [] */
  photos?: VetPhoto[]
  /** QR／網址模式放不下照片時，被拿掉的張數 */
  photosOmitted?: number
}

export interface VetPhoto { d: string; src?: string; caption: string; from: string }

const MAX_PHOTOS = 8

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
  const photos = [
    ...mine.filter((r) => r.photo && inWin(r.date)).map((r) => ({
      d: r.date, src: r.photo, caption: [r.title, r.detail].filter(Boolean).join('：'), from: `健康護照・${r.type}`,
    })),
    ...s.observations.filter((o) => o.petId === pet.id && o.photo && inWin(dayOf(o.ts))).map((o) => ({
      d: `${dayOf(o.ts)} ${hm(o.ts)}`, src: o.photo, caption: o.signals.length ? o.signals.join('、') : o.result?.summary || o.note || '行為觀察', from: '毛語解碼',
    })),
  ].sort((a, b) => b.d.localeCompare(a.d)).slice(0, MAX_PHOTOS)
  const pending = s.readings.filter((r) => r.petId === pet.id && r.quality === 'pending' && inWin(dayOf(r.ts))).length
  return {
    v: 1,
    pet: { name: pet.name, species: pet.species === 'cat' ? '貓' : '狗', breed: pet.breed, age: ageText(pet.birth), sex: pet.sex, neutered: pet.neutered, brachy: pet.brachy, conditions: pet.conditions },
    end, days: n, top, daily, alerts, obs, meds, records, outings, pending, photos, made: Date.now(),
  }
}

/** 網址／QR 模式：照片放不下，只留日期與說明，並記下拿掉幾張 */
export function stripPhotos(sum: VetSummary): VetSummary {
  const list = sum.photos ?? []
  const omitted = list.filter((p) => p.src).length + (sum.photosOmitted ?? 0)
  return { ...sum, photos: list.map(({ src: _src, ...rest }) => rest), photosOmitted: omitted || undefined }
}

function shrinkImage(src: string, max: number, q: number): Promise<string> {
  return new Promise((resolve) => {
    const img = new Image()
    img.onload = () => {
      const k = Math.min(1, max / Math.max(img.naturalWidth || 1, img.naturalHeight || 1))
      const w = Math.max(1, Math.round(img.naturalWidth * k)), h = Math.max(1, Math.round(img.naturalHeight * k))
      const c = document.createElement('canvas')
      c.width = w
      c.height = h
      const ctx = c.getContext('2d')
      if (!ctx) return resolve(src)
      ctx.fillStyle = '#fff'
      ctx.fillRect(0, 0, w, h)
      ctx.drawImage(img, 0, 0, w, h)
      try {
        const out = c.toDataURL('image/jpeg', q)
        resolve(out.length < src.length ? out : src)
      } catch { resolve(src) }
    }
    img.onerror = () => resolve(src)
    img.src = src
  })
}

/** 把每張照片重新壓小（長邊 max px、JPEG 品質 q），給安全分享等需要控制大小的地方用 */
export async function withSmallPhotos(sum: VetSummary, max = 480, q = 0.6): Promise<VetSummary> {
  const list = sum.photos ?? []
  const photos = await Promise.all(list.map(async (p) => (p.src ? { ...p, src: await shrinkImage(p.src, max, q) } : p)))
  return { ...sum, photos }
}

export const levelName = (lv: number) => LEVELS[lv]?.name ?? ''
