// 帳號登入＋雲端同步（Firebase Auth＋Firestore）。網站仍放 GitHub Pages，Firebase 只負責登入與存資料。
//
// 登入方式：Google、Email（Gmail 等任何信箱＋密碼）、訪客模式（不登入，資料只在這台裝置）。
// 設定寫在 src/firebaseConfig.ts；本機可用 .env 的 VITE_FIREBASE_* 覆蓋；放在 Firebase Hosting 時沒填也會自動讀 /__/firebase/init.json。
// 都沒有就不出現登入畫面，其他功能照常。
// Firebase 的程式用到才載入，不拖慢首頁；用區網 IP 開（例如樹莓派）時不啟用，因為那不是 Firebase 允許的網域。
//
// 同步怎麼做：
// - 每筆資料（毛孩、量測、每日紀錄、觀察、健康紀錄、外出、偏好設定）是 users/{uid}/items 底下的一份文件，
//   文件名稱＝「種類~id」，內容 { j: JSON 字串, del?: true, t: 伺服器時間, by: 裝置 }。刪除寫成 del（墓碑），別台才知道要刪。
// - 這台裝置記住「每份文件上次同步時的指紋」（shadow）。本機資料一變動，等 1.5 秒，把指紋不同的上傳、不見的寫墓碑。
//   上傳成功才更新指紋，所以離線時改的東西，重新整理後也會在連線時補傳。
// - 用 onSnapshot 即時接收別台裝置的變更：這台沒改過的那筆 → 直接換成雲端版本；
//   兩邊都改過同一筆 → 一般資料以這台為準（之後上傳蓋過去），「每日紀錄」則把多支鏡頭的分鐘資料做聯集再上傳，兩邊都不會少。
// - 選哪隻毛孩（activePet）是每台裝置自己的，不同步。AI 通行碼、鏡頭節點身分也不同步。
import { useSyncExternalStore } from 'react'
import type { FirebaseApp, FirebaseOptions } from 'firebase/app'
import type { Auth, User } from 'firebase/auth'
import type { Firestore, Unsubscribe } from 'firebase/firestore'
import { firebaseConfig } from './firebaseConfig'
import { mergeDayLogs, myNode } from './merge'
import { getState, replaceState, setState, subscribe, type DayLog, type State } from './store'

export interface CloudUser { uid: string; name: string; email: string; photo: string; provider: 'google' | 'email' }
export type CloudStatus = 'checking' | 'off' | 'ready'
export type SyncPhase = 'idle' | 'syncing' | 'synced' | 'offline' | 'error'
interface Snap { status: CloudStatus; user: CloudUser | null; guest: boolean; sync: SyncPhase; lastSync: number; error: string }

const GUEST_KEY = 'petlingo.guest'
const SYNC_KEY = 'petlingo.sync'

let snap: Snap = { status: 'checking', user: null, guest: localStorage.getItem(GUEST_KEY) === '1', sync: 'idle', lastSync: 0, error: '' }
const listeners = new Set<() => void>()
const set = (p: Partial<Snap>) => { snap = { ...snap, ...p }; listeners.forEach((l) => l()) }
export const useCloud = () => useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l) }, () => snap)

let fb: { app: FirebaseApp; auth: Auth; db: Firestore } | null = null
let starting: Promise<void> | null = null

