import { useEffect, useRef } from 'react'

/**
 * 「線索的足跡」— 首頁背景的生成式氛圍畫面（純裝飾，aria-hidden）
 *
 * 演算法概念：毛孩每天都在留線索。一層緩慢流動的雜訊向量場（value noise，固定種子），
 * 帶著蒟蒻色的小粒子漂流、留下短短的尾巴；其中幾隻「散步者」沿著同一個場行走，
 * 左右交替蓋下淡淡的腳印，幾秒後慢慢消失。同一個 seed 每次畫出同一種節奏。
 *
 * 效能：每幀整張清空後重畫（粒子 ring buffer＋腳印清單），約 30fps、DPR 上限 2；
 * 離開畫面（IntersectionObserver）或分頁隱藏時停止；prefers-reduced-motion 只畫一張靜態畫面。
 */

type P = { x: number; y: number; hx: Float32Array; hy: Float32Array; head: number; len: number; c: number; sp: number; life: number }
type W = { x: number; y: number; a: number; side: number; next: number; sp: number }
type Paw = { x: number; y: number; a: number; age: number; c: number; s: number }

// 蒟蒻橘、蜜桃、淡琥珀、灰藍、鼠尾草綠（低透明度疊在奶油紙上）
const COLORS = ['217,130,59', '242,163,95', '232,184,120', '95,134,174', '46,125,107']
const COLOR_W = [0.36, 0.26, 0.18, 0.12, 0.08]
const TRAIL = 14
const PAW_LIFE = 5.5 // 秒

function mulberry32(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** 固定種子的 3D value noise（平滑插值），夠柔和、夠便宜 */
function makeNoise(seed: number) {
  const r = mulberry32(seed)
  const perm = new Uint8Array(512)
  const vals = new Float32Array(256)
  for (let i = 0; i < 256; i++) { perm[i] = i; vals[i] = r() }
  for (let i = 255; i > 0; i--) { const j = Math.floor(r() * (i + 1)); const t = perm[i]; perm[i] = perm[j]; perm[j] = t }
  for (let i = 0; i < 256; i++) perm[i + 256] = perm[i]
  const fade = (t: number) => t * t * (3 - 2 * t)
  const v = (x: number, y: number, z: number) => vals[perm[(perm[(perm[x & 255] + y) & 255] + z) & 255]]
  return (x: number, y: number, z: number) => {
    const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z)
    const xf = fade(x - xi), yf = fade(y - yi), zf = fade(z - zi)
    const l = (a: number, b: number, t: number) => a + (b - a) * t
    const x00 = l(v(xi, yi, zi), v(xi + 1, yi, zi), xf)
    const x10 = l(v(xi, yi + 1, zi), v(xi + 1, yi + 1, zi), xf)
    const x01 = l(v(xi, yi, zi + 1), v(xi + 1, yi, zi + 1), xf)
    const x11 = l(v(xi, yi + 1, zi + 1), v(xi + 1, yi + 1, zi + 1), xf)
    return l(l(x00, x10, yf), l(x01, x11, yf), zf)
  }
}

