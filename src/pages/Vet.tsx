import paw from '../paw.svg'
import { useEffect, useMemo, useState, type CSSProperties } from 'react'
import { PassportView } from '../components/PassportView'
import { SharePanel } from '../components/SharePanel'
import type { PassportShare } from '../passportShare'
import { decodeLink, openSecure, ShareError, whyText, type Envelope } from '../share'
import { LEVELS } from '../analysis'
import { md, useStore, usePet } from '../store'
import { buildSummary, levelName, stripPhotos, withSmallPhotos, type VetSummary } from '../vet'

export default function Vet() {
  const s = useStore()
  const pet = usePet()!
  const [n, setN] = useState<7 | 14>(14)
  const sum = useMemo(() => buildSummary(s, pet, n), [s, pet, n])
  const photoCount = sum.photos?.filter((p) => p.src).length ?? 0

  return (
    <div className="vet-page">
      <div className="card no-print vet-tools">
        <div className="vet-period" role="group" aria-label="期間">
          <b>期間</b>
          <div className="seg">
            {[7, 14].map((d) => <button key={d} className={'tool' + (n === d ? ' on' : '')} aria-pressed={n === d} onClick={() => setN(d as 7 | 14)}>近 {d} 天</button>)}
          </div>
        </div>
        <div className="vet-actions">
          <button className="btn ghost" onClick={() => print()}>🖨️ 列印／存成 PDF</button>
        </div>
      </div>
      <details className="card no-print vet-share-box">
        <summary><b>📤 分享給獸醫</b><span className="muted small">一次性 QR Code・可撤銷・可附照片</span></summary>
        <SharePanel kind="vet" petName={pet.name} photoCount={photoCount} version={sum}
          build={(withPhotos) => (withPhotos ? withSmallPhotos(sum) : stripPhotos(sum))} />
      </details>
      <SummaryView sum={sum} />
    </div>
  )
}

const opened = new Map<string, Promise<Envelope<unknown>>>()

/** 獸醫端：#share=（離線連結）或 #s=<id>.<金鑰>（安全分享） */
export function SharedView({ code, secure }: { code: string; secure?: boolean }) {
  const [env, setEnv] = useState<Envelope<unknown> | null>(null)
  const [err, setErr] = useState<{ i: string; t: string; d: string } | null>(null)
  useEffect(() => {
    // 一次性分享在打開的那一刻就被伺服器銷毀，所以不要重複讀取（React 開發模式會呼叫兩次）
    let alive = true
    let load = opened.get(code)
    if (!load) { load = secure ? (() => { const [id, key] = code.split('.'); return openSecure(id, key ?? '') })() : decodeLink(code); opened.set(code, load) }
    load.then((e) => alive && setEnv(e)).catch((e) => {
      if (!alive) return
      const w = e instanceof ShareError ? e.why : 'bad'
      setErr(w === 'opened' ? { i: '🔒', t: '這個一次性分享已經被開啟過了', d: '為了保護隱私，它在第一次開啟後就銷毀了。請飼主重新產生一個。' }
        : w === 'gone' ? { i: '⏰', t: '這個分享已經失效', d: '可能已經過期、被飼主撤銷，或已被開啟過。請飼主重新產生一個。' }
        : { i: '🔗', t: '無法開啟這個分享', d: e instanceof ShareError ? whyText(w) : '連結內容不完整。' })
    })
    return () => { alive = false }
  }, [code, secure])
  // 開啟後把金鑰從網址列拿掉，避免被截圖或留在瀏覽紀錄
  useEffect(() => { if (env && secure) history.replaceState(null, '', location.pathname + '#shared') }, [env, secure])
  if (err) return <div className="empty share-state"><div className="share-state-i" aria-hidden="true">{err.i}</div><h2>{err.t}</h2><p>{err.d}</p></div>
  if (!env) return <div className="empty share-state" aria-busy="true"><div className="share-state-i" aria-hidden="true">🩺</div><p>讀取中…</p></div>
  if (env.exp && Date.now() > env.exp) return <div className="empty share-state"><div className="share-state-i" aria-hidden="true">⏰</div><h2>這個分享連結已經失效</h2><p>請飼主重新產生一個連結。</p></div>
  return (
    <div className="app shared"><main className="vet-page">
      <p className="share-bar no-print"><img className="share-brand" src={paw} alt="" /><span><b>毛語蒟蒻 PetLingo 分享</b>・唯讀{env.once ? '・一次性（關閉後無法再開，需要可列印或存成 PDF）' : ''}{env.exp ? `・有效到 ${new Date(env.exp).toLocaleString('zh-TW')}` : ''}</span></p>
      {env.k === 'passport' ? <PassportView data={env.data as PassportShare} /> : <SummaryView sum={env.data as VetSummary} />}
    </main></div>
  )
}

