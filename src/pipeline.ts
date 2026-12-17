// The import pipeline, the pure parts: the image steps between loading a picture and reducing it
// to a few yarn colors, each with one knob, plus what works on the stitches after: the outline
// and the cleanup. The steps run on a working
// copy `scale` times the stitch grid, so the filters can work below one stitch; then the image is
// averaged down to one pixel per stitch.
//
// Cutting out the person needs MediaPipe and the browser (portrait-detect.ts); drawing the
// picture through the view (zoom, pan, rotation) needs a canvas (app.ts). This module only sees
// RGBA arrays, and works out the view's transform.

import { rgbToOklab } from './color.ts'
import type { DitherMethod } from './dither.ts'
import { SLOTS } from './pattern.ts'

/** The image steps that can be turned off and reordered (they run after the view). */
export type ImageStepId = 'background' | 'simplify' | 'brightness' | 'contrast' | 'saturation' | 'warmth' | 'sharpen'

export const IMAGE_STEPS: ImageStepId[] = [
  'background',
  'simplify',
  'brightness',
  'contrast',
  'saturation',
  'warmth',
  'sharpen',
]

export interface PipelineSettings {
  /** The image steps in the order they run. */
  order: ImageStepId[]
  /** The image steps turned off. */
  off: ImageStepId[]
  /** Background: how soft the cut around the person is, 0..1. */
  softness: number
  /** Edge-preserving smoothing passes: flattens texture and noise, keeps edges. */
  simplify: number
  /** Midtones, -1..1: darker below 0, lighter above. */
  brightness: number
  /** -1..1: flatter below 0, punchier above. */
  contrast: number
  /** -1..1: gray at -1, twice as colorful at 1. */
  saturation: number
  /** -1..1: cooler (blue) below 0, warmer (orange) above. */
  warmth: number
  /** Unsharp mask at stitch scale, 0..2. */
  sharpen: number
  /**
   * On the stitches, 0..1 (0 = off): the darker side of an edge becomes a stitch of the darkest
   * yarn, more edges the higher; dithering leaves those stitches alone (see outlineStitches).
   */
  outline: number
  /** Yarns from the picture's own colors, or the nearest ones in the catalog. */
  yarns: 'picture' | 'catalog'
  /** After the colors: patches smaller than this many stitches take the color around them (1 = off). Not while dithering. */
  cleanup: number
  /** How the colors are spread over the stitches: nearest color ('off') or a dithering method (dither.ts). */
  dither: DitherMethod
  /** 0..1: how much of the in-between tones the dithering makes. */
  ditherStrength: number
}

/** For photos: what worked best for portraits so far; the steps that are off start at a useful value. */
export const PHOTO_DEFAULTS: PipelineSettings = {
  order: [...IMAGE_STEPS],
  off: ['background', 'brightness', 'saturation', 'warmth'],
  softness: 0.3,
  simplify: 2,
  brightness: 0.15,
  contrast: 0.3,
  saturation: 0.3,
  warmth: 0.3,
  sharpen: 0.8,
  outline: 0,
  yarns: 'catalog',
  cleanup: 2,
  dither: 'off',
  ditherStrength: 1,
}

/** For pixel art: every image step off, nothing that blurs or shifts its colors. */
export const PIXEL_DEFAULTS: PipelineSettings = {
  ...PHOTO_DEFAULTS,
  off: [...IMAGE_STEPS],
  cleanup: 1,
}

export const isOn = (s: PipelineSettings, id: ImageStepId) => !s.off.includes(id)

/** The settings with the step turned on or off. */
export const withStep = (s: PipelineSettings, id: ImageStepId, on: boolean): PipelineSettings => ({
  ...s,
  off: on ? s.off.filter((x) => x !== id) : [...new Set([...s.off, id])],
})

/**
 * A saved order, if it still names every image step once (steps that are gone, like Outline, now
 * on the stitches, are left out); else the default.
 */
export const validOrder = (order: unknown): ImageStepId[] => {
  const known = Array.isArray(order) ? order.filter((id) => IMAGE_STEPS.includes(id)) : []
  return known.length === IMAGE_STEPS.length && IMAGE_STEPS.every((id) => known.includes(id))
    ? (known as ImageStepId[])
    : [...IMAGE_STEPS]
}

