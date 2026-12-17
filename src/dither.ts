// Dithering: each stitch to a slot like cellsFromImage, but the slots are spread so that mixes of
// two yarns stand for the tones between them. The palette is given and never changed here (a
// method can be swapped without changing the yarns, so the previews compare fairly); every cell
// is a slot the palette has. Pure: RGBA in, slots out.
//
// Two families, same signature:
// - ordered (a threshold matrix): each pixel picks between its two nearest colors, the far one
//   on a share of the matrix cells as large as how far the pixel sits toward it. A tone is
//   always a regular mix of two yarns, never three.
// - error diffusion: each pixel takes the nearest color, and what that misses goes to the
//   pixels not yet done (a kernel's weights), scanning rows back and forth (serpentine).
// Both work in OKLab, like cellsFromImage.
//
// Some stitches are fixed before dithering, and the dither flows around them (no error goes in or
// out): the outline (the darkest yarn) and the face's features (the nearest yarn, undithered, so
// eyes and mouth stay clear).

import { type Oklab, rgbToOklab } from './color.ts'
import { cellsFromImage, type ImageColors } from './pattern.ts'
import { clamp } from './util.ts'

type Diffusion = 'floyd' | 'atkinson' | 'jarvis' | 'stucki' | 'sierra'

export type DitherMethod = 'off' | 'checker' | 'bayer4' | Diffusion

export const DITHER_METHODS: DitherMethod[] = [
  'off',
  'checker',
  'bayer4',
  'floyd',
  'atkinson',
  'jarvis',
  'stucki',
  'sierra',
]

/** Labels and hints for the dialog. */
export const DITHER_INFO: Record<DitherMethod, { label: string; hint: string }> = {
  off: { label: 'off', hint: 'Each stitch the nearest yarn' },
  checker: { label: 'checker', hint: 'Ordered 2×2: in-between tones as a checkerboard of two yarns' },
  bayer4: { label: '4×4', hint: 'Ordered 4×4: in-between tones as regular dot patterns of two yarns' },
  floyd: { label: 'Floyd', hint: 'Floyd–Steinberg error diffusion: smooth tones, scattered stitches' },
  atkinson: {
    label: 'Atkinson',
    hint: 'Atkinson error diffusion: keeps light and dark areas flat, texture in the midtones',
  },
  jarvis: {
    label: 'Jarvis',
    hint: 'Jarvis–Judice–Ninke error diffusion: spreads the error wider, smoother tones and coarser grain; for larger patterns',
  },
  stucki: {
    label: 'Stucki',
    hint: 'Stucki error diffusion: like Jarvis, a little crisper',
  },
  sierra: {
    label: 'Sierra',
    hint: 'Sierra error diffusion: between Floyd–Steinberg and Jarvis',
  },
}

export const validDither = (m: unknown): m is DitherMethod => DITHER_METHODS.includes(m as DitherMethod)

export interface DitherOptions {
  method: DitherMethod
  /** 0..1: 0 is plain nearest color, 1 the full mix. */
  strength: number
}

/** Threshold matrices, values 0..n²-1 (Bayer): row by row. */
const BAYER2 = [0, 2, 3, 1]
const BAYER4 = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5]

/** Thresholds in (0, 1) from a Bayer matrix n x n. */
const thresholds = (m: number[]) => m.map((v) => (v + 0.5) / m.length)

/** Diffusion kernels: [dx, dy, weight] for the pixels after the current one (dx mirrored on reversed rows). */
type Kernel = [number, number, number][]

/** A kernel from rows of weights (the current pixel at `x0` of the first row, the weights over `sum`). */
const kernel = (rows: number[][], x0: number, sum: number): Kernel =>
  rows.flatMap((row, dy) => row.flatMap((v, i) => (v && (dy || i > x0) ? [[i - x0, dy, v / sum]] : [])) as Kernel)

export const KERNELS: Record<Diffusion, Kernel> = {
  floyd: [
    [1, 0, 7 / 16],
    [-1, 1, 3 / 16],
    [0, 1, 5 / 16],
    [1, 1, 1 / 16],
  ],
  // passes on 6/8 of the error: light and dark areas end up flat
  atkinson: [
    [1, 0, 1 / 8],
    [2, 0, 1 / 8],
    [-1, 1, 1 / 8],
    [0, 1, 1 / 8],
    [1, 1, 1 / 8],
    [0, 2, 1 / 8],
  ],
  jarvis: kernel(
    [
      [0, 0, 0, 7, 5],
      [3, 5, 7, 5, 3],
      [1, 3, 5, 3, 1],
    ],
    2,
    48,
  ),
  stucki: kernel(
    [
      [0, 0, 0, 8, 4],
      [2, 4, 8, 4, 2],
      [1, 2, 4, 2, 1],
    ],
    2,
    42,
  ),
  sierra: kernel(
    [
      [0, 0, 0, 5, 3],
      [2, 4, 5, 4, 2],
      [0, 2, 3, 2, 0],
    ],
    2,
    32,
  ),
}

