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
export async function decodeData<T>(code: string): Promise<T> {
  const raw = await pipe(unb64url(code), new DecompressionStream('deflate-raw'))
  return JSON.parse(new TextDecoder().decode(raw))
}