export interface Knob {
  key: keyof PipelineSettings
  min: number
  max: number
  step: number
}

/** The image steps' labels and knobs, for the dialog. */
export const IMAGE_STEP_INFO: Record<ImageStepId, { label: string; knob: Knob; hint: string }> = {
  background: {
    label: 'Background',
    knob: { key: 'softness', min: 0, max: 1, step: 0.05 },
    hint: 'Flat background behind the person · knob: edge softness',
  },
  simplify: {
    label: 'Simplify',
    knob: { key: 'simplify', min: 0, max: 5, step: 1 },
    hint: 'Smooth texture and noise, keep edges',
  },
  brightness: {
    label: 'Brightness',
    knob: { key: 'brightness', min: -1, max: 1, step: 0.05 },
    hint: 'Midtones darker or lighter',
  },
  contrast: {
    label: 'Contrast',
    knob: { key: 'contrast', min: -1, max: 1, step: 0.05 },
    hint: 'Pull the tones apart, or together',
  },
  saturation: {
    label: 'Saturation',
    knob: { key: 'saturation', min: -1, max: 1, step: 0.05 },
    hint: 'Less or more colorful',
  },
  warmth: {
    label: 'Warmth',
    knob: { key: 'warmth', min: -1, max: 1, step: 0.05 },
    hint: 'Cooler or warmer, for skin tones',
  },
  sharpen: {
    label: 'Sharpen',
    knob: { key: 'sharpen', min: 0, max: 2, step: 0.05 },
    hint: 'Crisper details at the scale of a stitch',
  },
}

export const CLEANUP_KNOB: Knob = { key: 'cleanup', min: 1, max: 6, step: 1 }

export const OUTLINE_KNOB: Knob = { key: 'outline', min: 0, max: 1, step: 0.05 }

export const DITHER_STRENGTH_KNOB: Knob = { key: 'ditherStrength', min: 0, max: 1, step: 0.05 }

/** The cleanup would erase a dither's single stitches: it is off while dithering. */
export const cleanupSize = (s: PipelineSettings) => (s.dither === 'off' ? s.cleanup : 1)

/**
 * How the picture sits in the frame the image steps work on, set per picture (not remembered):
 * zoom 1 fills the frame, pan moves the center by a fraction of the picture's width or height,
 * rotation in degrees, clockwise.
 */
export interface View {
  zoom: number
  panX: number
  panY: number
  rotate: number
}

export const NO_VIEW: View = { zoom: 1, panX: 0, panY: 0, rotate: 0 }

/** The view's rows in the dialog, always first and in this order. */
export const VIEW_INFO: { key: keyof View; label: string; min: number; max: number; step: number; hint: string }[] = [
  { key: 'zoom', label: 'Zoom', min: 0.5, max: 6, step: 0.05, hint: 'Closer or farther · or scroll on the picture' },
  { key: 'panX', label: 'Pan ↔', min: -0.5, max: 0.5, step: 0.01, hint: 'Left or right · or drag the picture' },
  { key: 'panY', label: 'Pan ↕', min: -0.5, max: 0.5, step: 0.01, hint: 'Up or down · or drag the picture' },
  { key: 'rotate', label: 'Rotate', min: -180, max: 180, step: 1, hint: 'Turn the picture, in degrees' },
]

/** A 2D affine transform in canvas setTransform order: x' = a x + c y + e, y' = b x + d y + f. */
export type Affine = [number, number, number, number, number, number]

/**
 * From picture pixels to the W x H frame: the region `rect` of the picture fills the frame at
 * zoom 1, the view's center (rect's center plus the pan) stays in the frame's middle, and the
 * picture turns around it.
 */
export function viewTransform(view: View, rect: Rect, W: number, H: number): Affine {
  const sx = (W / rect.w) * view.zoom
  const sy = (H / rect.h) * view.zoom
  const t = (view.rotate * Math.PI) / 180
  const cos = Math.cos(t)
  const sin = Math.sin(t)
  const a = sx * cos
  const b = sy * sin
  const c = -sx * sin
  const d = sy * cos
  const px = rect.x + rect.w * (0.5 + view.panX)
  const py = rect.y + rect.h * (0.5 + view.panY)
  return [a, b, c, d, W / 2 - (a * px + c * py), H / 2 - (b * px + d * py)]
}

