// 前端呼叫 Claude：本機版走同一台伺服器的 ./api/ai；網頁版（GitHub Pages）走 Cloudflare 中繼伺服器。
// 金鑰只在伺服器端。網頁版另外需要「AI 通行碼」，只存在這台裝置（不會進備份檔）。
// 任何失敗都回傳 null，由呼叫端退回規則版。
import { useSyncExternalStore } from 'react'
import { accountKey, getState } from './store'

/** Cloudflare 中繼伺服器網址（部署 worker/ 後填入） */
export const RELAY_URL = 'https://petlingo-ai.suwei0403.workers.dev/api/ai'
const CODE_KEY = accountKey('petlingo.aicode')

export const isWeb = () => !['localhost', '127.0.0.1'].includes(location.hostname) && !/^\d+\.\d+\.\d+\.\d+$/.test(location.hostname)
const endpoint = () => (isWeb() ? RELAY_URL : './api/ai')
export const getCode = () => localStorage.getItem(CODE_KEY) ?? ''
export function setCode(c: string) {
  if (c) localStorage.setItem(CODE_KEY, c.trim())
  else localStorage.removeItem(CODE_KEY)
  configured = null
  lastWhy = ''
  setMode('unknown')
  cl.forEach((l) => l())
}
const headers = (): Record<string, string> => ({ 'Content-Type': 'application/json', ...(isWeb() ? { 'X-PetLingo-Code': getCode() } : {}) })

export type AiMode = 'unknown' | 'llm' | 'local'
let mode: AiMode = 'unknown'
const ls = new Set<() => void>()
const setMode = (m: AiMode) => { if (m !== mode) { mode = m; ls.forEach((l) => l()) } }
export const useAiMode = () => useSyncExternalStore((l) => { ls.add(l); return () => ls.delete(l) }, () => mode)

/** 上次失敗原因（code＝通行碼錯、too_many＝太頻繁…），給設定頁顯示 */
let lastWhy = ''
const cl = new Set<() => void>()
export const useAiWhy = () => useSyncExternalStore((l) => { cl.add(l); return () => cl.delete(l) }, () => lastWhy)
const setWhy = (w: string) => { if (w !== lastWhy) { lastWhy = w; cl.forEach((l) => l()) } }

let configured: boolean | null = null
export async function isConfigured() {
  if (configured !== null) return configured
  if (isWeb() && !getCode()) { configured = false; setMode('local'); return false }
  try {
    const r = await fetch(endpoint())
    configured = r.ok && (await r.json()).configured === true
  } catch { configured = false }
  if (!configured) setMode('local')
  return configured
}
isConfigured()

export async function askAI<T>(body: Record<string, unknown>, timeoutMs = 60000): Promise<T | null> {
  if (!getState().settings.cloudAI || !(await isConfigured())) { setMode('local'); return null }
  const ctl = new AbortController()
  const t = setTimeout(() => ctl.abort(), timeoutMs)
  try {
    const r = await fetch(endpoint(), { method: 'POST', headers: headers(), body: JSON.stringify(body), signal: ctl.signal })
    if (!r.ok) {
      setWhy(((await r.json().catch(() => ({}))) as { why?: string }).why ?? `http_${r.status}`)
      setMode('local')
      return null
    }
    setWhy('')
    setMode('llm')
    return (await r.json()) as T
  } catch {
    setWhy('offline')
    setMode('local')
    return null
  } finally {
    clearTimeout(t)
  }
}

/** 用目前的通行碼試打一次（送一個最小的解碼請求不划算，所以只送空任務讓伺服器驗證通行碼） */
export async function testCode(): Promise<'ok' | 'code' | 'off' | 'error'> {
  try {
    const r = await fetch(endpoint(), { method: 'POST', headers: headers(), body: JSON.stringify({ task: 'ping' }) })
    const j = (await r.json().catch(() => ({}))) as { why?: string; pong?: boolean }
    if (j.pong) return 'ok'
    if (j.why === 'code') return 'code'
    if (j.why === 'not_configured') return 'off'
    return 'error'
  } catch { return 'error' }
}

/** 區網網址（給手機掃 QR Code 用） */
export async function lanOrigins(): Promise<string[]> {
  if (isWeb()) return []
  try {
    const r = await fetch('./api/lan')
    return r.ok ? ((await r.json()).ips as string[]).map((ip) => `http://${ip}:${location.port}`) : []
  } catch { return [] }
}
