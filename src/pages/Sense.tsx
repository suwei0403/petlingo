import { useState } from 'react'
import { baseline, checkDay, deviation, fmt, labelOf, logFor, pendingOf, POSE_KEYS, series, unitOf } from '../analysis'
import { dayOf, hm, md, setState, today, uid, useStore, usePet, type Metric, type Reading } from '../store'
import { LineChart, Section } from '../ui'
import { connect, disconnect, serialSupported, useSerial } from '../serial'

const KIND: Record<Metric, { name: string; unit: string; step: number; def: number }> = {
  weight: { name: '體重', unit: 'kg', step: 0.01, def: 4.2 },
  food: { name: '食物（吃掉的量）', unit: 'g', step: 1, def: 20 },
  water: { name: '飲水', unit: 'ml', step: 1, def: 50 },
}
const ISSUES = ['移碗', '灑出', '多寵共食']

export default function Sense() {
  const s = useStore()
  const pet = usePet()!
  const T = today()
  const [kind, setKind] = useState<Metric>('weight')
  const [val, setVal] = useState<string>('')
  const [stable, setStable] = useState(true)
  const [issues, setIssues] = useState<string[]>([])
  const [trend, setTrend] = useState('food')
  const [msg, setMsg] = useState('')

  const send = () => {
    const v = Number(val || KIND[kind].def)
    if (!(v > 0)) return
    const reasons = [...(kind === 'weight' && !stable ? ['未站穩'] : []), ...issues]
    const r: Reading = { id: uid(), petId: pet.id, ts: new Date().toISOString(), kind, value: v, quality: reasons.length ? 'pending' : 'ok', reasons }
    setState((x) => ({ ...x, readings: [...x.readings, r] }))
    setMsg(reasons.length ? `已標示「待確認」（${reasons.join('、')}），確認前不會進入分析。` : `已記錄 ${KIND[kind].name} ${v} ${KIND[kind].unit}。`)
    setVal(''); setIssues([]); setStable(true)
  }

  const setQ = (id: string, q: Reading['quality']) => setState((x) => ({ ...x, readings: x.readings.map((r) => (r.id === id ? { ...r, quality: q } : r)) }))
  const pend = pendingOf(s).sort((a, b) => b.ts.localeCompare(a.ts))

  // 攝影機節點：今天的停留分鐘
  const log = logFor(s, pet.id, T)
  const setZone = (name: string, v: number) => setState((x) => {
    const cur = x.days.find((d) => d.petId === pet.id && d.date === T) ?? { petId: pet.id, date: T, activity: 0, zones: {} }
    const next = name === '__activity' ? { ...cur, activity: v } : { ...cur, zones: { ...cur.zones, [name]: v } }
    return { ...x, days: [...x.days.filter((d) => !(d.petId === pet.id && d.date === T)), next] }
  })

  const ser = series(s, pet.id, T, 30)
  const lv = ser.map((d) => checkDay(s, pet, d.date).level)
  const hasPose = s.days.some((d) => d.petId === pet.id && d.pose)
  const tkeys = ['weight', 'food', 'water', 'activity', ...s.zones.map((z) => 'zone:' + z.name), ...(hasPose ? POSE_KEYS : [])]
  const todayRs = s.readings.filter((r) => r.petId === pet.id && dayOf(r.ts) === T).sort((a, b) => b.ts.localeCompare(a.ts))

  return (
    <div className="grid2">
      <div>
        <UsbPanel />
        <Section title="✍️ 手動輸入量測（沒有接硬體時）">
          <p className="muted small">接上 ESP32 後資料會自動進來；沒有硬體時可以在這裡手動模擬。四腳站穩才正式紀錄；未站穩、移碗、灑出、多寵共食都會標示「待確認」，避免錯誤資料進入分析。</p>
          <div className="row wrap">
            {(Object.keys(KIND) as Metric[]).map((k) => <button key={k} className={'tool' + (kind === k ? ' on' : '')} onClick={() => setKind(k)}>{KIND[k].name}</button>)}
          </div>
          <div className="row">
            <input type="number" step={KIND[kind].step} placeholder={String(KIND[kind].def)} value={val} onChange={(e) => setVal(e.target.value)} />
            <span>{KIND[kind].unit}</span>
          </div>
          <div className="row wrap checks">
            {kind === 'weight' && <label><input type="checkbox" checked={stable} onChange={(e) => setStable(e.target.checked)} /> ToF 偵測四腳站穩</label>}
            {ISSUES.map((i) => <label key={i}><input type="checkbox" checked={issues.includes(i)} onChange={(e) => setIssues(e.target.checked ? [...issues, i] : issues.filter((x) => x !== i))} /> {i}</label>)}
          </div>
          <div className="row"><button className="btn" onClick={send}>送出一筆量測（{pet.name}）</button></div>
          {msg && <p className="ok-msg">{msg}</p>}
        </Section>

        <Section title={`⏳ 待確認資料（${pend.length}）`}>
          {!pend.length && <p className="muted">目前沒有待確認的資料。</p>}
          {pend.map((r) => {
            const p = s.pets.find((x) => x.id === r.petId)
            return (
              <div key={r.id} className="pend">
                <span>{p?.emoji} {md(dayOf(r.ts))} {hm(r.ts)}</span>
                <b>{KIND[r.kind].name.replace(/（.*/, '')} {r.value} {KIND[r.kind].unit}</b>
                {r.reasons.map((x) => <span key={x} className="tag warn">{x}</span>)}
                <span className="grow" />
                <button className="btn sm" onClick={() => setQ(r.id, 'ok')}>採用</button>
                <button className="btn sm ghost" onClick={() => setQ(r.id, 'discarded')}>捨棄</button>
              </div>
            )
          })}
          <p className="muted small">錯誤的數據，不應該因為加入 AI 就變成答案。</p>
        </Section>

        <Section title="今天收到的量測">
          {!todayRs.length && <p className="muted small">今天還沒有量測。</p>}
          <table className="tbl"><tbody>
            {todayRs.slice(0, 12).map((r) => (
              <tr key={r.id} className={r.quality}><td>{hm(r.ts)}</td><td>{KIND[r.kind].name.replace(/（.*/, '')}</td><td>{r.value} {KIND[r.kind].unit}</td><td>{r.quality === 'ok' ? '✓ 已納入' : r.quality === 'pending' ? '待確認' : '已捨棄'}</td></tr>
            ))}
          </tbody></table>
        </Section>
      </div>

      <div>
        <Section title="🗺️ 毛孩生活熱區圖（今天 vs 平常）" right={<span className="muted small">攝影機環境觀察節點</span>}>
          <HeatMap />
          <details className="mt">
            <summary>手動輸入今天的停留時間（模擬節點）</summary>
            <div className="zone-in">
              <label>活動<input type="number" value={log?.activity ?? ''} onChange={(e) => setZone('__activity', Number(e.target.value))} />分</label>
              {s.zones.map((z) => <label key={z.name}>{z.name}<input type="number" value={log?.zones[z.name] ?? ''} onChange={(e) => setZone(z.name, Number(e.target.value))} />分</label>)}
            </div>
          </details>
        </Section>

        <Section title="📈 30 天趨勢" right={<span className="muted small">藍色帶＝{pet.name}自己的平常範圍</span>}>
          <div className="row wrap tight">
            {tkeys.map((k) => <button key={k} className={'tool' + (trend === k ? ' on' : '')} onClick={() => setTrend(k)}>{labelOf(k)}</button>)}
          </div>
          <LineChart points={ser.map((d) => ({ d: d.date, v: d.values[trend] }))} band={baseline(s, pet.id, T, trend)} unit={unitOf(trend)} levels={lv} />
          <p className="muted small">點的顏色＝當天的提醒程度（綠：穩定、藍：已記錄、黃：多留意、紅：建議諮詢獸醫）。</p>
        </Section>
      </div>
    </div>
  )
}