export const applyAffine = ([a, b, c, d, e, f]: Affine, x: number, y: number) => ({
  x: a * x + c * y + e,
  y: b * x + d * y + f,
})

/**
 * The view after dragging the frame by (dx, dy) frame pixels: the picture follows the pointer
 * (the move turned back into picture pixels, then into pan).
 */
export function panBy(view: View, rect: Rect, W: number, H: number, dx: number, dy: number): View {
  const [a, b, c, d] = viewTransform(view, rect, W, H)
  const det = a * d - b * c
  const ix = (d * dx - c * dy) / det
  const iy = (a * dy - b * dx) / det
  const clampPan = (v: number) => Math.max(-0.5, Math.min(0.5, v))
  return { ...view, panX: clampPan(view.panX - ix / rect.w), panY: clampPan(view.panY - iy / rect.h) }
}

/**
 * The image steps work on the picture at its own proportions, this many pixels on its long side,
 * whatever the pattern's size: changing the size only changes how the result is cut and averaged
 * into stitches, not the image steps.
 */
export const WORK_LONG_SIDE = 384

/**
 * Pixels per "stitch" for the steps that work at stitch scale (sharpen): a stitch of a
 * pattern 96 stitches across the work image.
 */
export const STEP_SCALE = WORK_LONG_SIDE / 96

/** Work image size for a picture region rw x rh: its proportions, WORK_LONG_SIDE on the long side. */
export function workSize(rw: number, rh: number): [number, number] {
  const k = WORK_LONG_SIDE / Math.max(rw, rh)
  return [Math.max(1, Math.round(rw * k)), Math.max(1, Math.round(rh * k))]
}

export interface Rect {
  x: number
  y: number
  w: number
  h: number
}

/** The largest box of proportions `ratio` (width / height) centered in W x H. */
export function coverBox(W: number, H: number, ratio: number): Rect {
  const w = Math.min(W, H * ratio)
  const h = w / ratio
  return { x: (W - w) / 2, y: (H - h) / 2, w, h }
}

/** Per output pixel, the source pixels a span [start, start + n * step) covers and how much of each. */
function spans(start: number, step: number, n: number, size: number) {
  return Array.from({ length: n }, (_, o) => {
    const a = start + o * step
    const b = a + step
    const out: [number, number][] = []
    for (let i = Math.floor(a); i < Math.ceil(b); i++) {
      const wt = Math.min(b, i + 1) - Math.max(a, i)
      if (wt > 1e-9) out.push([Math.min(size - 1, Math.max(0, i)), wt / step])
    }
    return out
  })
}

/**
 * Average the part `box` (in pixels, fractional) of a W x H RGBA image down (or up) to ow x oh:
 * each output pixel is the area-weighted mean of the source pixels it covers.
 */
export function resampleArea(
  rgba: Uint8ClampedArray | Uint8Array,
  W: number,
  H: number,
  box: Rect,
  ow: number,
  oh: number,
): Uint8ClampedArray {
  const xs = spans(box.x, box.w / ow, ow, W)
  const ys = spans(box.y, box.h / oh, oh, H)
  // rows first: every source row the box touches, ow wide
  const y0 = Math.max(0, Math.floor(box.y))
  const y1 = Math.min(H, Math.ceil(box.y + box.h))
  const tmp = new Float32Array((y1 - y0) * ow * 4)
  for (let y = y0; y < y1; y++)
    for (let o = 0; o < ow; o++) {
      const t = ((y - y0) * ow + o) * 4
      for (const [x, wt] of xs[o]) {
        const p = (y * W + x) * 4
        for (let c = 0; c < 4; c++) tmp[t + c] += rgba[p + c] * wt
      }
    }
  const out = new Uint8ClampedArray(ow * oh * 4)
  for (let o = 0; o < oh; o++)
    for (let x = 0; x < ow; x++) {
      const sum = [0, 0, 0, 0]
      for (const [y, wt] of ys[o]) {
        const t = ((Math.min(y1 - 1, Math.max(y0, y)) - y0) * ow + x) * 4
        for (let c = 0; c < 4; c++) sum[c] += tmp[t + c] * wt
      }
      for (let c = 0; c < 4; c++) out[(o * ow + x) * 4 + c] = Math.round(sum[c])
    }
  return out
}

