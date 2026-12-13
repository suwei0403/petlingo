import { useEffect, useRef, useState } from 'react'
import { go } from '../App'
import { LEVELS, checkDay, describe } from '../analysis'
import { decode, fgsTotal, plan } from '../decode'
import { CAT_SIGNALS, CONTEXTS, DOG_SIGNALS, FGS_ITEMS } from '../kb'
import { dayOf, hm, md, setState, today, uid, useStore, usePet, type DecodeResult, type Observation } from '../store'
import { Cites, Level, Section, SourceList } from '../ui'
import { takePrefill } from '../camera'

export default function Decode() {
  const s = useStore()
  const pet = usePet()!
  const cat = pet.species === 'cat'
  const [cam] = useState(() => takePrefill())
  const [fgs, setFgs] = useState<(number | null)[]>(cam?.fgs ?? [null, null, null, null, null])
  const [signals, setSignals] = useState<string[]>(cam?.signals ?? [])
  const [context, setContext] = useState<string[]>([])
  const [note, setNote] = useState(cam?.note ?? '')
  const [photo, setPhoto] = useState<string | null>(cam?.photo ?? null)
  const [useBase, setUseBase] = useState(true)
  const [busy, setBusy] = useState(false)
  const [res, setRes] = useState<DecodeResult | null>(null)
  const [saved, setSaved] = useState(false)
  const [runs, setRuns] = useState(0)
  const resRef = useRef<HTMLDivElement>(null)
  const [lastPet, setLastPet] = useState(pet.id)
  if (lastPet !== pet.id) { setLastPet(pet.id); setRes(null); setSignals([]); setContext([]); setFgs([null, null, null, null, null]); setNote(''); setPhoto(null) }

  const check = checkDay(s, pet, today())
  const toggle = (arr: string[], set: (a: string[]) => void, v: string) => { set(arr.includes(v) ? arr.filter((x) => x !== v) : [...arr, v]); setRes(null) }
  const input = { pet, fgs: cat && fgs.some((v) => v !== null) ? fgs : null, signals, context, note, check: useBase ? check : null }
  const f = fgsTotal(input.fgs)
  const pre = plan(input)

  const run = async () => {
    setBusy(true); setSaved(false)
    try { setRes(await decode(input)); setRuns((n) => n + 1) } finally { setBusy(false) }
  }
  // 新結果出現時，如果它落在畫面下半部（手機上常見），把它捲進視野
  useEffect(() => {
    const el = resRef.current
    if (!runs || !el) return
    if (el.getBoundingClientRect().top > innerHeight * 0.62) {
      const still = matchMedia('(prefers-reduced-motion: reduce)').matches
      el.scrollIntoView({ block: 'start', behavior: still ? 'auto' : 'smooth' })
    }
  }, [runs])
  const save = async () => {
    if (!res) return
    const o: Observation = { id: uid(), petId: pet.id, ts: new Date().toISOString(), fgs: input.fgs, signals, context, note, result: res, photo: photo ? await shrink(photo) : undefined }
    setState((x) => ({ ...x, observations: [...x.observations, o] }))
    setSaved(true)
  }
  const history = s.observations.filter((o) => o.petId === pet.id).sort((a, b) => b.ts.localeCompare(a.ts))
  const cites = res ? [...new Set(res.points.flatMap((p) => p.cites))] : []

  return (
    <div className="grid2 decode">
      <div>
        {photo && (
          <Section title={cam?.by === 'ai' ? '📷 鏡頭快照（AI 已先填入看得到的線索，請確認或修改）' : '📷 鏡頭快照（請對照照片自己評分）'} right={<button className="link" onClick={() => setPhoto(null)}>移除照片</button>}>
            <img src={photo} className="shot" alt="快照" />
            {cam?.seen && <p className="small"><b>AI 看得到的：</b>{cam.seen}</p>}
          </Section>
        )}
        {cat && (
          <Section title="😺 貓咪表情：Feline Grimace Scale（FGS）" right={<span className="muted small">每項 0～2 分，看不清楚可以不評</span>}>
            <div className="fgs-list">
              {FGS_ITEMS.map((it, i) => (
                <div key={it.name} className="fgs" role="group" aria-label={it.name}>
                  <div className="fgs-h"><b>{it.name}</b><span className="fgs-v num" aria-hidden>{fgs[i] ?? '–'}</span></div>
                  <Seg value={fgs[i]} options={it.d} onPick={(v) => { setFgs((cur) => cur.map((x, j) => (j === i ? (x === v ? null : v) : x))); setRes(null) }} />
                </div>
              ))}
            </div>
            <div className={'fgs-sum' + (f && f.total >= 4 ? ' over' : '')}>
              <div className="fgs-meter" aria-hidden><i style={{ transform: `scaleX(${f ? f.total / 10 : 0})` }} /><b className="cut" /></div>
              <p className="small">合計：<span className="num">{f ? <><strong>{f.total}</strong> / 10（評了 {f.done} 項）</> : '尚未評分'}</span>。<span className="muted">FGS 參考切點為 4 分（Evangelista et al., 2019）。</span></p>
            </div>
          </Section>
        )}
        <Section title={cat ? '🐾 其他行為變化' : '🐶 狗狗的身體訊號'} right={signals.length ? <span className="muted small num">已選 {signals.length}</span> : undefined}>
          <div className="chips">{(cat ? CAT_SIGNALS : DOG_SIGNALS).map((x) => <button key={x} aria-pressed={signals.includes(x)} className={signals.includes(x) ? 'on' : ''} onClick={() => toggle(signals, setSignals, x)}>{x}</button>)}</div>
        </Section>
        <Section title="📍 當時的情境（幫忙排除日常原因）">
          <div className="chips">{CONTEXTS.map((x) => <button key={x} aria-pressed={context.includes(x)} className={context.includes(x) ? 'on ctx' : 'ctx'} onClick={() => toggle(context, setContext, x)}>{x}</button>)}</div>
          <textarea rows={2} placeholder="補充說明（例如：從昨天晚上開始一直待在床底）" value={note} onChange={(e) => setNote(e.target.value)} />
        </Section>
      </div>

      <div>
        <Section title="📡 一起比對：今天的感測資料" className="dec-run">
          <label className="dec-toggle"><input type="checkbox" checked={useBase} onChange={(e) => { setUseBase(e.target.checked); setRes(null) }} /> <span>把 {pet.name} 今天和平常不同的地方一起納入</span></label>
          {check.concerns.length ? <ul className={'concerns dec-concerns' + (useBase ? '' : ' off')}>{check.concerns.map((d) => <li key={d.key}>{describe(d)}</li>)}</ul> : <p className="muted small">今天的感測資料沒有明顯偏離平常。</p>}
          <p className="muted small dec-pass">將檢索 <span className="num">{pre.passages.length}</span> 段知識庫資料：{pre.passages.map((p) => <span key={p.id} className="tag">{p.id}</span>)}</p>
          <button className="btn big dec-go" aria-busy={busy} disabled={busy || (!signals.length && !f && !(useBase && check.concerns.length))} onClick={run}>{busy ? <><span className="spin" aria-hidden />查證中…</> : '🔎 解碼（先查資料，再說明）'}</button>
        </Section>

        {res && (
          <div className="result-wrap" key={runs} ref={resRef} data-busy={busy || undefined}>
            <Section title="解碼結果" right={<span className="muted small">{res.by === 'ai' ? '由 Claude 依檢索段落撰寫' : '規則版（離線）'}</span>} className="result">
              <i className="result-bar" aria-hidden style={{ background: LEVELS[res.level].color }} />
              <div className="result-head"><Level lv={res.level} big /><b>{res.summary}</b></div>
              <ol className="points">{res.points.map((p, i) => <li key={i}><span>{p.text}</span> <Cites ids={p.cites} /></li>)}</ol>
              <p className="suggest"><span aria-hidden>👉</span><span>{res.suggestion}</span></p>
              <div className="row wrap">
                <button className="btn" disabled={saved} onClick={save}>{saved ? '✓ 已存到觀察紀錄' : '存到觀察紀錄'}</button>
                {res.level >= 2 && <button className="btn accent" onClick={() => go('vet')}>產生獸醫摘要</button>}
              </div>
              <SourceList ids={cites} />
              <p className="disclaimer">只根據上面列出的資料說明；沒有來源的訊號不解讀。這不是診斷。</p>
            </Section>
          </div>
        )}

        <Section title={<>📝 觀察紀錄（<span className="num">{history.length}</span>）</>}>
          {!history.length && <p className="muted small">還沒有紀錄。</p>}
          <div className="obs-list">
            {history.slice(0, 8).map((o) => (
              <div key={o.id} className="obs">
                <div className="obs-meta"><span className="muted small num">{md(dayOf(o.ts))} {hm(o.ts)}</span>{o.result && <Level lv={o.result.level} />}</div>
                <div className="obs-body">
                  <span>{o.fgs?.some((v) => v !== null) ? `FGS ${fgsTotal(o.fgs)?.total}/10・` : ''}{[...o.signals, ...o.context].join('、') || '—'}</span>
                  {o.note && <div className="muted small">「{o.note}」</div>}
                </div>
                {o.photo && <img src={o.photo} className="thumb" alt="" />}
                <button className="link danger" onClick={() => setState((x) => ({ ...x, observations: x.observations.filter((y) => y.id !== o.id) }))}>刪除</button>
              </div>
            ))}
          </div>
        </Section>
      </div>
    </div>
  )
}