export default function Ambient({ seed = 20260213, className }: { seed?: number; className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const cv = ref.current
    if (!cv) return
    const ctx = cv.getContext('2d')
    if (!ctx) return
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)')
    const noise = makeNoise(seed)
    let rand = mulberry32(seed)
    let w = 0, h = 0, dpr = 1
    let parts: P[] = [], walkers: W[] = [], paws: Paw[] = []
    let t = 0
    let raf = 0, last = 0, visible = true, running = false

    const pick = () => { let x = rand(), i = 0; while (i < COLOR_W.length - 1 && x > COLOR_W[i]) { x -= COLOR_W[i]; i++ } return i }
    const field = (x: number, y: number) => noise(x * 0.0024, y * 0.0024, t * 0.05) * Math.PI * 3.2 + t * 0.03

    const spawn = (p: P) => {
      p.x = rand() * w; p.y = rand() * h; p.len = 0; p.head = 0; p.life = 4 + rand() * 8
      p.hx[0] = p.x; p.hy[0] = p.y
    }

    const setup = () => {
      rand = mulberry32(seed)
      // 粒子數量隨面積，但有上限：手機約 40、桌機約 90
      const n = Math.max(28, Math.min(90, Math.round((w * h) / 9000)))
      parts = Array.from({ length: n }, () => {
        const p: P = { x: 0, y: 0, hx: new Float32Array(TRAIL), hy: new Float32Array(TRAIL), head: 0, len: 0, c: pick(), sp: 0.35 + rand() * 0.55, life: 0 }
        spawn(p); p.life *= rand(); return p
      })
      const nw = w < 560 ? 2 : 3
      walkers = Array.from({ length: nw }, (_, i) => ({ x: rand() * w, y: (h * (i + 0.5)) / nw, a: rand() * Math.PI * 2, side: 1, next: rand() * 0.6, sp: 26 + rand() * 10 }))
      paws = []
    }

    const step = (dt: number) => {
      t += dt
      const k = dt * 60
      for (const p of parts) {
        const a = field(p.x, p.y)
        p.x += Math.cos(a) * p.sp * k
        p.y += Math.sin(a) * p.sp * k
        p.life -= dt
        if (p.life <= 0 || p.x < -20 || p.y < -20 || p.x > w + 20 || p.y > h + 20) { spawn(p); continue }
        p.head = (p.head + 1) % TRAIL
        p.hx[p.head] = p.x; p.hy[p.head] = p.y
        if (p.len < TRAIL) p.len++
      }
      for (const wk of walkers) {
        // 散步者只輕輕跟著場轉向，走得比粒子慢、比較「有意圖」
        const target = field(wk.x, wk.y)
        let d = target - wk.a
        d = Math.atan2(Math.sin(d), Math.cos(d))
        wk.a += d * Math.min(1, dt * 0.6)
        wk.x += Math.cos(wk.a) * wk.sp * dt
        wk.y += Math.sin(wk.a) * wk.sp * dt
        if (wk.x < -40) wk.x = w + 30; else if (wk.x > w + 40) wk.x = -30
        if (wk.y < -40) wk.y = h + 30; else if (wk.y > h + 40) wk.y = -30
        wk.next -= dt
        if (wk.next <= 0) {
          wk.next = 0.55
          wk.side = -wk.side
          const ox = Math.cos(wk.a + Math.PI / 2) * 7 * wk.side
          const oy = Math.sin(wk.a + Math.PI / 2) * 7 * wk.side
          paws.push({ x: wk.x + ox, y: wk.y + oy, a: wk.a, age: 0, c: 0, s: w < 560 ? 1.05 : 1.35 })
        }
      }
      for (const pw of paws) pw.age += dt
      if (paws.length && paws[0].age > PAW_LIFE) paws = paws.filter((pw) => pw.age <= PAW_LIFE)
    }

    const drawPaw = (pw: Paw) => {
      const life = pw.age / PAW_LIFE
      // 蓋下時快速出現，之後緩慢淡出
      const alpha = Math.min(1, pw.age * 5) * (1 - life) * 0.3
      if (alpha <= 0.002) return
      ctx.save()
      ctx.translate(pw.x, pw.y)
      ctx.rotate(pw.a + Math.PI / 2)
      ctx.scale(pw.s, pw.s)
      ctx.fillStyle = `rgba(${COLORS[pw.c]},${alpha.toFixed(3)})`
      ctx.beginPath()
      ctx.ellipse(0, 2.5, 4.6, 3.8, 0, 0, Math.PI * 2)
      ctx.moveTo(-3.3, -3.4); ctx.arc(-4.9, -3.4, 1.6, 0, Math.PI * 2)
      ctx.moveTo(-0.1, -5.6); ctx.arc(-1.7, -5.6, 1.6, 0, Math.PI * 2)
      ctx.moveTo(3.3, -5.6); ctx.arc(1.7, -5.6, 1.6, 0, Math.PI * 2)
      ctx.moveTo(6.5, -3.4); ctx.arc(4.9, -3.4, 1.6, 0, Math.PI * 2)
      ctx.fill()
      ctx.restore()
    }

    const draw = () => {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.clearRect(0, 0, w, h)
      ctx.lineCap = 'round'
      ctx.lineWidth = 2
      // 依顏色分批畫，減少 strokeStyle 切換
      for (let c = 0; c < COLORS.length; c++) {
        ctx.strokeStyle = `rgba(${COLORS[c]},0.3)`
        ctx.beginPath()
        for (const p of parts) {
          if (p.c !== c || p.len < 2) continue
          let i = (p.head - p.len + 1 + TRAIL) % TRAIL
          ctx.moveTo(p.hx[i], p.hy[i])
          for (let n = 1; n < p.len; n++) { i = (i + 1) % TRAIL; ctx.lineTo(p.hx[i], p.hy[i]) }
        }
        ctx.stroke()
        ctx.fillStyle = `rgba(${COLORS[c]},0.38)`
        ctx.beginPath()
        for (const p of parts) {
          if (p.c !== c) continue
          ctx.moveTo(p.x + 1.8, p.y); ctx.arc(p.x, p.y, 1.8, 0, Math.PI * 2)
        }
        ctx.fill()
      }
      for (const pw of paws) drawPaw(pw)
    }

    const staticFrame = () => {
      setup()
      for (let i = 0; i < 90; i++) step(1 / 30)
      // 靜態畫面裡讓腳印都在「剛蓋好」的狀態，看得到一段完整足跡
      for (const pw of paws) pw.age = Math.min(pw.age, PAW_LIFE * 0.45)
      draw()
    }

    const loop = (now: number) => {
      raf = requestAnimationFrame(loop)
      const dt = (now - last) / 1000
      if (dt < 1 / 32) return // 約 30fps 就夠柔和，省一半 CPU
      last = now
      step(Math.min(dt, 0.1))
      draw()
    }

    const sync = () => {
      const want = visible && !document.hidden && !mq.matches && w > 0
      if (want && !running) { running = true; last = performance.now(); raf = requestAnimationFrame(loop) }
      else if (!want && running) { running = false; cancelAnimationFrame(raf) }
    }

    const resize = () => {
      const r = cv.getBoundingClientRect()
      const nw = Math.round(r.width), nh = Math.round(r.height)
      if (nw === w && nh === h) return
      w = nw; h = nh
      dpr = Math.min(window.devicePixelRatio || 1, 2)
      cv.width = Math.max(1, Math.round(w * dpr))
      cv.height = Math.max(1, Math.round(h * dpr))
      if (mq.matches) staticFrame()
      else { setup(); for (let i = 0; i < 40; i++) step(1 / 30); draw() }
      sync()
    }

    const ro = new ResizeObserver(resize)
    ro.observe(cv)
    const io = new IntersectionObserver((es) => { visible = es[es.length - 1].isIntersecting; sync() })
    io.observe(cv)
    const onVis = () => sync()
    const onMq = () => { if (mq.matches) staticFrame(); sync() }
    document.addEventListener('visibilitychange', onVis)
    mq.addEventListener?.('change', onMq)
    resize()

    return () => {
      cancelAnimationFrame(raf)
      ro.disconnect(); io.disconnect()
      document.removeEventListener('visibilitychange', onVis)
      mq.removeEventListener?.('change', onMq)
    }
  }, [seed])

  return <canvas ref={ref} className={'ambient' + (className ? ' ' + className : '')} aria-hidden="true" />
}
