import { useState } from 'react'
import { authError, resetPassword, setGuest, signInAnonymous, signInEmail, signInGoogle, signUpEmail, useCloud } from '../cloud'
import paw from '../paw.svg'
import '../styles/login.css'

export const GoogleLogo = () => (
  <svg viewBox="0 0 48 48" width="20" height="20" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9.1 3.6l6.8-6.8C35.8 2.4 30.3 0 24 0 14.6 0 6.6 5.4 2.6 13.2l7.9 6.2C12.4 13.6 17.7 9.5 24 9.5z"/><path fill="#4285F4" d="M46.1 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.4c-.5 2.9-2.2 5.3-4.6 6.9l7.4 5.8c4.3-4 6.9-9.9 6.9-17.2z"/><path fill="#FBBC05" d="M10.5 28.6c-.5-1.4-.8-3-.8-4.6s.3-3.2.8-4.6l-7.9-6.2C.9 16.6 0 20.2 0 24s.9 7.4 2.6 10.8l7.9-6.2z"/><path fill="#34A853" d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.4-5.8c-2.1 1.4-4.8 2.3-8.5 2.3-6.3 0-11.6-4.1-13.5-9.8l-7.9 6.2C6.6 42.6 14.6 48 24 48z"/></svg>
)

/** 沒登入、也沒選訪客模式時看到的畫面 */
export default function LoginGate() {
  const c = useCloud()
  const [mode, setMode] = useState<'pick' | 'email'>('pick')
  const [signup, setSignup] = useState(false)
  const [email, setEmail] = useState('')
  const [pw, setPw] = useState('')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')
  const [ok, setOk] = useState(false)

  const run = async (f: () => Promise<void>, done = '') => {
    setBusy(true); setMsg(''); setOk(false)
    try { await f(); if (done) { setMsg(done); setOk(true) } } catch (e) { setMsg(authError(e)) } finally { setBusy(false) }
  }
  const submit = (e: React.FormEvent) => {
    e.preventDefault()
    if (signup && pw.length < 6) { setMsg('密碼至少要 6 個字。'); return }
    run(() => (signup ? signUpEmail(email, pw) : signInEmail(email, pw)))
  }
  const forgot = () => {
    if (!email.trim()) { setMsg('請先在上面輸入你的 Email，再按「忘記密碼」。'); return }
    run(() => resetPassword(email), `已寄出重設密碼的信到 ${email.trim()}，請到信箱收信（也看一下垃圾郵件）。`)
  }

  return (
    <div className="login-wrap">
      <main className="login-card" aria-labelledby="login-title">
        <img className="login-mark" src={paw} alt="" />
        <h1 id="login-title">毛語蒟蒻 <small>PetLingo</small></h1>
        <p className="login-sub">第一次使用嗎？選擇 Google 即可建立帳號，也可以匿名體驗。</p>

        {c.status === 'checking' ? <p className="login-wait" aria-live="polite">載入中…</p> : mode === 'pick' ? (
          <div className="login-opts">
            <button className="login-btn google" onClick={() => run(signInGoogle)} disabled={busy}><GoogleLogo />用 Google 帳號登入</button>
            <button className="login-btn" onClick={() => run(signInAnonymous)} disabled={busy} aria-describedby="anon-note"><span aria-hidden="true">🐾</span>匿名登入</button>
            <p className="login-note" id="anon-note">免填信箱與密碼。匿名紀錄只存在這個瀏覽器，登出後無法找回。想跨裝置同步，請用 Google 或 Email 登入。</p>
            <button className="login-btn mail" onClick={() => { setMode('email'); setMsg('') }} disabled={busy}><span aria-hidden="true">✉️</span>用 Email 和密碼登入</button>
            <div className="login-or"><span>或</span></div>
            <button className="login-btn guest" onClick={() => setGuest(true)} disabled={busy}><span aria-hidden="true">👀</span>使用本機訪客模式</button>
            <p className="login-note">訪客模式不建立帳號。同一個瀏覽器的訪客共用紀錄。</p>
          </div>
        ) : (
          <form className="login-form" onSubmit={submit}>
            <label>Email<input type="email" autoComplete="email" inputMode="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@gmail.com" /></label>
            <label>密碼<input type="password" autoComplete={signup ? 'new-password' : 'current-password'} required minLength={signup ? 6 : undefined} value={pw} onChange={(e) => setPw(e.target.value)} placeholder={signup ? '至少 6 個字' : ''} /></label>
            <button className="btn login-submit" type="submit" disabled={busy}>{busy ? '請稍候…' : signup ? '註冊並登入' : '登入'}</button>
            <div className="login-links">
              <button type="button" className="link" onClick={() => { setSignup(!signup); setMsg('') }}>{signup ? '已經有帳號？登入' : '還沒有帳號？註冊'}</button>
              {!signup && <button type="button" className="link" onClick={forgot} disabled={busy}>忘記密碼</button>}
            </div>
            <button type="button" className="link login-back" onClick={() => { setMode('pick'); setMsg('') }}>← 其他登入方式</button>
          </form>
        )}
        {(msg || c.error) && <p className={'login-msg' + (ok && msg ? ' ok' : '')} role={ok ? 'status' : 'alert'}>{msg || c.error}</p>}
      </main>
      <p className="login-foot">觀察與紀錄的輔助工具，不提供診斷。</p>
    </div>
  )
}