function HeatMap() {
  const s = useStore()
  const pet = usePet()!
  const T = today()
  const log = logFor(s, pet.id, T)
  const n = s.zones.length
  const cols = n <= 4 ? 2 : 3
  const rows = Math.ceil(n / cols)
  const W = 600, H = rows * 130
  const max = Math.max(60, ...s.zones.map((z) => log?.zones[z.name] ?? 0))
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="heat">
      {s.zones.map((z, i) => {
        const k = 'zone:' + z.name
        const v = log?.zones[z.name] ?? 0
        const b = baseline(s, pet.id, T, k)
        const d = deviation(k, log ? v : undefined, b, s.zones)
        const x = (i % cols) * (W / cols) + 6, y = Math.floor(i / cols) * 130 + 6, w = W / cols - 12, h = 118
        const t = Math.min(1, v / max)
        const r = 10 + Math.sqrt(t) * Math.min(28, w * 0.16)
        return (
          <g key={z.name}>
            <rect x={x} y={y} width={w} height={h} rx={12} fill="#fffdf8" stroke={d?.concern ? 'var(--bad)' : '#e6ddd0'} strokeWidth={d?.concern ? 3 : 1.5} />
            <circle cx={x + w - 8 - Math.min(38, w * 0.2)} cy={y + 44} r={r} fill={`rgba(233,120,60,${0.15 + t * 0.6})`} />
            <text x={x + 12} y={y + 26} className="hz-n">{z.name}{z.hide ? '（躲藏處）' : ''}</text>
            <text x={x + 12} y={y + 62} className="hz-v">{log ? fmt(k, v) : '—'} 分</text>
            <text x={x + 12} y={y + 90} className="hz-b">平常 {b ? fmt(k, b.med) : '—'} 分{d?.concern ? (d.z > 0 ? '　▲ 明顯變多' : '　▼ 明顯變少') : ''}</text>
          </g>
        )
      })}
    </svg>
  )
}

