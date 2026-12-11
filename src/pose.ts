// 骨架點偵測：在這台電腦（或手機）的瀏覽器裡跑兩個公開模型，影像不上傳。
//   1. YOLOX-nano（COCO 80 類，Apache-2.0）：先找出畫面中的貓或狗在哪裡
//   2. RTMPose-m（AP-10K 動物姿勢資料集，OpenMMLab）：在框內找出 17 個關鍵點
// 再把關鍵點換算成看得懂的數字：頭有沒有低於肩膀、身體長度、位置（算徘徊用）。
// 模型檔放在 public/models，第一次開啟要下載約 58 MB，之後瀏覽器會快取。
import type * as Ort from 'onnxruntime-web'

export const KP_NAMES = ['左眼', '右眼', '鼻子', '頸部', '尾巴根部', '左肩', '左肘', '左前掌', '右肩', '右肘', '右前掌', '左髖', '左膝', '左後掌', '右髖', '右膝', '右後掌']
/** AP-10K 的骨架連線 */
export const LINKS: [number, number][] = [[0, 1], [0, 2], [1, 2], [2, 3], [3, 4], [3, 5], [5, 6], [6, 7], [3, 8], [8, 9], [9, 10], [4, 11], [11, 12], [12, 13], [4, 14], [14, 15], [15, 16]]
const HEAD = new Set([0, 1, 2]), FRONT = new Set([5, 6, 7, 8, 9, 10]), BACK = new Set([11, 12, 13, 14, 15, 16])

export const KP_TH = 0.3 // 關鍵點可信度門檻（低於這個當成看不到）
const DET_TH = 0.3 // 貓狗偵測門檻
const LOW_HEAD = 0.15 // 頭比肩膀低超過「身體長度的 15%」→ 低頭

export interface Kp { x: number; y: number; s: number }
export interface PoseMetrics {
  headDrop: number | null // （頭 y − 肩 y）÷ 身體長度；正數＝頭比肩膀低
  headLow: boolean | null
  bodyLen: number
  center: [number, number]
  visible: number // 看得到的關鍵點數
}
export interface PoseResult { label: '貓' | '狗'; box: [number, number, number, number]; boxScore: number; kps: Kp[]; m: PoseMetrics; ms: number }

type OrtMod = typeof Ort
let ort: OrtMod | null = null
let det: Ort.InferenceSession | null = null
let est: Ort.InferenceSession | null = null
let loading: Promise<void> | null = null

/** 載入模型（只載一次）；失敗會丟出錯誤 */
export function loadPose(): Promise<void> {
  loading ??= (async () => {
    const m = (await import('onnxruntime-web/wasm')) as OrtMod
    m.env.wasm.wasmPaths = new URL('ort/', document.baseURI).href
    m.env.wasm.numThreads = 1
    const base = new URL('models/', document.baseURI).href
    const opt: Ort.InferenceSession.SessionOptions = { executionProviders: ['wasm'], graphOptimizationLevel: 'all' }
    det = await m.InferenceSession.create(base + 'yolox_nano.onnx', opt)
    est = await m.InferenceSession.create(base + 'rtmpose-m_ap10k_256.onnx', opt)
    ort = m
  })().catch((e) => { loading = null; throw e })
  return loading
}
export const poseReady = () => !!(ort && det && est)

const cv = (w: number, h: number) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c }
const DS = 416, PS = 256
const detCanvas = cv(DS, DS), poseCanvas = cv(PS, PS)
const dctx = detCanvas.getContext('2d', { willReadFrequently: true })!
const pctx = poseCanvas.getContext('2d', { willReadFrequently: true })!

