import { useEffect, useState } from 'react'
import { useAiMode } from './ai'
import { useCam } from './camera'
import Camera from './pages/Camera'
import Decode from './pages/Decode'
import Library from './pages/Library'
import Home from './pages/Home'
import Outing from './pages/Outing'
import Passport from './pages/Passport'
import Sense from './pages/Sense'
import Settings from './pages/Settings'
import Vet, { SharedView } from './pages/Vet'
import { useStore } from './store'
import { PetSwitch } from './ui'

const PAGES = [
  { id: 'home', name: '今日總覽', C: Home },
  { id: 'sense', name: '看見變化', C: Sense },
  { id: 'camera', name: '鏡頭觀察', C: Camera },
  { id: 'decode', name: '毛語解碼', C: Decode },
  { id: 'library', name: '知識庫', C: Library },
  { id: 'outing', name: '外出提醒', C: Outing },
  { id: 'passport', name: '健康護照', C: Passport },
  { id: 'vet', name: '獸醫摘要', C: Vet },
  { id: 'settings', name: '設定', C: Settings },
] as const

const route = () => location.hash.replace(/^#\/?/, '')

export function go(id: string) { location.hash = '/' + id }

export default function App() {
  const [r, setR] = useState(route())
  useEffect(() => {
    const f = () => { setR(route()); window.scrollTo(0, 0) }
    window.addEventListener('hashchange', f)
    return () => window.removeEventListener('hashchange', f)
  }, [])
  const s = useStore()
  const ai = useAiMode()
  const cam = useCam()

  if (r.startsWith('share=')) return <SharedView code={r.slice(6)} />

  const id = r.split('?')[0] || 'home'
  const page = PAGES.find((p) => p.id === id) ?? PAGES[0]
  const noPets = !s.pets.length
  const Page = noPets && page.id !== 'settings' && page.id !== 'library' ? Home : page.C
  return (
    <div className="app">
      <header className="top">
        <button className="brand" onClick={() => go('home')}>🐾 毛語蒟蒻 <small>PetLingo</small></button>
        <nav>
          {PAGES.map((p) => <button key={p.id} className={p.id === page.id ? 'on' : ''} onClick={() => go(p.id)}>{p.name}</button>)}
        </nav>
        <span className="grow" />
        {cam.running && page.id !== 'camera' && <button className="cam-badge" onClick={() => go('camera')}>{cam.recording ? '● 鏡頭記錄中' : '● 鏡頭開啟中'}</button>}
        <PetSwitch />
        <span className={'aimode ' + ai} title="毛語解碼的說明方式">{ai === 'llm' ? 'AI 解碼：Claude' : 'AI 解碼：規則版'}</span>
      </header>
      <main><Page /></main>
      <footer className="foot">毛語蒟蒻 PetLingo 是觀察與紀錄的輔助工具，不提供診斷。毛孩身體不舒服時，請諮詢獸醫師。</footer>
    </div>
  )
}
