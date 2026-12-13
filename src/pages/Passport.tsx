import { useState } from 'react'
import { addDays, ageText, setState, today, uid, useStore, usePet, type HealthRecord, type RecordType } from '../store'
import { resizeImage, Section } from '../ui'
import { SharePanel } from '../components/SharePanel'
import { buildPassportShare, countPhotos } from '../passportShare'
import '../styles/passport-share.css'

const TYPES: RecordType[] = ['疫苗', '用藥', '檢查', '回診', '排便', '照片', '生活紀錄']
const ICON: Record<RecordType, string> = { 疫苗: '💉', 用藥: '💊', 檢查: '🔬', 回診: '🏥', 排便: '💩', 照片: '📷', 生活紀錄: '📝' }

/** 兩個 YYYY-MM-DD 相差幾天（b − a） */
const dayDiff = (a: string, b: string) => {
  const t = (x: string) => { const [y, m, d] = x.split('-').map(Number); return Date.UTC(y, m - 1, d) }
  return Math.round((t(b) - t(a)) / 86400000)
}

export default function Passport() {
  const s = useStore()
  const pet = usePet()!
  const T = today()
  const blank = { type: '疫苗' as RecordType, date: T, title: '', detail: '', next: '', photo: '' }
  const [f, setF] = useState(blank)
  const [filter, setFilter] = useState<RecordType | '全部'>('全部')
  const [shareTypes, setShareTypes] = useState<RecordType[]>(TYPES)
  const toggleShare = (t: RecordType) => setShareTypes((x) => (x.includes(t) ? x.filter((y) => y !== t) : TYPES.filter((y) => y === t || x.includes(y))))
  const mine = s.records.filter((r) => r.petId === pet.id).sort((a, b) => b.date.localeCompare(a.date))
  const list = filter === '全部' ? mine : mine.filter((r) => r.type === filter)
  const upcoming = mine.filter((r) => r.next && r.next >= addDays(T, -30) && r.next <= addDays(T, 45)).sort((a, b) => a.next!.localeCompare(b.next!))
  const lateN = upcoming.filter((r) => r.next! < T).length

  // 時間軸依月份分段，手機上一眼看出時間距離
  const groups: { ym: string; items: HealthRecord[] }[] = []
  for (const r of list) {
    const ym = r.date.slice(0, 7)
    const g = groups[groups.length - 1]
    if (g && g.ym === ym) g.items.push(r)
    else groups.push({ ym, items: [r] })
  }
  const ymText = (ym: string) => `${ym.slice(0, 4)} 年 ${Number(ym.slice(5, 7))} 月`

  const add = () => {
    if (!f.title.trim() && !f.photo) return
    const r: HealthRecord = { id: uid(), petId: pet.id, date: f.date, type: f.type, title: f.title.trim() || f.type, detail: f.detail.trim(), next: f.next || undefined, photo: f.photo || undefined }
    setState((x) => ({ ...x, records: [...x.records, r] }))
    setF({ ...blank, type: f.type })
  }
  const pick = async (file?: File) => { if (file) setF({ ...f, photo: await resizeImage(file) }) }

  return (
    <div className="grid2 passport">
      <div>
        <section className="card pp-head">
          <span className="pp-avatar" aria-hidden="true">{pet.emoji}</span>
          <div className="pp-id">
            <span className="pp-kicker">📘 健康護照</span>
            <h2>{pet.name} <span className="pp-sp">（{pet.species === 'cat' ? '貓' : '狗'}・{pet.breed}）</span></h2>
            <div className="pp-facts">
              <span>{pet.sex}</span>
              <span>{pet.neutered ? '已結紮' : '未結紮'}</span>
              <span>{ageText(pet.birth)}</span>
              {pet.brachy && <span>短吻</span>}
              {pet.conditions.map((c) => <span key={c} className="cond">{c}</span>)}
            </div>
          </div>
          <dl className="pp-stats">
            <div><dt>紀錄</dt><dd>{mine.length}</dd></div>
            <div className={lateN ? 'late' : ''}><dt>{lateN ? '已過期' : '近期提醒'}</dt><dd>{lateN || upcoming.length}</dd></div>
          </dl>
        </section>

        <Section title="⏰ 近期提醒" className="pp-remind">
          {!upcoming.length && <p className="muted small">近期沒有到期的疫苗或用藥。</p>}
          {upcoming.length > 0 && (
            <ul className="remind-list">
              {upcoming.map((r) => {
                const late = r.next! < T
                const left = dayDiff(T, r.next!)
                return (
                  <li key={r.id} className={'remind' + (late ? ' late' : '')}>
                    <span className="remind-i" aria-hidden="true">{ICON[r.type]}</span>
                    <span className="remind-t"><b>{r.title}</b><span className="remind-d">{r.next}</span></span>
                    <span className="remind-b">{late ? '已過期，記得補上' : left === 0 ? '今天' : `還有 ${left} 天`}</span>
                  </li>
                )
              })}
            </ul>
          )}
        </Section>

        <Section title="🩺 分享護照給獸醫" className="pp-share">
          <p className="muted small pp-share-hint">產生一個唯讀連結或 QR code，獸醫打開就能看紀錄，不能修改。先選要附上的紀錄類型：</p>
          <div className="pp-types pp-share-types" role="group" aria-label="要分享的紀錄類型">
            {TYPES.map((t) => {
              const on = shareTypes.includes(t)
              const n = mine.filter((r) => r.type === t).length
              return <button key={t} className={on ? 'on' : ''} aria-pressed={on} onClick={() => toggleShare(t)}><span aria-hidden="true">{ICON[t]}</span> {t}{n > 0 && <span className="pp-share-n"> {n}</span>}</button>
            })}
          </div>
          <div className="pp-share-bar small">
            <span className="muted">已選 {mine.filter((r) => shareTypes.includes(r.type)).length} 筆紀錄</span>
            {shareTypes.length < TYPES.length
              ? <button className="link" onClick={() => setShareTypes(TYPES)}>全選</button>
              : <button className="link" onClick={() => setShareTypes([])}>全部取消</button>}
          </div>
          {shareTypes.length === 0
            ? <p className="muted small">至少選一種紀錄類型。</p>
            : <SharePanel kind="passport" petName={pet.name} photoCount={countPhotos(s, pet, shareTypes)} version={shareTypes.join() + mine.length + pet.id} build={(withPhotos) => buildPassportShare(s, pet, { types: shareTypes, withPhotos })} />}
        </Section>

        <Section title="新增紀錄" className="pp-form">
          <div className="pp-types" role="group" aria-label="紀錄類型">
            {TYPES.map((t) => <button key={t} className={f.type === t ? 'on' : ''} aria-pressed={f.type === t} onClick={() => setF({ ...f, type: t })}><span aria-hidden="true">{ICON[t]}</span> {t}</button>)}
          </div>
          <div className="pp-fields">
            <label className="pp-f pp-date"><span>日期</span><input type="date" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></label>
            <label className="pp-f pp-title"><span>標題</span><input placeholder="標題（例：三合一疫苗）" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></label>
          </div>
          <textarea rows={2} aria-label="內容" placeholder="內容（醫院、劑量、醫師說明…）" value={f.detail} onChange={(e) => setF({ ...f, detail: e.target.value })} />
          {(f.type === '疫苗' || f.type === '用藥' || f.type === '回診') && (
            <label className="pp-f pp-next"><span>下次日期</span><input type="date" value={f.next} onChange={(e) => setF({ ...f, next: e.target.value })} /></label>
          )}
          <div className="row pp-actions">
            <label className="btn ghost sm">📷 加照片<input type="file" accept="image/*" hidden onChange={(e) => pick(e.target.files?.[0])} /></label>
            {f.photo && <img src={f.photo} className="thumb" alt="" />}
            <span className="grow" />
            <button className="btn" onClick={add}>加入護照</button>
          </div>
        </Section>
      </div>
      <div>
        <Section title="紀錄" className="pp-records" right={<select aria-label="篩選類型" style={{ width: 'auto' }} value={filter} onChange={(e) => setFilter(e.target.value as RecordType | '全部')}><option>全部</option>{TYPES.map((t) => <option key={t}>{t}</option>)}</select>}>
          {!list.length && <p className="muted small">還沒有紀錄。</p>}
          <div className="timeline">
            {groups.map((g) => (
              <section key={g.ym} className="tl-month">
                <h4 className="tl-m">{ymText(g.ym)}</h4>
                <ol>
                  {g.items.map((r) => (
                    <li key={r.id} className="rec">
                      <span className="rec-i" aria-hidden="true">{ICON[r.type]}</span>
                      <div className="rec-body">
                        <div className="rec-top">
                          <b className="rec-t">{r.title}</b>
                          <button className="link danger rec-del" onClick={() => confirm(`刪除「${r.title}」？`) && setState((x) => ({ ...x, records: x.records.filter((y) => y.id !== r.id) }))}>刪除</button>
                        </div>
                        <div className="rec-meta"><span className="tag">{r.type}</span> <span className="muted small">{r.date}</span></div>
                        {r.detail && <div className="small rec-d">{r.detail}</div>}
                        {r.next && <div className="small muted rec-n">下次：{r.next}</div>}
                        {r.photo && <img src={r.photo} className="photo" alt={r.title} loading="lazy" decoding="async" />}
                      </div>
                    </li>
                  ))}
                </ol>
              </section>
            ))}
          </div>
        </Section>
      </div>
    </div>
  )
}