function staticConfig(): FirebaseOptions | null {
  if (/^\d+\.\d+\.\d+\.\d+$/.test(location.hostname)) return null
  const e = import.meta.env
  const c = e.VITE_FIREBASE_API_KEY
    ? { apiKey: e.VITE_FIREBASE_API_KEY, authDomain: e.VITE_FIREBASE_AUTH_DOMAIN, projectId: e.VITE_FIREBASE_PROJECT_ID, appId: e.VITE_FIREBASE_APP_ID }
    : firebaseConfig
  if (!c.apiKey || !c.projectId) return null
  return { ...c, authDomain: c.authDomain || `${c.projectId}.firebaseapp.com` }
}
/** 放在 Firebase Hosting（*.web.app、*.firebaseapp.com）時，Hosting 會在同網址提供 /__/firebase/init.json */
const onFirebaseHosting = () => /\.(web\.app|firebaseapp\.com)$/.test(location.hostname)
async function loadConfig(): Promise<FirebaseOptions | null> {
  const c = staticConfig()
  if (c || !onFirebaseHosting()) return c
  try {
    const r = await fetch('/__/firebase/init.json', { cache: 'no-store' })
    if (!r.ok) return null
    const j = (await r.json()) as FirebaseOptions
    return j.apiKey && j.projectId ? { apiKey: j.apiKey, authDomain: j.authDomain || `${j.projectId}.firebaseapp.com`, projectId: j.projectId, appId: j.appId } : null
  } catch { return null }
}
/** 可能有 Firebase 設定（同步判斷，不用等載入）：寫死的設定，或放在 Firebase Hosting 上 */
export const cloudConfigured = () => staticConfig() !== null || onFirebaseHosting()

/** App 一開就呼叫；沒有設定就把狀態設成 off */
export function startCloud() {
  if (!starting) starting = (async () => {
    const cfg = await loadConfig()
    if (!cfg) { set({ status: 'off' }); return }
    const [{ initializeApp }, A, { getFirestore }] = await Promise.all([import('firebase/app'), import('firebase/auth'), import('firebase/firestore')])
    const app = initializeApp(cfg)
    const auth = A.getAuth(app)
    auth.languageCode = 'zh-TW'
    const db = getFirestore(app)
    if (import.meta.env.VITE_FIREBASE_EMULATOR) {
      // 本機測試：npx firebase-tools emulators:start --only auth,firestore --project demo-petlingo
      A.connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true })
      ;(await import('firebase/firestore')).connectFirestoreEmulator(db, '127.0.0.1', 8080)
    }
    fb = { app, auth, db }
    // 手機擋掉彈出視窗時改用整頁跳轉登入，回來時在這裡接住錯誤
    A.getRedirectResult(auth).catch((err) => set({ error: authError(err) }))
    A.onAuthStateChanged(auth, (u: User | null) => {
      const user: CloudUser | null = u ? { uid: u.uid, name: u.displayName ?? '', email: u.email ?? '', photo: u.photoURL ?? '', provider: u.providerData.some((p) => p.providerId === 'google.com') ? 'google' : 'email' } : null
      set({ status: 'ready', user })
      if (user) { setGuest(false); void startSync(user.uid) } else stopSync()
    })
  })().catch((err) => { console.warn('Firebase 初始化失敗', err); set({ status: 'off' }) })
  return starting
}

export function setGuest(on: boolean) {
  if (on) localStorage.setItem(GUEST_KEY, '1')
  else localStorage.removeItem(GUEST_KEY)
  set({ guest: on, error: '' })
}

// ---------------- 登入／登出 ----------------
const ERR: Record<string, string> = {
  'auth/popup-closed-by-user': '登入視窗被關掉了。',
  'auth/cancelled-popup-request': '登入視窗被關掉了。',
  'auth/unauthorized-domain': '這個網址還沒加進 Firebase 的「已授權網域」。',
  'auth/operation-not-allowed': 'Firebase 還沒開啟這種登入方式。',
  'auth/network-request-failed': '連不上網路。',
  'auth/internal-error': '連不上 Google 登入服務，請檢查網路後再試一次。',
  'auth/invalid-email': 'Email 格式不對。',
  'auth/missing-password': '請輸入密碼。',
  'auth/missing-email': '請輸入 Email。',
  'auth/invalid-credential': 'Email 或密碼不對。',
  'auth/wrong-password': 'Email 或密碼不對。',
  'auth/user-not-found': '這個 Email 還沒註冊。',
  'auth/email-already-in-use': '這個 Email 已經註冊過了，請直接登入（或用 Google 登入）。',
  'auth/weak-password': '密碼至少要 6 個字。',
  'auth/too-many-requests': '嘗試太多次，請稍後再試。',
  'auth/account-exists-with-different-credential': '這個 Email 已經用別的方式登入過，請改用那個方式。',
  'permission-denied': '雲端拒絕存取（Firestore 的規則還沒貼上 firestore.rules）。',
  'unavailable': '連不上雲端，連線後會自動同步。',
}
export const authError = (err: unknown) => ERR[(err as { code?: string })?.code ?? ''] ?? `發生錯誤：${(err as Error)?.message ?? err}`

