import { useEffect, useRef, useState } from 'react'
import { go } from '../App'
import { baseline, checkDay, deviation, fmt, labelOf, LEVELS, logFor, pendingOf, POSE_KEYS, series, unitOf } from '../analysis'
import { dayOf, hm, md, setState, today, uid, useStore, usePet, type Metric, type Reading } from '../store'
import { LineChart, Section } from '../ui'
import { setManual, sourcesOf, splitOf } from '../merge'
import { connect, disconnect, modeName, SENSORS, sensorName, serialSupported, useSerial } from '../serial'
import { blockedByHttps, connectPi, disconnectPi, normalizePiUrl, piCmd, piSettings, savedPiUrl, servedByPi, usePi } from '../pi'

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
    const next = setManual(cur, name, v)
    return { ...x, days: [...x.days.filter((d) => !(d.petId === pet.id && d.date === T)), next] }
  })

  const ser = series(s, pet.id, T, 30)
  const lv = ser.map((d) => checkDay(s, pet, d.date).level)
  const hasPose = s.days.some((d) => d.petId === pet.id && d.pose)
  const tkeys = ['weight', 'food', 'water', 'activity', ...s.zones.map((z) => 'zone:' + z.name), ...(hasPose ? POSE_KEYS : [])]
  const todayRs = s.readings.filter((r) => r.petId === pet.id && dayOf(r.ts) === T).sort((a, b) => b.ts.localeCompare(a.ts))

  const willPend = (kind === 'weight' && !stable) || issues.length > 0
  const msgPend = msg.startsWith('已標示')

  return (
    <div className="grid2 sense">
      <div>
        <UsbPanel />
        <PiPanel />
        <Section title="✍️ 手動輸入量測（沒有接硬體時）">
          <p className="muted small">接上 ESP32 後資料會自動進來；沒有硬體時可以在這裡手動模擬。四腳站穩才正式紀錄；未站穩、移碗、灑出、多寵共食都會標示「待確認」，避免錯誤資料進入分析。</p>
          <div className="meas">
            <div className="sn-kind" role="group" aria-label="量測種類">
              {(Object.keys(KIND) as Metric[]).map((k) => <button key={k} className={'tool' + (kind === k ? ' on' : '')} aria-pressed={kind === k} onClick={() => setKind(k)}>{KIND[k].name}</button>)}
            </div>
            <label className="meas-field">
              <span className="sr-only">{KIND[kind].name}數值</span>
              <input type="number" inputMode="decimal" step={KIND[kind].step} placeholder={String(KIND[kind].def)} value={val} onChange={(e) => setVal(e.target.value)} />
              <span className="unit" aria-hidden="true">{KIND[kind].unit}</span>
            </label>
            <div className="sn-chips" role="group" aria-label="量測狀況">
              {kind === 'weight' && <label className={'sn-chip' + (stable ? ' good' : ' bad')}><input type="checkbox" checked={stable} onChange={(e) => setStable(e.target.checked)} /> ToF 偵測四腳站穩</label>}
              {ISSUES.map((i) => <label key={i} className={'sn-chip' + (issues.includes(i) ? ' bad' : '')}><input type="checkbox" checked={issues.includes(i)} onChange={(e) => setIssues(e.target.checked ? [...issues, i] : issues.filter((x) => x !== i))} /> {i}</label>)}
            </div>
            <div className="meas-go">
              <span className={'meas-hint ' + (willPend ? 'warn' : 'ok')}>{willPend ? '這筆會標示「待確認」' : '這筆會正式記錄'}</span>
              <button className="btn" onClick={send}>送出一筆量測（{pet.name}）</button>
            </div>
          </div>
          <p className={'meas-msg ' + (msgPend ? 'warn' : 'ok')} role="status">{msg}</p>
        </Section>

        <Section title={<>⏳ 待確認資料<span className={'sn-count' + (pend.length ? ' has' : '')}>{pend.length}</span></>}>
          {!pend.length && <p className="muted">目前沒有待確認的資料。</p>}
          {pend.length > 0 && (
            <ul className="pend-list">
              {pend.map((r) => {
                const p = s.pets.find((x) => x.id === r.petId)
                return (
                  <li key={r.id} className="pend">
                    <div className="pend-info">
                      <span className="pend-when"><span aria-hidden="true">{p?.emoji}</span> {md(dayOf(r.ts))} {hm(r.ts)}</span>
                      <b className="pend-val">{KIND[r.kind].name.replace(/（.*/, '')} {r.value} {KIND[r.kind].unit}</b>
                      <span className="pend-tags">{r.reasons.map((x) => <span key={x} className="tag warn">{x}</span>)}</span>
                    </div>
                    <div className="pend-act">
                      <button className="btn sm" onClick={() => setQ(r.id, 'ok')}>採用</button>
                      <button className="btn sm ghost" onClick={() => setQ(r.id, 'discarded')}>捨棄</button>
                    </div>
                  </li>
                )
              })}
            </ul>
          )}
          <p className="muted small sn-quote">錯誤的數據，不應該因為加入 AI 就變成答案。</p>
        </Section>

        <Section title="今天收到的量測">
          {!todayRs.length && <p className="muted small">今天還沒有量測。</p>}
          {todayRs.length > 0 && (
            <div className="tbl-wrap">
              <table className="tbl today-tbl"><tbody>
                {todayRs.slice(0, 12).map((r) => (
                  <tr key={r.id} className={r.quality}><td className="num">{hm(r.ts)}</td><td>{KIND[r.kind].name.replace(/（.*/, '')}</td><td className="num val">{r.value} {KIND[r.kind].unit}</td><td><span className={'sn-q ' + r.quality}>{r.quality === 'ok' ? '✓ 已納入' : r.quality === 'pending' ? '待確認' : '已捨棄'}</span></td></tr>
                ))}
              </tbody></table>
            </div>
          )}
        </Section>
      </div>

      <div>
        <Section title="🗺️ 毛孩生活熱區圖（今天 vs 平常）" right={<span className="muted small">攝影機環境觀察節點</span>}>
          <HeatMap />
          <Sources />
          <details className="mt zone-d">
            <summary>手動輸入今天的停留時間（模擬節點，會加在鏡頭記錄之上）</summary>
            <div className="zone-in">
              {[{ key: '__activity', name: '活動' }, ...s.zones.map((z) => ({ key: z.name, name: z.name }))].map(({ key, name }) => {
                const sp = splitOf(log, key)
                return (
                  <label key={key}><span>{name}{sp.cam > 0 && <small className="zone-cam">鏡頭 {sp.cam} 分＋</small>}</span>
                    <span className="zf"><input type="number" inputMode="numeric" min={0} value={sp.manual ?? ''} onChange={(e) => setZone(key, Number(e.target.value))} /><i>分</i></span></label>
                )
              })}
            </div>
          </details>
        </Section>

        <Section title="📈 30 天趨勢" right={<span className="muted small band-key"><i aria-hidden="true" />藍色帶＝{pet.name}自己的平常範圍</span>}>
          <div className="trend-keys" role="group" aria-label="趨勢指標">
            {tkeys.map((k) => <button key={k} className={'tool' + (trend === k ? ' on' : '')} aria-pressed={trend === k} onClick={() => setTrend(k)}>{labelOf(k)}</button>)}
          </div>
          <LineChart points={ser.map((d) => ({ d: d.date, v: d.values[trend] }))} band={baseline(s, pet.id, T, trend)} unit={unitOf(trend)} levels={lv} />
          <p className="muted small lv-key">點的顏色＝當天的提醒程度（<i style={{ background: LEVELS[0].color }} />綠：穩定、<i style={{ background: LEVELS[1].color }} />藍：已記錄、<i style={{ background: LEVELS[2].color }} />黃：多留意、<i style={{ background: LEVELS[3].color }} />紅：建議諮詢獸醫）。</p>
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
  const max = Math.max(60, ...s.zones.map((z) => log?.zones[z.name] ?? 0))
  return (
    <ul className="heat">
      {s.zones.map((z) => {
        const k = 'zone:' + z.name
        const v = log?.zones[z.name] ?? 0
        const b = baseline(s, pet.id, T, k)
        const d = deviation(k, log ? v : undefined, b, s.zones)
        const t = Math.min(1, v / max)
        const r = 8 + Math.sqrt(t) * 20
        return (
          <li key={z.name} className={'hz' + (d?.concern ? ' hot' : '')}>
            <svg className="hz-bub" viewBox="0 0 60 60" aria-hidden="true"><circle cx={30} cy={30} r={r} style={{ fill: `rgba(233,120,60,${0.15 + t * 0.6})` }} /></svg>
            <span className="hz-n">{z.name}{z.hide ? <small>（躲藏處）</small> : ''}</span>
            <span className="hz-v"><b>{log ? fmt(k, v) : '—'}</b> 分</span>
            <span className="hz-b">平常 {b ? fmt(k, b.med) : '—'} 分</span>
            {d?.concern && <span className="hz-flag">{d.z > 0 ? '▲ 明顯變多' : '▼ 明顯變少'}</span>}
          </li>
        )
      })}
    </ul>
  )
}

