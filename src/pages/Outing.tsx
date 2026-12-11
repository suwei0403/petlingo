import { useEffect, useState } from 'react'
import { advise, CITIES, fetchWeather, OUT_LEVELS, petRisks, type Weather } from '../outing'
import { dayOf, hm, md, setState, uid, useStore, usePet } from '../store'
import { Section, SourceList } from '../ui'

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

  return (
    <div className="grid2">
      <div>
        <Section title="🌤️ 現在的天氣">
          <div className="row">
            <select value={city} onChange={(e) => { setState((x) => ({ ...x, settings: { ...x.settings, city: e.target.value } })); load(e.target.value) }}>
              {Object.keys(CITIES).map((c) => <option key={c}>{c}</option>)}
            </select>
            <button className="btn ghost" onClick={() => load()}>重新抓取</button>
          </div>
          <p className="muted small">{status}</p>
          <div className="wx">
            <label>氣溫 (°C)<input type="number" value={w.temp} onChange={(e) => set('temp', Number(e.target.value))} /></label>
            <label>相對濕度 (%)<input type="number" value={w.humid} onChange={(e) => set('humid', Number(e.target.value))} /></label>
            <label>紫外線指數<input type="number" step={0.1} value={w.uv} onChange={(e) => set('uv', Number(e.target.value))} /></label>
            <label>空氣品質 AQI<input type="number" value={w.aqi} onChange={(e) => set('aqi', Number(e.target.value))} /></label>
          </div>
        </Section>
        <Section title={`${pet.emoji} ${pet.name} 的條件`}>
          <p>{pet.species === 'cat' ? '貓' : '狗'}・{pet.breed}・{pet.coat}{pet.brachy ? '・短吻' : ''}{pet.conditions.length ? '・' + pet.conditions.join('、') : ''}</p>
          <p className="muted small">風險因子：{petRisks(pet).join('、') || '無'}。每個風險因子會讓「熱」的門檻降低 2°C（最多 6°C）。可到「設定」修改寵物條件。</p>
        </Section>
      </div>
      <div>
        <section className="card outing" style={{ borderColor: L.color, background: L.bg }}>
          <div className="out-lv" style={{ color: L.color }}>{L.name}</div>
          <p>體感溫度約 <b>{a.hi}°C</b></p>
          <ul>{a.reasons.map((r) => <li key={r}>{r}</li>)}</ul>
          <h4>建議</h4>
          <ul>{a.tips.map((r) => <li key={r}>{r}</li>)}</ul>
          <button className="btn" disabled={saved} onClick={save}>{saved ? '✓ 已記錄到外出紀錄' : '記錄這次外出'}</button>
        </section>
        {a.cites.length > 0 && <SourceList ids={a.cites} />}
        <Section title="外出紀錄">
          {!hist.length && <p className="muted small">還沒有紀錄。</p>}
          {hist.slice(0, 8).map((o) => <div key={o.id} className="obs"><span className="muted small">{md(dayOf(o.ts))} {hm(o.ts)}</span><b style={{ color: OUT_LEVELS[o.level].color }}>{OUT_LEVELS[o.level].name}</b><span>{o.summary}</span></div>)}
        </Section>
      </div>
    </div>
  )
}
