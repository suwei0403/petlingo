// 把一包 JSON 壓縮成可以放進網址或 QR Code 的短字串（deflate＋base64url），不經過任何伺服器。
export const b64url = (u: Uint8Array) => { let s = ''; u.forEach((c) => (s += String.fromCharCode(c))); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') }
export const unb64url = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))

async function pipe(data: Uint8Array, t: CompressionStream | DecompressionStream) {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(t)
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

/** 物件 → 壓縮字串；小數點縮短到 2 位，網址才不會太長 */
export async function encodeData(obj: unknown) {
  const json = JSON.stringify(obj, (_k, v) => (typeof v === 'number' && !Number.isInteger(v) ? Math.round(v * 100) / 100 : v))
  return b64url(await pipe(new TextEncoder().encode(json), new CompressionStream('deflate-raw')))
}
/** max：解壓後最多幾個位元組（防止很短的連結解開變成超大資料，把分頁卡住） */
export async function decodeData<T>(code: string, max = Infinity): Promise<T> {
  let raw: Uint8Array
  if (max === Infinity) raw = await pipe(unb64url(code), new DecompressionStream('deflate-raw'))
  else {
    const reader = new Blob([unb64url(code) as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader()
    const parts: Uint8Array[] = []
    let n = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      n += value.length
      if (n > max) { reader.cancel().catch(() => {}); throw new Error('too big') }
      parts.push(value)
    }
    raw = new Uint8Array(n)
    let o = 0
    for (const p of parts) { raw.set(p, o); o += p.length }
  }
  return JSON.parse(new TextDecoder().decode(raw))
}