/** 今天的熱區資料來自哪幾支鏡頭（多鏡頭合併後） */
function Sources() {
  const s = useStore()
  const pet = usePet()!
  const src = sourcesOf(logFor(s, pet.id, today()))
  if (!src.length) return <p className="muted small hz-src-empty">還沒有鏡頭資料。到<button className="link" onClick={() => go('camera')}>鏡頭觀察</button>開始記錄；有好幾支鏡頭時，可以在那裡把它們合併成同一張熱區圖。</p>
  return (
    <div className="hz-src">
      <p className="small"><b>今天的資料來自 {src.length} 支鏡頭</b>{src.length > 1 && <span className="muted">（同一分鐘只算一次）</span>}</p>
      <ul>
        {src.map((n) => (
          <li key={n.id}>
            <span className="hz-src-n">📷 {n.name}{n.mine && <span className="tag">這台</span>}</span>
            <span className="muted small">{n.zones.length ? n.zones.map((z) => `${z.name} ${z.min} 分`).join('、') : '沒有停留'}・活動 {n.act} 分{!n.mine && n.at ? `・${hm(new Date(n.at).toISOString())} 更新` : ''}</span>
          </li>
        ))}
      </ul>
      <button className="link" onClick={() => go('camera')}>合併其他鏡頭的資料 →</button>
    </div>
  )
}

