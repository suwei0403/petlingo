import { useState } from 'react'
import { addDays, ageText, setState, today, uid, useStore, usePet, type HealthRecord, type RecordType } from '../store'
import { resizeImage, Section } from '../ui'

const TYPES: RecordType[] = ['疫苗', '用藥', '檢查', '回診', '排便', '照片', '生活紀錄']
const ICON: Record<RecordType, string> = { 疫苗: '💉', 用藥: '💊', 檢查: '🔬', 回診: '🏥', 排便: '💩', 照片: '📷', 生活紀錄: '📝' }

export default function Passport() {
  const s = useStore()
  const pet = usePet()!
  const T = today()
  const blank = { type: '疫苗' as RecordType, date: T, title: '', detail: '', next: '', photo: '' }
  const [f, setF] = useState(blank)
  const [filter, setFilter] = useState<RecordType | '全部'>('全部')
  const mine = s.records.filter((r) => r.petId === pet.id).sort((a, b) => b.date.localeCompare(a.date))
  const list = filter === '全部' ? mine : mine.filter((r) => r.type === filter)
  const upcoming = mine.filter((r) => r.next && r.next >= addDays(T, -30) && r.next <= addDays(T, 45)).sort((a, b) => a.next!.localeCompare(b.next!))

  const add = () => {
    if (!f.title.trim() && !f.photo) return
    const r: HealthRecord = { id: uid(), petId: pet.id, date: f.date, type: f.type, title: f.title.trim() || f.type, detail: f.detail.trim(), next: f.next || undefined, photo: f.photo || undefined }
    setState((x) => ({ ...x, records: [...x.records, r] }))
    setF({ ...blank, type: f.type })
  }
  const pick = async (file?: File) => { if (file) setF({ ...f, photo: await resizeImage(file) }) }

  return (
    <div className="grid2">
      <div>
        <Section title={`📘 ${pet.name} 的健康護照`}>
          <div className="passport-h">
            <span className="pet-big">{pet.emoji}</span>
            <div>
              <b>{pet.name}</b>（{pet.species === 'cat' ? '貓' : '狗'}・{pet.breed}）<br />
              <span className="muted small">{pet.sex}・{pet.neutered ? '已結紮' : '未結紮'}・{ageText(pet.birth)}{pet.brachy ? '・短吻' : ''}{pet.conditions.length ? '・' + pet.conditions.join('、') : ''}</span>
            </div>
          </div>
        </Section>
        <Section title="⏰ 近期提醒">
          {!upcoming.length && <p className="muted small">近期沒有到期的疫苗或用藥。</p>}
          {upcoming.map((r) => {
            const late = r.next! < T
            return <div key={r.id} className={'remind' + (late ? ' late' : '')}>{ICON[r.type]} {r.title}：{r.next}{late ? '（已過期，記得補上）' : ''}</div>
          })}
        </Section>
        <Section title="新增紀錄">
          <div className="chips">{TYPES.map((t) => <button key={t} className={f.type === t ? 'on' : ''} onClick={() => setF({ ...f, type: t })}>{ICON[t]} {t}</button>)}</div>
          <div className="row"><input type="date" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /><input placeholder="標題（例：三合一疫苗）" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></div>
          <textarea rows={2} placeholder="內容（醫院、劑量、醫師說明…）" value={f.detail} onChange={(e) => setF({ ...f, detail: e.target.value })} />
          {(f.type === '疫苗' || f.type === '用藥' || f.type === '回診') && <div className="row"><span className="small">下次日期</span><input type="date" value={f.next} onChange={(e) => setF({ ...f, next: e.target.value })} /></div>}
          <div className="row">
            <label className="btn ghost sm">📷 加照片<input type="file" accept="image/*" hidden onChange={(e) => pick(e.target.files?.[0])} /></label>
            {f.photo && <img src={f.photo} className="thumb" alt="" />}
            <span className="grow" />
            <button className="btn" onClick={add}>加入護照</button>
          </div>
        </Section>
      </div>
      <div>
        <Section title="紀錄" right={<select style={{ width: 'auto' }} value={filter} onChange={(e) => setFilter(e.target.value as RecordType | '全部')}><option>全部</option>{TYPES.map((t) => <option key={t}>{t}</option>)}</select>}>
          {!list.length && <p className="muted small">還沒有紀錄。</p>}
          <div className="timeline">
            {list.map((r) => (
              <div key={r.id} className="rec">
                <span className="rec-i">{ICON[r.type]}</span>
                <div className="grow">
                  <div><b>{r.title}</b> <span className="tag">{r.type}</span> <span className="muted small">{r.date}</span></div>
                  {r.detail && <div className="small">{r.detail}</div>}
                  {r.next && <div className="small muted">下次：{r.next}</div>}
                  {r.photo && <img src={r.photo} className="photo" alt={r.title} />}
                </div>
                <button className="link danger" onClick={() => confirm(`刪除「${r.title}」？`) && setState((x) => ({ ...x, records: x.records.filter((y) => y.id !== r.id) }))}>刪除</button>
              </div>
            ))}
          </div>
        </Section>
      </div>
    </div>
  )
}
