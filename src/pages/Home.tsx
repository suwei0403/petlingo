import paw from '../paw.svg'
import { useLayoutEffect, useRef } from 'react'
import type { CSSProperties } from 'react'
import { go } from '../App'
import { checkDay, deviation, baseline, dayValues, describe, fmt, labelOf, LEVELS, MIN_DAYS, unitOf } from '../analysis'
import { demoState } from '../demo'
import { addDays, ageText, md, replaceState, today, useStore, usePet } from '../store'
import { Level } from '../ui'
import Ambient from '../components/Ambient'

const FLOW = ['看見變化', 'RAG 科學查證', '個體基準比對', '多訊號確認', '整理分享', '專業接手']

const TILES = [
  { id: 'sense', ico: '📡', title: '看見變化', desc: '主機量測、待確認資料、毛孩生活熱區圖、趨勢' },
  { id: 'decode', ico: '🔎', title: '毛語解碼', desc: 'FGS 表情＋行為訊號，RAG 查證並附來源' },
  { id: 'outing', ico: '☀️', title: '外出提醒', desc: '天氣＋寵物條件 → 適合／注意／不建議' },
  { id: 'passport', ico: '📘', title: '健康護照', desc: '疫苗、用藥、檢查、照片，多寵分開管理' },
  { id: 'vet', ico: '🩺', title: '獸醫摘要', desc: '近 7～14 天「和平常差異最大的 3 項」＋限時分享' },
] as const

const i = (n: number) => ({ '--i': n }) as CSSProperties

