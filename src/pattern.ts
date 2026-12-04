// The pattern model: a grid of palette slots (0..colors-1) plus the yarn color of each slot.
// The canvas is only a view of it.
import UPNGModule from '@pdf-lib/upng'
import { type Oklab, hexToOklab, hexToOklch, hexToRgb, oklabDistance, rgbToOklab } from './color.ts'

// node loads the commonjs build, whose default export ends up under .default
const UPNG: typeof UPNGModule = (UPNGModule as any).default ?? UPNGModule

/** Most colors a pattern can have; `threads` always holds this many (the unused ones are spares). */
export const SLOTS = 4
/** Fewest colors: background and one contrast yarn. */
export const MIN_COLORS = 2

export const validColors = (n: number) => Number.isInteger(n) && n >= MIN_COLORS && n <= SLOTS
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

/** Allowed pattern dimensions, in stitches (width = needles, height = rows). */
export const MIN_SIZE = 8
export const MAX_WIDTH = 200
export const MAX_HEIGHT = 400

export const validSize = (width: number, height: number) =>
  Number.isInteger(width) &&
  Number.isInteger(height) &&
  width >= MIN_SIZE &&
  height >= MIN_SIZE &&
  width <= MAX_WIDTH &&
  height <= MAX_HEIGHT

/** Stitch height / width as drawn. Knit stitches are taller than wide; it depends on yarn and gauge. */
export const DEFAULT_ASPECT = 1.5
export const MIN_ASPECT = 0.5
export const MAX_ASPECT = 3

export const validAspect = (a: number) => Number.isFinite(a) && a >= MIN_ASPECT && a <= MAX_ASPECT

export interface PatternState {
  width: number
  height: number
  /** Stitch height / width, see DEFAULT_ASPECT. */
  aspect: number
  /** Palette slot per cell, row-major, top row first; all below `colors`. */
  cells: Uint8Array
  /** Yarn color per slot, `#rrggbb`, all different; SLOTS of them, those past `colors` unused. */
  threads: string[]
  /** How many colors the pattern is knitted with (MIN_COLORS..SLOTS). */
  colors: number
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

export const threadRgb = hexToRgb

/** Below this OKLCH chroma a yarn counts as a gray (black, white, grays). */
const GRAY_CHROMA = 0.04

/**
 * The yarns as a color chart: grays first, dark to light, then the colored ones around the hue
 * wheel (red, orange, brown, green, cyan, blue, purple, magenta). Hues within a few degrees
 * count as the same and go dark to light. Computed in OKLCH, so hues and grays look right.
 */
export function sortByHue(colors: string[]): string[] {
  const HUE_STEP = 10
  return [...new Set(colors)]
    .map((c) => ({ c, ...hexToOklch(c) }))
    .sort((p, q) => {
      const pg = p.C < GRAY_CHROMA
      const qg = q.C < GRAY_CHROMA
      if (pg !== qg) return pg ? -1 : 1
      if (!pg) {
        const band = Math.floor(p.h / HUE_STEP) - Math.floor(q.h / HUE_STEP)
        if (band) return band
      }
      return p.L - q.L || (p.c < q.c ? -1 : 1)
    })
    .map(({ c }) => c)
}

/** Nearest-neighbor resample from fromW x fromH to toW x toH. */
export function resample(cells: Uint8Array, fromW: number, fromH: number, toW: number, toH: number): Uint8Array {
  if (fromW === toW && fromH === toH) return cells.slice()
  const out = new Uint8Array(toW * toH)
  for (let y = 0; y < toH; y++) {
    const sy = Math.floor(((y + 0.5) * fromH) / toH)
    for (let x = 0; x < toW; x++) {
      const sx = Math.floor(((x + 0.5) * fromW) / toW)
      out[y * toW + x] = cells[sy * fromW + sx]
    }
  }
  return out
}

// --- drawing tools: each changes the cells in place and returns whether anything changed

/** Top-left offset of a size x size brush centered on a cell (even sizes lean up and left). */
const brushOffset = (size: number) => Math.floor((size - 1) / 2)

/** The size x size square of cells a brush covers at (x, y), clipped to the pattern. */
export function brushRect(x: number, y: number, size: number, width: number, height: number) {
  const x0 = Math.max(0, x - brushOffset(size))
  const y0 = Math.max(0, y - brushOffset(size))
  const x1 = Math.min(width, x - brushOffset(size) + size)
  const y1 = Math.min(height, y - brushOffset(size) + size)
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }
}

/** Paint a size x size square centered on (x, y). */
export function stamp(cells: Uint8Array, width: number, height: number, x: number, y: number, size: number, slot: number) {
  const r = brushRect(x, y, size, width, height)
  let changed = false
  for (let j = r.y; j < r.y + r.h; j++)
    for (let i = r.x; i < r.x + r.w; i++) {
      const k = j * width + i
      if (cells[k] !== slot) {
        cells[k] = slot
        changed = true
      }
    }
  return changed
}

