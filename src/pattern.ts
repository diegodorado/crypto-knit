// The pattern model: a square grid of palette slots (0..3) plus the yarn color of each
// slot. The canvas is only a view of it.
import UPNGModule from '@pdf-lib/upng'
import DeltaE from 'delta-e'
import { lab, rgb } from 'd3-color'

// node loads the commonjs build, whose default export ends up under .default
const UPNG: typeof UPNGModule = (UPNGModule as any).default ?? UPNGModule

export const SLOTS = 4
/** Slot 0 is "no color": the background, and what a new cell holds. */
export const NO_COLOR = 0

/** Starting yarn catalog, so the app works before the user adds their own yarns. */
export const DEFAULT_CATALOG = [
  '#111111',
  '#55ffff',
  '#ff55ff',
  '#fafafa',
  '#ff0000',
  '#38ee88',
  '#4ba322',
  '#bc898b',
]

export const DEFAULT_THREADS = DEFAULT_CATALOG.slice(0, 4)

export interface PatternState {
  size: number
  /** Palette slot per cell, row-major, top row first. */
  cells: Uint8Array
  /** Yarn color per slot, `#rrggbb`, all different. */
  threads: string[]
}

/** `#rrggbb`, lowercase; null if not a color. */
export const normalizeColor = (c: string) => {
  const m = /^#?([0-9a-f]{6})$/i.exec(c.trim())
  return m ? `#${m[1].toLowerCase()}` : null
}

/**
 * Give `slot` the yarn `thread`. If another slot already uses it, the two slots swap
 * yarns, so every slot keeps a distinct color.
 */
export function pickThread(threads: string[], slot: number, thread: string): string[] {
  const out = [...threads]
  const other = out.indexOf(thread)
  if (other !== -1) out[other] = out[slot]
  out[slot] = thread
  return out
}

export const threadRgb = (thread: string) => {
  const { r, g, b } = rgb(thread)
  return [r, g, b] as const
}

const toLab = (r: number, g: number, b: number) => {
  const { l, a, b: bb } = lab(rgb(r, g, b))
  return { L: l, A: a, B: bb }
}

export const deltaE = (a: string, b: string) => DeltaE.getDeltaE00(toLab(...threadRgb(a)), toLab(...threadRgb(b)))

/** The colors ordered by perceptual distance (CIEDE2000) to `reference`, closest first. */
export const sortByDeltaE = (colors: string[], reference: string) =>
  colors
    .map((c) => [c, deltaE(c, reference)] as const)
    .sort((a, b) => a[1] - b[1])
    .map(([c]) => c)

/** Nearest-neighbor resample to a new size. */
export function resample(cells: Uint8Array, from: number, to: number): Uint8Array {
  if (from === to) return cells.slice()
  const out = new Uint8Array(to * to)
  for (let y = 0; y < to; y++) {
    const sy = Math.floor(((y + 0.5) * from) / to)
    for (let x = 0; x < to; x++) {
      const sx = Math.floor(((x + 0.5) * from) / to)
      out[y * to + x] = cells[sy * from + sx]
    }
  }
  return out
}

/** Paint the cells into RGBA pixels with the given threads. */
export function toRgba(cells: Uint8Array, threads: string[], out = new Uint8ClampedArray(cells.length * 4)) {
  const colors = threads.map(threadRgb)
  for (let i = 0; i < cells.length; i++) {
    const [r, g, b] = colors[cells[i]]
    out[i * 4] = r
    out[i * 4 + 1] = g
    out[i * 4 + 2] = b
    out[i * 4 + 3] = 255
  }
  return out
}

// --- url hash: `<rrggbb>-<rrggbb>-<rrggbb>-<rrggbb>.<size>.<base64url(deflate-raw(2-bit cells))>`

const pack = (cells: Uint8Array) => {
  const out = new Uint8Array(Math.ceil(cells.length / 4))
  cells.forEach((c, i) => (out[i >> 2] |= (c & 3) << (6 - 2 * (i & 3))))
  return out
}

const unpack = (bytes: Uint8Array, n: number) =>
  Uint8Array.from({ length: n }, (_, i) => (bytes[i >> 2] >> (6 - 2 * (i & 3))) & 3)

const transform = async (data: Uint8Array, stream: CompressionStream | DecompressionStream) =>
  new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(stream)).arrayBuffer())

const toBase64Url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

const fromBase64 = (s: string) =>
  Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))

export async function encodeState({ size, cells, threads }: PatternState): Promise<string> {
  const data = await transform(pack(cells), new CompressionStream('deflate-raw'))
  return `${threads.map((t) => t.slice(1)).join('-')}.${size}.${toBase64Url(data)}`
}

const parseThreads = (s: string) => {
  // older links: one digit per slot, an index into the default catalog
  const threads = /^\d{4}$/.test(s) ? [...s].map((d) => DEFAULT_CATALOG[Number(d)]) : s.split('-').map((c) => normalizeColor(c))
  if (threads.length !== SLOTS || threads.some((t) => !t) || new Set(threads).size !== SLOTS)
    throw new Error('bad yarn colors')
  return threads as string[]
}