const PI_CODE = 'https://github.com/suwei0403/petlingo/tree/main/raspberrypi'

/** 鏡頭即時畫面。鏡頭斷線恢復（session 改變）或讀取失敗時重開；離開頁面就關掉，因為鏡頭最多 3 人同時看 */
function PiCamera({ ip, session }: { ip: string; session: number }) {
  const img = useRef<HTMLImageElement>(null)
  const [retry, setRetry] = useState(0)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    const el = img.current!
    setFailed(false)
    el.src = `http://${ip}/stream`
    return () => el.removeAttribute('src')
  }, [ip, session, retry])
  useEffect(() => {
    if (!failed) return
    const t = setTimeout(() => setRetry((n) => n + 1), 5000)
    return () => clearTimeout(t)
  }, [failed])
  return (
    <>
      <img ref={img} alt="鏡頭即時畫面" onError={() => setFailed(true)} style={{ width: '100%', aspectRatio: '4 / 3', objectFit: 'contain', borderRadius: 8, display: failed ? 'none' : 'block' }} />
      {failed && <p className="muted small">暫時看不到鏡頭畫面（最多 3 個裝置同時看），5 秒後重試。</p>}
    </>
  )
}

function PiFood() {
  const p = usePi()
  const [percent, setPercent] = useState(String(p.lowPercent))
  const [full, setFull] = useState(p.full === null ? '' : String(p.full))
  const [msg, setMsg] = useState('')
  const save = async () => {
    const pct = Number(percent), f = full.trim() ? Number(full) : null
    if (!(pct >= 1 && pct <= 95) || (f !== null && !(f >= 1))) { setMsg('比例要在 1 到 95 之間，滿碗重量要大於 0'); return }
    setMsg(await piSettings(pct, f))
  }
  useEffect(() => setPercent(String(p.lowPercent)), [p.lowPercent])
  useEffect(() => setFull(p.full === null ? '' : String(p.full)), [p.full])
  return (
    <>
      {p.bowl !== null && <p className={p.bowlLow ? 'flag' : ''}>🥣 碗裡剩 {Math.round(p.bowl)} g{p.bowlFull ? `（滿碗 ${Math.round(p.bowlFull)} g）` : ''}{p.bowlLow && '，快吃完了，該補飼料了'}</p>}
      <details>
        <summary className="small">食物提醒設定</summary>
        <div className="row wrap">
          <label className="small">剩滿碗的 <input type="number" min={1} max={95} value={percent} onChange={(e) => setPercent(e.target.value)} /> % 時提醒</label>
          <label className="small">滿碗重量（g）<input type="number" min={1} placeholder="自動" value={full} onChange={(e) => setFull(e.target.value)} /></label>
          <button className="btn ghost" onClick={save}>儲存</button>
          {msg && <span className="muted small">{msg}</span>}
        </div>
        <p className="muted small">滿碗重量留空時，用秤量過最重的一次。</p>
      </details>
    </>
  )
}