async function ready() {
  await startCloud()
  if (!fb) throw new Error('沒有 Firebase 設定')
  return { auth: fb.auth, A: await import('firebase/auth') }
}

export async function signInGoogle() {
  const { auth, A } = await ready()
  const provider = new A.GoogleAuthProvider()
  provider.setCustomParameters({ prompt: 'select_account' })
  try { await A.signInWithPopup(auth, provider) }
  catch (err) {
    if ((err as { code?: string }).code === 'auth/popup-blocked') return A.signInWithRedirect(auth, provider)
    throw err
  }
}
export async function signInEmail(email: string, password: string) {
  const { auth, A } = await ready()
  await A.signInWithEmailAndPassword(auth, email.trim(), password)
}
export async function signUpEmail(email: string, password: string) {
  const { auth, A } = await ready()
  await A.createUserWithEmailAndPassword(auth, email.trim(), password)
}
export async function resetPassword(email: string) {
  const { auth, A } = await ready()
  await A.sendPasswordResetEmail(auth, email.trim())
}

/** 登出；clearLocal＝順便清掉這台裝置上的資料（雲端還在，下次登入會同步回來） */
export async function signOutCloud(clearLocal: boolean) {
  if (!fb) return
  await flushNow().catch(() => {})
  const A = await import('firebase/auth')
  stopSync()
  await A.signOut(fb.auth)
  if (clearLocal) {
    localStorage.removeItem(SYNC_KEY)
    replaceState({ ...getState(), pets: [], readings: [], days: [], observations: [], records: [], outings: [], activePet: '' })
  }
}

// ---------------- 同步 ----------------
type Kind = 'pets' | 'readings' | 'days' | 'observations' | 'records' | 'outings' | 'prefs'
const LISTS = ['pets', 'readings', 'observations', 'records', 'outings'] as const
const TOMB = '-'
const safeId = (s: string) => s.replace(/[/\s]/g, '_').slice(0, 300)
const dayKey = (d: DayLog) => 'days~' + safeId(`${d.petId}_${d.date}`)

/** 53 位元雜湊當指紋（存全文會把 localStorage 塞爆，照片很大） */
function hash(str: string) {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57
  for (let i = 0; i < str.length; i++) { const c = str.charCodeAt(i); h1 = Math.imul(h1 ^ c, 2654435761); h2 = Math.imul(h2 ^ c, 1597334677) }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36)
}

/** 把 State 拆成一份份要同步的文件 */
function itemsOf(s: State): Map<string, string> {
  const m = new Map<string, string>()
  for (const k of LISTS) for (const r of s[k] as { id: string }[]) m.set(`${k}~${safeId(r.id)}`, JSON.stringify(r))
  for (const d of s.days) m.set(dayKey(d), JSON.stringify(d))
  m.set('prefs~all', JSON.stringify({ zones: s.zones, settings: s.settings }))
  return m
}