const clamp01 = (v: number) => (v < 0 ? 0 : Math.min(v, 1))

/** Mask alpha (0..1) through a ramp around 0.5, as wide as `softness`: 0 is a hard cut. */
export function softenMask(alpha: Float32Array, softness: number): Float32Array {
  const half = Math.max(0.01, softness / 2)
  return alpha.map((a) => {
    const t = clamp01((a - 0.5 + half) / (2 * half))
    return t * t * (3 - 2 * t)
  })
}

/** Separable box blur of one channel, radius r (edges clamped), with running sums. */
export function boxBlur(src: Float32Array, w: number, h: number, r: number): Float32Array {
  const tmp = new Float32Array(src.length)
  const out = new Float32Array(src.length)
  const n = 2 * r + 1
  for (let y = 0; y < h; y++) {
    const row = y * w
    let sum = 0
    for (let k = -r; k <= r; k++) sum += src[row + Math.min(w - 1, Math.max(0, k))]
    for (let x = 0; x < w; x++) {
      tmp[row + x] = sum / n
      sum += src[row + Math.min(w - 1, x + r + 1)] - src[row + Math.max(0, x - r)]
    }
  }
  for (let x = 0; x < w; x++) {
    let sum = 0
    for (let k = -r; k <= r; k++) sum += tmp[Math.min(h - 1, Math.max(0, k)) * w + x]
    for (let y = 0; y < h; y++) {
      out[y * w + x] = sum / n
      sum += tmp[Math.min(h - 1, y + r + 1) * w + x] - tmp[Math.max(0, y - r) * w + x]
    }
  }
  return out
}

/** Bilateral color weight exp(-d / (2 * 0.08^2)) for a squared color distance d, from a table. */
const SIGMA_COLOR = 2 * 0.08 * 0.08
/** Past this distance the weight is under 1e-5: counted as 0. */
const COLOR_CUTOFF = SIGMA_COLOR * 11.5
const COLOR_STEPS = 2048
const COLOR_WEIGHT = Float32Array.from({ length: COLOR_STEPS + 1 }, (_, i) =>
  Math.exp(-((i / COLOR_STEPS) * COLOR_CUTOFF) / SIGMA_COLOR),
)
/** 5x5 spatial weights by ring: the center, the 8 around it, the 16 outside. */
const SPATIAL = [1, 0.6, 0.2]

/** One bilateral pass, 5x5: neighbors count less the more their color differs. */
function bilateral(ch: Float32Array[], w: number, h: number) {
  const [r, g, b] = ch
  const or = new Float32Array(r.length)
  const og = new Float32Array(r.length)
  const ob = new Float32Array(r.length)
  const toIndex = COLOR_STEPS / COLOR_CUTOFF
  const spatial = new Float32Array(25)
  const inner = new Int32Array(25)
  for (let k = 0; k < 25; k++) {
    const dx = (k % 5) - 2
    const dy = Math.floor(k / 5) - 2
    spatial[k] = SPATIAL[Math.max(Math.abs(dx), Math.abs(dy))]
    inner[k] = dy * w + dx
  }
  const edge = new Int32Array(25)
  for (let y = 0; y < h; y++) {
    const interiorY = y >= 2 && y < h - 2
    for (let x = 0; x < w; x++) {
      const i = y * w + x
      // away from the edges the neighbors are at fixed offsets; at the edges they're clamped
      let offsets = inner
      let at = i
      if (!interiorY || x < 2 || x >= w - 2) {
        for (let k = 0; k < 25; k++) {
          const nx = Math.min(w - 1, Math.max(0, x + (k % 5) - 2))
          const ny = Math.min(h - 1, Math.max(0, y + Math.floor(k / 5) - 2))
          edge[k] = ny * w + nx
        }
        offsets = edge
        at = 0
      }
      const cr = r[i],
        cg = g[i],
        cb = b[i]
      let sr = 0,
        sg = 0,
        sb = 0,
        sw = 0
      for (let k = 0; k < 25; k++) {
        const j = at + offsets[k]
        const vr = r[j],
          vg = g[j],
          vb = b[j]
        const d = (vr - cr) * (vr - cr) + (vg - cg) * (vg - cg) + (vb - cb) * (vb - cb)
        if (d >= COLOR_CUTOFF) continue
        const wt = spatial[k] * COLOR_WEIGHT[(d * toIndex) | 0]
        sr += vr * wt
        sg += vg * wt
        sb += vb * wt
        sw += wt
      }
      // the center always counts (weight 1), so sw > 0
      or[i] = sr / sw
      og[i] = sg / sw
      ob[i] = sb / sw
    }
  }
  return [or, og, ob]
}

