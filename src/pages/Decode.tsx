import { useState } from 'react'
import { go } from '../App'
import { checkDay, describe } from '../analysis'
import { decode, fgsTotal, plan } from '../decode'
import { CAT_SIGNALS, CONTEXTS, DOG_SIGNALS, FGS_ITEMS } from '../kb'
import { dayOf, hm, md, setState, today, uid, useStore, usePet, type DecodeResult, type Observation } from '../store'
import { Cites, Level, Section, SourceList } from '../ui'

export default function Decode() {
  const s = useStore()
  const pet = usePet()!
  const cat = pet.species === 'cat'
  const [fgs, setFgs] = useState<(number | null)[]>([null, null, null, null, null])
  const [signals, setSignals] = useState<string[]>([])
  const [context, setContext] = useState<string[]>([])
  const [note, setNote] = useState('')
  const [useBase, setUseBase] = useState(true)
  const [busy, setBusy] = useState(false)
  const [res, setRes] = useState<DecodeResult | null>(null)
  const [saved, setSaved] = useState(false)
  const [lastPet, setLastPet] = useState(pet.id)
  if (lastPet !== pet.id) { setLastPet(pet.id); setRes(null); setSignals([]); setContext([]); setFgs([null, null, null, null, null]); setNote('') }

  const check = checkDay(s, pet, today())
  const toggle = (arr: string[], set: (a: string[]) => void, v: string) => { set(arr.includes(v) ? arr.filter((x) => x !== v) : [...arr, v]); setRes(null) }
  const input = { pet, fgs: cat && fgs.some((v) => v !== null) ? fgs : null, signals, context, note, check: useBase ? check : null }
  const f = fgsTotal(input.fgs)
  const pre = plan(input)

  const run = async () => {
    setBusy(true); setSaved(false)
    try { setRes(await decode(input)) } finally { setBusy(false) }
  }
  const save = () => {
    if (!res) return
    const o: Observation = { id: uid(), petId: pet.id, ts: new Date().toISOString(), fgs: input.fgs, signals, context, note, result: res }
    setState((x) => ({ ...x, observations: [...x.observations, o] }))
    setSaved(true)
  }
  const history = s.observations.filter((o) => o.petId === pet.id).sort((a, b) => b.ts.localeCompare(a.ts))
  const cites = res ? [...new Set(res.points.flatMap((p) => p.cites))] : []

  return (
    <div className="grid2">
      <div>
        {cat && (
          <Section title="😺 貓咪表情：Feline Grimace Scale（FGS）" right={<span className="muted small">每項 0～2 分，看不清楚可以不評</span>}>
            {FGS_ITEMS.map((it, i) => (
              <div key={it.name} className="fgs">
                <b>{it.name}</b>
                <div className="seg">
                  {it.d.map((d, v) => <button key={v} className={fgs[i] === v ? 'on' : ''} onClick={() => { setFgs((cur) => cur.map((x, j) => (j === i ? (x === v ? null : v) : x))); setRes(null) }}><span>{v}</span>{d}</button>)}
                </div>
              </div>
            ))}
            <p className="muted small">合計：{f ? `${f.total} / 10（評了 ${f.done} 項）` : '尚未評分'}。FGS 參考切點為 4 分（Evangelista et al., 2019）。</p>
          </Section>
        )}
        <Section title={cat ? '🐾 其他行為變化' : '🐶 狗狗的身體訊號'}>
          <div className="chips">{(cat ? CAT_SIGNALS : DOG_SIGNALS).map((x) => <button key={x} className={signals.includes(x) ? 'on' : ''} onClick={() => toggle(signals, setSignals, x)}>{x}</button>)}</div>
        </Section>
        <Section title="📍 當時的情境（幫忙排除日常原因）">
          <div className="chips">{CONTEXTS.map((x) => <button key={x} className={context.includes(x) ? 'on ctx' : 'ctx'} onClick={() => toggle(context, setContext, x)}>{x}</button>)}</div>
          <textarea rows={2} placeholder="補充說明（例如：從昨天晚上開始一直待在床底）" value={note} onChange={(e) => setNote(e.target.value)} />
        </Section>
      </div>

      <div>
        <Section title="📡 一起比對：今天的感測資料">
          <label className="row"><input type="checkbox" style={{ width: 'auto' }} checked={useBase} onChange={(e) => { setUseBase(e.target.checked); setRes(null) }} /> 把 {pet.name} 今天和平常不同的地方一起納入</label>
          {check.concerns.length ? <ul className="concerns">{check.concerns.map((d) => <li key={d.key}>{describe(d)}</li>)}</ul> : <p className="muted small">今天的感測資料沒有明顯偏離平常。</p>}
          <p className="muted small">將檢索 {pre.passages.length} 段知識庫資料：{pre.passages.map((p) => p.id).join('、')}</p>
          <button className="btn big" disabled={busy || (!signals.length && !f && !(useBase && check.concerns.length))} onClick={run}>{busy ? '查證中…' : '🔎 解碼（先查資料，再說明）'}</button>
        </Section>

        {res && (
          <Section title="解碼結果" right={<span className="muted small">{res.by === 'ai' ? '由 Claude 依檢索段落撰寫' : '規則版（離線）'}</span>} className="result">
            <div className="row"><Level lv={res.level} big /><b>{res.summary}</b></div>
            <ol className="points">{res.points.map((p, i) => <li key={i}>{p.text} <Cites ids={p.cites} /></li>)}</ol>
            <p className="suggest">👉 {res.suggestion}</p>
            <div className="row wrap">
              <button className="btn" disabled={saved} onClick={save}>{saved ? '✓ 已存到觀察紀錄' : '存到觀察紀錄'}</button>
              {res.level >= 2 && <button className="btn accent" onClick={() => go('vet')}>產生獸醫摘要</button>}
            </div>
            <SourceList ids={cites} />
            <p className="disclaimer">只根據上面列出的資料說明；沒有來源的訊號不解讀。這不是診斷。</p>
          </Section>
        )}

        <Section title={`📝 觀察紀錄（${history.length}）`}>
          {!history.length && <p className="muted small">還沒有紀錄。</p>}
          {history.slice(0, 8).map((o) => (
            <div key={o.id} className="obs">
              <span className="muted small">{md(dayOf(o.ts))} {hm(o.ts)}</span>
              {o.result && <Level lv={o.result.level} />}
              <span>{o.fgs?.some((v) => v !== null) ? `FGS ${fgsTotal(o.fgs)?.total}/10・` : ''}{[...o.signals, ...o.context].join('、') || '—'}</span>
              {o.note && <div className="muted small">「{o.note}」</div>}
              <button className="link danger" onClick={() => setState((x) => ({ ...x, observations: x.observations.filter((y) => y.id !== o.id) }))}>刪除</button>
            </div>
          ))}
        </Section>
      </div>
    </div>
  )
}