export default function Home() {
  const s = useStore()
  const pet = usePet()
  const stripRef = useRef<HTMLOListElement>(null)

  // 14 天條在手機上是橫向捲動：一進來就停在「今天」那一端（畫面繪製前完成，不會跳）
  useLayoutEffect(() => {
    const el = stripRef.current
    if (el && el.scrollWidth > el.clientWidth) el.scrollLeft = el.scrollWidth
  }, [pet?.id])

  if (!pet) {
    return (
      <div className="welcome reveal">
        <section className="w-hero" style={i(0)}>
          <Ambient />
          <div className="w-hero-in">
            <img className="w-mark" src={paw} alt="" />
            <h1><span className="w-name">毛語蒟蒻</span> <span className="w-en">PetLingo</span></h1>
            <p className="w-lead">毛孩不會說「我不舒服」，<br className="w-br" />但每天都在留線索。</p>
            <div className="w-cta">
              <button className="btn big-inline" onClick={() => replaceState(demoState())}>載入示範資料（貓＋狗）</button>
              <button className="btn ghost big-inline" onClick={() => go('settings')}>新增我的毛孩</button>
            </div>
            <p className="w-note"><span aria-hidden="true">🔒</span> 資料只存在這台電腦的瀏覽器裡，不會上傳。</p>
          </div>
        </section>

        <section className="w-flow" style={i(1)} aria-labelledby="w-flow-h">
          <h2 id="w-flow-h" className="w-flow-h">從線索到專業，六個步驟</h2>
          <ol className="flow reveal">
            {FLOW.map((f, n) => (
              <li key={f} style={i(n + 2)}>
                <span className="flow-n" aria-hidden="true">{n + 1}</span>
                <b>{f}</b>
              </li>
            ))}
          </ol>
        </section>
      </div>
    )
  }

  const T = today()
  const c = checkDay(s, pet, T)
  const dv = dayValues(s, pet.id, T)
  const hideKeys = s.zones.filter((z) => z.hide).map((z) => 'zone:' + z.name)
  const keys = ['weight', 'food', 'water', 'activity', ...hideKeys]
  const strip = Array.from({ length: 14 }, (_, n) => checkDay(s, pet, addDays(T, n - 13)))
  const L = LEVELS[c.level]
  // 提醒等級色維持原本語意：邊條、底色、圖示光暈都來自 LEVELS
  const lvStyle = { '--lv': L.color, '--lv-bg': L.bg, ...i(0) } as CSSProperties

  return (
    <div className="dash reveal">
      <section className="status card" style={lvStyle} aria-label={`${pet.name} 今日狀態：${L.name}`}>
        <div className="st-pet">
          <div className="st-avatar" aria-hidden="true">{pet.emoji}</div>
          <div className="st-id">
            <h2>{pet.name} <small>{pet.breed}・{ageText(pet.birth)}</small></h2>
            <p className="q">「牠今天，和自己的平常有沒有不一樣？」</p>
          </div>
        </div>
        <div className="st-body">
          <div className="st-lv"><span className="st-lbl">今天</span><Level lv={c.level} big /></div>
          <p className="st-text">{c.ready ? L.text : `正在建立 ${pet.name} 的個體基準（已有 ${c.baseDays} 天，需要 ${MIN_DAYS} 天）。這段時間只記錄、不提醒。`}</p>
          {!c.ready && (
            <div className="st-prog" role="progressbar" aria-label="個體基準建立進度" aria-valuemin={0} aria-valuemax={MIN_DAYS} aria-valuenow={Math.min(c.baseDays, MIN_DAYS)}>
              <span style={{ transform: `scaleX(${Math.min(1, c.baseDays / MIN_DAYS)})` }} />
            </div>
          )}
          {c.flags.map((f) => <p key={f} className="flag">⚠ {f}</p>)}
          {c.concerns.length > 0 && <ul className="concerns">{c.concerns.map((d) => <li key={d.key}>{describe(d)}</li>)}</ul>}
          {(c.level >= 1 || c.pending > 0) && (
            <div className="st-acts">
              {c.level >= 1 && <button className="btn sm" onClick={() => go('decode')}>去毛語解碼，查查看可能原因</button>}
              {c.level >= 2 && <button className="btn sm accent" onClick={() => go('vet')}>產生獸醫摘要</button>}
              {c.pending > 0 && <button className="btn sm ghost" onClick={() => go('sense')}>{c.pending} 筆資料待確認</button>}
            </div>
          )}
        </div>
      </section>

      <section className="metrics" style={i(1)} aria-label="今天的數值與平常比較">
        {keys.map((k) => {
          const b = baseline(s, pet.id, T, k)
          const d = deviation(k, dv.values[k], b, s.zones)
          const up = d ? d.rel > 0 : false
          return (
            <div key={k} className={'metric' + (d?.concern ? ' bad' : d?.flagged ? ' odd' : '')}>
              <span className="m-l">{labelOf(k)}{d?.concern ? <i className="m-dot" aria-label="偏離平常" /> : d?.flagged ? <i className="m-dot odd" aria-label="有點不同" /> : null}</span>
              <b className="m-v">{fmt(k, dv.values[k])} <small>{unitOf(k)}</small></b>
              <span className="m-b">
                <span>平常 <span className="num">{b ? fmt(k, b.med) : '—'}</span></span>
                {d && Math.abs(d.rel) >= 0.01 && (
                  <em className={up ? 'up' : 'down'} aria-label={`比平常${up ? '多' : '少'} ${Math.round(Math.abs(d.rel) * 100)}%`}>
                    {up ? '▲' : '▼'}{Math.round(Math.abs(d.rel) * 100)}%
                  </em>
                )}
              </span>
            </div>
          )
        })}
      </section>

      <section className="card days" style={i(2)}>
        <div className="sec-h"><h3>最近 14 天</h3><span className="muted small">每格是一天的提醒程度</span></div>
        <div className="strip-wrap">
          <ol className="strip" ref={stripRef}>
            {strip.map((x, n) => {
              const X = LEVELS[x.level]
              const isToday = n === strip.length - 1
              const tip = `${md(x.date)} ${X.name}${x.concerns.length ? '：' + x.concerns.map(describe).join('；') : ''}`
              return (
                <li key={x.date} className={'cell' + (isToday ? ' today' : '')} style={{ background: X.bg, borderColor: X.color }} title={tip}>
                  <span className="c-d">{isToday ? '今天' : md(x.date)}</span>
                  <i className="c-bar" style={{ background: X.color }} aria-hidden="true" />
                  <b style={{ color: X.color }}>{X.name}</b>
                  <span className="sr-only">{tip}</span>
                </li>
              )
            })}
          </ol>
        </div>
        <ul className="legend" aria-label="提醒程度說明">
          {LEVELS.map((x) => <li key={x.name}><i style={{ background: x.color }} />{x.name}</li>)}
        </ul>
      </section>

      <nav className="tiles" style={i(3)} aria-label="功能">
        {TILES.map((t) => (
          <button key={t.id} className="tile" onClick={() => go(t.id)}>
            <span className="t-ico" aria-hidden="true">{t.ico}</span>
            <span className="t-txt"><b>{t.title}</b><span>{t.desc}</span></span>
            <span className="t-go" aria-hidden="true">›</span>
          </button>
        ))}
      </nav>
      <p className="principle" style={i(4)}>有來源才解讀・有多項變化才提醒・疾病診斷交給獸醫師</p>
    </div>
  )
}
