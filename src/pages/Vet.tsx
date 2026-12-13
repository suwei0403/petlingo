import { useEffect, useMemo, useState, type CSSProperties } from 'react'
import QRCode from 'qrcode'
import { lanOrigins } from '../ai'
import { LEVELS } from '../analysis'
import { md, useStore, usePet } from '../store'
import { buildSummary, decodeShare, encodeShare, levelName, type VetSummary } from '../vet'

export default function Vet() {
  const s = useStore()
  const pet = usePet()!
  const [n, setN] = useState<7 | 14>(14)
  const sum = useMemo(() => buildSummary(s, pet, n), [s, pet, n])
  const [hours, setHours] = useState(24)
  const [link, setLink] = useState('')
  const [qr, setQr] = useState('')
  const [lan, setLan] = useState<string[]>([])
  useEffect(() => { lanOrigins().then(setLan) }, [])
  useEffect(() => { setLink(''); setQr('') }, [sum, hours])

  const share = async () => {
    const code = await encodeShare(sum, hours)
    const local = /^(localhost|127\.)/.test(location.hostname)
    const origin = local && lan[0] ? lan[0] : location.origin
    const url = `${origin}${location.pathname}#share=${code}`
    setLink(url)
    try { setQr(await QRCode.toDataURL(url, { errorCorrectionLevel: 'L', margin: 1, width: 260 })) } catch { setQr('') }
  }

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
          <div className="vet-share-ctl">
            <select aria-label="分享連結有效時間" value={hours} onChange={(e) => setHours(Number(e.target.value))}>
              <option value={1}>1 小時後失效</option><option value={24}>24 小時後失效</option><option value={72}>3 天後失效</option>
            </select>
            <button className="btn accent" onClick={share}>產生限時分享連結＋QR Code</button>
          </div>
        </div>
      </div>
      {link && (
        <div className="card no-print share">
          <div className="share-qr">
            {qr ? <img src={qr} alt="分享 QR Code" width={200} height={200} /> : <p className="muted small">內容太多，QR Code 放不下，請改用連結。</p>}
          </div>
          <div className="share-body">
            <p className="share-t"><b>給獸醫掃描或點開</b>（{hours} 小時後失效，內容不含照片）</p>
            <input readOnly aria-label="分享連結" value={link} onFocus={(e) => e.target.select()} />
            <div className="row wrap"><button className="btn sm" onClick={() => navigator.clipboard?.writeText(link)}>複製連結</button><a className="btn sm ghost" href={link} target="_blank" rel="noreferrer">預覽獸醫端畫面</a></div>
            <p className="muted small">資料直接壓縮在連結裡，不經過任何伺服器。手機要掃描時，手機和這台電腦需連在同一個網路{lan[0] ? `（${lan[0]}）` : ''}。</p>
          </div>
        </div>
      )}
      <SummaryView sum={sum} />
    </div>
  )
}

export function SharedView({ code }: { code: string }) {
  const [sum, setSum] = useState<VetSummary | null>(null)
  const [err, setErr] = useState('')
  useEffect(() => { decodeShare(code).then(setSum).catch(() => setErr('連結內容不完整，無法開啟。')) }, [code])
  if (err) return <div className="empty share-state"><div className="share-state-i" aria-hidden="true">🔗</div><p>{err}</p></div>
  if (!sum) return <div className="empty share-state" aria-busy="true"><div className="share-state-i" aria-hidden="true">🩺</div><p>讀取中…</p></div>
  if (sum.exp && Date.now() > sum.exp) return <div className="empty share-state"><div className="share-state-i" aria-hidden="true">⏰</div><h2>這個分享連結已經失效</h2><p>請飼主重新產生一個連結。</p></div>
  return (
    <div className="app shared"><main className="vet-page">
      <p className="share-bar no-print"><span className="share-brand" aria-hidden="true">🐾</span><span><b>毛語蒟蒻 PetLingo 分享</b>・唯讀{sum.exp ? `・有效到 ${new Date(sum.exp).toLocaleString('zh-TW')}` : ''}</span></p>
      <SummaryView sum={sum} />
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
      <p className="disclaimer">本摘要由飼主居家紀錄整理，目的是讓獸醫快速掌握近期真正改變的地方，不是診斷。基準＝本期之前 21 天的中位數。</p>
    </article>
  )
}
