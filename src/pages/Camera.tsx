import { useEffect, useRef, useState } from 'react'
import { go } from '../App'
import { askAI, useAiMode } from '../ai'
import { camSet, camSupported, clearBackground, getStream, setBackground, setPrefill, snapshot, startCam, stopCam, useCam } from '../camera'
import { CAT_SIGNALS, DOG_SIGNALS, FGS_ITEMS } from '../kb'
import { setState, today, uid, useStore } from '../store'
import { Section } from '../ui'

interface Vision { seen: string; signals: string[]; fgs: number[]; note: string }

export default function Camera() {
  const s = useStore()
  const c = useCam()
  const ai = useAiMode()
  const ref = useRef<HTMLVideoElement>(null)
  const [shot, setShot] = useState<string | null>(null)
  const [vis, setVis] = useState<Vision | null>(null)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')
  const pet = s.pets.find((p) => p.id === c.petId) ?? s.pets.find((p) => p.id === s.activePet) ?? s.pets[0]

  useEffect(() => {
    const v = ref.current
    if (v) { v.srcObject = c.running ? getStream() : null; if (c.running) v.play().catch(() => {}) }
  }, [c.running, c.deviceId, c.facing])

  const take = () => { const p = snapshot(); if (p) { setShot(p); setVis(null); setMsg('') } }
  const analyze = async () => {
    if (!shot || !pet) return
    setBusy(true); setMsg('')
    const r = await askAI<Vision>({ task: 'vision', image: shot, species: pet.species === 'cat' ? '貓' : '狗', petName: pet.name, allowed: pet.species === 'cat' ? CAT_SIGNALS : DOG_SIGNALS })
    setBusy(false)
    if (r) setVis(r)
    else setMsg('目前無法使用 AI 看照片（網頁版沒有伺服器，或電腦版沒有設定金鑰）。可以帶著照片到毛語解碼，自己對照評分。')
  }
  const toDecode = (withAi: boolean) => {
    if (!shot) return
    if (pet && pet.id !== s.activePet) setState((x) => ({ ...x, activePet: pet.id }))
    setPrefill(withAi && vis
      ? { photo: shot, seen: vis.seen, signals: vis.signals, fgs: vis.fgs.map((v) => (v >= 0 ? v : null)), note: `鏡頭觀察：${vis.seen}`, by: 'ai' }
      : { photo: shot, by: 'manual' })
    go('decode')
  }
  const toPassport = () => {
    if (!shot || !pet) return
    setState((x) => ({ ...x, records: [...x.records, { id: uid(), petId: pet.id, date: today(), type: '照片', title: '鏡頭快照', detail: vis?.seen ?? '', photo: shot }] }))
    setMsg('已存到健康護照。')
  }

  if (!s.pets.length) return <div className="empty">請先到「設定」新增毛孩，或在首頁載入示範資料。</div>
  const marks = c.marks.slice(-60)
  return (
    <div className="grid2">
      <div>
        <Section title="📷 鏡頭觀察" right={<span className={'usb-dot ' + (c.running ? 'connected' : '')}>{c.running ? (c.recording ? '● 記錄中' : '預覽中') : '未開啟'}</span>}>
          {!camSupported() && <p className="flag">這個瀏覽器不能使用鏡頭。</p>}
          <div className="cam">
            <video ref={ref} muted playsInline className={c.running ? '' : 'off'} />
            {!c.running && <div className="cam-off">把手機或筆電鏡頭對著毛孩常待的地方<br />（床底、跳台、餐碗旁）</div>}
            {c.running && <div className="cam-meter"><span>動靜 {c.motion}%</span>{c.hasBg && <span>在場 {c.presence}%</span>}</div>}
          </div>
          <div className="row wrap">
            {!c.running ? <button className="btn" onClick={() => startCam()}>開啟鏡頭</button> : <button className="btn ghost" onClick={stopCam}>關閉鏡頭</button>}
            {c.devices.length > 1 && (
              <select style={{ width: 'auto' }} value={c.deviceId} onChange={(e) => { camSet({ deviceId: e.target.value }); if (c.running) startCam() }}>
                <option value="">預設鏡頭</option>
                {c.devices.map((d) => <option key={d.id} value={d.id}>{d.label}</option>)}
              </select>
            )}
            {c.devices.length <= 1 && c.running && <button className="btn sm ghost" onClick={() => { camSet({ facing: c.facing === 'user' ? 'environment' : 'user' }); startCam() }}>切換前後鏡頭</button>}
            <button className="btn accent" disabled={!c.running} onClick={take}>📸 拍一張</button>
          </div>
          {c.error && <p className="flag small">{c.error}</p>}
        </Section>

        <Section title="⏱️ 自動記錄成「看見變化」的資料">
          <div className="row wrap">
            <span className="small">毛孩</span>
            <select style={{ width: 'auto' }} value={pet?.id} onChange={(e) => camSet({ petId: e.target.value })}>{s.pets.map((p) => <option key={p.id} value={p.id}>{p.emoji} {p.name}</option>)}</select>
            <span className="small">鏡頭拍的區域</span>
            <select style={{ width: 'auto' }} value={c.zone || s.zones[0]?.name} onChange={(e) => camSet({ zone: e.target.value })}>{s.zones.map((z) => <option key={z.name}>{z.name}</option>)}</select>
          </div>
          <div className="row wrap">
            <span className="small">背景照</span>
            {!c.hasBg ? <button className="btn sm ghost" disabled={!c.running} onClick={setBackground}>毛孩不在畫面時，按這裡拍背景</button> : <><span className="small ok-msg">✓ 已設定</span><button className="link" onClick={clearBackground}>重拍</button></>}
          </div>
          <div className="row">
            <span className="small nowrap">動靜靈敏度</span>
            <input type="range" min={1} max={5} value={c.sensitivity} onChange={(e) => camSet({ sensitivity: Number(e.target.value) })} />
            <span className="small">{['', '很低', '低', '中', '高', '很高'][c.sensitivity]}</span>
          </div>
          <label className="row"><input type="checkbox" checked={c.recording} disabled={!c.running} onChange={(e) => camSet({ recording: e.target.checked, zone: c.zone || s.zones[0]?.name })} /> <b>開始記錄</b>（每滿 1 分鐘結算一次）</label>
          <p className="muted small">規則：一分鐘內有動靜 10 秒以上 → 活動 +1 分鐘；和背景照不同 30 秒以上 → 「{c.zone || s.zones[0]?.name}」停留 +1 分鐘。沒有背景照時，只能用「有動靜」代替在場，睡著不動就算不到，建議先拍背景照。</p>
          {c.recording && <p className="ok-msg small">這次已記錄：活動 +{c.added.activity} 分鐘、{c.zone} 停留 +{c.added.zone} 分鐘</p>}
          <div className="timeline-bar" title="最近 60 分鐘：深色＝有動靜、淺色＝在場但沒動">
            {marks.map((m, i) => <i key={i} className={m.moving ? 'mv' : m.present ? 'pr' : ''} title={`${m.t} ${m.moving ? '有動靜' : m.present ? '在場' : '沒有'}`} />)}
            {!marks.length && <span className="muted small">開啟鏡頭 1 分鐘後開始出現</span>}
          </div>
          <p className="muted small">鏡頭在背景持續運作，切到其他頁面也會繼續記錄；手機請保持螢幕開著並接上電源。</p>
        </Section>
      </div>

      <div>
        <Section title="🖼️ 快照判讀">
          {!shot && <p className="muted">開啟鏡頭後按「📸 拍一張」。可以讓 AI 先整理照片中看得到的姿勢與表情，再帶到毛語解碼由你確認。</p>}
          {shot && <img src={shot} className="shot" alt="快照" />}
          {shot && (
            <div className="row wrap">
              <button className="btn" disabled={busy} onClick={analyze}>{busy ? 'AI 觀察中…' : '🤖 AI 看照片整理線索'}</button>
              <button className="btn ghost" onClick={() => toDecode(false)}>帶照片去解碼（自己評分）</button>
              <button className="btn sm ghost" onClick={toPassport}>存到健康護照</button>
            </div>
          )}
          {ai === 'local' && shot && !vis && <p className="muted small">AI 看照片需要電腦版＋Claude 金鑰；網頁版請用「自己評分」。</p>}
          {msg && <p className="small">{msg}</p>}
          {vis && (
            <div className="vis">
              <p><b>看得到的：</b>{vis.seen}</p>
              <p><b>可能相關的訊號：</b>{vis.signals.length ? vis.signals.join('、') : '照片中沒有明確看到'}</p>
              {pet?.species === 'cat' && (
                <p><b>FGS 初步評分：</b>{vis.fgs.some((v) => v >= 0) ? FGS_ITEMS.map((it, i) => `${it.name} ${vis.fgs[i] >= 0 ? vis.fgs[i] : '看不清'}`).join('、') : '看不清楚臉部，無法評分'}</p>
              )}
              <p className="muted small">{vis.note}</p>
              <button className="btn accent" onClick={() => toDecode(true)}>帶到毛語解碼確認 →</button>
              <p className="disclaimer">AI 只整理照片看得到的線索，不做判斷；到毛語解碼可以修改，最後由你確認。</p>
            </div>
          )}
        </Section>
      </div>
    </div>
  )
}