/** f on 0..1 as a table, read with linear interpolation (for per-pixel pow and the like). */
function curve(f: (v: number) => number, steps = 4096) {
  const table = Float32Array.from({ length: steps + 2 }, (_, i) => f(Math.min(1, i / steps)))
  return (v: number) => {
    const t = (v <= 0 ? 0 : Math.min(v, 1)) * steps
    const i = t | 0
    return table[i] + (table[i + 1] - table[i]) * (t - i)
  }
}

const srgbToLinear = curve((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
const linearToSrgb = curve((c) => (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055), 8192)

/**
 * Each pixel through OKLab: f gets L, a, b and writes the new ones into `lab` (no allocation per
 * pixel). Same math as color.ts, inlined with tables for the sRGB curves.
 */
function oklabMap(ch: Float32Array[], n: number, f: (lab: Float64Array) => void) {
  const [ir, ig, ib] = ch
  const out = [new Float32Array(n), new Float32Array(n), new Float32Array(n)]
  const [or, og, ob] = out
  const lab = new Float64Array(3)
  for (let i = 0; i < n; i++) {
    const lr = srgbToLinear(ir[i]),
      lg = srgbToLinear(ig[i]),
      lb = srgbToLinear(ib[i])
    const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb)
    const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb)
    const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb)
    lab[0] = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s
    lab[1] = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s
    lab[2] = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s
    f(lab)
    const [L, a, b] = lab
    const l3 = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3
    const m3 = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3
    const s3 = (L - 0.0894841775 * a - 1.291485548 * b) ** 3
    or[i] = linearToSrgb(4.0767416621 * l3 - 3.3077115913 * m3 + 0.2309699292 * s3)
    og[i] = linearToSrgb(-1.2684380046 * l3 + 2.6097574011 * m3 - 0.3413193965 * s3)
    ob[i] = linearToSrgb(-0.0041960863 * l3 - 0.7034186147 * m3 + 1.707614701 * s3)
  }
  return out
}

const luma = (r: number, g: number, b: number) => 0.299 * r + 0.587 * g + 0.114 * b

/**
 * What the image steps computed last time, step by step, so a change reruns only from the first
 * step it affects. Keep one per image being adjusted; it is reset when the input image, the mask
 * or the size changes (compared by identity: pass the same arrays to reuse it).
 */
export interface StepCache {
  rgba?: Uint8ClampedArray | Uint8Array
  mask?: Float32Array | null
  base?: string
  start?: Float32Array[]
  /** The channels after each step in the order run, with the key of everything up to it. */
  steps: { key: string; ch: Float32Array[] }[]
}

export const newStepCache = (): StepCache => ({ steps: [] })

/**
 * Run the image steps that are on, in their order, on `rgba` (w x h, `scale` working pixels per
 * stitch), stopping after `stopAfter` if given (to preview one step). `mask` is how much each
 * pixel is the person (0..1); with it and the background step on, the background becomes white
 * and the other steps only touch the person. With a `cache`, steps whose inputs and settings are
 * unchanged since the last call are not run again.
 */