/**
 * How much of the hue error is passed on, against all of the lightness error: yarns far apart in
 * hue would otherwise sprinkle each other's color around; tones matter more than hues.
 */
export const CHROMA_ERROR = 0.5

const ALPHA_CUTOFF = 128

interface Slot {
  c: Oklab
  slot: number
}

const dist2 = (L: number, a: number, b: number, c: Oklab) => (L - c.L) ** 2 + (a - c.a) ** 2 + (b - c.b) ** 2

/** The nearest slot to (L, a, b) among `slots`. */
const nearest = (L: number, a: number, b: number, slots: Slot[]) => {
  let best = slots[0]
  let bestD = Infinity
  for (const s of slots) {
    const d = dist2(L, a, b, s.c)
    if (d < bestD) [best, bestD] = [s, d]
  }
  return best
}

/** The darkest slot among `slots`. */
const darkest = (slots: Slot[]) => slots.reduce((d, s) => (s.c.L < d.c.L ? s : d))

/** Stitches the dithering is told about, all optional, one byte per stitch. */
export interface StitchMasks {
  /** The person: never slot 0 (the background), like cellsFromImage's `foreground`. */
  foreground?: Uint8Array
  /** The outline: the darkest yarn the stitch may have. */
  outline?: Uint8Array
  /** Left undithered: the nearest yarn (the face's features). */
  plain?: Uint8Array
}

/**
 * Each pixel to a slot, dithered with `opts` (see the top of the file); transparent pixels to slot
 * 0. Off, or at strength 0, this is cellsFromImage with the outline on top.
 */
export function ditherCells(
  rgba: Uint8ClampedArray | Uint8Array,
  w: number,
  h: number,
  imageColors: ImageColors,
  opts: DitherOptions,
  masks: StitchMasks = {},
): Uint8Array {
  const { foreground, outline, plain } = masks
  const strength = Math.min(1, Math.max(0, opts.strength))
  const dithering = opts.method !== 'off' && strength > 0
  const slots: Slot[] = imageColors.flatMap((c, slot) => (c ? [{ c, slot }] : []))
  if (!slots.length) return new Uint8Array(w * h)
  const nonZero = slots.filter((s) => s.slot !== 0)
  const sets = [slots, nonZero.length ? nonZero : slots]
  /** Which set of slots a pixel picks from: 0 all, 1 not the background; -1 transparent. */
  const group = new Int8Array(w * h)
  const lab = new Float32Array(w * h * 3)
  /** A slot set before dithering, or -1. */
  const fixed = new Int8Array(w * h).fill(-1)
  for (let i = 0; i < w * h; i++) {
    const p = i * 4
    if (rgba[p + 3] < ALPHA_CUTOFF) {
      group[i] = -1
      continue
    }
    const g = foreground?.[i] && nonZero.length ? 1 : 0
    group[i] = g
    if (outline?.[i]) fixed[i] = darkest(sets[g]).slot
    if (!dithering) continue
    const c = rgbToOklab(rgba[p], rgba[p + 1], rgba[p + 2])
    lab[i * 3] = c.L
    lab[i * 3 + 1] = c.a
    lab[i * 3 + 2] = c.b
    if (plain?.[i] && fixed[i] < 0) fixed[i] = nearest(c.L, c.a, c.b, sets[g]).slot
  }
  if (!dithering) {
    const cells = cellsFromImage(rgba, imageColors, foreground)
    fixed.forEach((slot, i) => slot >= 0 && (cells[i] = slot))
    return cells
  }
  const cells = new Uint8Array(w * h)
  if (opts.method === 'checker' || opts.method === 'bayer4')
    ordered(lab, group, fixed, w, h, sets, opts.method === 'checker' ? BAYER2 : BAYER4, strength, cells)
  else diffuse(lab, group, fixed, w, h, sets, KERNELS[opts.method as Diffusion], strength, cells)
  return cells
}

/**
 * Ordered: between the nearest color A and the next nearest B, `t` is how far the pixel sits
 * from A toward B (its projection on the segment, 0..0.5 since A is the nearer); B goes on the
 * matrix cells whose threshold is under t (times the strength). A mid tone between two yarns is
 * then half of each, in the matrix's pattern.
 */