/** 把雲端來的變更套進 State（value null＝刪除） */
export function applyItems(s: State, changes: { key: string; value: unknown | null }[]): State {
  const next: State = { ...s }
  const copied = new Set<string>()
  const list = <T,>(k: string, arr: T[]): T[] => {
    if (copied.has(k)) return arr
    copied.add(k)
    return [...arr]
  }
  for (const { key, value } of changes) {
    const kind = key.slice(0, key.indexOf('~')) as Kind
    if (kind === 'prefs') {
      const v = value as Partial<Pick<State, 'zones' | 'settings'>> | null
      if (v?.zones) next.zones = v.zones
      if (v?.settings) next.settings = { ...next.settings, ...v.settings }
      continue
    }
    if (kind === 'days') {
      next.days = list('days', next.days)
      const i = next.days.findIndex((d) => dayKey(d) === key)
      if (value === null) { if (i >= 0) next.days.splice(i, 1) }
      else if (i >= 0) next.days[i] = value as DayLog
      else next.days.push(value as DayLog)
      continue
    }
    if (!(LISTS as readonly string[]).includes(kind)) continue
    const k = kind as (typeof LISTS)[number]
    const arr = list(k, next[k] as { id: string }[])
    const i = arr.findIndex((r) => `${k}~${safeId(r.id)}` === key)
    if (value === null) { if (i >= 0) arr.splice(i, 1) }
    else if (i >= 0) arr[i] = value as { id: string }
    else arr.push(value as { id: string })
    ;(next as unknown as Record<string, unknown>)[k] = arr
  }
  if (next.activePet && !next.pets.some((p) => p.id === next.activePet)) next.activePet = next.pets[0]?.id ?? ''
  if (!next.activePet && next.pets.length) next.activePet = next.pets[0].id
  return next
}

let syncUid = ''
let shadow: Record<string, string> = {}
let unsubSnap: Unsubscribe | null = null
let unsubStore: (() => void) | null = null
let timer: ReturnType<typeof setTimeout> | undefined
let pushing: Promise<void> | null = null
let again = false
let gotFirst = false

function saveShadow() {
  try { localStorage.setItem(SYNC_KEY, JSON.stringify({ uid: syncUid, shadow })) } catch { /* 空間不足：下次會整批比對重傳，不影響正確性 */ }
}
const hasData = (s: State) => s.pets.length + s.readings.length + s.days.length + s.observations.length + s.records.length + s.outings.length > 0
const EMPTY_DATA = { pets: [], readings: [], days: [], observations: [], records: [], outings: [], activePet: '' }

async function startSync(uid: string) {
  if (syncUid === uid) return
  stopSync()
  syncUid = uid
  let saved: { uid?: string; shadow?: Record<string, string> } = {}
  try { saved = JSON.parse(localStorage.getItem(SYNC_KEY) ?? '{}') } catch { /* 重來 */ }
  // 這台裝置上是另一個帳號的資料：不要不聲不響混進這個帳號
  if (saved.uid && saved.uid !== uid && hasData(getState()) && confirm('這台裝置上的資料屬於另一個帳號。要先清除，再載入你自己的雲端資料嗎？\n（按「取消」會把這些資料合併進你的帳號）')) {
    replaceState({ ...getState(), ...EMPTY_DATA })
  }
  shadow = saved.uid === uid && saved.shadow ? saved.shadow : {}
  saveShadow()
  gotFirst = false
  set({ sync: 'syncing', error: '' })
  const F = await import('firebase/firestore')
  if (!fb || syncUid !== uid) return
  unsubSnap = F.onSnapshot(F.collection(fb.db, 'users', uid, 'items'), (qs) => {
    const local = itemsOf(getState())
    const changes: { key: string; value: unknown | null }[] = []
    for (const ch of qs.docChanges()) {
      if (ch.type === 'removed' || ch.doc.metadata.hasPendingWrites) continue
      const key = ch.doc.id
      const d = ch.doc.data() as { j?: string; del?: boolean }
      const rh = d.del || typeof d.j !== 'string' ? TOMB : hash(d.j)
      if (shadow[key] === rh) continue
      let remote: unknown | null = null
      try { remote = rh === TOMB ? null : JSON.parse(d.j!) } catch { continue }
      const mine = local.get(key)
      const dirty = (mine !== undefined ? hash(mine) : TOMB) !== (shadow[key] ?? TOMB)
      shadow[key] = rh
      if (!dirty) { if (mine !== undefined || remote !== null) changes.push({ key, value: remote }) }
      else if (mine !== undefined && remote !== null && key.startsWith('days~')) changes.push({ key, value: mergeDayLogs(JSON.parse(mine) as DayLog, remote as DayLog) })
      // 其他「兩邊都改過」：以這台為準，下面的 schedule() 會把它傳上去
    }
    saveShadow()
    if (changes.length) setState((s) => applyItems(s, changes))
    if (!qs.metadata.fromCache || gotFirst) { gotFirst = true; schedule(0) }
    else if (!navigator.onLine) set({ sync: 'offline' })
  }, (err) => set({ sync: 'error', error: authError(err) }))
  unsubStore = subscribe(() => schedule(1500))
  addEventListener('online', onNet); addEventListener('offline', onNet)
}

