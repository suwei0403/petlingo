import { accountKey } from './store'
// 分享：兩種方式
// 1. 離線限時連結（link）：整包資料壓縮後放在網址 # 後面，不經過任何伺服器。
//    只能「到期失效」，發出去就收不回來；QR Code 容量有限，所以不放照片。
// 2. 安全分享（secure）：資料先在這台電腦用 AES-GCM 加密，密文暫存在 Cloudflare 中繼伺服器（KV），
//    解密金鑰只放在網址 # 後面（瀏覽器不會把 # 後面送給伺服器），所以伺服器看不到內容。
//    可以設成「開一次就銷毀」，也可以隨時由飼主撤銷；可以附照片。
import { useSyncExternalStore } from 'react'
import { lanOrigins, getCode, RELAY_URL } from './ai'

export type ShareKind = 'vet' | 'passport'

// ---------------- 共用：壓縮與 base64url ----------------
export const b64url = (u: Uint8Array) => { let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') }
export const unb64url = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))

async function pipe(data: Uint8Array, t: CompressionStream | DecompressionStream) {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(t)
  return new Uint8Array(await new Response(stream).arrayBuffer())
}
// 小數點縮短，網址才不會太長
const toJson = (o: unknown) => JSON.stringify(o, (_k, v) => (typeof v === 'number' && !Number.isInteger(v) ? Math.round(v * 100) / 100 : v))
export const pack = async (o: unknown) => pipe(new TextEncoder().encode(toJson(o)), new CompressionStream('deflate-raw'))
export const unpack = async <T>(u: Uint8Array): Promise<T> => JSON.parse(new TextDecoder().decode(await pipe(u, new DecompressionStream('deflate-raw'))))

/** 分享出去的內容都帶這些欄位 */
export interface Envelope<T> { k: ShareKind; exp: number; once?: boolean; data: T }

// ---------------- 1. 離線限時連結 ----------------
export async function encodeLink<T>(k: ShareKind, data: T, hours: number) {
  return b64url(await pack({ k, exp: Date.now() + hours * 3600_000, data } satisfies Envelope<T>))
}
/** 舊版獸醫連結（沒有 k、資料直接在最外層）也要能打開 */
export async function decodeLink(code: string): Promise<Envelope<unknown>> {
  const o = await unpack<Record<string, unknown>>(unb64url(code))
  if (o.k && o.data) return o as unknown as Envelope<unknown>
  return { k: 'vet', exp: (o.exp as number) ?? 0, data: o }
}

// ---------------- 2. 安全分享（加密＋伺服器暫存） ----------------
const SHARE_URL = RELAY_URL.replace(/\/api\/ai$/, '/api/share')
const shareEndpoint = () => SHARE_URL

export interface Issued {
  id: string
  token: string // 撤銷用，只存在這台電腦
  kind: ShareKind
  petName: string
  made: number
  exp: number
  once: boolean
  photos: number
  /** 本機記住的最後狀態（查詢後更新） */
  status?: 'alive' | 'opened' | 'revoked' | 'expired' | 'unknown'
  openedAt?: number
}

const ISSUED_KEY = accountKey('petlingo.shares')
let issued: Issued[] = (() => { try { return JSON.parse(localStorage.getItem(ISSUED_KEY) ?? '[]') } catch { return [] } })()
const il = new Set<() => void>()
function saveIssued(next: Issued[]) {
  // 到期超過 7 天的就不必再列了
  issued = next.filter((x) => x.exp > Date.now() - 7 * 86400_000)
  try { localStorage.setItem(ISSUED_KEY, JSON.stringify(issued)) } catch { /* 空間滿就算了 */ }
  il.forEach((l) => l())
}
export const useIssued = () => useSyncExternalStore((l) => { il.add(l); return () => il.delete(l) }, () => issued)

async function aesKey() {
  return crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt'])
}

export class ShareError extends Error {
  constructor(public why: string) { super(why) }
}

/** 建立安全分享。回傳要給獸醫的網址。失敗丟 ShareError（why：code、not_configured、too_big、too_many、network…） */
export async function createSecure<T>(k: ShareKind, data: T, opt: { hours: number; once: boolean; petName: string; photos: number }) {
  const exp = Date.now() + opt.hours * 3600_000
  const plain = await pack({ k, exp, once: opt.once, data } satisfies Envelope<T>)
  const key = await aesKey()
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plain as BufferSource))
  const blob = new Uint8Array(12 + ct.length)
  blob.set(iv); blob.set(ct, 12)
  let r: Response
  try {
    r = await fetch(shareEndpoint(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream', 'X-PetLingo-Code': getCode(), 'X-Share-Ttl': String(Math.round(opt.hours * 3600)), 'X-Share-Once': opt.once ? '1' : '0' },
      body: blob,
    })
  } catch { throw new ShareError('network') }
  const j = (await r.json().catch(() => ({}))) as { id?: string; token?: string; why?: string }
  if (!r.ok || !j.id || !j.token) throw new ShareError(j.why ?? `http_${r.status}`)
  const raw = new Uint8Array(await crypto.subtle.exportKey('raw', key))
  const url = `${await viewerOrigin()}${location.pathname}#s=${j.id}.${b64url(raw)}`
  saveIssued([{ id: j.id, token: j.token, kind: k, petName: opt.petName, made: Date.now(), exp, once: opt.once, photos: opt.photos, status: 'alive' }, ...issued])
  return { url, id: j.id }
}

