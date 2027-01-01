import { useEffect, useState } from 'react'
import { getCode, isConfigured, isWeb, setCode, testCode, useAiMode, useAiWhy } from '../ai'
import { flushNow, pendingCount, setGuest, signOutCloud, useCloud, type SyncPhase } from '../cloud'
import { demoState } from '../demo'
import { replaceState, setState, uid, useStore, type Pet, type State } from '../store'
import { Section } from '../ui'

const CONDS = ['心臟病', '呼吸道', '關節', '過重', '腎臟', '皮膚']
const newPet = (): Pet => ({ id: uid(), name: '', species: 'cat', breed: '', birth: `${new Date().getFullYear() - 2}-01`, sex: '公', neutered: true, brachy: false, coat: '短毛', conditions: [], emoji: '🐱' })

export default function Settings() {
  const s = useStore()
  const cloud = useCloud()
  const hasSync = cloud.user && cloud.user.provider !== 'anonymous'
  const alsoCloud = hasSync ? '\n（已登入：雲端上的資料也會跟著變，其他裝置同步後也一樣）' : ''
  const ai = useAiMode()
  const [edit, setEdit] = useState<Pet | null>(s.pets.length ? null : newPet())
  const [cfg, setCfg] = useState<boolean | null>(null)
  const why = useAiWhy()
  useEffect(() => { isConfigured().then(setCfg) }, [])

  const savePet = () => {
    if (!edit || !edit.name.trim()) return
    setState((x) => {
      const exists = x.pets.some((p) => p.id === edit.id)
      return { ...x, pets: exists ? x.pets.map((p) => (p.id === edit.id ? edit : p)) : [...x.pets, edit], activePet: x.activePet || edit.id }
    })
    setEdit(null)
  }
  const delPet = (p: Pet) => {
    if (!confirm(`刪除 ${p.name} 和牠所有的紀錄？這無法復原。`)) return
    setState((x) => ({
      ...x, pets: x.pets.filter((y) => y.id !== p.id), readings: x.readings.filter((r) => r.petId !== p.id), days: x.days.filter((r) => r.petId !== p.id),
      observations: x.observations.filter((r) => r.petId !== p.id), records: x.records.filter((r) => r.petId !== p.id), outings: x.outings.filter((r) => r.petId !== p.id),
      activePet: x.activePet === p.id ? '' : x.activePet,
    }))
  }
  const exportJson = () => {
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob([JSON.stringify(s)], { type: 'application/json' }))
    a.download = `PetLingo備份_${new Date().toISOString().slice(0, 10)}.json`
    a.click()
  }
  const importJson = async (f?: File) => {
    if (!f) return
    try { const d = JSON.parse(await f.text()) as State; if (!Array.isArray(d.pets)) throw 0; if (confirm('用備份檔取代目前所有資料？' + alsoCloud)) replaceState(d) } catch { alert('這不是 PetLingo 的備份檔。') }
  }

  return (
    <div className="grid2 settings">
      <div>
        <Section title="🐾 我的毛孩" right={<button className="btn sm" onClick={() => setEdit(newPet())}>＋ 新增</button>}>
          {s.pets.map((p) => (
            <div key={p.id} className="pet-row">
              <span className="pet-av" aria-hidden>{p.emoji}</span>
              <div className="who"><b>{p.name}</b><span className="muted small">{p.breed}</span></div>
              <div className="acts">
                <button className="link" onClick={() => setEdit({ ...p })}>編輯</button>
                <button className="link danger" onClick={() => delPet(p)}>刪除</button>
              </div>
            </div>
          ))}
          {edit && (
            <div className="pet-form">
              <div className="pf-grid">
                <label>名字<input placeholder="名字" value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></label>
                <label>種類<select value={edit.species} onChange={(e) => setEdit({ ...edit, species: e.target.value as Pet['species'], emoji: e.target.value === 'cat' ? '🐱' : '🐶' })}><option value="cat">貓</option><option value="dog">狗</option></select></label>
                <label>品種<input placeholder="品種" value={edit.breed} onChange={(e) => setEdit({ ...edit, breed: e.target.value })} /></label>
                <label>出生年月<input type="month" value={edit.birth} onChange={(e) => setEdit({ ...edit, birth: e.target.value })} title="出生年月" /></label>
                <label>性別<select value={edit.sex} onChange={(e) => setEdit({ ...edit, sex: e.target.value as Pet['sex'] })}><option>公</option><option>母</option></select></label>
                <label>毛量<select value={edit.coat} onChange={(e) => setEdit({ ...edit, coat: e.target.value as Pet['coat'] })}><option>短毛</option><option>長毛</option><option>厚毛</option></select></label>
              </div>
              <div className="pf-checks">
                <label><input type="checkbox" checked={edit.neutered} onChange={(e) => setEdit({ ...edit, neutered: e.target.checked })} /> 已結紮</label>
                <label><input type="checkbox" checked={edit.brachy} onChange={(e) => setEdit({ ...edit, brachy: e.target.checked })} /> 短吻（如法鬥、巴哥、波斯貓）</label>
              </div>
              <div className="pf-label">
                <span>健康狀況</span>
                <div className="chips">{CONDS.map((c) => <button key={c} aria-pressed={edit.conditions.includes(c)} className={edit.conditions.includes(c) ? 'on' : ''} onClick={() => setEdit({ ...edit, conditions: edit.conditions.includes(c) ? edit.conditions.filter((x) => x !== c) : [...edit.conditions, c] })}>{c}</button>)}</div>
              </div>
              <p className="muted small">上面是獸醫曾告知的狀況，用在外出提醒的風險評估。</p>
              <div className="pf-acts"><button className="btn" onClick={savePet}>儲存</button>{s.pets.length > 0 && <button className="btn ghost" onClick={() => setEdit(null)}>取消</button>}</div>
            </div>
          )}
        </Section>

        <Section title="🗺️ 家裡的觀察區域（攝影機節點）">
          <div className="zone-list">
            {s.zones.map((z, i) => (
              <div key={i} className="zone">
                <input aria-label="區域名稱" value={z.name} onChange={(e) => setState((x) => ({ ...x, zones: x.zones.map((y, j) => (j === i ? { ...y, name: e.target.value } : y)) }))} />
                <label className="zone-hide"><input type="checkbox" checked={z.hide} onChange={(e) => setState((x) => ({ ...x, zones: x.zones.map((y, j) => (j === i ? { ...y, hide: e.target.checked } : y)) }))} /> 躲藏處</label>
                <button className="link danger" onClick={() => setState((x) => ({ ...x, zones: x.zones.filter((_, j) => j !== i) }))}>移除</button>
              </div>
            ))}
          </div>
          <button className="btn sm ghost mt" onClick={() => setState((x) => ({ ...x, zones: [...x.zones, { name: '新區域', hide: false }] }))}>＋ 新增區域</button>
          <p className="muted small">標成「躲藏處」的區域（例如床底），停留時間「增加」才會被當成需要留意的訊號。</p>
        </Section>
      </div>
      <div>
        <Section title="🔎 毛語解碼的 AI">
          <label className="dec-toggle"><input type="checkbox" checked={s.settings.cloudAI} onChange={(e) => setState((x) => ({ ...x, settings: { ...x.settings, cloudAI: e.target.checked } }))} /> <span>使用 Claude 撰寫解碼說明（只會送出勾選的行為與檢索到的段落，不送照片）</span></label>
          {isWeb() && <WebCode onChange={() => { setCfg(null); isConfigured().then(setCfg) }} />}
          <p className="small ai-status" aria-live="polite">狀態：{cfg === null ? '檢查中…' : cfg ? (ai === 'local' ? `可以使用，但上次呼叫失敗（${WHY[why] ?? why}），暫用規則版` : '可以使用 Claude ✓') : isWeb() ? (getCode() ? '中繼伺服器還沒設定好或連不上，使用規則版' : '沒有輸入 AI 通行碼，使用規則版（所有功能仍可用）') : '未設定金鑰，使用規則版（離線也能用）'}</p>
          {isWeb()
            ? <p className="muted small">網頁版透過 Cloudflare 中繼伺服器呼叫 Claude，金鑰放在伺服器上、網頁看不到；通行碼只存在這台裝置，不會進備份檔。同一個網路每分鐘最多 30 次。</p>
            : <p className="muted small">設定方式：在程式資料夾建立 <code>.env</code>，寫入 <code>ANTHROPIC_API_KEY=你的金鑰</code>，再重新啟動。</p>}
          <p className="muted small">AI 只能根據知識庫段落說明、每點都要標引用；伺服器會檢查引用與診斷字眼，不合格就自動改用規則版。</p>
        </Section>
        <CloudBox />
        <Section title="💾 資料">
          <div className="data-acts">
            <button className="btn" onClick={() => confirm('載入示範資料會取代目前所有資料，確定？' + alsoCloud) && replaceState(demoState())}>載入示範資料</button>
            <button className="btn ghost" onClick={exportJson}>匯出備份</button>
            <label className="btn ghost">匯入備份<input type="file" accept="application/json" hidden onChange={(e) => importJson(e.target.files?.[0])} /></label>
          </div>
          <p className="muted small">資料存在這台裝置的瀏覽器（localStorage）；Google 或 Email 登入會自動同步到雲端。匿名與訪客紀錄不會自動上傳。示範資料的日期會跟著今天自動調整。</p>
          <div className="danger-zone">
            <h4>危險操作</h4>
            <p className="small muted">清除所有毛孩與紀錄，無法復原{hasSync ? '（已登入：雲端與其他裝置也會一起清除）' : ''}。需要的話先匯出備份。</p>
            <button className="btn danger" onClick={() => confirm('清除所有資料？這無法復原。' + alsoCloud) && replaceState({ ...demoState(), pets: [], readings: [], days: [], observations: [], records: [], outings: [], activePet: '' })}>清除全部</button>
          </div>
        </Section>
      </div>
    </div>
  )
}