function stopSync() {
  unsubSnap?.(); unsubSnap = null
  unsubStore?.(); unsubStore = null
  clearTimeout(timer)
  removeEventListener('online', onNet); removeEventListener('offline', onNet)
  syncUid = ''; gotFirst = false
  set({ sync: 'idle' })
}
const onNet = () => { if (navigator.onLine) schedule(0); else set({ sync: 'offline' }) }

function schedule(ms: number) {
  if (!syncUid || !gotFirst) return
  clearTimeout(timer)
  timer = setTimeout(() => { void push() }, ms)
}

/** 立即把還沒上傳的變更送出（「立即同步」按鈕、登出前） */
export async function flushNow() {
  clearTimeout(timer)
  await push()
  while (pushing) await pushing
}

/** 還有幾筆沒上傳（登出前提醒用） */
export function pendingCount() {
  if (!syncUid) return 0
  const cur = itemsOf(getState())
  let n = 0
  for (const [key, json] of cur) if (shadow[key] !== hash(json)) n++
  for (const key of Object.keys(shadow)) if (!cur.has(key) && shadow[key] !== TOMB) n++
  return n
}

function push(): Promise<void> {
  if (pushing) { again = true; return pushing }
  if (!fb || !syncUid || !gotFirst) return Promise.resolve()
  const uid = syncUid, db = fb.db
  pushing = (async () => {
    const F = await import('firebase/firestore')
    const cur = itemsOf(getState())
    const ops: { key: string; json: string | null; h: string }[] = []
    for (const [key, json] of cur) { const h = hash(json); if (shadow[key] !== h) ops.push({ key, json, h }) }
    for (const key of Object.keys(shadow)) if (!cur.has(key) && shadow[key] !== TOMB) ops.push({ key, json: null, h: TOMB })
    if (!ops.length) { set({ sync: 'synced', lastSync: snap.lastSync || Date.now(), error: '' }); return }
    set({ sync: navigator.onLine ? 'syncing' : 'offline' })
    const by = myNode().name
    // 一批最多 400 份、約 4 MB（Firestore 一次請求上限 500 份／10 MiB；一份文件上限 1 MiB）
    let batch = F.writeBatch(db), inBatch: typeof ops = [], bytes = 0
    const commit = async () => {
      if (!inBatch.length) return
      await batch.commit()
      if (syncUid !== uid) return
      for (const o of inBatch) shadow[o.key] = o.h
      saveShadow()
      batch = F.writeBatch(db); inBatch = []; bytes = 0
    }
    let skipped = 0
    for (const o of ops) {
      const size = (o.json?.length ?? 0) * 3
      if (size > 1_000_000) { skipped++; continue }
      if (inBatch.length >= 400 || bytes + size > 4_000_000) await commit()
      const ref = F.doc(db, 'users', uid, 'items', o.key)
      batch.set(ref, o.json === null ? { del: true, t: F.serverTimestamp(), by } : { j: o.json, t: F.serverTimestamp(), by })
      inBatch.push(o); bytes += size
    }
    await commit()
    set({ sync: 'synced', lastSync: Date.now(), error: skipped ? `有 ${skipped} 筆資料太大（照片太多），沒有同步。` : '' })
  })().catch((err) => { set({ sync: 'error', error: authError(err) }) }).finally(() => {
    pushing = null
    if (again) { again = false; schedule(500) }
  })
  return pushing
}
