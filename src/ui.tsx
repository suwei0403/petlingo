import type { ReactNode } from 'react'
import { LEVELS } from './analysis'
import { KB, SOURCES } from './kb'
import { findChunk, useDocs } from './docs'

/** 引用編號 → 標題、內容、出處（內建 K01… 或使用者文件 D1-3…） */
function lookup(id: string) {
  const p = KB.find((k) => k.id === id)
  if (p) return { title: p.title, text: p.text, cite: SOURCES[p.src].cite }
  const u = findChunk(id)
  if (u) return { title: `《${u.doc.title}》${u.chunk.page ? `第 ${u.chunk.page} 頁` : ''}`, text: u.chunk.text, cite: `你上傳的文件：${u.doc.name}` }
  return null
}
import { md, setState, useStore } from './store'

export function Level({ lv, big }: { lv: number; big?: boolean }) {
  const L = LEVELS[lv]
  return <span className={'lv' + (big ? ' big' : '')} style={{ color: L.color, background: L.bg }}>{L.name}</span>
}

export function PetSwitch() {
  const s = useStore()
  if (s.pets.length < 2) return null
  return (
    <div className="petswitch">
      {s.pets.map((p) => (
        <button key={p.id} className={p.id === (s.activePet || s.pets[0].id) ? 'on' : ''} onClick={() => setState((x) => ({ ...x, activePet: p.id }))}>
          {p.emoji} {p.name}
        </button>
      ))}
    </div>
  )
}

export function Section({ title, right, children, className }: { title: ReactNode; right?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={'card ' + (className ?? '')}>
      <div className="sec-h"><h3>{title}</h3>{right}</div>
      {children}
    </section>
  )
}

/** 折線圖：灰色帶＝個體基準（中位數 ± 2.5 個離散度），點的顏色＝當天提醒程度
 *  圖形本體用 viewBox 0–100 + preserveAspectRatio="none" 撐滿寬度（線條用 non-scaling-stroke 保持粗細），
 *  點與刻度用 HTML 定位成百分比 → 手機上字不會被縮到看不見，點也不會被壓扁。
 *  第一次出現時線由左往右畫出（CSS clip-path，只在元素掛上時跑一次；切換指標不重播）。 */
