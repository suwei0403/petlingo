import { useEffect, useRef, useState } from 'react'
import { go } from '../App'
import { askAI, useAiMode } from '../ai'
import { camSet, camSupported, clearBackground, getStream, setBackground, setPoseOn, setPrefill, snapshot, startCam, stopCam, useCam, videoEl } from '../camera'
import { CAT_SIGNALS, DOG_SIGNALS, FGS_ITEMS } from '../kb'
import { annotate, describePose, drawPose, loadPose, poseForAI, runPose, type PoseResult } from '../pose'
import { setState, today, uid, useStore } from '../store'
import { Section } from '../ui'
import MergePanel from '../components/MergePanel'

interface Vision { seen: string; behavior?: string; signals: string[]; fgs: number[]; note: string }
/** 一張要給 AI 看的畫面：原圖（給 AI）、畫了骨架的圖（給人看）、骨架文字 */
interface Frame { raw: string; view: string; pose: string; poseAI: string }

const loadImg = (src: string) => new Promise<HTMLImageElement>((ok, bad) => { const i = new Image(); i.onload = () => ok(i); i.onerror = bad; i.src = src })
/** 縮成長邊 800 的 JPEG */
function shrink(img: HTMLImageElement, max = 800) {
  const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight))
  const c = document.createElement('canvas')
  c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k)
  c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height)
  return c.toDataURL('image/jpeg', 0.85)
}