function PiPanel() {
  const p = usePi()
  const pet = usePet()!
  const [url, setUrl] = useState(savedPiUrl)
  const [cmdMsg, setCmdMsg] = useState('')
  const on = p.state === 'connected'
  const busy = p.state === 'connecting'
  const https = blockedByHttps(normalizePiUrl(url) || 'http:')
  const cmd = async (c: string) => setCmdMsg(await piCmd(c))
  // 網頁是 Pi 自己提供的：打開就自動連上這台 Pi
  useEffect(() => { if (servedByPi() && p.state === 'idle') connectPi(location.origin) }, []) // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <Section title="🍓 Raspberry Pi 連線" right={<span className={'usb-dot stat ' + p.state}>{on ? `連線中・已收 ${p.count} 筆` : busy ? '連線中…' : '未連線'}</span>}>
      <p className="muted small">Arduino 用 USB 接在 Raspberry Pi 上，Pi 負責收集資料；這裡每 2 秒向 Pi 讀新資料，格式和 ESP32 相同。沒寫寵物名字的資料會記在目前選的 <b>{pet.emoji}{pet.name}</b>。</p>
      {https && !on && <p className="flag small">這個網站是 https，瀏覽器不讓它連 Pi（http）。請在同一個 Wi-Fi 的手機／電腦打開 <b>Pi 提供的網頁 http://&lt;Pi 的 IP&gt;:8080/</b>，或用電腦上的本機版。</p>}
      <div className="row">
        <input aria-label="Pi 的位址" placeholder="Pi 的 IP，例如 192.168.1.23" value={url} disabled={on || busy || servedByPi()} onChange={(e) => setUrl(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !on) connectPi(url) }} />
        {!on ? <button className="btn" disabled={busy} onClick={() => connectPi(url)}>連接 Pi</button> : <button className="btn ghost" onClick={() => disconnectPi()}>中斷連線</button>}
      </div>
      {p.message && <p className={'small ' + (p.state === 'error' ? 'flag' : 'muted')}>{p.message}</p>}
      {on && (p.level !== null || p.approaches > 0) && (
        <p className="small">{p.level !== null && <span className={p.low ? 'flag' : ''}>💧 水位 {Math.round(p.level)}%{p.low ? '（快沒水了）' : ''}</span>}{p.level !== null && p.approaches > 0 && '・'}{p.approaches > 0 && <span>靠近碗 {p.approaches} 次</span>}<span className="muted">（收到的量測紀錄在上方 USB 區）</span></p>
      )}
      {on && p.camera && <PiCamera ip={p.camera} session={p.cameraSession} />}
      {on && !p.camera && <p className="muted small">還沒找到鏡頭，Pi 會一直自動尋找。</p>}
      {on && <PiFood />}
      {on && (
        <div className="row wrap">
          <button className="btn ghost" onClick={() => cmd('TEASE')}>🪶 逗貓棒</button>
          <button className="btn ghost" onClick={() => cmd('TARE')}>⚖️ 秤歸零</button>
          <button className="btn ghost" onClick={() => cmd('STATUS')}>📋 回報狀態</button>
          {cmdMsg && <span className="muted small">{cmdMsg}</span>}
        </div>
      )}
      <details className="mt">
        <summary className="small">怎麼安裝 Pi 的程式？</summary>
        <pre className="code">{`git clone https://github.com/suwei0403/petlingo.git
cd petlingo/raspberrypi
sh install.sh            # 裝好、下載網頁、設定開機自動執行
sudo reboot              # 第一次要重開機一次
# 還沒接 Arduino 想先試：sh install.sh --fake`}</pre>
        <p className="muted small">之後手機在同一個 Wi-Fi 打開 http://&lt;Pi 的 IP&gt;:8080/ 就是 PetLingo，這一區會自動連上這台 Pi。程式與接線說明：<a href={PI_CODE} target="_blank" rel="noreferrer">GitHub 上的 raspberrypi 資料夾</a>、<a href="https://github.com/suwei0403/petlingo/tree/main/arduino" target="_blank" rel="noreferrer">arduino 資料夾</a>。</p>
      </details>
    </Section>
  )
}