function UsbPanel() {
  const u = useSerial()
  const pet = usePet()!
  const ok = serialSupported()
  const on = u.state === 'connected'
  return (
    <Section title="🔌 ESP32 USB 連線" right={<span className={'usb-dot ' + u.state}>{on ? `連線中・已收 ${u.count} 筆` : u.state === 'connecting' ? '連線中…' : '未連線'}</span>}>
      {!ok ? (
        <p className="flag">這個瀏覽器不支援 USB 連線。請在電腦上用 Chrome 或 Edge 開啟（手機、iPad、Safari、Firefox 都不支援）。</p>
      ) : (
        <>
          <p className="muted small">用 USB 線把 ESP32 接到電腦 → 按「連接 ESP32」→ 選擇序列埠（通常叫 USB JTAG/serial 或 COMx）。沒寫寵物名字的資料會記在目前選的 <b>{pet.emoji}{pet.name}</b>。</p>
          <div className="row">
            {!on ? <button className="btn" disabled={u.state === 'connecting'} onClick={() => connect()}>連接 ESP32</button> : <button className="btn ghost" onClick={() => disconnect()}>中斷連線</button>}
            <span className={'small ' + (u.state === 'error' ? 'flag' : 'muted')}>{u.message}</span>
          </div>
        </>
      )}
      {u.log.length > 0 && (
        <div className="usb-log">
          {u.log.slice(0, 8).map((l, i) => <div key={i} className={l.ok ? 'ok' : 'skip'}><span className="muted">{l.t}</span> {l.ok ? '✓' : '·'} {l.note}</div>)}
        </div>
      )}
      <details className="mt">
        <summary className="small">ESP32 要送什麼格式？</summary>
        <p className="small">鮑率 115200，每行一段 JSON：</p>
        <pre className="code">{`{"kind":"weight","value":4.21,"quality":"ok","reasons":[]}
{"kind":"weight","value":3.40,"quality":"pending","reasons":["未站穩"]}
{"kind":"food","value":18}        食物吃掉的克數
{"kind":"water","value":45}       飲水 ml
{"kind":"zone","zone":"床底","minutes":1}
{"kind":"activity","minutes":1}
可加 "pet":"蒟蒻" 指定寵物`}</pre>
        <p className="muted small">範例程式在專案資料夾 esp32/PetLingo_Scale/PetLingo_Scale.ino。不是 JSON 的行（除錯訊息）會自動略過。</p>
      </details>
    </Section>
  )
}