function SummaryView({ sum }: { sum: VetSummary }) {
  const p = sum.pet
  const [first, last] = [sum.daily[0]?.d, sum.daily[sum.daily.length - 1]?.d]
  return (
    <article className="card vet">
      <header className="vet-h">
        <div className="vet-h-main">
          <span className="vet-kicker">🩺 獸醫端一分鐘摘要</span>
          <h2>{p.name}</h2>
          <p className="vet-sig">{p.species}・{p.breed}・{p.sex}・{p.neutered ? '已結紮' : '未結紮'}・{p.age}{p.brachy ? '・短吻' : ''}{p.conditions.length ? '・' + p.conditions.join('、') : ''}</p>
        </div>
        <dl className="vet-meta">
          <div><dt>期間</dt><dd>{first} ～ {last}（{sum.days} 天）</dd></div>
          <div><dt>產生於</dt><dd>{new Date(sum.made).toLocaleString('zh-TW')}</dd></div>
        </dl>
      </header>

      <section className="vet-sec">
        <h3><span className="vn">①</span>和平常差異最大的 3 項<small>最近 3 天平均 vs 之前的個體基準</small></h3>
        {!sum.top.length && <p className="muted">沒有明顯偏離平常的項目。</p>}
        <div className="top3 reveal">
          {sum.top.map((t, i) => (
            <div key={t.label} className={'t3' + (t.concern ? ' bad' : '')} style={{ '--i': i } as CSSProperties}>
              <div className="t3-h"><span className="n">{i + 1}</span><b>{t.label}</b>{t.concern && <span className="t3-flag">需留意</span>}</div>
              <span className="big"><span className="t3-arrow" aria-hidden="true">{t.pct > 0 ? '↑' : t.pct < 0 ? '↓' : '→'}</span>{t.pct > 0 ? '+' : ''}{t.pct}%</span>
              <span className="t3-cmp"><b>{t.now}</b> {t.unit}<span className="muted">（平常 {t.base}）</span></span>
            </div>
          ))}
        </div>
      </section>

      <section className="vet-sec">
        <h3><span className="vn">②</span>每日數據</h3>
        <div className="tbl-wrap daily-wrap">
          <table className="tbl daily">
            <thead><tr><th scope="col">日期</th><th scope="col">體重 kg</th><th scope="col">食量 g</th><th scope="col">飲水 ml</th><th scope="col">活動 分</th><th scope="col">躲藏處 分</th><th scope="col">系統提醒</th></tr></thead>
            <tbody>
              {sum.daily.map((d) => (
                <tr key={d.d} className={'lv' + d.lv}>
                  <th scope="row">{md(d.d)}</th><td>{d.w?.toFixed(2) ?? '—'}</td><td>{d.f !== undefined ? Math.round(d.f) : '—'}</td><td>{d.wa !== undefined ? Math.round(d.wa) : '—'}</td><td>{d.a ?? '—'}</td><td>{d.hide ?? '—'}</td>
                  <td className="lvc"><span className="lvdot" style={{ background: LEVELS[d.lv].color }} aria-hidden="true" /><span style={{ color: LEVELS[d.lv].color }}>{levelName(d.lv)}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {sum.pending > 0 && <p className="muted small">另有 {sum.pending} 筆量測標示「待確認」（未站穩、灑出、多寵共食等），未納入上表。</p>}
      </section>

      <div className="vet-cols">
        <div>
          <section className="vet-sec">
            <h3><span className="vn">③</span>異常時間</h3>
            {!sum.alerts.length ? <p className="muted small">期間內沒有「多留意」以上的日子。</p> : (
              <ul>{sum.alerts.map((a) => <li key={a.d}><b style={{ color: LEVELS[a.lv]?.color }}>{md(a.d)} {levelName(a.lv)}</b>：{a.items.join('；')}</li>)}</ul>
            )}
          </section>
          <section className="vet-sec">
            <h3><span className="vn">④</span>飼主行為觀察</h3>
            {!sum.obs.length ? <p className="muted small">無。</p> : <ul>{sum.obs.map((o) => <li key={o.d}><b>{o.d.slice(5)}</b> {o.text}</li>)}</ul>}
          </section>
        </div>
        <div>
          <section className="vet-sec">
            <h3><span className="vn">⑤</span>用藥</h3>
            {!sum.meds.length ? <p className="muted small">無紀錄。</p> : <ul>{sum.meds.map((m) => <li key={m.d + m.title}><b>{m.title}</b>（{m.d}）{m.detail}{m.next ? `；下次 ${m.next}` : ''}</li>)}</ul>}
          </section>
          <section className="vet-sec">
            <h3><span className="vn">⑥</span>相關紀錄</h3>
            {!sum.records.length ? <p className="muted small">無。</p> : <ul>{sum.records.map((r) => <li key={r.d + r.title}><span className="rtype">{r.type}</span> <b>{r.title}</b>（{r.d}）{r.detail}</li>)}</ul>}
          </section>
          <section className="vet-sec">
            <h3><span className="vn">⑦</span>外出紀錄</h3>
            {!sum.outings.length ? <p className="muted small">無。</p> : <ul>{sum.outings.map((o) => <li key={o.d}>{o.d.slice(5)} {o.level}：{o.summary}</li>)}</ul>}
          </section>
        </div>
      </div>
      <PhotoSection photos={sum.photos ?? []} omitted={sum.photosOmitted ?? 0} />
      <p className="disclaimer">本摘要由飼主居家紀錄整理，目的是讓獸醫快速掌握近期真正改變的地方，不是診斷。基準＝本期之前 21 天的中位數。</p>
    </article>
  )
}

type SummaryPhoto = NonNullable<VetSummary['photos']>[number]

function PhotoSection({ photos, omitted }: { photos: SummaryPhoto[]; omitted: number }) {
  const shown = photos.filter((p) => p.src)
  const textOnly = photos.filter((p) => !p.src)
  return (
    <section className="vet-sec vet-ph">
      <h3><span className="vn">⑧</span>影像<small>期間內的照片，新到舊</small></h3>
      {!photos.length && !omitted && <p className="muted small">期間內沒有照片。</p>}
      {shown.length > 0 && (
        <ul className="vet-ph-grid">
          {shown.map((p, i) => <PhotoTile key={p.d + i} p={p} />)}
        </ul>
      )}
      {textOnly.length > 0 && (
        <ul className="vet-ph-list">
          {textOnly.map((p, i) => <li key={p.d + i}><b>{p.d.slice(5)}</b> <span className="rtype">{p.from}</span> {p.caption}</li>)}
        </ul>
      )}
      {omitted > 0 && <p className="muted small vet-ph-note">另有 {omitted} 張照片，因 QR 連結容量有限未附上；請改用安全分享或列印版。</p>}
    </section>
  )
}

function PhotoTile({ p }: { p: SummaryPhoto }) {
  return (
    <li className="vet-ph-item">
      <figure className="vet-ph-fig">
        <img className="vet-ph-img" src={p.src} alt={`${p.d} ${p.caption}`} loading="lazy" decoding="async" />
        <figcaption className="vet-ph-cap">
          <span className="vet-ph-meta"><b>{p.d.slice(5)}</b><span className="vet-ph-from">{p.from}</span></span>
          <span className="vet-ph-text">{p.caption}</span>
        </figcaption>
      </figure>
    </li>
  )
}