const WHY: Record<string, string> = { code: '通行碼不對', too_many: '太頻繁，請等一分鐘', origin: '網址不在允許清單', not_configured: '伺服器還沒設定金鑰', offline: '連不上網路', rate_limit: 'Claude 忙碌中', auth: '伺服器金鑰無效', guard: 'AI 回答沒通過檢查' }

function WebCode({ onChange }: { onChange: () => void }) {
  const [v, setV] = useState(getCode())
  const [msg, setMsg] = useState('')
  const save = async () => {
    setCode(v)
    if (!v.trim()) { setMsg('已清除通行碼。'); onChange(); return }
    setMsg('檢查中…')
    const r = await testCode()
    setMsg({ ok: '✓ 通行碼正確，這台裝置可以使用 Claude 了。', code: '✗ 通行碼不對。', off: '中繼伺服器還沒設定金鑰。', error: '連不上中繼伺服器。' }[r])
    onChange()
  }
  return (
    <div className="webcode">
      <span className="small nowrap">AI 通行碼</span>
      <input type="password" autoComplete="off" aria-label="AI 通行碼" value={v} onChange={(e) => setV(e.target.value)} placeholder="向老師索取" />
      <button className="btn sm" onClick={save}>儲存並測試</button>
      {msg && <span className="small msg">{msg}</span>}
    </div>
  )
}

