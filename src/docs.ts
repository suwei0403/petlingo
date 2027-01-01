import { accountKey } from './store'
// 使用者自己的「動物行為學文件知識庫」（RAG 的 R：檢索）。
// 上傳 PDF／Word／文字檔 → 抽出文字 → 切成小段 → 存在這台電腦的 IndexedDB。
// 解碼時用 BM25（中文以「兩字一組」切詞、英文以單字切詞）找出最相關的段落，交給 AI 或規則版引用。
// 注意：這不是「訓練」AI，而是每次判讀前先查資料、只根據查到的段落說明，並標出處。
import { useSyncExternalStore } from 'react'
import type { Passage } from './kb'

export interface UserDoc { id: string; name: string; title: string; species: 'cat' | 'dog' | 'both'; added: string; chars: number; chunks: number }
export interface Chunk { id: string; docId: string; page: number; text: string }

// ---------------- IndexedDB ----------------
const DB = accountKey('petlingo-docs')
function openDb(): Promise<IDBDatabase> {
  return new Promise((ok, bad) => {
    const r = indexedDB.open(DB, 1)
    r.onupgradeneeded = () => {
      r.result.createObjectStore('docs', { keyPath: 'id' })
      r.result.createObjectStore('chunks', { keyPath: 'id' }).createIndex('docId', 'docId')
    }
    r.onsuccess = () => ok(r.result)
    r.onerror = () => bad(r.error)
  })
}
function all<T>(db: IDBDatabase, store: string): Promise<T[]> {
  return new Promise((ok, bad) => {
    const r = db.transaction(store).objectStore(store).getAll()
    r.onsuccess = () => ok(r.result as T[])
    r.onerror = () => bad(r.error)
  })
}
function done(tx: IDBTransaction) { return new Promise<void>((ok, bad) => { tx.oncomplete = () => ok(); tx.onerror = () => bad(tx.error) }) }

// ---------------- 記憶體快取＋訂閱 ----------------
let docs: UserDoc[] = []
let chunks: Chunk[] = []
let index: Index | null = null
let ready = false
const ls = new Set<() => void>()
let snap = { docs, ready, n: 0 }
const emit = () => { snap = { docs, ready, n: chunks.length }; ls.forEach((l) => l()) }
export const useDocs = () => useSyncExternalStore((l) => { ls.add(l); return () => ls.delete(l) }, () => snap)

export async function loadDocs() {
  try {
    const db = await openDb()
    docs = (await all<UserDoc>(db, 'docs')).sort((a, b) => b.added.localeCompare(a.added))
    chunks = await all<Chunk>(db, 'chunks')
  } catch { docs = []; chunks = [] }
  index = null
  ready = true
  emit()
}
loadDocs()

// ---------------- 抽文字 ----------------
async function pdfPages(buf: ArrayBuffer): Promise<string[]> {
  const pdfjs = await import('pdfjs-dist')
  const worker = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default
  pdfjs.GlobalWorkerOptions.workerSrc = worker
  const pdf = await pdfjs.getDocument({ data: new Uint8Array(buf) }).promise
  const pages: string[] = []
  for (let i = 1; i <= pdf.numPages; i++) {
    const tc = await (await pdf.getPage(i)).getTextContent()
    let t = ''
    for (const it of tc.items as { str?: string; hasEOL?: boolean }[]) {
      if (typeof it.str !== 'string') continue
      t += it.str + (it.hasEOL ? '\n' : '')
    }
    pages.push(t)
  }
  return pages
}

async function docxText(buf: ArrayBuffer): Promise<string> {
  // @ts-expect-error 瀏覽器版沒有型別
  const mammoth = (await import('mammoth/mammoth.browser.js')).default
  const r = await mammoth.extractRawText({ arrayBuffer: buf })
  return r.value as string
}

/** 切段：依段落累積到約 450 字，前後重疊一點，避免一句話被切斷 */
function split(text: string, page: number, docId: string, start: number): Chunk[] {
  const clean = text.replace(/\r/g, '').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n')
  // 中文 PDF 常一行一斷，先把「非句尾」的換行接起來
  const joined = clean.replace(/([^。！？.!?:：\n])\n(?!\n)/g, (_m, a) => a + (/[A-Za-z0-9,]$/.test(a) ? ' ' : ''))
  const paras = joined.split(/\n+/).map((p) => p.trim()).filter((p) => p.length > 1)
  const out: Chunk[] = []
  let cur = ''
  const push = () => { if (cur.trim().length >= 20) out.push({ id: `${docId}-${start + out.length + 1}`, docId, page, text: cur.trim() }); }
  for (const p of paras) {
    if ((cur + p).length > 450 && cur) {
      push()
      cur = cur.slice(-80) + '\n' + p
    } else cur += (cur ? '\n' : '') + p
    while (cur.length > 700) { const piece = cur.slice(0, 450); const rest = cur.slice(370); cur = piece; push(); cur = rest }
  }
  push()
  return out
}

