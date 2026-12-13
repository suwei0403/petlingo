// 分享面板：獸醫摘要與健康護照共用。
// 安全分享（加密、可設「開一次就銷毀」、可撤銷、可附照片）需要中繼伺服器；
// 連不上時退回離線限時連結（資料在網址裡，只能等到期，不含照片）。
import { useEffect, useState } from 'react'
import QRCode from 'qrcode'
import { createSecure, encodeLink, forgetIssued, refreshStatus, revokeSecure, secureAvailable, ShareError, useIssued, viewerOrigin, whyText, type Issued, type ShareKind } from '../share'

type Mode = 'secure' | 'link'
const HOURS = [[1, '1 小時'], [24, '24 小時'], [72, '3 天']] as const
const STATUS: Record<NonNullable<Issued['status']>, string> = { alive: '有效', opened: '已被開啟（已銷毀）', revoked: '已撤銷', expired: '已過期', unknown: '狀態不明' }

export function SharePanel({ kind, petName, photoCount, build, version }: {
  kind: ShareKind
  petName: string
  photoCount: number
  build: (withPhotos: boolean) => Promise<unknown> | unknown
  /** 要分享的內容改變時換一個值，舊的 QR Code 就會收起來 */
  version?: unknown
}) {
  const [avail, setAvail] = useState<Awaited<ReturnType<typeof secureAvailable>> | 'checking'>('checking')
  const [mode, setMode] = useState<Mode>('secure')
  const [hours, setHours] = useState(24)
  const [once, setOnce] = useState(true)
  const [photos, setPhotos] = useState(true)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [out, setOut] = useState<{ url: string; qr: string; mode: Mode; once: boolean; hours: number; photos: number } | null>(null)
  const all = useIssued()
  const mine = all.filter((x) => x.kind === kind)

  useEffect(() => {
    secureAvailable().then((a) => { setAvail(a); if (a !== 'ok') setMode('link') })
    refreshStatus()
  }, [])
  // 內容或設定改了，舊的結果就收起來，避免分享到過時的資料
  useEffect(() => { setOut(null); setErr('') }, [version, mode, hours, once, photos])

  const secureOk = avail === 'ok'
  const withPhotos = mode === 'secure' && photos && photoCount > 0

  const make = async () => {
    setBusy(true); setErr('')
    try {
      const data = await build(withPhotos)
      let url: string
      if (mode === 'secure') {
        url = (await createSecure(kind, data, { hours, once, petName, photos: withPhotos ? photoCount : 0 })).url
      } else {
        url = `${await viewerOrigin()}${location.pathname}#share=${await encodeLink(kind, data, hours)}`
      }
      let qr = ''
      try { qr = await QRCode.toDataURL(url, { errorCorrectionLevel: mode === 'secure' ? 'M' : 'L', margin: 1, width: 260 }) } catch { qr = '' }
      setOut({ url, qr, mode, once: mode === 'secure' && once, hours, photos: withPhotos ? photoCount : 0 })
    } catch (e) {
      setErr(e instanceof ShareError ? whyText(e.why) : '分享失敗，請再試一次。')
    } finally { setBusy(false) }
  }

  const revoke = async (id: string) => {
    if (!confirm('撤銷後，這個 QR Code／連結立刻失效，確定嗎？')) return
    try { await revokeSecure(id); if (out?.url.includes(`#s=${id}.`)) setOut(null) } catch (e) { alert(e instanceof ShareError ? whyText(e.why) : '撤銷失敗') }
  }

  return (
    <div className="sp">
      <div className="seg sp-mode" role="radiogroup" aria-label="分享方式">
        <button role="radio" aria-checked={mode === 'secure'} className={'tool' + (mode === 'secure' ? ' on' : '')} disabled={!secureOk} onClick={() => setMode('secure')}>🔒 安全分享</button>
        <button role="radio" aria-checked={mode === 'link'} className={'tool' + (mode === 'link' ? ' on' : '')} onClick={() => setMode('link')}>🔗 離線限時連結</button>
      </div>
      {avail === 'checking' && <p className="muted small">正在確認中繼伺服器…</p>}
      {avail !== 'checking' && !secureOk && <p className="muted small sp-why">安全分享暫時不能用：{whyText(avail)}目前只能用離線限時連結。</p>}

      <div className="sp-opts">
        <label className="sp-o"><span>有效時間</span>
          <select value={hours} onChange={(e) => setHours(Number(e.target.value))}>{HOURS.map(([h, t]) => <option key={h} value={h}>{t}後失效</option>)}</select>
        </label>
        {mode === 'secure' && <>
          <label className="sp-c"><input type="checkbox" checked={once} onChange={(e) => setOnce(e.target.checked)} /> 一次性：獸醫開啟一次後就銷毀</label>
          <label className="sp-c"><input type="checkbox" checked={photos && photoCount > 0} disabled={!photoCount} onChange={(e) => setPhotos(e.target.checked)} /> 附上照片{photoCount ? `（${photoCount} 張）` : '（沒有照片）'}</label>
        </>}
      </div>
      <p className="muted small sp-explain">
        {mode === 'secure'
          ? '內容在這台裝置先加密，伺服器只暫存看不懂的密文；解密金鑰只在 QR Code 裡。可以隨時撤銷。'
          : '資料直接壓縮在連結裡，不經過任何伺服器，所以不能附照片，發出後也無法撤銷，只能等時間到期。'}
      </p>
      <button className="btn accent sp-go" onClick={make} disabled={busy || (mode === 'secure' && !secureOk)}>{busy ? '產生中…' : mode === 'secure' ? (once ? '產生一次性 QR Code' : '產生安全分享 QR Code') : '產生限時連結＋QR Code'}</button>
      {err && <p className="sp-err" role="alert">{err}</p>}

      {out && (
        <div className="share sp-out">
          <div className="share-qr">
            {out.qr ? <img src={out.qr} alt="分享 QR Code" width={200} height={200} /> : <p className="muted small">內容太多，QR Code 放不下，請改用連結或安全分享。</p>}
          </div>
          <div className="share-body">
            <p className="share-t"><b>給獸醫掃描或點開</b>（{out.hours} 小時後失效{out.once ? '・開啟一次就銷毀' : ''}・{out.photos ? `含 ${out.photos} 張照片` : '不含照片'}）</p>
            <input readOnly aria-label="分享連結" value={out.url} onFocus={(e) => e.target.select()} />
            <div className="row wrap">
              <button className="btn sm" onClick={() => navigator.clipboard?.writeText(out.url)}>複製連結</button>
              {/* 一次性的連結自己預覽就會被用掉，所以不提供預覽 */}
              {!out.once && <a className="btn sm ghost" href={out.url} target="_blank" rel="noreferrer">預覽獸醫端畫面</a>}
            </div>
            {out.once && <p className="muted small">提醒：一次性連結自己先點開也算一次，點了就會失效。</p>}
            {/^https?:\/\/\d+\./.test(out.url) && <p className="muted small">這是區網網址：手機和這台電腦需連在同一個網路才打得開。</p>}
          </div>
        </div>
      )}

      {mine.length > 0 && (
        <details className="sp-issued">
          <summary>已發出的安全分享（{mine.filter((x) => x.status === 'alive').length} 個有效）</summary>
          <ul>
            {mine.map((x) => (
              <li key={x.id} className={'sp-i ' + (x.status ?? 'unknown')}>
                <span className="sp-i-t"><b>{x.petName}</b>・{new Date(x.made).toLocaleString('zh-TW', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}{x.once ? '・一次性' : ''}{x.photos ? `・${x.photos} 張照片` : ''}</span>
                <span className="sp-i-s">{STATUS[x.status ?? 'unknown']}{x.status === 'opened' && x.openedAt ? `（${new Date(x.openedAt).toLocaleString('zh-TW', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}）` : ''}</span>
                {x.status === 'alive' || x.status === 'unknown' || !x.status
                  ? <button className="btn sm ghost danger" onClick={() => revoke(x.id)}>撤銷</button>
                  : <button className="link small" onClick={() => forgetIssued(x.id)}>移除</button>}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  )
}