const when = (t: number) => new Date(t).toLocaleString('zh-TW', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
const PHASE: Record<SyncPhase, string> = { idle: '', syncing: '同步中…', synced: '✓ 已同步', offline: '離線中：改的東西先存在這台，連上網路後自動同步', error: '同步失敗' }

const DEFAULT_NICKNAME = 'Team Paws'
const nicknameKey = (id?: string) => id ? 'petlingo.nickname.user.' + id : 'petlingo.nickname.guest'

function AccountNickname({ accountId, onLogout, busy }: {
  accountId?: string
  onLogout?: () => void
  busy?: boolean
}) {
  const storageKey = nicknameKey(accountId)
  const [nickname, setNickname] = useState(() => {
    try { return localStorage.getItem(storageKey)?.trim() || DEFAULT_NICKNAME }
    catch { return DEFAULT_NICKNAME }
  })
  const [draft, setDraft] = useState(nickname)
  const [message, setMessage] = useState('')
  const save = () => {
    const next = draft.trim() || DEFAULT_NICKNAME
    try {
      localStorage.setItem(storageKey, next)
      setNickname(next)
      setDraft(next)
      setMessage('已儲存暱稱')
    } catch {
      setMessage('無法儲存，請檢查瀏覽器的儲存空間與權限。')
    }
  }
  return (
    <>
      <div className="cloud-user">
        <span className="pet-av" aria-hidden>🐾</span>
        <div className="who">
          <b dir="auto" style={{ overflowWrap: 'anywhere' }}>{nickname}</b>
          <span className="muted small">{accountId ? '已登入' : '本機使用'}</span>
        </div>
        {onLogout && <button className="link" onClick={onLogout} disabled={busy}>登出</button>}
      </div>
      <form onSubmit={(e) => { e.preventDefault(); save() }}>
        <label className="pf-label">暱稱
          <input value={draft} autoComplete="off" maxLength={32} placeholder={DEFAULT_NICKNAME}
            aria-describedby="nickname-help" onChange={(e) => { setDraft(e.target.value); setMessage('') }} />
        </label>
        <p id="nickname-help" className="small muted">暱稱只存在這個瀏覽器，不會更改登入資料。留空儲存可恢復為 {DEFAULT_NICKNAME}。</p>
        <div className="data-acts">
          <button className="btn sm" type="submit" disabled={busy || draft === nickname}>儲存暱稱</button>
          <span role="status" className="small">{message}</span>
        </div>
      </form>
    </>
  )
}

function CloudBox() {
  const c = useCloud()
  const [busy, setBusy] = useState(false)
  if (c.status === 'off') return <Section title="🐾 顯示名稱"><AccountNickname /></Section>
  const anonymous = c.user?.provider === 'anonymous'
  const [logoutError, setLogoutError] = useState('')
  const logout = async () => {
    if (anonymous && !confirm('登出後無法回到這個匿名帳號，並會清除本機的匿名毛孩紀錄。需要保留時，請先按「取消」，到「資料」匯出備份。確定登出嗎？')) return
    const n = pendingCount()
    if (n && !confirm(`還有 ${n} 筆資料沒上傳到雲端（可能沒網路）。登出後這些改動會留在這台裝置，但不會同步。確定登出？`)) return
    const clear = anonymous || confirm('登出後，要一併清除這台裝置上的毛孩資料嗎？\n・共用或借來的裝置：按「確定」清除（資料都在雲端，下次登入會同步回來）\n・自己的裝置：按「取消」保留')
    setBusy(true)
    try {
      await signOutCloud(clear)
      if (clear && c.user) {
        try { localStorage.removeItem(nicknameKey(c.user.uid)) } catch { /* 儲存空間無法使用 */ }
      }
    } catch { setLogoutError('無法完成登出，請重新整理後確認帳號狀態。') } finally { setBusy(false) }
  }
  const syncNow = async () => { setBusy(true); try { await flushNow() } finally { setBusy(false) } }

  return (
    <Section title="☁️ 帳號與雲端同步">
      {c.status === 'checking' && <p className="small muted">檢查中…</p>}
      {c.status === 'ready' && !c.user && (
        <>
          <AccountNickname />
          <p className="small">{c.guest ? '目前是訪客模式：資料只存在這台裝置，不會同步。' : '尚未登入。'}</p>
          <button className="btn" onClick={() => setGuest(false)}>選擇登入方式</button>
          <p className="muted small">訪客紀錄會留在本機。如要轉移，請先匯出備份。</p>
        </>
      )}
      {c.user && (
        <>
          <AccountNickname key={c.user.uid} accountId={c.user.uid} onLogout={logout} busy={busy} />
          {logoutError && <p role="alert">{logoutError}</p>}
          {anonymous ? (
            <p className="small">匿名登入中。毛孩紀錄只存在這個瀏覽器。登出或清除瀏覽器資料前，請先到「資料」匯出備份。</p>
          ) : <>
          <p className={'small sync-state ' + c.sync} aria-live="polite">
            {PHASE[c.sync]}{c.sync === 'synced' && c.lastSync ? `（${when(c.lastSync)}）` : ''}{c.error ? `：${c.error}` : ''}
          </p>
          <div className="data-acts"><button className="btn sm ghost" onClick={syncNow} disabled={busy || c.sync === 'syncing'}>立即同步</button></div>
          <p className="muted small">改了資料約 1.5 秒後自動上傳；別台裝置改的也會即時出現在這裡。兩台同時拍同一天的鏡頭紀錄，分鐘數會合併、不會互相蓋掉。只有你自己的帳號讀得到。AI 通行碼不會上傳。</p>
          </>}
        </>
      )}
    </Section>
  )
}