/** 1. YOLOX：等比縮放貼左上、其餘補灰（114），BGR、0~255 不正規化 */
async function detect(src: CanvasImageSource, W: number, H: number) {
  const r = Math.min(DS / W, DS / H)
  dctx.fillStyle = 'rgb(114,114,114)'
  dctx.fillRect(0, 0, DS, DS)
  dctx.drawImage(src, 0, 0, W * r, H * r)
  const px = dctx.getImageData(0, 0, DS, DS).data
  const n = DS * DS
  const t = new Float32Array(3 * n)
  for (let i = 0; i < n; i++) { t[i] = px[i * 4 + 2]; t[n + i] = px[i * 4 + 1]; t[2 * n + i] = px[i * 4] }
  const out = await det!.run({ images: new ort!.Tensor('float32', t, [1, 3, DS, DS]) })
  const o = out.output.data as Float32Array
  let best: { label: '貓' | '狗'; box: [number, number, number, number]; score: number } | null = null
  let row = 0
  for (const st of [8, 16, 32]) {
    const g = DS / st
    for (let gy = 0; gy < g; gy++) for (let gx = 0; gx < g; gx++, row++) {
      const b = row * 85
      const obj = o[b + 4]
      if (obj < DET_TH) continue
      const cat = obj * o[b + 5 + 15], dog = obj * o[b + 5 + 16] // COCO：15＝貓、16＝狗
      const score = Math.max(cat, dog)
      if (score < DET_TH || (best && score <= best.score)) continue
      const cx = (o[b] + gx) * st, cy = (o[b + 1] + gy) * st
      const w = Math.exp(o[b + 2]) * st, h = Math.exp(o[b + 3]) * st
      best = { label: cat >= dog ? '貓' : '狗', score, box: [(cx - w / 2) / r, (cy - h / 2) / r, w / r, h / r] }
    }
  }
  return best
}

/** 2. RTMPose：框放大 1.25 倍、裁成正方形 256×256，RGB 減平均除標準差；SimCC 輸出取最大值 */
async function keypoints(src: CanvasImageSource, box: [number, number, number, number]) {
  const [bx, by, bw, bh] = box
  const s = Math.max(bw, bh) * 1.25
  const sx = bx + bw / 2 - s / 2, sy = by + bh / 2 - s / 2
  pctx.fillStyle = '#000'
  pctx.fillRect(0, 0, PS, PS)
  pctx.drawImage(src, sx, sy, s, s, 0, 0, PS, PS)
  const px = pctx.getImageData(0, 0, PS, PS).data
  const n = PS * PS
  const t = new Float32Array(3 * n)
  const mean = [123.675, 116.28, 103.53], std = [58.395, 57.12, 57.375]
  for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) t[c * n + i] = (px[i * 4 + c] - mean[c]) / std[c]
  const out = await est!.run({ input: new ort!.Tensor('float32', t, [1, 3, PS, PS]) })
  const sxD = out.simcc_x.data as Float32Array, syD = out.simcc_y.data as Float32Array
  const L = sxD.length / 17 // 512
  const kps: Kp[] = []
  for (let k = 0; k < 17; k++) {
    let ix = 0, vx = -Infinity, iy = 0, vy = -Infinity
    for (let i = 0; i < L; i++) { const a = sxD[k * L + i]; if (a > vx) { vx = a; ix = i } const b = syD[k * L + i]; if (b > vy) { vy = b; iy = i } }
    const k2 = L / PS // simcc_split_ratio = 2
    kps.push({ x: sx + (ix / k2 / PS) * s, y: sy + (iy / k2 / PS) * s, s: Math.min(vx, vy) })
  }
  return kps
}

const mid = (a: Kp[]) => ({ x: a.reduce((t, p) => t + p.x, 0) / a.length, y: a.reduce((t, p) => t + p.y, 0) / a.length })
const dist = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y)

export function metrics(kps: Kp[], box: [number, number, number, number]): PoseMetrics {
  const v = (i: number) => kps[i].s >= KP_TH
  const pick = (ids: number[]) => ids.filter(v).map((i) => kps[i])
  const head = v(2) ? kps[2] : pick([0, 1]).length ? mid(pick([0, 1])) : null
  const sh = pick([5, 8]).length ? mid(pick([5, 8])) : v(3) ? kps[3] : null
  const hip = pick([11, 14]).length ? mid(pick([11, 14])) : v(4) ? kps[4] : null
  let bodyLen = v(3) && v(4) ? dist(kps[3], kps[4]) : sh && hip ? dist(sh, hip) : 0
  if (bodyLen < Math.max(box[2], box[3]) * 0.2) bodyLen = Math.max(box[2], box[3]) * 0.6 // 正面拍時身體看起來很短，改用框的大小
  const headDrop = head && sh ? (head.y - sh.y) / bodyLen : null
  return {
    headDrop, headLow: headDrop === null ? null : headDrop > LOW_HEAD, bodyLen,
    center: [box[0] + box[2] / 2, box[1] + box[3] / 2], visible: kps.filter((p) => p.s >= KP_TH).length,
  }
}