function UsbPanel() {
  const u = useSerial()
  const s = useStore()
  const pet = usePet()!
  const ok = serialSupported()
  const on = u.state === 'connected'
  return (
    <Section title="🔌 ESP32 USB 連線" right={<span className={'usb-dot stat ' + u.state}>{on ? `連線中・已收 ${u.count} 筆` : u.state === 'connecting' ? '連線中…' : '未連線'}</span>}>
      {!ok ? (
        <p className="flag">這個瀏覽器不支援 USB 連線。請在電腦上用 Chrome 或 Edge 開啟（手機、iPad、Safari、Firefox 都不支援）。</p>
      ) : (
        <>
          <p className="muted small">用 USB 線把 ESP32 接到電腦 → 按「連接 ESP32」→ 選擇序列埠（通常叫 USB JTAG/serial 或 COMx）。沒寫寵物名字的資料會記在目前選的 <b>{pet.emoji}{pet.name}</b>。</p>
          <div className="row">
            {!on ? <button className="btn" disabled={u.state === 'connecting'} onClick={() => connect()}>連接 ESP32</button> : <button className="btn ghost" onClick={() => disconnect()}>中斷連線</button>}
            <span className={'small ' + (u.state === 'error' ? 'flag' : 'muted')}>{u.message}</span>
          </div>
          {on && <DeviceCard device={u.device} errors={u.errors} appPets={s.pets.map((p) => p.name)} />}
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
可加 "pet":"蒟蒻" 指定寵物；"flags":["bowl_moved"] 會變成「待確認」
{"kind":"hello","fw":"2.0","mode":"real","sensors":{...},"pets":[...]}
{"kind":"refill","bowl":"food","value":120}   加飼料（不算吃）
{"kind":"error","sensor":"tof","message":"沒偵測到"}`}</pre>
        <p className="muted small">範例程式在專案資料夾 esp32/PetLingo_Scale/PetLingo_Scale.ino。不是 JSON 的行（除錯訊息）會自動略過。</p>
      </details>
    </Section>
  )
}

function DeviceCard({ device, errors, appPets }: { device: ReturnType<typeof useSerial>['device']; errors: ReturnType<typeof useSerial>['errors']; appPets: string[] }) {
  if (!device && !errors.length) return <p className="muted small dev-wait">還沒收到裝置資訊（韌體 v2 開機時會送；舊版韌體不影響量測）。</p>
  const unknown = device ? device.pets.filter((n) => !appPets.includes(n)) : []
  return (
    <div className="dev-card" role="status" aria-label="ESP32 裝置狀態">
      {device && (
        <>
          <div className="dev-row">
            <b>韌體 {device.fw}</b>
            <span className={'dev-mode ' + (device.mode === 'real' ? 'real' : 'demo')}>{modeName(device.mode)}</span>
            <span className="muted small">{hm(device.at)} 更新</span>
          </div>
          <div className="dev-row dev-sensors" aria-label="感測器">
            {SENSORS.map((k) => {
              const have = device.sensors[k]
              return <span key={k} className={'dev-sn ' + (have ? 'ok' : 'miss')}>{have ? '✓' : '✗'} {sensorName(k)}</span>
            })}
          </div>
          <div className="dev-row small">
            <span className="muted">韌體登記的寵物：</span>
            {device.pets.length ? device.pets.map((n) => <span key={n} className={'dev-pet' + (unknown.includes(n) ? ' miss' : '')}>{n}</span>) : <span className="muted">（沒有）</span>}
          </div>
          {unknown.length > 0 && <p className="dev-hint small">App 裡沒有叫「{unknown.join('」「')}」的寵物，這些資料會被略過。名字要一模一樣，可到「設定」修改寵物名字或韌體的名字。</p>}
        </>
      )}
      {errors.length > 0 && (
        <ul className="dev-errs small">
          {errors.map((e, i) => <li key={i}><span className="muted">{e.t}</span> ⚠️ {sensorName(e.sensor) || '裝置'}：{e.message}</li>)}
        </ul>
      )}
    </div>
  )
}
