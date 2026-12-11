import { go } from '../App'
import { checkDay, deviation, baseline, dayValues, describe, fmt, labelOf, LEVELS, MIN_DAYS, unitOf } from '../analysis'
import { demoState } from '../demo'
import { addDays, ageText, md, replaceState, today, useStore, usePet } from '../store'
import { Level } from '../ui'

const FLOW = ['看見變化', 'RAG 科學查證', '個體基準比對', '多訊號確認', '整理分享', '專業接手']

export default function Home() {
  const s = useStore()
  const pet = usePet()
  if (!pet) {
    return (
      <div className="home">
        <h1>🐾 毛語蒟蒻 <span>PetLingo</span></h1>
        <p className="lead">毛孩不會說「我不舒服」，但每天都在留線索。</p>
        <div className="flow">{FLOW.map((f, i) => <span key={f}><b>{f}</b>{i < FLOW.length - 1 && <em>→</em>}</span>)}</div>
        <div className="row center">
          <button className="btn big-inline" onClick={() => replaceState(demoState())}>載入示範資料（貓＋狗）</button>
          <button className="btn ghost" onClick={() => go('settings')}>新增我的毛孩</button>
        </div>
        <p className="disclaimer">資料只存在這台電腦的瀏覽器裡，不會上傳。</p>
      </div>
    )
  }
  const T = today()
  const c = checkDay(s, pet, T)
  const dv = dayValues(s, pet.id, T)
  const hideKeys = s.zones.filter((z) => z.hide).map((z) => 'zone:' + z.name)
  const keys = ['weight', 'food', 'water', 'activity', ...hideKeys]
  const strip = Array.from({ length: 14 }, (_, i) => checkDay(s, pet, addDays(T, i - 13)))
  const L = LEVELS[c.level]
  return (
    <div className="stack">
      <section className="hero card" style={{ borderColor: L.color }}>
        <div className="hero-l">
          <div className="pet-big">{pet.emoji}</div>
          <div>
            <h2>{pet.name} <small className="muted">{pet.breed}・{ageText(pet.birth)}</small></h2>
            <p className="q">「牠今天，和自己的平常有沒有不一樣？」</p>
          </div>
        </div>
        <div className="hero-r">
          <Level lv={c.level} big />
          <p>{c.ready ? L.text : `正在建立 ${pet.name} 的個體基準（已有 ${c.baseDays} 天，需要 ${MIN_DAYS} 天）。這段時間只記錄、不提醒。`}</p>
          {c.flags.map((f) => <p key={f} className="flag">⚠ {f}</p>)}
          {c.concerns.length > 0 && <ul className="concerns">{c.concerns.map((d) => <li key={d.key}>{describe(d)}</li>)}</ul>}
          <div className="row wrap">
            {c.level >= 1 && <button className="btn sm" onClick={() => go('decode')}>去毛語解碼，查查看可能原因</button>}
            {c.level >= 2 && <button className="btn sm accent" onClick={() => go('vet')}>產生獸醫摘要</button>}
            {c.pending > 0 && <button className="btn sm ghost" onClick={() => go('sense')}>{c.pending} 筆資料待確認</button>}
          </div>
        </div>
      </section>

      <div className="metrics">
        {keys.map((k) => {
          const b = baseline(s, pet.id, T, k)
          const d = deviation(k, dv.values[k], b, s.zones)
          return (
            <div key={k} className={'metric' + (d?.concern ? ' bad' : d?.flagged ? ' odd' : '')}>
              <span className="m-l">{labelOf(k)}</span>
              <b>{fmt(k, dv.values[k])} <small>{unitOf(k)}</small></b>
              <span className="m-b">平常 {b ? fmt(k, b.med) : '—'}{d && Math.abs(d.rel) >= 0.01 && <em className={d.rel > 0 ? 'up' : 'down'}>{d.rel > 0 ? '▲' : '▼'}{Math.round(Math.abs(d.rel) * 100)}%</em>}</span>
            </div>
          )
        })}
      </div>

      <section className="card">
        <div className="sec-h"><h3>最近 14 天</h3><span className="muted small">每格是一天的提醒程度</span></div>
        <div className="strip">
          {strip.map((x) => <div key={x.date} className="cell" style={{ background: LEVELS[x.level].bg, borderColor: LEVELS[x.level].color }} title={`${md(x.date)} ${LEVELS[x.level].name}${x.concerns.length ? '：' + x.concerns.map(describe).join('；') : ''}`}><span>{md(x.date)}</span><b style={{ color: LEVELS[x.level].color }}>{LEVELS[x.level].name}</b></div>)}
        </div>
      </section>

      <div className="tiles">
        <button onClick={() => go('sense')}><b>📡 看見變化</b><span>主機量測、待確認資料、毛孩生活熱區圖、趨勢</span></button>
        <button onClick={() => go('decode')}><b>🔎 毛語解碼</b><span>FGS 表情＋行為訊號，RAG 查證並附來源</span></button>
        <button onClick={() => go('outing')}><b>☀️ 外出提醒</b><span>天氣＋寵物條件 → 適合／注意／不建議</span></button>
        <button onClick={() => go('passport')}><b>📘 健康護照</b><span>疫苗、用藥、檢查、照片，多寵分開管理</span></button>
        <button onClick={() => go('vet')}><b>🩺 獸醫摘要</b><span>近 7～14 天「和平常差異最大的 3 項」＋限時分享</span></button>
      </div>
      <p className="principle">有來源才解讀・有多項變化才提醒・疾病診斷交給獸醫師</p>
    </div>
  )
}