/** Stamp along the straight line from (x0, y0) to (x1, y1), so fast strokes have no gaps. */
export function strokeLine(
  cells: Uint8Array, width: number, height: number,
  x0: number, y0: number, x1: number, y1: number, size: number, slot: number
) {
  const steps = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0))
  let changed = false
  for (let t = 0; t <= steps; t++) {
    const x = steps ? Math.round(x0 + ((x1 - x0) * t) / steps) : x0
    const y = steps ? Math.round(y0 + ((y1 - y0) * t) / steps) : y0
    if (stamp(cells, width, height, x, y, size, slot)) changed = true
  }
  return changed
}

/** Fill the area of same-slot cells around (x, y), joined edge to edge (not diagonally). */
export function floodFill(cells: Uint8Array, width: number, height: number, x: number, y: number, slot: number) {
  const target = cells[y * width + x]
  if (target === slot) return false
  const stack = [y * width + x]
  cells[y * width + x] = slot
  while (stack.length) {
    const k = stack.pop()!
    const cx = k % width
    const next = [cx > 0 ? k - 1 : -1, cx < width - 1 ? k + 1 : -1, k - width, k + width]
    for (const n of next)
      if (n >= 0 && n < width * height && cells[n] === target) {
        cells[n] = slot
        stack.push(n)
      }
  }
  return true
}

/** Amount cut from each edge. */
export interface Crop {
  top: number
  left: number
  right: number
  bottom: number
}

export const NO_CROP: Crop = { top: 0, left: 0, right: 0, bottom: 0 }

/**
 * Cut stitches from the edges, 1:1 (no resampling). A negative amount adds that many empty
 * (no color) stitches on that side instead.
 */
export function cropCells(cells: Uint8Array, width: number, height: number, crop: Crop) {
  const w = width - crop.left - crop.right
  const h = height - crop.top - crop.bottom
  const out = new Uint8Array(Math.max(0, w * h)).fill(NO_COLOR)
  for (let y = 0; y < h; y++) {
    const sy = y + crop.top
    if (sy < 0 || sy >= height) continue
    for (let x = 0; x < w; x++) {
      const sx = x + crop.left
      if (sx >= 0 && sx < width) out[y * w + x] = cells[sy * width + sx]
    }
  }
  return { cells: out, width: w, height: h }
}

/**
 * Move slot `from` to position `to`, shifting the others. The image looks the same (each color
 * keeps its cells) but the slot numbers change, and those are what the machines receive.
 */
export function moveSlot({ cells, threads }: { cells: Uint8Array; threads: string[] }, from: number, to: number) {
  const order = threads.map((_, i) => i)
  order.splice(to, 0, ...order.splice(from, 1))
  // order[newSlot] = oldSlot
  const newSlotOf = new Uint8Array(order.length)
  order.forEach((old, slot) => (newSlotOf[old] = slot))
  return { cells: cells.map((c) => newSlotOf[c]), threads: order.map((old) => threads[old]), newSlotOf }
}

/**
 * Down to `colors` colors: each stitch of a dropped slot (colors and above) takes the kept slot
 * whose yarn is nearest to its own. Cells already below `colors` stay.
 */
