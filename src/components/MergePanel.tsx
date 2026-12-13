// 多鏡頭合併：把其他手機／筆電鏡頭節點的資料拼進同一張毛孩生活熱區圖（不經過伺服器）。
// 傳法三選一：掃 QR Code（打開連結就合併）、傳檔案、貼上連結文字。
import { useEffect, useRef, useState } from 'react'
import QRCode from 'qrcode'
import { go } from '../App'
import { lanOrigins } from '../ai'
import { applyMerge, buildBundle, bundleFileName, encodeBundle, myNode, parseInput, planMerge, renameNode, type Bundle } from '../merge'
import { getState, md, replaceState, useStore } from '../store'
import { Section } from '../ui'

const RANGES = [1, 3, 7, 14] as const
/** 網址太長時 QR Code 會密到手機掃不出來：超過這個長度就請改用檔案或連結 */
const QR_MAX = 1800

const incomingCode = () => location.hash.match(/merge=([A-Za-z0-9_-]+)/)?.[1] ?? ''

export default function MergePanel() {
  const s = useStore()
  const [name, setName] = useState(myNode().name)
  const [range, setRange] = useState<(typeof RANGES)[number]>(3)
  const [out, setOut] = useState<{ b: Bundle; url: string; qr: string } | null>(null)
  const [lan, setLan] = useState<string[]>([])
  const [paste, setPaste] = useState('')
  const [pending, setPending] = useState<{ b: Bundle; via: string } | null>(null)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const boxRef = useRef<HTMLDivElement>(null)

  useEffect(() => { lanOrigins().then(setLan) }, [])
  useEffect(() => { setOut(null) }, [range])

  // 從 QR Code／連結打開：#merge=…
  useEffect(() => {
    const check = () => {
      const code = incomingCode()
      if (!code) return
      parseInput(code)
        .then((b) => { setPending({ b, via: '連結' }); /* 等換頁動畫捲回頂端之後再捲過來 */ setTimeout(() => boxRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' }), 450) })
        .catch(() => setMsg({ ok: false, text: '這個合併連結讀不出來，可能複製不完整。請對方重新產生。' }))
    }
    check()
    window.addEventListener('hashchange', check)
    return () => window.removeEventListener('hashchange', check)
  }, [])

  const mine = buildBundle(s, range)
  const myDays = mine.days.filter((d) => d.n[myNode().id]).length

  const make = async () => {
    const b = buildBundle(getState(), range)
    const code = await encodeBundle(b)
    const local = /^(localhost|127\.)/.test(location.hostname)
    const origin = local && lan[0] ? lan[0] : location.origin
    const url = `${origin}${location.pathname}#merge=${code}`
    let qr = ''
    if (url.length <= QR_MAX) { try { qr = await QRCode.toDataURL(url, { errorCorrectionLevel: 'L', margin: 1, width: 300 }) } catch { qr = '' } }
    setOut({ b, url, qr })
  }
  const download = () => {
    if (!out) return
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob([JSON.stringify(out.b)], { type: 'application/json' }))
    a.download = bundleFileName(out.b)
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 1000)
  }
  const file = out && typeof File !== 'undefined' ? new File([JSON.stringify(out.b)], bundleFileName(out.b), { type: 'application/json' }) : null
  const canShareFile = !!file && !!navigator.canShare?.({ files: [file] })
  const shareFile = () => { if (file) navigator.share({ files: [file], title: '毛語蒟蒻鏡頭資料' }).catch(() => {}) }

  const readFiles = async (fs: FileList | null) => {
    if (!fs?.length) return
    setMsg(null)
    const all: Bundle[] = []
    for (const f of Array.from(fs)) {
      if (f.size > 3_000_000) { setMsg({ ok: false, text: `「${f.name}」太大了，不是毛語蒟蒻的鏡頭資料檔。` }); return }
      try { all.push(await parseInput(await f.text())) } catch { setMsg({ ok: false, text: `「${f.name}」不是毛語蒟蒻的鏡頭資料檔。` }); return }
    }
    // 一次選很多個檔案：逐一合併（順序不影響結果）
    if (all.length === 1) setPending({ b: all[0], via: '檔案' })
    else doMerge(all)
  }
  const readPaste = async () => {
    setMsg(null)
    try { setPending({ b: await parseInput(paste), via: '貼上' }); setPaste('') } catch { setMsg({ ok: false, text: '讀不出來。請貼上完整的合併連結，或匯出的檔案內容。' }) }
  }
  const doMerge = (bs: Bundle[]) => {
    let st = getState(), act = 0, zone = 0, days = 0
    try {
      for (const b of bs) { const r = applyMerge(st, b); st = r.state; act += r.added.activity; zone += r.added.zone; days += r.days }
    } catch {
      setPending(null)
      setMsg({ ok: false, text: '合併失敗，資料格式不對。這台的資料沒有被改動。' })
      return
    }
    replaceState(st)
    setPending(null)
    const from = bs.map((b) => `「${b.from.name}」`).join('、')
    setMsg({ ok: true, text: act || zone ? `已合併${from}：${days} 天的資料，停留 +${zone} 分鐘、活動 +${act} 分鐘。重複的分鐘已自動去掉。` : `${from}的資料這台都已經有了，沒有新增（重複合併不會重複計算）。` })
    if (incomingCode()) go('camera')
  }
  const cancel = () => { setPending(null); if (incomingCode()) go('camera') }

  const plan = pending ? planMerge(s, pending.b) : null
  const isSelf = pending?.b.from.id === myNode().id

  return (
    <Section title="🔗 多鏡頭合併成一張熱區圖" className="merge" right={<span className="muted small">不經過伺服器</span>}>
      <div ref={boxRef} className="merge-anchor" aria-hidden="true" />
      <p className="muted small">每支手機或筆電拍一個區域（床底、跳台、餐碗…），資料各存在自己的瀏覽器。選一台當「主要裝置」，把其他鏡頭的資料合併過去，就是同一張生活熱區圖。同一分鐘被兩支鏡頭拍到只算一次，重複合併也不會重複計算。</p>

      {pending && plan && (
        <div className="merge-confirm" role="alertdialog" aria-labelledby="merge-q">
          <p id="merge-q"><b>要把「{plan.from.name}」的鏡頭資料合併到這台嗎？</b><span className="muted small">（來自{pending.via}）</span></p>
          {isSelf && <p className="flag small">這是這台裝置自己產生的資料，合併不會有變化。</p>}
          {!plan.nodes.length ? <p className="muted small">裡面沒有鏡頭紀錄（對方可能還沒開始記錄）。</p> : (
            <ul className="merge-nodes">
              {plan.nodes.map((n) => <li key={n.id}><b>📷 {n.name}</b>{n.id === myNode().id && <span className="tag">這台</span>}<span className="muted small">{n.zones.length ? n.zones.join('、') : '只有活動'}・{n.days} 天</span></li>)}
            </ul>
          )}
          {plan.dates.length > 0 && <p className="small muted">日期：{md(plan.dates[0])}{plan.dates.length > 1 ? ` ～ ${md(plan.dates[plan.dates.length - 1])}` : ''}</p>}
          {plan.newPets.length > 0 && <p className="small">這台沒有 {plan.newPets.map((p) => `${p.emoji}${p.name}`).join('、')}，會一起新增。</p>}
          {plan.newZones.length > 0 && <p className="small">會新增區域：{plan.newZones.map((z) => z.name).join('、')}</p>}
          <div className="row wrap">
            <button className="btn" onClick={() => doMerge([pending.b])}>合併到這台</button>
            <button className="btn ghost" onClick={cancel}>取消</button>
          </div>
        </div>
      )}
      {msg && <p className={'small merge-msg ' + (msg.ok ? 'ok-msg' : 'flag')} role="status">{msg.text}</p>}

      <div className="merge-grid">
        <div className="merge-col">
          <h4>① 這台的鏡頭資料 → 送出去</h4>
          <label className="merge-name"><span className="small">這台裝置的名字</span>
            <input value={name} maxLength={24} onChange={(e) => setName(e.target.value)} onBlur={() => { renameNode(name); setName(myNode().name) }} placeholder="例如：臥室舊手機" />
          </label>
          <div className="row wrap">
            <select aria-label="要送出幾天" value={range} onChange={(e) => setRange(Number(e.target.value) as (typeof RANGES)[number])}>
              {RANGES.map((r) => <option key={r} value={r}>{r === 1 ? '只有今天' : `最近 ${r} 天`}</option>)}
            </select>
            <button className="btn accent" disabled={!mine.days.length} onClick={make}>產生 QR Code／檔案</button>
          </div>
          <p className="muted small">{mine.days.length ? `這台有 ${myDays} 天自己記錄的鏡頭資料${mine.days.length > myDays ? `，加上之前合併進來的共 ${mine.days.length} 筆（會一起轉送）` : ''}。` : '這段期間還沒有鏡頭紀錄。開啟鏡頭、勾選「開始記錄」滿 1 分鐘後就有。'}</p>
          {out && (
            <div className="merge-out">
              {out.qr ? <img className="merge-qr" src={out.qr} alt="合併用 QR Code" width={220} height={220} /> : <p className="muted small merge-noqr">資料太多，QR Code 放不下。請改用「下載檔案」或縮短天數。</p>}
              <div className="merge-out-b">
                <p className="small">{out.qr ? <>用<b>主要裝置的相機</b>掃這個 QR Code，會打開毛語蒟蒻並詢問是否合併。</> : '把檔案傳到主要裝置（LINE、AirDrop、Email、隨身碟都可以），再按「選擇檔案」。'}</p>
                <div className="row wrap">
                  <button className="btn sm" onClick={download}>⬇️ 下載檔案</button>
                  {canShareFile && <button className="btn sm ghost" onClick={shareFile}>📤 分享檔案</button>}
                  <button className="btn sm ghost" onClick={() => navigator.clipboard?.writeText(out.url)}>複製連結</button>
                </div>
                {/^(localhost|127\.)/.test(location.hostname) && <p className="muted small">手機要掃描時，需和這台電腦連在同一個網路{lan[0] ? `（${lan[0]}）` : ''}。</p>}
              </div>
            </div>
          )}
        </div>

        <div className="merge-col">
          <h4>② 其他鏡頭的資料 → 合併進這台</h4>
          <p className="muted small">掃 QR Code 會自動跳到這裡。用檔案的話，可以一次選好幾個。</p>
          <div className="row wrap">
            <button className="btn" onClick={() => fileRef.current?.click()}>📂 選擇檔案</button>
            <input ref={fileRef} type="file" accept=".json,application/json" multiple hidden onChange={(e) => { readFiles(e.target.files); e.target.value = '' }} />
          </div>
          <label className="merge-paste"><span className="small">或貼上合併連結</span>
            <textarea rows={2} value={paste} onChange={(e) => setPaste(e.target.value)} placeholder="https://…#merge=…" />
          </label>
          <button className="btn sm ghost" disabled={!paste.trim()} onClick={readPaste}>讀取</button>
        </div>
      </div>
      <p className="muted small merge-note">只會合併鏡頭自動記錄的分鐘；手動輸入和 ESP32 USB 的資料留在原本那台。合併後所有毛孩資料仍只存在這台裝置。</p>
    </Section>
  )
}