export async function addDoc(file: File, species: UserDoc['species'], title?: string): Promise<UserDoc> {
  const buf = await file.arrayBuffer()
  const lower = file.name.toLowerCase()
  let pages: string[]
  if (lower.endsWith('.pdf')) pages = await pdfPages(buf)
  else if (lower.endsWith('.docx')) pages = [await docxText(buf)]
  else if (/\.(txt|md|csv)$/.test(lower)) pages = [new TextDecoder().decode(buf)]
  else throw new Error('只支援 PDF、Word（.docx）、文字檔（.txt／.md）')
  const chars = pages.reduce((a, p) => a + p.trim().length, 0)
  if (chars < 30) throw new Error('讀不到文字。這個 PDF 可能是掃描成圖片的，請改用可以選取文字的 PDF 或貼成文字檔。')
  const n = docs.reduce((m, d) => Math.max(m, Number(d.id.slice(1)) || 0), 0) + 1
  const id = 'D' + n
  const cs: Chunk[] = []
  pages.forEach((p, i) => cs.push(...split(p, pages.length > 1 ? i + 1 : 0, id, cs.length)))
  const doc: UserDoc = { id, name: file.name, title: (title || file.name.replace(/\.[^.]+$/, '')).trim(), species, added: new Date().toISOString(), chars, chunks: cs.length }
  const db = await openDb()
  const tx = db.transaction(['docs', 'chunks'], 'readwrite')
  tx.objectStore('docs').put(doc)
  for (const c of cs) tx.objectStore('chunks').put(c)
  await done(tx)
  await loadDocs()
  return doc
}

export async function removeDoc(id: string) {
  const db = await openDb()
  const tx = db.transaction(['docs', 'chunks'], 'readwrite')
  tx.objectStore('docs').delete(id)
  const idx = tx.objectStore('chunks').index('docId')
  const req = idx.openCursor(IDBKeyRange.only(id))
  req.onsuccess = () => { const c = req.result; if (c) { c.delete(); c.continue() } }
  await done(tx)
  await loadDocs()
}

export async function updateDoc(id: string, patch: Partial<Pick<UserDoc, 'title' | 'species'>>) {
  const d = docs.find((x) => x.id === id)
  if (!d) return
  const db = await openDb()
  const tx = db.transaction('docs', 'readwrite')
  tx.objectStore('docs').put({ ...d, ...patch })
  await done(tx)
  await loadDocs()
}

// ---------------- 檢索（BM25） ----------------
function terms(text: string): string[] {
  const t = text.toLowerCase()
  const out: string[] = []
  const han = t.match(/[一-鿿]+/g) ?? []
  for (const run of han) {
    if (run.length === 1) out.push(run)
    for (let i = 0; i + 1 < run.length; i++) out.push(run.slice(i, i + 2))
  }
  for (const w of t.match(/[a-z][a-z-]{2,}/g) ?? []) if (!STOP.has(w)) out.push(w.replace(/(ing|ed|es|s)$/, ''))
  return out
}
const STOP = new Set(['the', 'and', 'for', 'with', 'that', 'this', 'are', 'was', 'were', 'from', 'have', 'has', 'not', 'but', 'can', 'may', 'also', 'their', 'which', 'been', 'into', 'than', 'such', 'these', 'those', 'other', 'more', 'most', 'when', 'where', 'there', 'they', 'them', 'all', 'any', 'our', 'its'])

interface Index { tf: Map<string, number>[]; len: number[]; avg: number; df: Map<string, number> }
function build(): Index {
  const tf: Map<string, number>[] = []
  const len: number[] = []
  const df = new Map<string, number>()
  for (const c of chunks) {
    const m = new Map<string, number>()
    const ts = terms(c.text)
    for (const w of ts) m.set(w, (m.get(w) ?? 0) + 1)
    for (const w of m.keys()) df.set(w, (df.get(w) ?? 0) + 1)
    tf.push(m)
    len.push(ts.length)
  }
  return { tf, len, df, avg: len.reduce((a, b) => a + b, 0) / Math.max(len.length, 1) }
}