export function processImage(
  rgba: Uint8ClampedArray | Uint8Array,
  w: number,
  h: number,
  scale: number,
  s: PipelineSettings,
  mask: Float32Array | null = null,
  stopAfter?: ImageStepId,
  cache: StepCache = newStepCache(),
): Uint8ClampedArray {
  const n = w * h
  const person = isOn(s, 'background') && mask ? softenMask(mask, s.softness) : null
  // everything that every step depends on
  const base = `${w}x${h}@${scale}|${person ? s.softness : 'whole'}`
  if (cache.rgba !== rgba || cache.mask !== mask || cache.base !== base) {
    cache.rgba = rgba
    cache.mask = mask
    cache.base = base
    cache.start = [0, 1, 2].map((c) => {
      const out = new Float32Array(n)
      for (let i = 0; i < n; i++) out[i] = rgba[i * 4 + c] / 255
      return out
    })
    cache.steps = []
  }
  let ch = cache.start!
  /** Mix a processed channel set back by the person weight (the background keeps its color). */
  const blend = (next: Float32Array[]) =>
    person ? next.map((c, k) => c.map((v, i) => person[i] * v + (1 - person[i]) * ch[k][i])) : next

  const run: Record<ImageStepId, () => void> = {
    background: () => {
      if (person) ch = ch.map((c) => c.map((v, i) => person[i] * v + (1 - person[i])))
    },
    simplify: () => {
      let next = ch
      for (let k = 0; k < s.simplify; k++) next = bilateral(next, w, h)
      ch = blend(next)
    },
    brightness: () => {
      if (!s.brightness) return
      const gamma = 2 ** -s.brightness
      const f = curve((v) => v ** gamma)
      ch = blend(ch.map((c) => c.map(f)))
    },
    contrast: () => {
      if (!s.contrast) return
      // around the mean lightness of the person (or the whole image)
      let sum = 0,
        count = 0
      for (let i = 0; i < n; i++)
        if (!person || person[i] > 0.5) {
          sum += luma(ch[0][i], ch[1][i], ch[2][i])
          count++
        }
      const mid = count ? sum / count : 0.5
      const factor = Math.exp(s.contrast * 1.1)
      ch = blend(ch.map((c) => c.map((v) => clamp01(mid + (v - mid) * factor))))
    },
    saturation: () => {
      if (!s.saturation) return
      const k = 1 + s.saturation
      ch = blend(
        oklabMap(ch, n, (lab) => {
          lab[1] *= k
          lab[2] *= k
        }),
      )
    },
    warmth: () => {
      if (!s.warmth) return
      const da = 0.012 * s.warmth
      const db = 0.045 * s.warmth
      ch = blend(
        oklabMap(ch, n, (lab) => {
          lab[1] += da
          lab[2] += db
        }),
      )
    },
    sharpen: () => {
      if (!s.sharpen) return
      const r = Math.max(1, Math.round(scale / 2))
      ch = blend(
        ch.map((c) => {
          const blurred = boxBlur(c, w, h, r)
          return c.map((v, i) => clamp01(v + s.sharpen * (v - blurred[i])))
        }),
      )
    },
  }
  let key = ''
  const order = validOrder(s.order)
  for (let at = 0; at < order.length; at++) {
    const id = order[at]
    const on = isOn(s, id)
    key += `|${id}:${on ? s[IMAGE_STEP_INFO[id].knob.key] : 'off'}`
    const hit = cache.steps[at]
    if (hit?.key === key) ch = hit.ch
    else {
      if (on) run[id]()
      cache.steps[at] = { key, ch }
      cache.steps.length = at + 1
    }
    if (id === stopAfter) break
  }
  return toRgba8(ch, rgba, n)
}

/** Channels back to RGBA bytes, alpha from the input. */
function toRgba8(ch: Float32Array[], rgba: Uint8ClampedArray | Uint8Array, n: number) {
  const out = new Uint8ClampedArray(n * 4)
  for (let i = 0; i < n; i++) {
    out[i * 4] = ch[0][i] * 255
    out[i * 4 + 1] = ch[1][i] * 255
    out[i * 4 + 2] = ch[2][i] * 255
    out[i * 4 + 3] = rgba[i * 4 + 3]
  }
  return out
}

