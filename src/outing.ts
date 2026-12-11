// 外出提醒：天氣＋寵物條件 → 適合／注意／不建議，並說明理由。規則全部寫在這裡，看得到、可調整。
import { isSenior, type Pet } from './store'

export interface Weather { temp: number; humid: number; uv: number; aqi: number; place?: string; time?: string }
export interface OutingAdvice { level: 0 | 1 | 2; reasons: string[]; tips: string[]; hi: number; adjust: number; risks: string[]; cites: string[] }
export const OUT_LEVELS = [
  { name: '適合', color: 'var(--ok)', bg: '#e4f3ec' },
  { name: '注意', color: 'var(--warn)', bg: '#fbf0d9' },
  { name: '不建議', color: 'var(--bad)', bg: '#fbe3df' },
] as const

/** 體感溫度（NOAA 熱指數，換算成攝氏）；27°C 以下直接用氣溫 */
export function heatIndex(t: number, rh: number) {
  if (t < 27) return t
  const f = t * 9 / 5 + 32
  const hi = -42.379 + 2.04901523 * f + 10.14333127 * rh - 0.22475541 * f * rh - 0.00683783 * f * f - 0.05481717 * rh * rh + 0.00122874 * f * f * rh + 0.00085282 * f * rh * rh - 0.00000199 * f * f * rh * rh
  return Math.round(((hi - 32) * 5 / 9) * 10) / 10
}

export function petRisks(p: Pet): string[] {
  const r: string[] = []
  if (p.brachy) r.push('短吻')
  if (isSenior(p)) r.push('高齡')
  if (p.coat === '厚毛') r.push('厚毛')
  for (const c of p.conditions) if (['心臟病', '呼吸道', '過重'].includes(c)) r.push(c)
  return r
}

export function advise(p: Pet, w: Weather): OutingAdvice {
  const hi = heatIndex(w.temp, w.humid)
  const risks = petRisks(p)
  const adjust = Math.min(risks.length * 2, 6) // 每個風險因子把門檻降 2°C，最多 6°C
  const reasons: string[] = []
  const tips: string[] = []
  const cites: string[] = []
  let level = 0 as OutingAdvice['level']
  const up = (l: 0 | 1 | 2) => { if (l > level) level = l }

  // 熱
  const warm = 26 - adjust, hot = 30 - adjust
  if (hi >= hot) { up(2); reasons.push(`體感溫度 ${hi}°C，已超過 ${p.name} 的「不建議」門檻 ${hot}°C`) }
  else if (hi >= warm) { up(1); reasons.push(`體感溫度 ${hi}°C，超過 ${p.name} 的「注意」門檻 ${warm}°C`) }
  if (adjust) reasons.push(`${p.name} 有 ${risks.join('、')} 等條件，熱的門檻比一般寵物低 ${adjust}°C`)
  if (p.brachy && hi >= warm) { tips.push('短吻犬散熱較差：縮短時間、放慢速度，出現大聲喘、舌頭變深紅就要立刻到陰涼處。'); cites.push('K11', 'K12') }
  if (w.temp >= 30 && w.uv >= 6) tips.push('柏油路可能很燙：用手背貼地面 7 秒，燙手就不要讓牠走。')
  // 冷
  const coldRisk = p.coat === '短毛' || isSenior(p)
  if (w.temp <= 5) { up(coldRisk ? 2 : 1); reasons.push(`氣溫 ${w.temp}°C 偏冷`) }
  else if (w.temp <= 12 && coldRisk) { up(1); reasons.push(`氣溫 ${w.temp}°C，短毛或高齡毛孩容易著涼`) ; tips.push('可以穿衣服保暖，回家後擦乾腳掌。') }
  // 紫外線
  if (w.uv >= 11) { up(2); reasons.push(`紫外線指數 ${w.uv}（危險級）`) }
  else if (w.uv >= 8) { up(1); reasons.push(`紫外線指數 ${w.uv}（過量級）`); tips.push('避開 10～14 點，走有遮蔭的路線。') }
  // 空氣
  const resp = p.conditions.includes('呼吸道') || p.conditions.includes('心臟病') || p.brachy
  if (w.aqi > 150) { up(2); reasons.push(`空氣品質 AQI ${w.aqi}（對所有族群不健康）`) }
  else if (w.aqi > 100) { up(resp ? 2 : 1); reasons.push(`空氣品質 AQI ${w.aqi}（對敏感族群不健康）${resp ? `，${p.name} 屬於呼吸較敏感的族群` : ''}`) }

  if (!reasons.length || (reasons.length === 1 && adjust && level === 0)) reasons.unshift('氣溫、紫外線、空氣品質都在合適範圍')
  if (level === 0) tips.push('記得帶水，散步途中讓牠休息喝水。')
  if (level === 1) tips.push('建議改在清晨或傍晚，時間縮短一半，隨時觀察喘氣狀況。')
  if (level === 2) tips.push('建議今天改成室內活動（嗅聞遊戲、益智玩具），必要外出（如就醫）請搭車、帶水與降溫毛巾。')
  if (p.species === 'cat') tips.push('貓咪一般不需要散步；這裡的提醒用在必要外出（就醫、移動）時。')
  return { level, reasons, tips, hi, adjust, risks, cites: [...new Set(cites)] }
}

export const CITIES: Record<string, [number, number]> = {
  台北: [25.04, 121.56], 新北: [25.01, 121.46], 桃園: [24.99, 121.3], 台中: [24.15, 120.67], 台南: [22.99, 120.21], 高雄: [22.63, 120.3], 屏東: [22.67, 120.49], 花蓮: [23.99, 121.6],
}

/** 從 Open-Meteo 抓目前天氣與空氣品質（免金鑰）；失敗就回 null，改手動輸入 */
export async function fetchWeather(city: string): Promise<Weather | null> {
  const [lat, lon] = CITIES[city] ?? CITIES['高雄']
  try {
    const [a, b] = await Promise.all([
      fetch(`https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current=temperature_2m,relative_humidity_2m,uv_index&timezone=Asia%2FTaipei`).then((r) => r.json()),
      fetch(`https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${lat}&longitude=${lon}&current=us_aqi&timezone=Asia%2FTaipei`).then((r) => r.json()),
    ])
    const c = a.current
    if (!c) return null
    return { temp: Math.round(c.temperature_2m), humid: Math.round(c.relative_humidity_2m), uv: Math.round((c.uv_index ?? 0) * 10) / 10, aqi: Math.round(b?.current?.us_aqi ?? 50), place: city, time: c.time?.slice(11, 16) }
  } catch {
    return null
  }
}
