// Short links, the pure parts: an id for a pattern, its flat preview image (when the app sent no
// knitted one), checking a sent preview, and the page's meta tags.
// The Worker (index.ts) stores and serves them; these only see the pattern. The pattern is the
// same text a long link carries after the # (src/pattern.ts), so a short link is only a name for it.

import { hexToRgb } from '../src/color.ts'
import type { PatternState } from '../src/pattern.ts'
import { PREVIEW_BACKGROUND, PREVIEW_H, PREVIEW_W, previewLayout } from '../src/share-preview.ts'
import { escapeHtml, toBase64Url } from '../src/util.ts'

/** The longest pattern text taken (a 200 x 400 pattern of noise is about 27k characters). */
export const MAX_PATTERN_TEXT = 64 * 1024

/** An id is base64url (8 characters from 6 bytes of the hash, 12 from 9 on a clash). */
export const ID_PATTERN = '[A-Za-z0-9_-]{8,12}'

/**
 * The id of a pattern text: the first `bytes` of its SHA-256, base64url. The same pattern always
 * gets the same id, so sharing it twice stores it once.
 */
export async function shareId(text: string, bytes = 6): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))
  return toBase64Url(hash.subarray(0, bytes))
}

/** A line about the pattern for titles and descriptions. */
export const describe = (s: PatternState) =>
  `${s.width} × ${s.height} stitches, ${s.colors} color${s.colors === 1 ? '' : 's'}`

/** The meta tags of a shared pattern's page, for link previews. */
export function metaTags(s: PatternState, pageUrl: string, imageUrl: string): string {
  const title = `A knitting pattern, ${describe(s)}`
  const tags: [string, string, string][] = [
    ['property', 'og:type', 'website'],
    ['property', 'og:site_name', 'pixinit'],
    ['property', 'og:title', title],
    ['property', 'og:description', 'Open it in pixinit to edit it or knit it.'],
    ['property', 'og:url', pageUrl],
    ['property', 'og:image', imageUrl],
    ['property', 'og:image:width', `${PREVIEW_W}`],
    ['property', 'og:image:height', `${PREVIEW_H}`],
    ['property', 'og:image:alt', title],
    ['name', 'twitter:card', 'summary_large_image'],
  ]
  return tags.map(([k, name, v]) => `<meta ${k}="${name}" content="${escapeHtml(v)}" />`).join('\n')
}

export { PREVIEW_H, PREVIEW_W }

// --- the preview the app sends: the pattern knitted, drawn by its shader (a JPEG)

/** The largest preview taken. */
export const MAX_PREVIEW_BYTES = 600 * 1024

/** A JPEG's size from its frame header, or null if `bytes` isn't a JPEG. */
export function jpegSize(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null
  let i = 2
  while (i + 8 < bytes.length) {
    if (bytes[i] !== 0xff) return null
    const marker = bytes[i + 1]
    // fill bytes, and markers without a length
    if (marker === 0xff) i++
    else if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) i += 2
    // start of frame (not DHT, JPG or DAC, which share the range)
    else if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc)
      return { height: (bytes[i + 5] << 8) | bytes[i + 6], width: (bytes[i + 7] << 8) | bytes[i + 8] }
    else i += 2 + ((bytes[i + 2] << 8) | bytes[i + 3])
  }
  return null
}

/** Why a sent preview isn't taken, or null if it is: a JPEG of the preview's size, not too big. */
export function previewProblem(bytes: Uint8Array): string | null {
  if (bytes.length > MAX_PREVIEW_BYTES) return 'too big'
  const size = jpegSize(bytes)
  if (!size) return 'not a JPEG'
  if (size.width !== PREVIEW_W || size.height !== PREVIEW_H) return `not ${PREVIEW_W} x ${PREVIEW_H}`
  return null
}

// --- the flat preview, when there's no knitted one: the pattern in its yarn colors, laid out as
// the knitted one (src/share-preview.ts)

/**
 * The flat preview as a PNG: indexed, 4 bits a pixel (the background and up to 4 yarns), compressed
 * with the platform's zlib. Rows of the same stitch row are packed once and copied.
 */
export async function previewPng(s: PatternState, W = PREVIEW_W, H = PREVIEW_H): Promise<Uint8Array> {
  const palette = [PREVIEW_BACKGROUND, ...s.threads.slice(0, s.colors)].map((c) => hexToRgb(c))
  const { sx, sy, pw, ph, x0, y0 } = previewLayout(s.width, s.height, s.aspect, W, H)
  const columnOf = Int32Array.from({ length: W }, (_, x) => {
    const c = Math.floor((x - x0) / sx)
    return x >= x0 && x < x0 + pw && c < s.width ? c : -1
  })
  const stride = 1 + Math.ceil(W / 2)
  const raw = new Uint8Array(stride * H)
  let lastRow = -2
  for (let y = 0; y < H; y++) {
    const r = Math.floor((y - y0) / sy)
    const row = y >= y0 && y < y0 + ph && r < s.height ? r : -1
    const at = y * stride
    // byte 0 of each row is the filter: none
    if (row === lastRow) raw.copyWithin(at, at - stride, at)
    else
      for (let x = 0; x < W; x++) {
        const c = columnOf[x]
        const index = row < 0 || c < 0 ? 0 : 1 + Math.min(s.colors - 1, s.cells[row * s.width + c])
        raw[at + 1 + (x >> 1)] |= x & 1 ? index : index << 4
      }
    lastRow = row
  }
  return png(W, H, palette, raw)
}

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c
})

const crc32 = (bytes: Uint8Array) => {
  let c = 0xffffffff
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

const zlib = async (data: Uint8Array) =>
  new Uint8Array(
    await new Response(
      new Blob([data as BlobPart]).stream().pipeThrough(new CompressionStream('deflate')),
    ).arrayBuffer(),
  )

/** A PNG of 4-bit palette indices; `raw` is the rows, each a filter byte then the packed pixels. */
async function png(W: number, H: number, palette: readonly (readonly number[])[], raw: Uint8Array) {
  const chunk = (type: string, data: Uint8Array) => {
    const out = new Uint8Array(12 + data.length)
    const view = new DataView(out.buffer)
    view.setUint32(0, data.length)
    out.set(new TextEncoder().encode(type), 4)
    out.set(data, 8)
    view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)))
    return out
  }
  const header = new Uint8Array(13)
  const hv = new DataView(header.buffer)
  hv.setUint32(0, W)
  hv.setUint32(4, H)
  header.set([4, 3, 0, 0, 0], 8) // 4 bits, palette, deflate, no filter method, no interlace
  const parts = [
    Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('PLTE', Uint8Array.from(palette.flat())),
    chunk('IDAT', await zlib(raw)),
    chunk('IEND', new Uint8Array(0)),
  ]
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}