export default function Camera() {
  const s = useStore()
  const c = useCam()
  const ai = useAiMode()
  const ref = useRef<HTMLVideoElement>(null)
  const overlay = useRef<HTMLCanvasElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const [frames, setFrames] = useState<Frame[]>([])
  const [vis, setVis] = useState<Vision | null>(null)
  const [busy, setBusy] = useState('')
  const [msg, setMsg] = useState('')
  const pet = s.pets.find((p) => p.id === c.petId) ?? s.pets.find((p) => p.id === s.activePet) ?? s.pets[0]
  const todayPose = s.days.find((d) => d.petId === pet?.id && d.date === today())?.pose

  useEffect(() => {
    const v = ref.current
    if (v) { v.srcObject = c.running ? getStream() : null; if (c.running) v.play().catch(() => {}) }
  }, [c.running, c.deviceId, c.facing])

  // 在影片上畫骨架（影片是 object-fit: cover，要用同樣的縮放與裁切）
  useEffect(() => {
    const cv = overlay.current
    if (!cv) return
    const w = cv.clientWidth, h = cv.clientHeight
    cv.width = w; cv.height = h
    const x = cv.getContext('2d')!
    x.clearRect(0, 0, w, h)
    if (!c.last || c.pose !== 'on' || !c.vw) return
    const k = Math.max(w / c.vw, h / c.vh)
    drawPose(x, c.last, k, (w - c.vw * k) / 2, (h - c.vh * k) / 2)
  }, [c.last, c.pose, c.vw, c.vh])

  const reset = () => { setVis(null); setMsg('') }

  /** 目前畫面 → 一張 Frame（骨架開著就順便標上） */
  const grab = async (): Promise<Frame | null> => {
    const raw = snapshot()
    if (!raw) return null
    let r: PoseResult | null = c.pose === 'on' ? c.last : null
    if (c.pose === 'on') { const v = videoEl(); try { r = await runPose(v, v.videoWidth, v.videoHeight) } catch { /* 用上一筆 */ } }
    const v = videoEl()
    return { raw, view: c.pose === 'on' ? annotate(v, v.videoWidth, v.videoHeight, r) : raw, pose: c.pose === 'on' ? describePose(r) : '', poseAI: c.pose === 'on' && r ? describePose(r) + ' 關鍵點：' + poseForAI(r, v.videoWidth, v.videoHeight) : '' }
  }
  const take = async () => { const f = await grab(); if (f) { setFrames([f]); reset() } }
  /** 連拍 4 張、間隔 2 秒，讓 AI 看得出「動作」 */
  const burst = async () => {
    reset(); setFrames([])
    const got: Frame[] = []
    for (let i = 0; i < 4; i++) {
      setBusy(`連拍中… ${i + 1}/4`)
      const f = await grab()
      if (f) { got.push(f); setFrames([...got]) }
      if (i < 3) await new Promise((r) => setTimeout(r, 2000))
    }
    setBusy('')
  }
  /** 上傳照片：沒有鏡頭也能試骨架點與 AI 看圖 */
  const upload = async (file: File | undefined) => {
    if (!file) return
    reset(); setFrames([])
    setBusy('讀取照片…')
    try {
      const img = await loadImg(URL.createObjectURL(file))
      const raw = shrink(img)
      const small = await loadImg(raw)
      setBusy('載入骨架點模型…（第一次約 58 MB）')
      await loadPose()
      setBusy('找骨架點…')
      const r = await runPose(small, small.naturalWidth, small.naturalHeight)
      setFrames([{ raw, view: annotate(small, small.naturalWidth, small.naturalHeight, r), pose: describePose(r), poseAI: r ? describePose(r) + ' 關鍵點：' + poseForAI(r, small.naturalWidth, small.naturalHeight) : '' }])
    } catch (e) {
      setMsg('照片分析失敗：' + (e instanceof Error ? e.message.slice(0, 80) : '未知錯誤'))
    }
    setBusy('')
  }

  const analyze = async () => {
    if (!frames.length || !pet) return
    setBusy('AI 觀察中…'); setMsg('')
    const r = await askAI<Vision>({
      task: 'vision', images: frames.map((f) => f.raw), pose: frames.map((f) => f.poseAI),
      species: pet.species === 'cat' ? '貓' : '狗', petName: pet.name, allowed: pet.species === 'cat' ? CAT_SIGNALS : DOG_SIGNALS,
    }, 90000)
    setBusy('')
    if (r) setVis(r)
    else setMsg('目前無法使用 AI 看照片（網頁版請到「設定」輸入 AI 通行碼；電腦版要設定金鑰）。可以帶著照片到毛語解碼，自己對照評分。')
  }
  const shot = frames[frames.length - 1]
  const toDecode = (withAi: boolean) => {
    if (!shot) return
    if (pet && pet.id !== s.activePet) setState((x) => ({ ...x, activePet: pet.id }))
    const poseNote = shot.pose ? `骨架點：${shot.pose}` : ''
    setPrefill(withAi && vis
      ? { photo: shot.view, seen: vis.seen, signals: vis.signals, fgs: vis.fgs.map((v) => (v >= 0 ? v : null)), note: [`鏡頭觀察：${vis.seen}`, vis.behavior ? `動作：${vis.behavior}` : '', poseNote].filter(Boolean).join('\n'), by: 'ai' }
      : { photo: shot.view, note: poseNote, by: 'manual' })
    go('decode')
  }
  const toPassport = () => {
    if (!shot || !pet) return
    setState((x) => ({ ...x, records: [...x.records, { id: uid(), petId: pet.id, date: today(), type: '照片', title: '鏡頭快照', detail: [vis?.seen, shot.pose].filter(Boolean).join(' '), photo: shot.view }] }))
    setMsg('已存到健康護照。')
  }

  if (!s.pets.length) return <div><div className="empty">請先到「設定」新增毛孩，或在首頁載入示範資料。也可以直接合併其他鏡頭的資料（會一起帶入毛孩）。</div><MergePanel /></div>
  const marks = c.marks.slice(-60)
  const L = c.last
  return (
    <div className="grid2 camp">
      <div>
        <Section title="📷 鏡頭觀察" right={<span className={'usb-dot stat ' + (c.running ? (c.recording ? 'rec' : 'connected') : '')}>{c.running ? (c.recording ? '● 記錄中' : '預覽中') : '未開啟'}</span>}>
          {!camSupported() && <p className="flag">這個瀏覽器不能使用鏡頭。</p>}
          <div className={'cam' + (c.running ? ' live' : '')}>
            <video ref={ref} muted playsInline className={c.running ? '' : 'off'} />
            <canvas ref={overlay} className="cam-pose" />
            {!c.running && <div className="cam-off"><span className="cam-off-ico" aria-hidden="true">📷</span><span>把手機或筆電鏡頭對著毛孩常待的地方<br />（床底、跳台、餐碗旁）</span></div>}
            {c.running && c.recording && <span className="cam-rec" aria-hidden="true">記錄中</span>}
            {c.running && <div className="cam-meter"><span>動靜 {c.motion}%</span>{c.hasBg && <span>在場 {c.presence}%</span>}{c.pose === 'on' && <span>{L ? `${L.label}・${L.m.headLow ? '低頭' : '頭沒有低'}` : '找不到貓狗'}</span>}</div>}
          </div>
          <div className="cam-ctl">
            {!c.running ? <button className="btn" onClick={() => startCam()}>開啟鏡頭</button> : <button className="btn ghost" onClick={stopCam}>關閉鏡頭</button>}
            {c.devices.length > 1 && (
              <select className="cam-dev" value={c.deviceId} onChange={(e) => { camSet({ deviceId: e.target.value }); if (c.running) startCam() }}>
                <option value="">預設鏡頭</option>
                {c.devices.map((d) => <option key={d.id} value={d.id}>{d.label}</option>)}
              </select>
            )}
            {c.devices.length <= 1 && c.running && <button className="btn sm ghost" onClick={() => { camSet({ facing: c.facing === 'user' ? 'environment' : 'user' }); startCam() }}>切換前後鏡頭</button>}
            <span className="cam-shoot">
              <button className="btn accent" disabled={!c.running || !!busy} onClick={take}>📸 拍一張</button>
              <button className="btn accent" disabled={!c.running || !!busy} onClick={burst}>🎞️ 連拍 4 張</button>
            </span>
          </div>
          {c.error && <p className="flag small">{c.error}</p>}
        </Section>

        <Section title="🦴 骨架點偵測" right={<span className={'usb-dot stat ' + (c.pose === 'on' ? 'connected' : c.pose === 'error' ? 'error' : c.pose === 'loading' ? 'loading' : '')}>{{ off: '未開啟', loading: '模型載入中…', on: '偵測中', error: '載入失敗' }[c.pose]}</span>}>
          <p className="muted small">在這台裝置上用動物姿勢模型（AP-10K，17 個關鍵點：眼、鼻、頸、尾巴根部、四肢）找出毛孩的骨架，換算「頭有沒有低於肩膀」與「有沒有來回走動」。影像不會上傳。第一次開啟要下載約 58 MB 的模型。</p>
          <div className="row wrap">
            {c.pose === 'off' || c.pose === 'error'
              ? <button className="btn" onClick={() => setPoseOn(true)}>開啟骨架點</button>
              : <button className="btn ghost" disabled={c.pose === 'loading'} onClick={() => setPoseOn(false)}>關閉骨架點</button>}
            {c.pose === 'on' && !c.running && <span className="small muted">請開啟鏡頭，或在右邊上傳照片試試看。</span>}
          </div>
          {c.poseErr && <p className="flag small">{c.poseErr}</p>}
          {c.pose === 'on' && c.running && (
            <div className="pose-live">
              <span>{L ? `${L.label}（${Math.round(L.boxScore * 100)}%）・關鍵點 ${L.m.visible}/17` : '畫面中找不到貓狗'}</span>
              <span>頭的高度：{!L || L.m.headDrop === null ? '看不清楚' : L.m.headLow ? '低於肩膀' : '沒有低於肩膀'}</span>
              <span>這一分鐘：看得到 {c.pm.seen} 秒、低頭 {c.pm.low} 秒</span>
              {L && <span className="muted">每次約 {L.ms} 毫秒</span>}
            </div>
          )}
          <p className="muted small rules">規則（開始記錄時）：一分鐘內看得到毛孩 10 秒以上才算；低頭 20 秒以上 → 低頭 +1 分鐘；鏡頭區域是餐碗且低頭 15 秒以上 → 進食姿勢 +1 分鐘；來回折返 2 次以上、走超過身體長度 4 倍 → 徘徊 +1 分鐘。側面拍、光線充足最準；模型可能認錯，只當輔助觀察。</p>
          {(todayPose || c.recording) && <p className="ok-msg small cm-sum">今天累計：看得到 {todayPose?.seen ?? 0} 分鐘・低頭 {todayPose?.lowHead ?? 0} 分鐘・進食姿勢 {todayPose?.eat ?? 0} 分鐘・徘徊 {todayPose?.pacing ?? 0} 分鐘</p>}
        </Section>

        <Section title="⏱️ 自動記錄成「看見變化」的資料">
          <div className="cm-form">
            <label className="cm-f"><span>毛孩</span>
              <select value={pet?.id} onChange={(e) => camSet({ petId: e.target.value })}>{s.pets.map((p) => <option key={p.id} value={p.id}>{p.emoji} {p.name}</option>)}</select>
            </label>
            <label className="cm-f"><span>鏡頭拍的區域</span>
              <select value={c.zone || s.zones[0]?.name} onChange={(e) => camSet({ zone: e.target.value })}>{s.zones.map((z) => <option key={z.name}>{z.name}</option>)}</select>
            </label>
            <div className="cm-f wide"><span>背景照</span>
              <div className="cm-bg">
                {!c.hasBg ? <button className="btn sm ghost" disabled={!c.running} onClick={setBackground}>毛孩不在畫面時，按這裡拍背景</button> : <><span className="small ok-msg">✓ 已設定</span><button className="link" onClick={clearBackground}>重拍</button></>}
              </div>
            </div>
            <label className="cm-f wide"><span>動靜靈敏度</span>
              <span className="cm-range">
                <input type="range" min={1} max={5} value={c.sensitivity} onChange={(e) => camSet({ sensitivity: Number(e.target.value) })} />
                <b className="small">{['', '很低', '低', '中', '高', '很高'][c.sensitivity]}</b>
              </span>
            </label>
          </div>
          <label className={'cm-go' + (c.recording ? ' on' : '')}><input type="checkbox" checked={c.recording} disabled={!c.running} onChange={(e) => camSet({ recording: e.target.checked, zone: c.zone || s.zones[0]?.name })} /> <b>開始記錄</b>（每滿 1 分鐘結算一次）</label>
          <p className="muted small">規則：一分鐘內有動靜 10 秒以上 → 活動 +1 分鐘；和背景照不同 30 秒以上 → 「{c.zone || s.zones[0]?.name}」停留 +1 分鐘。沒有背景照時，只能用「有動靜」代替在場，睡著不動就算不到，建議先拍背景照。</p>
          {c.recording && <p className="ok-msg small cm-sum">這次已記錄：活動 +{c.added.activity} 分鐘、{c.zone} 停留 +{c.added.zone} 分鐘{c.pose === 'on' && `、低頭 +${c.poseAdded.low}、進食姿勢 +${c.poseAdded.eat}、徘徊 +${c.poseAdded.pacing}`}</p>}
          <div className="timeline-bar" title="最近 60 分鐘：深色＝有動靜、淺色＝在場但沒動、黃點＝低頭、紅點＝徘徊">
            {marks.map((m, i) => <i key={i} className={(m.moving ? 'mv' : m.present ? 'pr' : '') + (m.pacing ? ' pc' : m.low ? ' lw' : '')} title={`${m.t} ${m.moving ? '有動靜' : m.present ? '在場' : '沒有'}${m.low ? '・低頭' : ''}${m.pacing ? '・徘徊' : ''}`} />)}
            {!marks.length && <span className="muted small">開啟鏡頭 1 分鐘後開始出現</span>}
          </div>
          <div className="tl-legend small muted" aria-hidden="true"><span><i className="mv" />有動靜</span><span><i className="pr" />在場沒動</span><span><i className="lw" />低頭</span><span><i className="pc" />徘徊</span><span className="grow" /><span>最近 60 分鐘 →</span></div>
          <p className="muted small">鏡頭在背景持續運作，切到其他頁面也會繼續記錄；手機請保持螢幕開著並接上電源。</p>
        </Section>
      </div>

      <div>
        <Section title="🖼️ 快照判讀（AI 看圖）">
          {!frames.length && <p className="muted">開啟鏡頭後按「📸 拍一張」或「🎞️ 連拍 4 張」（間隔 2 秒，AI 才看得出動作）；沒有鏡頭也可以上傳一張毛孩照片。開著骨架點時，照片會標上骨架，骨架數據也會一起給 AI 參考。</p>}
          <div className="row wrap">
            <button className="btn sm ghost" disabled={!!busy} onClick={() => fileRef.current?.click()}>🖼️ 上傳照片分析</button>
            <input ref={fileRef} type="file" accept="image/*" hidden onChange={(e) => { upload(e.target.files?.[0]); e.target.value = '' }} />
            {busy && <span className="small muted cm-busy" role="status">{busy}</span>}
          </div>
          {frames.length === 1 && <img src={frames[0].view} className="shot" alt="快照" />}
          {frames.length > 1 && <div className="burst">{frames.map((f, i) => <figure key={i}><img src={f.view} alt={`第 ${i + 1} 張`} /><figcaption>第 {i * 2} 秒</figcaption></figure>)}</div>}
          {frames.some((f) => f.pose) && <p className="small"><b>骨架點：</b>{frames[frames.length - 1].pose}</p>}
          {frames.length > 0 && !busy && (
            <div className="row wrap cm-acts">
              <button className="btn" onClick={analyze}>🤖 AI 看{frames.length > 1 ? '連拍' : '照片'}整理線索</button>
              <button className="btn ghost" onClick={() => toDecode(false)}>帶照片去解碼（自己評分）</button>
              <button className="btn sm ghost" onClick={toPassport}>存到健康護照</button>
            </div>
          )}
          {ai === 'local' && frames.length > 0 && !vis && <p className="muted small">AI 看圖需要 Claude：網頁版請到「設定」輸入 AI 通行碼，電腦版要設定金鑰；沒有的話請用「自己評分」。骨架點不需要。</p>}
          {msg && <p className="small">{msg}</p>}
          {vis && (
            <div className="vis">
              <p><b>看得到的：</b>{vis.seen}</p>
              {vis.behavior && <p><b>{frames.length > 1 ? '這幾秒的動作' : '當下姿勢'}：</b>{vis.behavior}</p>}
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
        <MergePanel />
      </div>
    </div>
  )
}