/** Accepts the current format and the older `<digits>.<size>.<data>` and `<digits>.<base64 png>` ones. */
export async function decodeState(hash: string, sizes: number[]): Promise<PatternState> {
  const parts = hash.replace(/^#/, '').split('.')
  const threads = parseThreads(parts[0])
  if (parts.length === 3) {
    const size = Number(parts[1])
    if (!sizes.includes(size)) throw new Error(`unsupported size ${parts[1]}`)
    const bytes = await transform(fromBase64(parts[2]), new DecompressionStream('deflate-raw'))
    if (bytes.length * 4 < size * size) throw new Error('truncated pattern')
    return { size, cells: unpack(bytes, size * size), threads }
  }
  if (parts.length === 2) return decodeLegacyPng(fromBase64(parts[1]), threads, sizes)
  throw new Error('unknown format')
}

function decodeLegacyPng(png: Uint8Array, threads: string[], sizes: number[]): PatternState {
  const img = UPNG.decode(png.buffer.slice(png.byteOffset, png.byteOffset + png.byteLength) as ArrayBuffer)
  const size = img.width
  if (img.height !== size || !sizes.includes(size)) throw new Error(`unsupported size ${img.width}x${img.height}`)
  const rgba = new Uint8Array(UPNG.toRGBA8(img)[0])
  const colors = threads.map(threadRgb)
  // pixels were thread colors; anything else (transparent) is no color
  const cells = Uint8Array.from({ length: size * size }, (_, i) => {
    const p = i * 4
    if (rgba[p + 3] !== 255) return NO_COLOR
    const slot = colors.findIndex(([r, g, b]) => rgba[p] === r && rgba[p + 1] === g && rgba[p + 2] === b)
    return slot === -1 ? NO_COLOR : slot
  })
  return { size, cells, threads }
}

// --- image import

/**
 * Reduce an image (RGBA, size x size) to slots and pick a yarn from the catalog for each.
 * Transparent pixels become slot 0. Otherwise slot 0 is the most used color (the background),
 * then by use. Each slot gets the nearest catalog yarn not already taken.
 */
export function indexImage(
  rgba: Uint8ClampedArray | Uint8Array,
  size: number,
  catalog: string[] = DEFAULT_CATALOG
): PatternState {
  const n = size * size
  const cells = new Uint8Array(n)
  const opaque: number[] = []
  for (let i = 0; i < n; i++) if (rgba[i * 4 + 3] >= 128) opaque.push(i)
  const hasTransparent = opaque.length < n

  // quantize the opaque pixels only
  const buf = new Uint8Array(opaque.length * 4)
  opaque.forEach((px, k) => {
    buf.set(rgba.subarray(px * 4, px * 4 + 3), k * 4)
    buf[k * 4 + 3] = 255
  })
  const colorCount = hasTransparent ? SLOTS - 1 : SLOTS
  const q = opaque.length ? UPNG.quantize(buf.buffer, colorCount) : { inds: new Uint8Array(0), plte: [] }

  // order the quantized colors by use, most used first
  const uses = new Array(q.plte.length).fill(0)
  q.inds.forEach((ind) => uses[ind]++)
  const order = uses.map((_, i) => i).filter((i) => uses[i] > 0).sort((a, b) => uses[b] - uses[a])
  const first = hasTransparent ? 1 : 0
  const slotOf = new Map(order.map((ind, k) => [ind, first + k]))
  opaque.forEach((px, k) => (cells[px] = slotOf.get(q.inds[k])!))

  // nearest free thread per slot, in slot order
  const threads = new Array<string | null>(SLOTS).fill(null)
  const taken = new Set<string>()
  order.forEach((ind, k) => {
    const c = q.plte[ind].est.rgba as number
    const target = toLab(c & 255, (c >>> 8) & 255, (c >>> 16) & 255)
    let best: string | null = null
    let bestDistance = Infinity
    for (const t of catalog) {
      if (taken.has(t)) continue
      const d = DeltaE.getDeltaE00(target, toLab(...threadRgb(t)))
      if (d < bestDistance) [best, bestDistance] = [t, d]
    }
    // a catalog smaller than the colors found: keep the image color itself
    best ??= `#${[c & 255, (c >>> 8) & 255, (c >>> 16) & 255].map((v) => v.toString(16).padStart(2, '0')).join('')}`
    threads[first + k] = best
    taken.add(best)
  })
  // unused slots (and the transparent one) get the remaining yarns
  const free = [...catalog, ...DEFAULT_CATALOG].filter((t, i, a) => a.indexOf(t) === i && !taken.has(t))
  for (let s = 0; s < SLOTS; s++) if (threads[s] === null) threads[s] = free.shift()!

  return { size, cells, threads: threads as string[] }
}
