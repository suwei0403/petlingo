import { useEffect, useMemo, useState } from 'react'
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
      <div className="card no-print row wrap">
        <b>期間</b>
        {[7, 14].map((d) => <button key={d} className={'tool' + (n === d ? ' on' : '')} onClick={() => setN(d as 7 | 14)}>近 {d} 天</button>)}
        <span className="grow" />
        <button className="btn ghost" onClick={() => print()}>🖨️ 列印／存成 PDF</button>
        <select style={{ width: 'auto' }} value={hours} onChange={(e) => setHours(Number(e.target.value))}>
          <option value={1}>1 小時後失效</option><option value={24}>24 小時後失效</option><option value={72}>3 天後失效</option>
        </select>
        <button className="btn accent" onClick={share}>產生限時分享連結＋QR Code</button>
      </div>
      {link && (
        <div className="card no-print share">
          {qr ? <img src={qr} alt="分享 QR Code" /> : <p className="muted small">內容太多，QR Code 放不下，請改用連結。</p>}
          <div className="grow">
            <p><b>給獸醫掃描或點開</b>（{hours} 小時後失效，內容不含照片）</p>
            <input readOnly value={link} onFocus={(e) => e.target.select()} />
            <div className="row"><button className="btn sm" onClick={() => navigator.clipboard?.writeText(link)}>複製連結</button><a className="btn sm ghost" href={link} target="_blank" rel="noreferrer">預覽獸醫端畫面</a></div>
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
  if (err) return <div className="empty">{err}</div>
  if (!sum) return <div className="empty">讀取中…</div>
  if (sum.exp && Date.now() > sum.exp) return <div className="empty"><h2>⏰ 這個分享連結已經失效</h2><p>請飼主重新產生一個連結。</p></div>
  return (
    <div className="app"><main className="vet-page">
      <p className="muted small no-print">🐾 毛語蒟蒻 PetLingo 分享・唯讀・{sum.exp ? `有效到 ${new Date(sum.exp).toLocaleString('zh-TW')}` : ''}</p>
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
        <div>
          <h2>🩺 獸醫端一分鐘摘要</h2>
          <p><b>{p.name}</b>｜{p.species}・{p.breed}・{p.sex}・{p.neutered ? '已結紮' : '未結紮'}・{p.age}{p.brachy ? '・短吻' : ''}{p.conditions.length ? '・' + p.conditions.join('、') : ''}</p>
        </div>
        <div className="muted small">期間 {first} ～ {last}（{sum.days} 天）<br />產生於 {new Date(sum.made).toLocaleString('zh-TW')}</div>
      </header>

      <h3>① 和平常差異最大的 3 項（最近 3 天平均 vs 之前的個體基準）</h3>
      {!sum.top.length && <p className="muted">沒有明顯偏離平常的項目。</p>}
      <div className="top3">
        {sum.top.map((t, i) => (
          <div key={t.label} className={'t3' + (t.concern ? ' bad' : '')}>
            <span className="n">{i + 1}</span>
            <b>{t.label}</b>
            <span className="big">{t.pct > 0 ? '+' : ''}{t.pct}%</span>
            <span className="small">{t.now} {t.unit}（平常 {t.base}）</span>
          </div>
        ))}
      </div>

      <h3>② 每日數據</h3>
      <table className="tbl daily">
        <thead><tr><th>日期</th><th>體重 kg</th><th>食量 g</th><th>飲水 ml</th><th>活動 分</th><th>躲藏處 分</th><th>系統提醒</th></tr></thead>
        <tbody>
          {sum.daily.map((d) => (
            <tr key={d.d}>
              <td>{md(d.d)}</td><td>{d.w?.toFixed(2) ?? '—'}</td><td>{d.f !== undefined ? Math.round(d.f) : '—'}</td><td>{d.wa !== undefined ? Math.round(d.wa) : '—'}</td><td>{d.a ?? '—'}</td><td>{d.hide ?? '—'}</td>
              <td><span style={{ color: LEVELS[d.lv].color }}>{levelName(d.lv)}</span></td>
            </tr>
          ))}
        </tbody>
      </table>
      {sum.pending > 0 && <p className="muted small">另有 {sum.pending} 筆量測標示「待確認」（未站穩、灑出、多寵共食等），未納入上表。</p>}

      <div className="vet-cols">
        <div>
          <h3>③ 異常時間</h3>
          {!sum.alerts.length ? <p className="muted small">期間內沒有「多留意」以上的日子。</p> : (
            <ul>{sum.alerts.map((a) => <li key={a.d}><b>{md(a.d)} {levelName(a.lv)}</b>：{a.items.join('；')}</li>)}</ul>
          )}
          <h3>④ 飼主行為觀察</h3>
          {!sum.obs.length ? <p className="muted small">無。</p> : <ul>{sum.obs.map((o) => <li key={o.d}><b>{o.d.slice(5)}</b> {o.text}</li>)}</ul>}
        </div>
        <div>
          <h3>⑤ 用藥</h3>
          {!sum.meds.length ? <p className="muted small">無紀錄。</p> : <ul>{sum.meds.map((m) => <li key={m.d + m.title}><b>{m.title}</b>（{m.d}）{m.detail}{m.next ? `；下次 ${m.next}` : ''}</li>)}</ul>}
          <h3>⑥ 相關紀錄</h3>
          {!sum.records.length ? <p className="muted small">無。</p> : <ul>{sum.records.map((r) => <li key={r.d + r.title}>[{r.type}] <b>{r.title}</b>（{r.d}）{r.detail}</li>)}</ul>}
          <h3>⑦ 外出紀錄</h3>
          {!sum.outings.length ? <p className="muted small">無。</p> : <ul>{sum.outings.map((o) => <li key={o.d}>{o.d.slice(5)} {o.level}：{o.summary}</li>)}</ul>}
        </div>
      </div>
      <p className="disclaimer">本摘要由飼主居家紀錄整理，目的是讓獸醫快速掌握近期真正改變的地方，不是診斷。基準＝本期之前 21 天的中位數。</p>
    </article>
  )
}