/** FGS 0／1／2 分段選擇：選取底塊用 transform 滑到選中的格子；再點一次同一格＝取消 */
function Seg({ value, options, onPick }: { value: number | null; options: readonly string[]; onPick: (v: number) => void }) {
  const [last, setLast] = useState(value ?? 0)
  if (value !== null && value !== last) setLast(value)
  return (
    <div className={'fgs-seg' + (value === null ? ' empty' : '')}>
      <span className="seg-thumb" aria-hidden style={{ transform: `translateX(calc(${last} * (100% + var(--seg-gap))))` }} />
      {options.map((d, v) => (
        <button key={v} type="button" aria-pressed={value === v} className={value === v ? 'on' : ''} onClick={() => onPick(v)}>
          <span className="n">{v}</span><span className="d">{d}</span>
        </button>
      ))}
    </div>
  )
}

function shrink(dataUrl: string, max = 360): Promise<string> {
  return new Promise((ok) => {
    const img = new Image()
    img.onload = () => {
      const k = Math.min(1, max / Math.max(img.width, img.height))
      const c = document.createElement('canvas')
      c.width = Math.round(img.width * k); c.height = Math.round(img.height * k)
      c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height)
      ok(c.toDataURL('image/jpeg', 0.7))
    }
    img.onerror = () => ok(dataUrl)
    img.src = dataUrl
  })
}
