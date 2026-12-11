// 示範資料：一隻貓「蒟蒻」最近三天出現「食量下降＋活動降低＋床底停留增加」，
// 一隻法鬥「麻糬」今天只有活動少（下雨），用來示範「只有一項改變 → 先不提醒」。
import { addDays, DEFAULT_ZONES, pad, today, uid, type DayLog, type HealthRecord, type Observation, type Pet, type Reading, type State } from './store'

function rng(seed: number) {
  return () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296 }
}

export function demoState(): State {
  const r = rng(20270403)
  const n = (m: number, sd: number) => m + (r() + r() + r() - 1.5) * sd * 1.15
  const T = today()
  const DAYS = 35
  const cat: Pet = { id: 'p_cat', name: '蒟蒻', species: 'cat', breed: '米克斯（橘白）', birth: '2021-05', sex: '公', neutered: true, brachy: false, coat: '短毛', conditions: [], emoji: '🐱' }
  const dog: Pet = { id: 'p_dog', name: '麻糬', species: 'dog', breed: '法國鬥牛犬', birth: '2020-09', sex: '母', neutered: true, brachy: true, coat: '短毛', conditions: [], emoji: '🐶' }
  const readings: Reading[] = []
  const days: DayLog[] = []
  const at = (date: string, h: number, m: number) => { const [y, mo, d] = date.split('-').map(Number); return new Date(y, mo - 1, d, h, m).toISOString() }
  const add = (petId: string, date: string, h: number, m: number, kind: Reading['kind'], value: number, reasons: string[] = []) =>
    readings.push({ id: uid(), petId, ts: at(date, h, m), kind, value: Math.max(0, kind === 'weight' ? Math.round(value * 100) / 100 : Math.round(value)), quality: reasons.length ? 'pending' : 'ok', reasons })

  for (let i = DAYS - 1; i >= 0; i--) {
    const date = addDays(T, -i)
    // ---- 貓：最近 3 天（i = 2,1,0）逐漸改變 ----
    const k = i <= 2 ? 3 - i : 0 // 1,2,3
    const foodT = [60, 47, 38, 29][k]
    add(cat.id, date, 7, 40 + Math.floor(r() * 20), 'weight', n([4.2, 4.17, 4.13, 4.09][k], 0.025))
    const meals = [0.35, 0.3, 0.35]
    meals.forEach((f, j) => add(cat.id, date, [8, 13, 20][j], Math.floor(r() * 50), 'food', n(foodT * f, 2)))
    for (let j = 0; j < 4; j++) add(cat.id, date, 9 + j * 4, Math.floor(r() * 50), 'water', n(50, 6))
    days.push({
      petId: cat.id, date, activity: Math.round(n([150, 122, 98, 82][k], 10)),
      zones: { '主機（餐碗）': Math.round(n(25, 4)), 貓跳台: Math.round(n([90, 55, 32, 20][k], 8)), 休息區: Math.round(n(300, 20)), 窗邊: Math.round(n([60, 45, 30, 25][k], 7)), 床底: Math.round(n([20, 62, 95, 125][k], 5)) },
    })
    // ---- 狗：穩定；今天只有活動少 ----
    add(dog.id, date, 8, Math.floor(r() * 30), 'weight', n(11.5, 0.05))
    add(dog.id, date, 7, 30, 'food', n(140, 6)); add(dog.id, date, 18, 30, 'food', n(140, 6))
    for (let j = 0; j < 5; j++) add(dog.id, date, 8 + j * 3, Math.floor(r() * 50), 'water', n(120, 12))
    days.push({
      petId: dog.id, date, activity: Math.round(i === 0 ? 60 : n(125, 10)),
      zones: { '主機（餐碗）': Math.round(n(20, 4)), 貓跳台: 0, 休息區: Math.round(n(380, 25)), 窗邊: Math.round(n(40, 8)), 床底: 0 },
    })
  }
  // 幾筆「待確認」：未站穩、灑出、多寵共食
  add(cat.id, T, 12, 5, 'weight', 3.4, ['未站穩'])
  add(cat.id, addDays(T, -1), 21, 12, 'water', 140, ['灑出'])
  add(dog.id, T, 13, 20, 'food', 95, ['多寵共食'])
  add(cat.id, addDays(T, -6), 19, 2, 'food', 85, ['移碗'])

  const obs: Observation[] = [{
    id: uid(), petId: cat.id, ts: at(addDays(T, -1), 21, 30), fgs: [1, 1, 0, 1, 1], signals: ['躲藏增加', '不太跳高'], context: [], note: '晚上一直待在床底，叫牠也不太出來。',
  }]
  const y = Number(T.slice(0, 4))
  const records: HealthRecord[] = [
    { id: uid(), petId: cat.id, date: addDays(T, -200), type: '疫苗', title: '三合一疫苗', detail: '年度補強，○○動物醫院', next: addDays(T, 165) },
    { id: uid(), petId: cat.id, date: addDays(T, -200), type: '檢查', title: '年度健康檢查', detail: '血檢、尿檢皆在參考範圍內（院方口頭說明）' },
    { id: uid(), petId: cat.id, date: addDays(T, -40), type: '用藥', title: '體內外驅蟲（滴劑）', detail: '每月一次', next: addDays(T, -10) },
    { id: uid(), petId: cat.id, date: addDays(T, -1), type: '排便', title: '排便偏少', detail: '貓砂盆只有一小坨，形狀正常' },
    { id: uid(), petId: cat.id, date: addDays(T, -1), type: '生活紀錄', title: '家裡換了新沙發', detail: '前天搬進新家具，可能也會影響牠的行為' },
    { id: uid(), petId: dog.id, date: addDays(T, -120), type: '疫苗', title: '八合一＋狂犬病疫苗', detail: '○○動物醫院', next: `${y}-${pad(Number(T.slice(5, 7)))}-28` },
    { id: uid(), petId: dog.id, date: addDays(T, -15), type: '回診', title: '軟顎評估回診', detail: '醫師提醒：天熱避免中午外出，運動以短時間為主' },
    { id: uid(), petId: dog.id, date: addDays(T, -10), type: '用藥', title: '心絲蟲預防藥', detail: '每月一次', next: addDays(T, 20) },
  ]
  return {
    pets: [cat, dog], readings, days, observations: obs, records, outings: [], zones: DEFAULT_ZONES,
    activePet: cat.id, settings: { cloudAI: true, city: '高雄' },
  }
}