function ordered(
  lab: Float32Array,
  group: Int8Array,
  fixed: Int8Array,
  w: number,
  h: number,
  sets: Slot[][],
  matrix: number[],
  strength: number,
  cells: Uint8Array,
) {
  const n = Math.round(Math.sqrt(matrix.length))
  const thr = thresholds(matrix)
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x
      const g = group[i]
      if (g < 0) continue
      if (fixed[i] >= 0) {
        cells[i] = fixed[i]
        continue
      }
      const L = lab[i * 3],
        a = lab[i * 3 + 1],
        b = lab[i * 3 + 2]
      const set = sets[g]
      let A = set[0],
        B = set[0],
        dA = Infinity,
        dB = Infinity
      for (const s of set) {
        const d = dist2(L, a, b, s.c)
        if (d < dA) [B, dB, A, dA] = [A, dA, s, d]
        else if (d < dB) [B, dB] = [s, d]
      }
      let slot = A.slot
      if (B !== A) {
        const eL = B.c.L - A.c.L,
          ea = B.c.a - A.c.a,
          eb = B.c.b - A.c.b
        const len2 = eL * eL + ea * ea + eb * eb
        const t = len2 ? ((L - A.c.L) * eL + (a - A.c.a) * ea + (b - A.c.b) * eb) / len2 : 0
        if (t * strength > thr[(y % n) * n + (x % n)]) slot = B.slot
      }
      cells[i] = slot
    }
}

/**
 * Error diffusion, serpentine. The error (lightness in full, hue by CHROMA_ERROR, all times the
 * strength) goes only to opaque pixels of the same group (not across the person's outline) that
 * are not fixed, nor jumps over such pixels (a wide kernel would leap a one-stitch outline); what
 * falls outside the image or is blocked is lost, and fixed stitches pass none on. Each pixel's value is held to the box the palette spans,
 * so a tone no yarn reaches (white with no white yarn) doesn't pile up error and streak.
 */
function diffuse(
  lab: Float32Array,
  group: Int8Array,
  fixed: Int8Array,
  w: number,
  h: number,
  sets: Slot[][],
  kernel: Kernel,
  strength: number,
  cells: Uint8Array,
) {
  const box = sets.map((set) => {
    const lo = [Infinity, Infinity, Infinity]
    const hi = [-Infinity, -Infinity, -Infinity]
    for (const { c } of set)
      [c.L, c.a, c.b].forEach((v, k) => {
        lo[k] = Math.min(lo[k], v)
        hi[k] = Math.max(hi[k], v)
      })
    return { lo, hi }
  })
  const keep = [strength, strength * CHROMA_ERROR, strength * CHROMA_ERROR]
  /** Per kernel entry, the offsets strictly between the pixel and the target (wide kernels reach 2 away). */
  const between = kernel.map(([dx, dy]) => {
    const out: [number, number][] = []
    for (let sy = 0; sy <= dy; sy++)
      for (let sx = Math.min(0, dx); sx <= Math.max(0, dx); sx++)
        if ((sx || sy) && (sx !== dx || sy !== dy)) out.push([sx, sy])
    return out
  })
  /** Error passes to j only if it is free, in the same group, and so is everything on the way there. */
  const open = (j: number, g: number) => group[j] === g && fixed[j] < 0
  for (let y = 0; y < h; y++) {
    const back = y % 2 === 1
    for (let k = 0; k < w; k++) {
      const x = back ? w - 1 - k : k
      const i = y * w + x
      const g = group[i]
      if (g < 0) continue
      if (fixed[i] >= 0) {
        cells[i] = fixed[i]
        continue
      }
      const { lo, hi } = box[g]
      const L = clamp(lab[i * 3], lo[0], hi[0])
      const a = clamp(lab[i * 3 + 1], lo[1], hi[1])
      const b = clamp(lab[i * 3 + 2], lo[2], hi[2])
      const s = nearest(L, a, b, sets[g])
      cells[i] = s.slot
      const err = [(L - s.c.L) * keep[0], (a - s.c.a) * keep[1], (b - s.c.b) * keep[2]]
      kernel.forEach(([dx, dy, wt], e) => {
        const nx = x + (back ? -dx : dx)
        const ny = y + dy
        if (nx < 0 || nx >= w || ny >= h) return
        const j = ny * w + nx
        if (!open(j, g)) return
        for (const [sx, sy] of between[e]) if (!open((y + sy) * w + x + (back ? -sx : sx), g)) return
        lab[j * 3] += err[0] * wt
        lab[j * 3 + 1] += err[1] * wt
        lab[j * 3 + 2] += err[2] * wt
      })
    }
  }
}