/** Average each k x k block of an RGBA image into one pixel (w and h multiples of k). */
export function downsample(rgba: Uint8ClampedArray | Uint8Array, w: number, h: number, k: number): Uint8ClampedArray {
  const ow = Math.floor(w / k)
  const oh = Math.floor(h / k)
  const out = new Uint8ClampedArray(ow * oh * 4)
  for (let y = 0; y < oh; y++)
    for (let x = 0; x < ow; x++) {
      const sum = [0, 0, 0, 0]
      for (let dy = 0; dy < k; dy++)
        for (let dx = 0; dx < k; dx++) {
          const p = ((y * k + dy) * w + x * k + dx) * 4
          for (let c = 0; c < 4; c++) sum[c] += rgba[p + c]
        }
      for (let c = 0; c < 4; c++) out[(y * ow + x) * 4 + c] = sum[c] / (k * k)
    }
  return out
}

/** Outline at full strength: a stitch this much darker (OKLab lightness) than a neighbor is on an edge. */
const OUTLINE_MIN_STEP = 0.05
/** Outline near 0: only steps this large count. */
const OUTLINE_MAX_STEP = 0.5

/**
 * The outline, on the stitches: those darker than one of their 4 neighbors by more than a step
 * that shrinks as `amount` (0..1) grows. Only the darker side of an edge is marked, so the line is
 * one stitch thick and sits on the dark shape (a thin dark line is marked whole). Transparent
 * stitches, and those outside `inside` if given, are not marked and don't count as neighbors.
 */
export function outlineStitches(
  rgba: Uint8ClampedArray | Uint8Array,
  w: number,
  h: number,
  amount: number,
  inside?: Uint8Array | null,
): Uint8Array {
  const out = new Uint8Array(w * h)
  if (amount <= 0) return out
  const step = OUTLINE_MIN_STEP + (OUTLINE_MAX_STEP - OUTLINE_MIN_STEP) * (1 - Math.min(1, amount))
  const counts = (i: number) => rgba[i * 4 + 3] >= 128 && (!inside || inside[i])
  const L = Float32Array.from({ length: w * h }, (_, i) => rgbToOklab(rgba[i * 4], rgba[i * 4 + 1], rgba[i * 4 + 2]).L)
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x
      if (!counts(i)) continue
      const near = [x > 0 && i - 1, x < w - 1 && i + 1, y > 0 && i - w, y < h - 1 && i + w]
      for (const j of near) if (j !== false && counts(j) && L[j] - L[i] > step) out[i] = 1
    }
  return out
}

/**
 * Knitting cleanup: every patch of one color (8-connected) smaller than `minSize` stitches takes
 * the most common color around it, until none is left (a few passes at most). `keep` marks
 * stitches to leave alone (eyes and mouth, which may honestly be one stitch).
 */
export function cleanup(cells: Uint8Array, w: number, h: number, minSize: number, keep?: Uint8Array): Uint8Array {
  const out = cells.slice()
  if (minSize <= 1) return out
  const label = new Int32Array(w * h)
  for (let pass = 0; pass < 4; pass++) {
    label.fill(-1)
    let changed = false
    for (let start = 0; start < out.length; start++) {
      if (label[start] !== -1) continue
      // flood the patch
      const slot = out[start]
      const patch = [start]
      label[start] = start
      for (let k = 0; k < patch.length; k++) {
        const i = patch[k]
        const x = i % w
        const y = (i - x) / w
        for (let dy = -1; dy <= 1; dy++)
          for (let dx = -1; dx <= 1; dx++) {
            const nx = x + dx
            const ny = y + dy
            if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue
            const j = ny * w + nx
            if (label[j] === -1 && out[j] === slot) {
              label[j] = start
              patch.push(j)
            }
          }
      }
      if (patch.length >= minSize || patch.some((i) => keep?.[i])) continue
      // the most common other color touching it
      const counts = new Array(SLOTS).fill(0)
      for (const i of patch) {
        const x = i % w
        const y = (i - x) / w
        for (let dy = -1; dy <= 1; dy++)
          for (let dx = -1; dx <= 1; dx++) {
            const nx = x + dx
            const ny = y + dy
            if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue
            const c = out[ny * w + nx]
            if (c !== slot) counts[c]++
          }
      }
      const best = counts.indexOf(Math.max(...counts))
      if (counts[best] === 0) continue
      for (const i of patch) out[i] = best
      changed = true
    }
    if (!changed) break
  }
  return out
}
