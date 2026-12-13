// 健康護照唯讀檢視：給獸醫看的分享頁，可直接列印成 A4。
import type { RecordType } from '../store'
import { today } from '../store'
import type { PassportShare } from '../passportShare'
import { LineChart } from '../ui'
import '../styles/passport-share.css'

const ICON: Record<RecordType, string> = { 疫苗: '💉', 用藥: '💊', 檢查: '🔬', 回診: '🏥', 排便: '💩', 照片: '📷', 生活紀錄: '📝' }

const dayDiff = (a: string, b: string) => {
  const t = (x: string) => { const [y, m, d] = x.split('-').map(Number); return Date.UTC(y, m - 1, d) }
  return Math.round((t(b) - t(a)) / 86400000)
}
const ymText = (ym: string) => `${ym.slice(0, 4)} 年 ${Number(ym.slice(5, 7))} 月`
const stamp = (ms: number) => {
  const d = new Date(ms)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

/** 在新分頁開 dataURL 圖片（瀏覽器不允許直接導向 data: 網址，所以轉成 blob） */
function openFull(src: string) {
  try {
    const [head, body] = src.split(',')
    const mime = /data:([^;]+)/.exec(head)?.[1] ?? 'image/jpeg'
    const bin = atob(body)
    const buf = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i)
    const url = URL.createObjectURL(new Blob([buf], { type: mime }))
    window.open(url, '_blank', 'noopener')
    setTimeout(() => URL.revokeObjectURL(url), 60000)
  } catch {
    /* 打不開就算了 */
  }
}

export function PassportView({ data }: { data: PassportShare }) {
  const { pet } = data
  const T = today()
  const records = data.records ?? []
  const upcoming = data.upcoming ?? []

  const groups: { ym: string; items: PassportShare['records'] }[] = []
  for (const r of records) {
    const ym = r.d.slice(0, 7)
    const g = groups[groups.length - 1]
    if (g && g.ym === ym) g.items.push(r)
    else groups.push({ ym, items: [r] })
  }
  const lateN = upcoming.filter((r) => r.next < T).length
  const range = records.length ? `${records[records.length - 1].d} ～ ${records[0].d}` : ''

  return (
    <article className="psv" aria-label={`${pet.name} 的健康護照`}>
      <section className="card pp-head psv-head">
        <span className="pp-avatar" aria-hidden="true">{pet.emoji}</span>
        <div className="pp-id">
          <span className="pp-kicker">📘 健康護照・唯讀</span>
          <h2>{pet.name} <span className="pp-sp">（{pet.species}{pet.breed ? `・${pet.breed}` : ''}）</span></h2>
          <div className="pp-facts">
            <span>{pet.sex}</span>
            <span>{pet.neutered ? '已結紮' : '未結紮'}</span>
            {pet.age && <span>{pet.age}</span>}
            {pet.brachy && <span>短吻</span>}
            {pet.conditions.map((c) => <span key={c} className="cond">{c}</span>)}
          </div>
        </div>
        <dl className="pp-stats">
          <div><dt>紀錄</dt><dd>{records.length}</dd></div>
          <div className={lateN ? 'late' : ''}><dt>{lateN ? '已過期' : '近期提醒'}</dt><dd>{lateN || upcoming.length}</dd></div>
        </dl>
        <p className="psv-meta muted small">
          飼主於 {stamp(data.made)} 產生
          {range && <> ・ 紀錄期間 {range}</>}
          {data.types.length > 0 && <> ・ 類型：{data.types.join('、')}</>}
        </p>
      </section>

      <div className="psv-cols">
        <div className="psv-side">
          <section className="card psv-sec">
            <div className="sec-h"><h3>⏰ 近期提醒</h3></div>
            {!upcoming.length && <p className="muted small">近期沒有到期的疫苗或用藥。</p>}
            {upcoming.length > 0 && (
              <ul className="remind-list">
                {upcoming.map((r, i) => {
                  const late = r.next < T
                  const left = dayDiff(T, r.next)
                  return (
                    <li key={i} className={'remind' + (late ? ' late' : '')}>
                      <span className="remind-i" aria-hidden="true">{ICON[r.type] ?? '📝'}</span>
                      <span className="remind-t"><b>{r.title}</b><span className="remind-d">{r.type}・{r.next}</span></span>
                      <span className="remind-b">{late ? `已過 ${-left} 天` : left === 0 ? '今天' : `還有 ${left} 天`}</span>
                    </li>
                  )
                })}
              </ul>
            )}
          </section>

          {data.weight && data.weight.length > 0 && (
            <section className="card psv-sec psv-weight">
              <div className="sec-h"><h3>⚖️ 近 30 天體重</h3></div>
              <LineChart points={data.weight.map((x) => ({ d: x.d, v: x.w }))} unit="kg" height={120} />
              <p className="muted small psv-note">主機秤量，每天取中位數；只採計站穩的量測。</p>
            </section>
          )}
        </div>

        <section className="card psv-sec psv-records">
          <div className="sec-h"><h3>紀錄</h3></div>
          {!records.length && <p className="muted small">這個連結沒有包含紀錄。</p>}
          {data.photosOmitted > 0 && <p className="psv-omit small">📷 另有 {data.photosOmitted} 張照片未附在這個連結裡</p>}
          <div className="timeline">
            {groups.map((g) => (
              <section key={g.ym} className="tl-month">
                <h4 className="tl-m">{ymText(g.ym)}</h4>
                <ol>
                  {g.items.map((r, i) => (
                    <li key={i} className="rec">
                      <span className="rec-i" aria-hidden="true">{ICON[r.type] ?? '📝'}</span>
                      <div className="rec-body">
                        <div className="rec-top"><b className="rec-t">{r.title}</b></div>
                        <div className="rec-meta"><span className="tag">{r.type}</span> <span className="muted small">{r.d}</span></div>
                        {r.detail && <div className="small rec-d">{r.detail}</div>}
                        {r.next && <div className="small muted rec-n">下次：{r.next}</div>}
                        {r.photo && (
                          <button type="button" className="psv-photo" onClick={() => openFull(r.photo!)} aria-label={`開啟「${r.title}」原圖`}>
                            <img src={r.photo} className="photo" alt={r.title} loading="lazy" decoding="async" />
                          </button>
                        )}
                      </div>
                    </li>
                  ))}
                </ol>
              </section>
            ))}
          </div>
        </section>
      </div>

      <p className="psv-disclaimer small">
        ⚠️ 以上內容由飼主自行記錄，非醫療文件，也不能取代病歷或獸醫診斷；用藥、劑量與疫苗日期請以醫院紀錄為準。
      </p>
    </article>
  )
}
