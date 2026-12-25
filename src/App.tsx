import { useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { useAiMode } from './ai'
import { useCam } from './camera'
import { cloudConfigured, startCloud, useCloud } from './cloud'
import LoginGate from './components/LoginGate'
import Camera from './pages/Camera'
import Decode from './pages/Decode'
import Library from './pages/Library'
import Home from './pages/Home'
import Outing from './pages/Outing'
import Passport from './pages/Passport'
import Sense from './pages/Sense'
import Settings from './pages/Settings'
import Vet, { SharedView } from './pages/Vet'
import paw from './paw.svg'
import { useStore } from './store'
import { PetSwitch } from './ui'

const PAGES = [
  { id: 'home', name: '今日總覽', short: '總覽', ico: '🏠', group: '每天看', C: Home },
  { id: 'sense', name: '看見變化', short: '變化', ico: '📡', group: '每天看', C: Sense },
  { id: 'camera', name: '鏡頭觀察', short: '鏡頭', ico: '📷', group: '每天看', C: Camera },
  { id: 'decode', name: '毛語解碼', short: '解碼', ico: '🔎', group: '查原因', C: Decode },
  { id: 'library', name: '知識庫', short: '知識庫', ico: '📚', group: '查原因', C: Library },
  { id: 'outing', name: '外出提醒', short: '外出', ico: '☀️', group: '照顧與分享', C: Outing },
  { id: 'passport', name: '健康護照', short: '護照', ico: '📘', group: '照顧與分享', C: Passport },
  { id: 'vet', name: '獸醫摘要', short: '獸醫', ico: '🩺', group: '照顧與分享', C: Vet },
  { id: 'settings', name: '設定', short: '設定', ico: '⚙️', group: '', C: Settings },
] as const

/** 手機底部分頁列放最常用的 4 個，其餘收在「更多」 */
const TABS = ['home', 'sense', 'decode', 'passport'] as const

const route = () => location.hash.replace(/^#\/?/, '')

export function go(id: string) { location.hash = '/' + id }

const canVT = typeof document !== 'undefined' && 'startViewTransition' in document
const reduced = () => typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches

export default function App() {
  const [r, setR] = useState(route())
  const sheet = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    if (canVT) document.documentElement.classList.add('vt')
    const f = () => {
      const next = route()
      const apply = () => { flushSync(() => setR(next)); window.scrollTo(0, 0) }
      sheet.current?.open && sheet.current.close()
      // View Transitions（Chrome/Edge/Safari 18+）；Firefox 或偏好減少動態時直接換頁，由 CSS 淡入
      if (canVT && !reduced()) {
        // 連續換頁時前一個動畫會被跳過，它的 promise 會 reject：接住，避免主控台出現未處理的錯誤
        const t = (document as Document & { startViewTransition: (cb: () => void) => { ready: Promise<void>; finished: Promise<void> } }).startViewTransition(apply)
        t.ready.catch(() => {}); t.finished.catch(() => {})
      }
      else apply()
    }
    window.addEventListener('hashchange', f)
    return () => window.removeEventListener('hashchange', f)
  }, [])
  const s = useStore()
  const ai = useAiMode()
  const cam = useCam()
  const cloud = useCloud()
  useEffect(() => { void startCloud() }, [])

  if (r.startsWith('share=')) return <SharedView code={r.slice(6)} />
  if (r.startsWith('s=')) return <SharedView code={r.slice(2)} secure />
  // 有設定 Firebase、沒登入、也沒選訪客模式 → 先看到登入畫面（獸醫開分享連結不用登入）
  if (cloudConfigured() && cloud.status !== 'off' && !cloud.user && !cloud.guest) return <LoginGate />

  // #merge=…：別台鏡頭的 QR Code／連結 → 到鏡頭觀察頁確認合併
  const merging = r.startsWith('merge=')
  const id = merging ? 'camera' : r.split('?')[0] || 'home'
  const page = PAGES.find((p) => p.id === id) ?? PAGES[0]
  const noPets = !s.pets.length
  const Page = noPets && !merging && page.id !== 'settings' && page.id !== 'library' ? Home : page.C
  const moreOn = !(TABS as readonly string[]).includes(page.id)
  const item = (p: (typeof PAGES)[number], label: string = p.name) => (
    <button key={p.id} className={'nav-item' + (p.id === page.id ? ' on' : '')} aria-current={p.id === page.id ? 'page' : undefined} onClick={() => go(p.id)}>
      <span className="ico" aria-hidden="true">{p.ico}</span>{label}
    </button>
  )
  const brand = (
    <button className="brand" onClick={() => go('home')} aria-label="毛語蒟蒻 PetLingo 回到今日總覽">
      <img className="brand-mark" src={paw} alt="" />毛語蒟蒻 <small>PetLingo</small>
    </button>
  )
  const camBadge = cam.running && page.id !== 'camera' && (
    <button className="cam-badge" onClick={() => go('camera')}><span className="dot" aria-hidden="true" />{cam.recording ? '鏡頭記錄中' : '鏡頭開啟中'}</button>
  )
  const aiTag = <span className={'aimode ' + ai} title="毛語解碼的說明方式">{ai === 'llm' ? 'AI 解碼：Claude' : 'AI 解碼：規則版'}</span>
  let lastGroup = ''
  return (
    <div className="app">
      <aside className="sidebar" aria-label="主選單">
        {brand}
        <nav aria-label="頁面">
          {PAGES.map((p) => {
            const head = p.group && p.group !== lastGroup ? <div className="nav-group" key={'g' + p.group}>{p.group}</div> : p.id === 'settings' ? <div className="nav-group" key="g-set">&nbsp;</div> : null
            lastGroup = p.group
            return [head, item(p)]
          })}
        </nav>
        <p className="sidebar-foot">觀察與紀錄的輔助工具，不提供診斷。</p>
      </aside>
      <header className="top">
        {brand}
        <div className="top-tools">
          {camBadge}
          <PetSwitch />
          {aiTag}
        </div>
      </header>
      <nav className="navbar" aria-label="頁面">
        <div className="nav-scroll">{PAGES.map((p) => item(p))}</div>
      </nav>
      <main id="main"><div className="page" key={page.id}><Page /></div></main>
      <footer className="foot">毛語蒟蒻 PetLingo 是觀察與紀錄的輔助工具，不提供診斷。毛孩身體不舒服時，請諮詢獸醫師。</footer>

      <nav className="tabbar" aria-label="主要頁面">
        {TABS.map((tid) => {
          const p = PAGES.find((x) => x.id === tid)!
          return (
            <button key={tid} className={'tab' + (tid === page.id ? ' on' : '')} aria-current={tid === page.id ? 'page' : undefined} onClick={() => go(tid)}>
              <span className="ico" aria-hidden="true">{p.ico}</span>{p.short}
            </button>
          )
        })}
        <button className={'tab' + (moreOn ? ' on' : '')} aria-haspopup="dialog" onClick={() => sheet.current?.showModal()}>
          <span className="ico" aria-hidden="true">☰</span>{moreOn ? page.short : '更多'}
        </button>
      </nav>
      <dialog className="sheet" ref={sheet} aria-label="全部頁面" onClick={(e) => { if (e.target === e.currentTarget) e.currentTarget.close() }}>
        <div className="sheet-grip" aria-hidden="true" />
        <div className="sheet-h"><b>全部頁面</b><button className="link" onClick={() => sheet.current?.close()}>關閉</button></div>
        <div className="sheet-grid">{PAGES.map((p) => item(p))}</div>
        <div className="sheet-extra">{aiTag}</div>
      </dialog>
    </div>
  )
}
