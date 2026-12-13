// 健康護照分享：把一隻寵物的紀錄打包成唯讀快照，給獸醫看。
import { addDays, ageText, dateOf, today, type Pet, type RecordType, type State } from './store'

export interface PassportShare {
  v: 1
  pet: {
    name: string
    species: '貓' | '狗'
    breed: string
    age: string
    sex: string
    neutered: boolean
    brachy: boolean
    conditions: string[]
    emoji: string
  }
  /** 產生時間（ms） */
  made: number
  types: RecordType[]
  /** 新到舊 */
  records: { d: string; type: RecordType; title: string; detail: string; next?: string; photo?: string }[]
  /** 近期提醒（next 在今天 −30 ～ +45 天），依日期排序 */
  upcoming: { title: string; type: RecordType; next: string; late: boolean }[]
  /** 近 30 天每日體重中位數（kg），只取品質 ok 的量測 */
  weight?: { d: string; w: number }[]
  /** 有照片但沒附進來的張數 */
  photosOmitted: number
}

/** 把 dataURL 圖片重新壓成較小的 JPEG（長邊 ≤ max px）；失敗時回傳原圖 */
export function shrinkDataUrl(src: string, max = 480, q = 0.6): Promise<string> {
  return new Promise((ok) => {
    const img = new Image()
    img.onload = () => {
      try {
        const k = Math.min(1, max / Math.max(img.width, img.height))
        const c = document.createElement('canvas')
        c.width = Math.max(1, Math.round(img.width * k))
        c.height = Math.max(1, Math.round(img.height * k))
        const g = c.getContext('2d')
        if (!g) return ok(src)
        g.fillStyle = '#fff' // 透明 PNG 轉 JPEG 時不要變黑底
        g.fillRect(0, 0, c.width, c.height)
        g.drawImage(img, 0, 0, c.width, c.height)
        const out = c.toDataURL('image/jpeg', q)
        ok(out.length < src.length ? out : src)
      } catch {
        ok(src)
      }
    }
    img.onerror = () => ok(src)
    img.src = src
  })
}

const recordsOf = (s: State, pet: Pet, types: RecordType[]) =>
  s.records.filter((r) => r.petId === pet.id && types.includes(r.type)).sort((a, b) => b.date.localeCompare(a.date))

/** 選定類型裡有幾張照片 */
export function countPhotos(s: State, pet: Pet, types: RecordType[]) {
  return recordsOf(s, pet, types).filter((r) => r.photo).length
}

const median = (a: number[]) => { const b = [...a].sort((x, y) => x - y); const m = b.length >> 1; return b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2 }

function weightSeries(s: State, pet: Pet) {
  const from = addDays(today(), -29)
  const byDay = new Map<string, number[]>()
  for (const r of s.readings) {
    if (r.petId !== pet.id || r.kind !== 'weight' || r.quality !== 'ok') continue
    const d = dateOf(new Date(r.ts))
    if (d < from) continue
    const a = byDay.get(d)
    if (a) a.push(r.value)
    else byDay.set(d, [r.value])
  }
  return [...byDay.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([d, v]) => ({ d, w: Math.round(median(v) * 100) / 100 }))
}

export async function buildPassportShare(
  s: State,
  pet: Pet,
  opt: { types: RecordType[]; withPhotos: boolean; maxPhotos?: number },
): Promise<PassportShare> {
  const T = today()
  const maxPhotos = opt.maxPhotos ?? 12
  const mine = recordsOf(s, pet, opt.types)

  let used = 0
  let omitted = 0
  const records: PassportShare['records'] = []
  for (const r of mine) {
    const x: PassportShare['records'][number] = { d: r.date, type: r.type, title: r.title, detail: r.detail }
    if (r.next) x.next = r.next
    if (r.photo) {
      if (opt.withPhotos && used < maxPhotos) {
        used++
        x.photo = await shrinkDataUrl(r.photo, 480, 0.6)
      } else omitted++
    }
    records.push(x)
  }

  const lo = addDays(T, -30)
  const hi = addDays(T, 45)
  const upcoming = mine
    .filter((r) => r.next && r.next >= lo && r.next <= hi)
    .sort((a, b) => a.next!.localeCompare(b.next!))
    .map((r) => ({ title: r.title, type: r.type, next: r.next!, late: r.next! < T }))

  const weight = weightSeries(s, pet)

  return {
    v: 1,
    pet: {
      name: pet.name,
      species: pet.species === 'cat' ? '貓' : '狗',
      breed: pet.breed,
      age: ageText(pet.birth),
      sex: pet.sex,
      neutered: pet.neutered,
      brachy: pet.brachy,
      conditions: [...pet.conditions],
      emoji: pet.emoji,
    },
    made: Date.now(),
    types: [...opt.types],
    records,
    upcoming,
    ...(weight.length ? { weight } : {}),
    photosOmitted: omitted,
  }
}
