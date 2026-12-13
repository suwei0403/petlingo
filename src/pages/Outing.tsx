import { useEffect, useState, type CSSProperties } from 'react'
import { advise, CITIES, fetchWeather, OUT_LEVELS, petRisks, type Weather } from '../outing'
import { dayOf, hm, md, setState, uid, useStore, usePet } from '../store'
import { Section, SourceList } from '../ui'

/** 等級圖示：只用形狀輔助顏色，色盲也看得出差別 */
const GLYPH = ['✓', '!', '✕'] as const

export default function Outing() {
  const s = useStore()
  const pet = usePet()!
  const [w, setW] = useState<Weather>({ temp: 30, humid: 70, uv: 7, aqi: 60 })
  const [status, setStatus] = useState('')
  const [saved, setSaved] = useState(false)
  const city = s.settings.city

  const load = async (c = city) => {
    setStatus('抓取中…')
    const r = await fetchWeather(c)
    if (r) { setW(r); setStatus(`已取得 ${c} ${r.time ?? ''} 的即時資料（Open-Meteo）`) }
    else setStatus('抓不到即時天氣（可能沒有網路），請手動輸入。')
    setSaved(false)
  }
  useEffect(() => { load() }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const a = advise(pet, w)
  const L = OUT_LEVELS[a.level]
  const set = (k: keyof Weather, v: number) => { setW({ ...w, [k]: v, place: undefined, time: undefined }); setSaved(false) }
  const save = () => {
    setState((x) => ({ ...x, outings: [...x.outings, { id: uid(), petId: pet.id, ts: new Date().toISOString(), level: a.level, summary: `${w.temp}°C／濕度 ${w.humid}%／UV ${w.uv}／AQI ${w.aqi}` }] }))
    setSaved(true)
  }
  const hist = s.outings.filter((o) => o.petId === pet.id).sort((x, y) => y.ts.localeCompare(x.ts))
  // 狀態列：抓取中／成功／失敗（離線）三種樣子，文字不變，只用小圓點表示
  const st = status === '抓取中…' ? 'busy' : status.startsWith('已取得') ? 'ok' : status ? 'off' : 'busy'

  const fields: { k: keyof Weather; label: string; unit: string; step?: number }[] = [
    { k: 'temp', label: '氣溫', unit: '°C' },
    { k: 'humid', label: '相對濕度', unit: '%' },
    { k: 'uv', label: '紫外線指數', unit: 'UV', step: 0.1 },
    { k: 'aqi', label: '空氣品質', unit: 'AQI' },
  ]

  return (
    <div className="outing-page">
      <section
        className="card out-hero"
        style={{ '--lv': L.color, '--lv-bg': L.bg, borderColor: L.color, background: L.bg } as CSSProperties}
      >
        <div className="out-verdict">
          <span className="out-glyph" aria-hidden="true" style={{ background: L.color }}>{GLYPH[a.level]}</span>
          <div className="out-verdict-t">
            <span className="out-kicker">{pet.emoji} {pet.name}・現在外出</span>
            <div className="out-lv" style={{ color: L.color }}>{L.name}</div>
          </div>
          <div className="out-hi">
            <span className="out-kicker">體感溫度約</span>
            <b>{a.hi}<small>°C</small></b>
          </div>
        </div>
        <div className="out-foot">
          <ul className="out-reasons">{a.reasons.map((r) => <li key={r}>{r}</li>)}</ul>
          <button className="btn out-save" disabled={saved} onClick={save}>{saved ? '✓ 已記錄到外出紀錄' : '記錄這次外出'}</button>
        </div>
      </section>

      <div className="grid2">
        <div>
          <Section title="🌤️ 現在的天氣" className="out-wx">
            <div className="row out-city">
              <select aria-label="城市" value={city} onChange={(e) => { setState((x) => ({ ...x, settings: { ...x.settings, city: e.target.value } })); load(e.target.value) }}>
                {Object.keys(CITIES).map((c) => <option key={c}>{c}</option>)}
              </select>
              <button className="btn ghost" onClick={() => load()}>重新抓取</button>
            </div>
            <p className={'out-status ' + st} role="status"><span className="dot" aria-hidden="true" />{status || '抓取中…'}</p>
            <div className="wx">
              {fields.map((f) => (
                <label key={f.k} className="wx-tile">
                  <span className="wx-l">{f.label}</span>
                  <span className="wx-v">
                    <input type="number" inputMode="decimal" step={f.step} value={w[f.k] as number} onChange={(e) => set(f.k, Number(e.target.value))} />
                    <span className="wx-u">{f.unit}</span>
                  </span>
                </label>
              ))}
            </div>
          </Section>
          <Section title={`${pet.emoji} ${pet.name} 的條件`}>
            <p className="out-pet">{pet.species === 'cat' ? '貓' : '狗'}・{pet.breed}・{pet.coat}{pet.brachy ? '・短吻' : ''}{pet.conditions.length ? '・' + pet.conditions.join('、') : ''}</p>
            <p className="muted small">風險因子：{petRisks(pet).join('、') || '無'}。每個風險因子會讓「熱」的門檻降低 2°C（最多 6°C）。可到「設定」修改寵物條件。</p>
          </Section>
        </div>
        <div>
          <Section title="建議" className="out-tips">
            <ul>{a.tips.map((r) => <li key={r}>{r}</li>)}</ul>
          </Section>
          {a.cites.length > 0 && <SourceList ids={a.cites} />}
          <Section title="外出紀錄">
            {!hist.length && <p className="muted small">還沒有紀錄。</p>}
            {hist.length > 0 && (
              <ol className="out-hist">
                {hist.slice(0, 8).map((o) => (
                  <li key={o.id}>
                    <span className="out-hist-lv" style={{ color: OUT_LEVELS[o.level].color, background: OUT_LEVELS[o.level].bg }}>{OUT_LEVELS[o.level].name}</span>
                    <span className="out-hist-s">{o.summary}</span>
                    <span className="muted small out-hist-t">{md(dayOf(o.ts))} {hm(o.ts)}</span>
                  </li>
                ))}
              </ol>
            )}
          </Section>
        </div>
      </div>
    </div>
  )
}