/** 對一張影像（video／img／canvas）跑偵測＋骨架點；沒有貓狗回傳 null */
export async function runPose(src: CanvasImageSource, W: number, H: number): Promise<PoseResult | null> {
  if (!poseReady()) await loadPose()
  const t0 = performance.now()
  const d = await detect(src, W, H)
  if (!d) return null
  const kps = await keypoints(src, d.box)
  return { label: d.label, box: d.box, boxScore: d.score, kps, m: metrics(kps, d.box), ms: Math.round(performance.now() - t0) }
}

/** 把骨架畫到 canvas 上（k＝原圖座標→畫布座標的縮放，ox/oy＝位移） */
export function drawPose(ctx: CanvasRenderingContext2D, r: PoseResult, k = 1, ox = 0, oy = 0) {
  const P = (p: Kp) => [p.x * k + ox, p.y * k + oy] as const
  const lw = Math.max(2, Math.min(6, r.m.bodyLen * k * 0.025))
  ctx.lineCap = 'round'
  ctx.strokeStyle = '#ffffffcc'
  ctx.lineWidth = Math.max(1, lw * 0.5)
  ctx.setLineDash([6, 4])
  ctx.strokeRect(r.box[0] * k + ox, r.box[1] * k + oy, r.box[2] * k, r.box[3] * k)
  ctx.setLineDash([])
  for (const [a, b] of LINKS) {
    if (r.kps[a].s < KP_TH || r.kps[b].s < KP_TH) continue
    ctx.strokeStyle = HEAD.has(a) && HEAD.has(b) ? '#ffd23f' : FRONT.has(b) ? '#4fc3f7' : BACK.has(b) ? '#ff8a65' : '#a5d6a7'
    ctx.lineWidth = lw
    ctx.beginPath(); ctx.moveTo(...P(r.kps[a])); ctx.lineTo(...P(r.kps[b])); ctx.stroke()
  }
  r.kps.forEach((p, i) => {
    if (p.s < KP_TH) return
    ctx.fillStyle = HEAD.has(i) ? '#ffd23f' : i === 3 || i === 4 ? '#a5d6a7' : FRONT.has(i) ? '#4fc3f7' : '#ff8a65'
    ctx.beginPath(); ctx.arc(...P(p), lw * 1.2, 0, Math.PI * 2); ctx.fill()
    ctx.strokeStyle = '#0008'; ctx.lineWidth = 1; ctx.stroke()
  })
  const tag = `${r.label} ${Math.round(r.boxScore * 100)}%${r.m.headLow ? '・低頭' : ''}`
  ctx.font = `bold ${Math.max(12, Math.round(lw * 4))}px sans-serif`
  const tx = r.box[0] * k + ox, ty = Math.max(16, r.box[1] * k + oy - 6)
  ctx.fillStyle = '#000a'; ctx.fillRect(tx - 2, ty - 15, ctx.measureText(tag).width + 8, 19)
  ctx.fillStyle = '#fff'; ctx.fillText(tag, tx + 2, ty)
}

/** 圖片＋骨架 → 新的 JPEG dataURL（給快照、健康護照、AI 看） */
export function annotate(img: HTMLImageElement | HTMLVideoElement | HTMLCanvasElement, W: number, H: number, r: PoseResult | null, max = 800) {
  const k = Math.min(1, max / Math.max(W, H))
  const c = cv(Math.round(W * k), Math.round(H * k))
  const x = c.getContext('2d')!
  x.drawImage(img, 0, 0, c.width, c.height)
  if (r) drawPose(x, r, k)
  return c.toDataURL('image/jpeg', 0.82)
}

/** 給人看、也給 AI 參考的一句話 */
export function describePose(r: PoseResult | null) {
  if (!r) return '畫面中沒有偵測到貓或狗。'
  const parts = [`偵測到${r.label}（可信度 ${Math.round(r.boxScore * 100)}%），看得到 ${r.m.visible}/17 個關鍵點`]
  if (r.m.headDrop === null) parts.push('頭或肩膀看不清楚，無法判斷頭的高度')
  else parts.push(r.m.headLow ? `頭明顯低於肩膀（低了身體長度的 ${Math.round(r.m.headDrop * 100)}%）` : '頭沒有低於肩膀')
  return parts.join('；') + '。'
}

/** 骨架點座標（0~1，給 AI 參考） */
export function poseForAI(r: PoseResult, W: number, H: number) {
  return r.kps.map((p, i) => `${KP_NAMES[i]}(${(p.x / W).toFixed(2)},${(p.y / H).toFixed(2)},${p.s >= KP_TH ? '清楚' : '不確定'})`).join(' ')
}