/** 中文行為詞 → 英文同義詞（讓中文勾選也能查到英文論文） */
export const SYNONYMS: Record<string, string[]> = {
  躲藏增加: ['躲藏', '躲起來', 'hiding', 'hide', 'withdrawn'], 不太跳高: ['跳躍', '不跳', 'jumping', 'jump', 'reluctance'],
  梳理減少: ['理毛', '梳理', 'grooming', 'groom'], 食慾下降: ['食慾', '進食', '不吃', 'appetite', 'anorexia', 'inappetence', 'eating'],
  活動減少: ['活動', '活動量', 'activity', 'lethargy', 'inactive'], 如廁改變: ['排尿', '貓砂', 'litter', 'urination', 'elimination'],
  叫聲改變: ['叫聲', 'vocalization', 'vocalisation'], 舔某處不停: ['舔', 'licking', 'overgrooming'],
  舔嘴: ['舔嘴', '舔唇', 'lip licking', 'lip', 'licking'], 打哈欠: ['哈欠', 'yawning', 'yawn'], 迴避眼神: ['迴避', '轉頭', 'avoidance', 'gaze', 'look away'],
  夾尾: ['夾尾', '尾巴', 'tail tuck', 'tail', 'tucked'], 身體僵硬: ['僵硬', 'stiff', 'freeze', 'freezing'], 身體壓低: ['壓低', '低姿勢', 'low posture', 'crouch', 'crouching'],
  喘氣不停: ['喘氣', '喘', 'panting', 'pant'], 不願走動: ['走動', 'reluctant', 'mobility', 'lameness'], 舔咬某部位: ['舔咬', 'chewing', 'licking'],
  低吼: ['低吼', 'growl', 'growling', 'aggression'], fgs: ['grimace', 'facial', '表情', 'ear', 'orbital', 'muzzle', 'whisker', 'pain', '疼痛'],
  家裡有變動: ['環境', '改變', 'environment', 'change', 'stress'], 有訪客或陌生人: ['陌生人', '訪客', 'stranger', 'visitor'],
  天氣熱: ['熱', '高溫', 'heat', 'hot', 'temperature'], 剛吃完: ['進食後', 'after eating', 'feeding'], 剛睡醒或想睡: ['睡', 'sleep', 'tired'],
}

export function expandQuery(words: string[]) {
  return words.flatMap((w) => [w, ...(SYNONYMS[w] ?? [])]).join(' ')
}

export interface Hit { chunk: Chunk; doc: UserDoc; score: number }
export function searchDocs(query: string, k = 4, species?: 'cat' | 'dog'): Hit[] {
  if (!chunks.length) return []
  if (!index) index = build()
  const q = [...new Set(terms(query))]
  const N = chunks.length
  const k1 = 1.4, b = 0.75
  const res: Hit[] = []
  chunks.forEach((c, i) => {
    const doc = docs.find((d) => d.id === c.docId)
    if (!doc || (species && doc.species !== 'both' && doc.species !== species)) return
    let s = 0
    const tf = index!.tf[i]
    for (const w of q) {
      const f = tf.get(w)
      if (!f) continue
      const df = index!.df.get(w) ?? 0
      const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5))
      s += idf * (f * (k1 + 1)) / (f + k1 * (1 - b + (b * index!.len[i]) / index!.avg))
    }
    if (s > 0) res.push({ chunk: c, doc, score: s })
  })
  res.sort((a, b2) => b2.score - a.score)
  // 每份文件最多 2 段，讓來源多樣一點
  const per = new Map<string, number>()
  return res.filter((h) => { const n = per.get(h.doc.id) ?? 0; per.set(h.doc.id, n + 1); return n < 2 }).filter((h) => h.score >= 1.5).slice(0, k)
}

export function hitToPassage(h: Hit): Passage {
  return { id: h.chunk.id, species: h.doc.species, tags: [], title: `《${h.doc.title}》${h.chunk.page ? `第 ${h.chunk.page} 頁` : ''}`, text: h.chunk.text.slice(0, 600), src: 'user:' + h.doc.id }
}

export function findChunk(id: string): { chunk: Chunk; doc: UserDoc } | null {
  const c = chunks.find((x) => x.id === id)
  const d = c && docs.find((x) => x.id === c.docId)
  return c && d ? { chunk: c, doc: d } : null
}