export function reduceColors(cells: Uint8Array, threads: string[], colors: number): Uint8Array {
  const kept = threads.slice(0, colors).map(hexToOklab)
  const nearest = threads.map((t, slot) => {
    if (slot < colors) return slot
    const lab = hexToOklab(t)
    let best = 0
    kept.forEach((k, i) => {
      if (oklabDistance(lab, k) < oklabDistance(lab, kept[best])) best = i
    })
    return best
  })
  return cells.map((c) => nearest[c] ?? NO_COLOR)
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

// --- url hash: `<rrggbb>-<rrggbb>[-<rrggbb>[-<rrggbb>]].<width>x<height>@<aspect>.<base64url(deflate-raw(2-bit cells))>`
// One color per knitted color: the number of colors is how many are listed.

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

export async function encodeState({ width, height, aspect, cells, threads, colors }: PatternState): Promise<string> {
  const data = await transform(pack(cells), new CompressionStream('deflate-raw'))
  // aspect as a plain short number: 1.5, 1.25 (no dots inside parts but this one, which the regex expects)
  const a = `${Math.round(aspect * 100) / 100}`.replace('.', ',')
  return `${threads.slice(0, colors).map((t) => t.slice(1)).join('-')}.${width}x${height}@${a}.${toBase64Url(data)}`
}

const parseThreads = (s: string) => {
  // older links: one digit per slot, an index into the default catalog
  const threads = /^\d{4}$/.test(s) ? [...s].map((d) => DEFAULT_CATALOG[Number(d)]) : s.split('-').map((c) => normalizeColor(c))
  if (!validColors(threads.length) || threads.some((t) => !t) || new Set(threads).size !== threads.length)
    throw new Error('bad yarn colors')
  return threads as string[]
}

/** The listed threads, then spare yarns from the default catalog up to SLOTS. */
const withSpares = (threads: string[]) => [
  ...threads,
  ...DEFAULT_CATALOG.filter((t) => !threads.includes(t)).slice(0, SLOTS - threads.length),
]

/**
 * Accepts the current format, the older ones without aspect (`<colors>.<w>x<h>.<data>`), square
 * (`<colors>.<size>.<data>`, `<digits>.<size>.<data>`) and the first `<digits>.<base64 png>` one.
 * Links without an aspect get the default, which is how they were drawn.
 */
export async function decodeState(hash: string): Promise<PatternState> {
  const parts = hash.replace(/^#/, '').split('.')
  const listed = parseThreads(parts[0])
  const colors = listed.length
  const threads = withSpares(listed)
  if (parts.length === 3) {
    const m = /^(\d+)(?:x(\d+))?(?:@(\d+(?:,\d+)?))?$/.exec(parts[1])
    const width = Number(m?.[1])
    const height = Number(m?.[2] ?? m?.[1])
    if (!validSize(width, height)) throw new Error(`unsupported size ${parts[1]}`)
    const aspect = m?.[3] ? Number(m[3].replace(',', '.')) : DEFAULT_ASPECT
    if (!validAspect(aspect)) throw new Error(`unsupported stitch ratio ${m?.[3]}`)
    const n = width * height
    const bytes = await transform(fromBase64(parts[2]), new DecompressionStream('deflate-raw'))
    if (bytes.length * 4 < n) throw new Error('truncated pattern')
    // a cell past the listed colors (a hand-edited link) becomes no color
    const cells = unpack(bytes, n).map((c) => (c < colors ? c : NO_COLOR))
    return { width, height, aspect, cells, threads, colors }
  }
  if (parts.length === 2) return decodeLegacyPng(fromBase64(parts[1]), threads)
  throw new Error('unknown format')
}

function decodeLegacyPng(png: Uint8Array, threads: string[]): PatternState {
  const img = UPNG.decode(png.buffer.slice(png.byteOffset, png.byteOffset + png.byteLength) as ArrayBuffer)
  const { width, height } = img
  if (!validSize(width, height)) throw new Error(`unsupported size ${width}x${height}`)
  const rgba = new Uint8Array(UPNG.toRGBA8(img)[0])
  const colors = threads.map(threadRgb)
  // pixels were thread colors; anything else (transparent) is no color
  const cells = Uint8Array.from({ length: width * height }, (_, i) => {
    const p = i * 4
    if (rgba[p + 3] !== 255) return NO_COLOR
    const slot = colors.findIndex(([r, g, b]) => rgba[p] === r && rgba[p + 1] === g && rgba[p + 2] === b)
    return slot === -1 ? NO_COLOR : slot
  })
  return { width, height, aspect: DEFAULT_ASPECT, cells, threads, colors: SLOTS }
}

// --- image import

/**
 * The image color behind each slot, as found by indexImage; null for a slot no image pixel uses
 * (the transparent one, unused ones). Keeping it lets the image be redrawn at another size with the
 * same slots (cellsFromImage).
 */
export type ImageColors = (Oklab | null)[]

const ALPHA_CUTOFF = 128

/**
 * Each pixel to the slot with the nearest image color; transparent pixels to slot 0. Pixels
 * marked in `foreground` never get slot 0 (a portrait's skin highlights are not background).
 */
export function cellsFromImage(
  rgba: Uint8ClampedArray | Uint8Array,
  imageColors: ImageColors,
  foreground?: Uint8Array
): Uint8Array {
  const cells = new Uint8Array(rgba.length / 4)
  const slots = imageColors.flatMap((c, slot) => (c ? [{ c, slot }] : []))
  if (!slots.length) return cells
  const nonZero = slots.filter((s) => s.slot !== 0)
  const memo = [new Map<number, number>(), new Map<number, number>()]
  for (let i = 0; i < cells.length; i++) {
    const p = i * 4
    if (rgba[p + 3] < ALPHA_CUTOFF) continue
    const fg = foreground?.[i] && nonZero.length ? 1 : 0
    const key = (rgba[p] << 16) | (rgba[p + 1] << 8) | rgba[p + 2]
    let slot = memo[fg].get(key)
    if (slot === undefined) {
      const lab = rgbToOklab(rgba[p], rgba[p + 1], rgba[p + 2])
      let best = Infinity
      for (const s of fg ? nonZero : slots) {
        const d = oklabDistance(lab, s.c)
        if (d < best) [best, slot] = [d, s.slot]
      }
      memo[fg].set(key, slot!)
    }
    cells[i] = slot!
  }
  return cells
}

const toHex = (r: number, g: number, b: number) =>
  `#${[r, g, b].map((v) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0')).join('')}`

/** sRGB hex from OKLab (the inverse of rgbToOklab), clamped to the sRGB gamut. */
export function oklabToHex({ L, a, b }: Oklab) {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3
  const lin = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ]
  const gamma = (c: number) => 255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * Math.max(0, c) ** (1 / 2.4) - 0.055)
  return toHex(gamma(lin[0]), gamma(lin[1]), gamma(lin[2]))
}

