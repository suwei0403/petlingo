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

/** 折線圖：灰色帶＝個體基準（中位數 ± 2.5 個離散度），點的顏色＝當天提醒程度 */
export function LineChart({ points, band, unit, height = 150, levels }: {
  points: { d: string; v?: number }[]; band?: { med: number; spread: number } | null; unit: string; height?: number; levels?: number[]
}) {
  const W = 640, H = height, L = 40, R = 10, T = 10, B = 22
  const vals = points.map((p) => p.v).filter((v): v is number => v !== undefined)
  if (!vals.length) return <div className="muted small">還沒有資料</div>
  let lo = Math.min(...vals), hi = Math.max(...vals)
  if (band) { lo = Math.min(lo, band.med - band.spread * 2.5); hi = Math.max(hi, band.med + band.spread * 2.5) }
  if (hi - lo < 1e-6) { hi += 1; lo -= 1 }
  const pad = (hi - lo) * 0.08; lo -= pad; hi += pad
  const x = (i: number) => L + (i * (W - L - R)) / Math.max(points.length - 1, 1)
  const y = (v: number) => T + ((hi - v) * (H - T - B)) / (hi - lo)
  let path = ''
  points.forEach((p, i) => { if (p.v !== undefined) path += `${path && points[i - 1]?.v !== undefined ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.v).toFixed(1)}` })
  const ticks = [lo + pad, (lo + hi) / 2, hi - pad]
  const dec = hi - lo < 3 ? 2 : 0
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="chart" role="img">
      {band && <rect x={L} y={y(band.med + band.spread * 2.5)} width={W - L - R} height={Math.max(1, y(band.med - band.spread * 2.5) - y(band.med + band.spread * 2.5))} fill="#6c8fb31a" />}
      {band && <line x1={L} x2={W - R} y1={y(band.med)} y2={y(band.med)} stroke="#6c8fb3" strokeDasharray="4 4" />}
      {ticks.map((t, i) => <text key={i} x={L - 4} y={y(t) + 4} textAnchor="end" className="tick">{t.toFixed(dec)}</text>)}
      <path d={path} fill="none" stroke="#5b4a3a" strokeWidth={2} />
      {points.map((p, i) => p.v === undefined ? null : (
        <circle key={i} cx={x(i)} cy={y(p.v)} r={3.5} fill={levels ? LEVELS[levels[i] ?? 0].color : '#5b4a3a'}>
          <title>{md(p.d)}：{dec ? p.v.toFixed(2) : Math.round(p.v)} {unit}</title>
        </circle>
      ))}
      {points.map((p, i) => (i % Math.ceil(points.length / 8) === 0 || i === points.length - 1) && <text key={'d' + i} x={x(i)} y={H - 6} textAnchor="middle" className="tick">{md(p.d)}</text>)}
    </svg>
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