export function LineChart({ points, band, unit, height = 150, levels }: {
  points: { d: string; v?: number }[]; band?: { med: number; spread: number } | null; unit: string; height?: number; levels?: number[]
}) {
  const vals = points.map((p) => p.v).filter((v): v is number => v !== undefined)
  if (!vals.length) return <div className="lc-empty muted small" style={{ height: height + 38 }}>還沒有資料</div>
  let lo = Math.min(...vals), hi = Math.max(...vals)
  if (band) { lo = Math.min(lo, band.med - band.spread * 2.5); hi = Math.max(hi, band.med + band.spread * 2.5) }
  if (hi - lo < 1e-6) { hi += 1; lo -= 1 }
  const pad = (hi - lo) * 0.08; lo -= pad; hi += pad
  const n = points.length
  const x = (i: number) => (i * 100) / Math.max(n - 1, 1)
  const y = (v: number) => ((hi - v) * 100) / (hi - lo)
  let path = ''
  points.forEach((p, i) => { if (p.v !== undefined) path += `${path && points[i - 1]?.v !== undefined ? 'L' : 'M'}${x(i).toFixed(2)},${y(p.v).toFixed(2)}` })
  const ticks = [lo + pad, (lo + hi) / 2, hi - pad]
  const dec = hi - lo < 3 ? 2 : 0
  const show = (v: number) => (dec ? v.toFixed(2) : String(Math.round(v)))
  const step = Math.ceil(n / 8)
  const last = n - 1
  let li = last
  while (li >= 0 && points[li].v === undefined) li--
  const latest = li >= 0 ? points[li] : null
  const bTop = band ? y(band.med + band.spread * 2.5) : 0
  const bBot = band ? y(band.med - band.spread * 2.5) : 0
  return (
    <figure className="lc" aria-label={`${n} 天趨勢${latest ? `，最新 ${md(latest.d)} ${show(latest.v!)} ${unit}` : ''}`} role="img">
      {latest && <figcaption className="lc-now"><span className="muted">最新 {md(latest.d)}</span> <b>{show(latest.v!)}</b> <span className="muted">{unit}</span></figcaption>}
      <div className="lc-plot" style={{ height: height + 20 }}>
        <div className="lc-area">
          <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="lc-svg" aria-hidden="true">
            {ticks.map((t, i) => <line key={i} x1={0} x2={100} y1={y(t)} y2={y(t)} className="lc-grid" vectorEffect="non-scaling-stroke" />)}
            {band && <rect x={0} y={bTop} width={100} height={Math.max(0.5, bBot - bTop)} className="lc-band" />}
            {band && <line x1={0} x2={100} y1={bTop} y2={bTop} className="lc-band-edge" vectorEffect="non-scaling-stroke" />}
            {band && <line x1={0} x2={100} y1={bBot} y2={bBot} className="lc-band-edge" vectorEffect="non-scaling-stroke" />}
            {band && <line x1={0} x2={100} y1={y(band.med)} y2={y(band.med)} className="lc-med" vectorEffect="non-scaling-stroke" />}
          </svg>
          {ticks.map((t, i) => <span key={i} className="lc-y" style={{ top: y(t) + '%' }}>{t.toFixed(dec)}</span>)}
          <div className="lc-draw">
            <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="lc-svg" aria-hidden="true">
              <path d={path} className="lc-line" vectorEffect="non-scaling-stroke" />
            </svg>
            {points.map((p, i) => p.v === undefined ? null : (
              <span key={i} className={'lc-pt' + (i === li ? ' last' : '')} style={{ left: x(i) + '%', top: y(p.v) + '%' }}>
                <svg viewBox="0 0 20 20"><circle cx={10} cy={10} r={10} fill="transparent" /><circle cx={10} cy={10} r={3.6} className="dot" style={{ fill: levels ? LEVELS[levels[i] ?? 0].color : 'var(--ink-2)' }} />
                  <title>{md(p.d)}：{dec ? p.v.toFixed(2) : Math.round(p.v)} {unit}</title>
                </svg>
              </span>
            ))}
          </div>
        </div>
      </div>
      <div className="lc-x" aria-hidden="true">
        {points.map((p, i) => {
          const reg = i % step === 0 && last - i >= step * 0.6
          if (!reg && i !== last) return null
          const k = Math.round(i / step)
          return <span key={'d' + i} className={'lc-xl' + (i === 0 ? ' first' : i === last ? ' end' : k % 2 || last - i < step * 1.5 ? ' alt' : '')} style={{ left: x(i) + '%' }}>{md(p.d)}</span>
        })}
      </div>
    </figure>
  )
}

/** 引用標籤 [K03] → 滑過看出處 */
export function Cites({ ids }: { ids: string[] }) {
  if (!ids.length) return null
  return <span className="cites">{ids.map((id) => {
    const p = lookup(id)
    return <a key={id} className={id.startsWith('D') ? 'mine' : ''} href={'#src-' + id} title={p ? `${p.title}｜${p.cite}` : id}>[{id}]</a>
  })}</span>
}

export function SourceList({ ids }: { ids: string[] }) {
  useDocs()
  const ps = ids.map((id) => { const p = lookup(id); return p && { id, ...p } }).filter((p) => !!p)
  if (!ps.length) return null
  return (
    <details className="sources" open>
      <summary>引用來源（{ps.length}）</summary>
      <ol>
        {ps.map((p) => (
          <li key={p.id} id={'src-' + p.id}><b>[{p.id}] {p.title}</b>：{p.text.length > 400 ? p.text.slice(0, 400) + '…' : p.text}<br /><span className="muted small">出處：{p.cite}</span></li>
        ))}
      </ol>
    </details>
  )
}

export function resizeImage(file: File, max = 640): Promise<string> {
  return new Promise((ok, bad) => {
    const img = new Image()
    img.onload = () => {
      const k = Math.min(1, max / Math.max(img.width, img.height))
      const c = document.createElement('canvas')
      c.width = Math.round(img.width * k); c.height = Math.round(img.height * k)
      c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height)
      URL.revokeObjectURL(img.src)
      ok(c.toDataURL('image/jpeg', 0.75))
    }
    img.onerror = bad
    img.src = URL.createObjectURL(file)
  })
}