/**
 * A yarn for each slot: the nearest catalog yarn to its image color, each yarn used once, in slot
 * order. Slots without a color (and a catalog too small) get the remaining yarns.
 */
export function threadsForColors(imageColors: ImageColors, catalog: string[] = DEFAULT_CATALOG): string[] {
  const threads = new Array<string | null>(SLOTS).fill(null)
  const taken = new Set<string>()
  imageColors.forEach((target, slot) => {
    if (!target) return
    let best: string | null = null
    let bestDistance = Infinity
    for (const t of catalog) {
      if (taken.has(t)) continue
      const d = oklabDistance(target, hexToOklab(t))
      if (d < bestDistance) [best, bestDistance] = [t, d]
    }
    // a catalog smaller than the colors found: keep the image color itself
    best ??= oklabToHex(target)
    threads[slot] = best
    taken.add(best)
  })
  const free = [...catalog, ...DEFAULT_CATALOG].filter((t, i, a) => a.indexOf(t) === i && !taken.has(t))
  for (let s = 0; s < SLOTS; s++) if (threads[s] === null) threads[s] = free.shift()!
  return threads as string[]
}

/**
 * Reduce an image (RGBA, width x height) to `colors` slots and pick a yarn from the catalog for
 * each. Transparent pixels become slot 0. Otherwise slot 0 is the most used color (the
 * background), then by use. Each slot gets the nearest catalog yarn not already taken; the slots
 * past `colors` get spare yarns.
 */
/** OKLab distance below which a yarn counts as the image color itself. */
export const SAME_COLOR = 0.02

export interface YarnMatch {
  slot: number
  /** The image color behind the slot, as hex; null for a slot without one (transparent). */
  exact: string | null
  /** The slot's yarn. */
  yarn: string
  /** OKLab distance between the two (0 without an image color). */
  distance: number
}

/** How well each used slot's yarn matches its image color, for the first `colors` slots. */
export function yarnMatches(imageColors: ImageColors, threads: string[], colors: number): YarnMatch[] {
  return threads.slice(0, colors).map((yarn, slot) => {
    const c = imageColors[slot]
    if (!c) return { slot, exact: null, yarn, distance: 0 }
    return { slot, exact: oklabToHex(c), yarn, distance: oklabDistance(c, hexToOklab(yarn)) }
  })
}

export function indexImage(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  catalog: string[] = DEFAULT_CATALOG,
  colors = SLOTS
): PatternState & { imageColors: ImageColors } {
  const n = width * height
  const cells = new Uint8Array(n)
  const opaque: number[] = []
  for (let i = 0; i < n; i++) if (rgba[i * 4 + 3] >= ALPHA_CUTOFF) opaque.push(i)
  const hasTransparent = opaque.length < n

  // quantize the opaque pixels only
  const buf = new Uint8Array(opaque.length * 4)
  opaque.forEach((px, k) => {
    buf.set(rgba.subarray(px * 4, px * 4 + 3), k * 4)
    buf[k * 4 + 3] = 255
  })
  const colorCount = hasTransparent ? colors - 1 : colors
  const q = opaque.length ? UPNG.quantize(buf.buffer, colorCount) : { inds: new Uint8Array(0), plte: [] }

  // order the quantized colors by use, most used first
  const uses = new Array(q.plte.length).fill(0)
  q.inds.forEach((ind) => uses[ind]++)
  const order = uses.map((_, i) => i).filter((i) => uses[i] > 0).sort((a, b) => uses[b] - uses[a])
  const first = hasTransparent ? 1 : 0
  const imageColors: ImageColors = new Array(SLOTS).fill(null)
  order.forEach((ind, k) => {
    const c = q.plte[ind].est.rgba as number
    imageColors[first + k] = rgbToOklab(c & 255, (c >>> 8) & 255, (c >>> 16) & 255)
  })
  // pixels go to the nearest image color, the same rule as when redrawing at another size
  cells.set(cellsFromImage(rgba, imageColors))

  const threads = threadsForColors(imageColors, catalog)

  return { width, height, aspect: DEFAULT_ASPECT, cells, threads, colors, imageColors }
}