/** 獸醫端：下載密文並解密。開一次就銷毀的分享，伺服器在這一步就把它刪掉。 */
export async function openSecure(id: string, keyB64: string): Promise<Envelope<unknown>> {
  let r: Response
  try { r = await fetch(`${shareEndpoint()}/${encodeURIComponent(id)}`) } catch { throw new ShareError('network') }
  if (r.status === 404) throw new ShareError('gone')
  if (r.status === 410) throw new ShareError(((await r.json().catch(() => ({}))) as { why?: string }).why ?? 'gone')
  if (!r.ok) throw new ShareError(`http_${r.status}`)
  const blob = new Uint8Array(await r.arrayBuffer())
  try {
    const key = await crypto.subtle.importKey('raw', unb64url(keyB64) as BufferSource, 'AES-GCM', false, ['decrypt'])
    const plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: blob.subarray(0, 12) }, key, blob.subarray(12)))
    return await unpack<Envelope<unknown>>(plain)
  } catch { throw new ShareError('bad_key') }
}

/** 飼主撤銷：伺服器上的密文立刻刪掉，之後誰掃都打不開。 */
export async function revokeSecure(id: string) {
  const it = issued.find((x) => x.id === id)
  if (!it) return
  try {
    const r = await fetch(`${shareEndpoint()}/${encodeURIComponent(id)}`, { method: 'DELETE', headers: { 'X-Share-Token': it.token } })
    if (!r.ok && r.status !== 404) throw new ShareError(`http_${r.status}`)
  } catch (e) { throw e instanceof ShareError ? e : new ShareError('network') }
  saveIssued(issued.map((x) => (x.id === id ? { ...x, status: 'revoked' } : x)))
}

/** 查詢狀態（不會把「開一次」的分享用掉） */
export async function refreshStatus() {
  const live = issued.filter((x) => x.status === 'alive' || x.status === 'unknown' || !x.status)
  if (!live.length) return
  const upd = await Promise.all(live.map(async (x): Promise<Issued> => {
    if (x.exp < Date.now()) return { ...x, status: 'expired' }
    try {
      const r = await fetch(`${shareEndpoint()}/${encodeURIComponent(x.id)}/status`, { headers: { 'X-Share-Token': x.token } })
      const j = (await r.json().catch(() => ({}))) as { state?: Issued['status']; openedAt?: number }
      return { ...x, status: j.state ?? 'unknown', openedAt: j.openedAt }
    } catch { return { ...x, status: 'unknown' } }
  }))
  const m = new Map(upd.map((x) => [x.id, x]))
  saveIssued(issued.map((x) => m.get(x.id) ?? x))
}
export const forgetIssued = (id: string) => saveIssued(issued.filter((x) => x.id !== id))

/** 中繼伺服器有沒有開啟分享功能（KV 綁好了沒、有沒有通行碼） */
export async function secureAvailable(): Promise<'ok' | 'no_code' | 'not_configured' | 'offline'> {
  if (!getCode()) return 'no_code'
  try {
    const r = await fetch(shareEndpoint())
    const j = (await r.json().catch(() => ({}))) as { configured?: boolean }
    return r.ok && j.configured ? 'ok' : 'not_configured'
  } catch { return 'offline' }
}

/** 本機開發時，網址改成區網 IP，手機掃了才打得開 */
export async function viewerOrigin() {
  const local = /^(localhost|127\.)/.test(location.hostname)
  const lan = local ? await lanOrigins() : []
  return local && lan[0] ? lan[0] : location.origin
}

export const WHY_TEXT: Record<string, string> = {
  code: 'AI 通行碼不正確，請到「設定」重新輸入。',
  no_code: '安全分享要先在「設定」輸入 AI 通行碼。',
  not_configured: '中繼伺服器還沒開啟分享功能（需要綁定 KV 儲存空間）。',
  too_big: '內容太大（照片太多），請少選幾張照片。',
  too_many: '短時間內分享太多次，請稍後再試。',
  network: '連不上中繼伺服器，請確認網路。',
  offline: '連不上中繼伺服器，請確認網路。',
  gone: '這個分享已經被撤銷、已被開啟過，或已經過期。',
  opened: '這是「開一次就銷毀」的分享，已經被開啟過了。',
  bad_key: '連結不完整（金鑰錯誤），無法解密。',
}
export const whyText = (w: string) => WHY_TEXT[w] ?? `分享失敗（${w}）`
