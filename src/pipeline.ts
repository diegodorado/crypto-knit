// The import pipeline, the pure parts: the image steps between loading a picture and reducing it
// to a few yarn colors, each with one knob, plus the cleanup after. The steps run on a working
// copy `scale` times the stitch grid, so the filters can work below one stitch; then the image is
// averaged down to one pixel per stitch.
//
// Finding the face and cutting out the person need MediaPipe and the browser (portrait-detect.ts);
// framing and rasterizing need a canvas (app.ts). This module only sees RGBA arrays.

import { oklabToRgb, rgbToOklab } from './color.ts'
import { SLOTS } from './pattern.ts'

/** The image steps that can be turned off and reordered (Find face is always first). */
export type ImageStepId = 'background' | 'simplify' | 'brightness' | 'contrast' | 'saturation' | 'warmth' | 'sharpen' | 'outline'

export const IMAGE_STEPS: ImageStepId[] = ['background', 'simplify', 'brightness', 'contrast', 'saturation', 'warmth', 'sharpen', 'outline']

export interface PipelineSettings {
  /** Frame head and shoulders around the largest face. */
  face: boolean
  /** Frame size around the face: 1 is head and shoulders, less is tighter, more is wider. */
  frame: number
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
  /** Darken edges so they become an outline of dark stitches, 0..1. */
  outline: number
  /** Yarns from the picture's own colors, or the nearest ones in the catalog. */
  yarns: 'picture' | 'catalog'
  /** After the colors: patches smaller than this many stitches take the color around them (1 = off). */
  cleanup: number
}

/** For photos: what worked best for portraits so far; the steps that are off start at a useful value. */
export const PHOTO_DEFAULTS: PipelineSettings = {
  face: false,
  frame: 1,
  order: [...IMAGE_STEPS],
  off: ['background', 'brightness', 'saturation', 'warmth', 'outline'],
  softness: 0.3,
  simplify: 2,
  brightness: 0.15,
  contrast: 0.3,
  saturation: 0.3,
  warmth: 0.3,
  sharpen: 0.8,
  outline: 0.5,
  yarns: 'catalog',
  cleanup: 2,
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

/** A saved order, if it still names every image step once; else the default. */
export const validOrder = (order: unknown): ImageStepId[] =>
  Array.isArray(order) && order.length === IMAGE_STEPS.length && IMAGE_STEPS.every((id) => order.includes(id))
    ? (order as ImageStepId[])
    : [...IMAGE_STEPS]

export interface Knob {
  key: keyof PipelineSettings
  min: number
  max: number
  step: number
}

/** The image steps' labels and knobs, for the dialog. */
export const IMAGE_STEP_INFO: Record<ImageStepId | 'face', { label: string; knob: Knob; hint: string }> = {
  face: { label: 'Find face', knob: { key: 'frame', min: 0.6, max: 1.6, step: 0.05 }, hint: 'Frame head and shoulders around the face · knob: frame size' },
  background: { label: 'Background', knob: { key: 'softness', min: 0, max: 1, step: 0.05 }, hint: 'Flat background behind the person · knob: edge softness' },
  simplify: { label: 'Simplify', knob: { key: 'simplify', min: 0, max: 5, step: 1 }, hint: 'Smooth texture and noise, keep edges' },
  brightness: { label: 'Brightness', knob: { key: 'brightness', min: -1, max: 1, step: 0.05 }, hint: 'Midtones darker or lighter' },
  contrast: { label: 'Contrast', knob: { key: 'contrast', min: -1, max: 1, step: 0.05 }, hint: 'Pull the tones apart, or together' },
  saturation: { label: 'Saturation', knob: { key: 'saturation', min: -1, max: 1, step: 0.05 }, hint: 'Less or more colorful' },
  warmth: { label: 'Warmth', knob: { key: 'warmth', min: -1, max: 1, step: 0.05 }, hint: 'Cooler or warmer, for skin tones' },
  sharpen: { label: 'Sharpen', knob: { key: 'sharpen', min: 0, max: 2, step: 0.05 }, hint: 'Crisper details at the scale of a stitch' },
  outline: { label: 'Outline', knob: { key: 'outline', min: 0, max: 1, step: 0.05 }, hint: 'Darken edges into an outline' },
}

export const CLEANUP_KNOB: Knob = { key: 'cleanup', min: 1, max: 6, step: 1 }

/** Working pixels per stitch: 4, fewer for big patterns so a knob still answers quickly. */
export const workScale = (w: number, h: number) => Math.max(1, Math.min(4, Math.floor(Math.sqrt(400_000 / (w * h)))))

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v)

/** Mask alpha (0..1) through a ramp around 0.5, as wide as `softness`: 0 is a hard cut. */
export function softenMask(alpha: Float32Array, softness: number): Float32Array {
  const half = Math.max(0.01, softness / 2)
  return alpha.map((a) => {
    const t = clamp01((a - 0.5 + half) / (2 * half))
    return t * t * (3 - 2 * t)
  })
}

/** Separable box blur of one channel, radius r (edges clamped). */
export function boxBlur(src: Float32Array, w: number, h: number, r: number): Float32Array {
  const tmp = new Float32Array(src.length)
  const out = new Float32Array(src.length)
  const n = 2 * r + 1
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let sum = 0
      for (let k = -r; k <= r; k++) sum += src[y * w + Math.min(w - 1, Math.max(0, x + k))]
      tmp[y * w + x] = sum / n
    }
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let sum = 0
      for (let k = -r; k <= r; k++) sum += tmp[Math.min(h - 1, Math.max(0, y + k)) * w + x]
      out[y * w + x] = sum / n
    }
  return out
}

/** One bilateral pass, 5x5: neighbors count less the more their color differs. */
function bilateral(ch: Float32Array[], w: number, h: number) {
  const out = ch.map((c) => new Float32Array(c.length))
  const sigmaColor = 2 * 0.08 * 0.08
  const spatial = [1, 0.6, 0.2]
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x
      let sr = 0, sg = 0, sb = 0, sw = 0
      for (let dy = -2; dy <= 2; dy++) {
        const ny = Math.min(h - 1, Math.max(0, y + dy))
        for (let dx = -2; dx <= 2; dx++) {
          const j = ny * w + Math.min(w - 1, Math.max(0, x + dx))
          const d = (ch[0][j] - ch[0][i]) ** 2 + (ch[1][j] - ch[1][i]) ** 2 + (ch[2][j] - ch[2][i]) ** 2
          const wt = spatial[Math.max(Math.abs(dx), Math.abs(dy))] * Math.exp(-d / sigmaColor)
          sr += ch[0][j] * wt
          sg += ch[1][j] * wt
          sb += ch[2][j] * wt
          sw += wt
        }
      }
      out[0][i] = sr / sw
      out[1][i] = sg / sw
      out[2][i] = sb / sw
    }
  return out
}

const luma = (r: number, g: number, b: number) => 0.299 * r + 0.587 * g + 0.114 * b

/**
 * Run the image steps that are on, in their order, on `rgba` (w x h, `scale` working pixels per
 * stitch), stopping after `stopAfter` if given (to preview one step). `mask` is how much each pixel is the person (0..1);
 * with it and the background step on, the background becomes white and the other steps only
 * touch the person.
 */
export function processImage(
  rgba: Uint8ClampedArray | Uint8Array,
  w: number,
  h: number,
  scale: number,
  s: PipelineSettings,
  mask: Float32Array | null = null,
  stopAfter?: ImageStepId
): Uint8ClampedArray {
  const n = w * h
  let ch = [0, 1, 2].map((c) => Float32Array.from({ length: n }, (_, i) => rgba[i * 4 + c] / 255))
  const person = isOn(s, 'background') && mask ? softenMask(mask, s.softness) : null
  /** Mix a processed channel set back by the person weight (the background keeps its color). */
  const blend = (next: Float32Array[]) =>
    person ? next.map((c, k) => c.map((v, i) => person[i] * v + (1 - person[i]) * ch[k][i])) : next

  const run: Record<string, () => void> = {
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
      ch = blend(ch.map((c) => c.map((v) => v ** gamma)))
    },
    contrast: () => {
      if (!s.contrast) return
      // around the mean lightness of the person (or the whole image)
      let sum = 0, count = 0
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
      ch = blend(oklabMap(ch, n, (lab) => ({ L: lab.L, a: lab.a * (1 + s.saturation), b: lab.b * (1 + s.saturation) })))
    },
    warmth: () => {
      if (!s.warmth) return
      ch = blend(oklabMap(ch, n, (lab) => ({ L: lab.L, a: lab.a + 0.012 * s.warmth, b: lab.b + 0.045 * s.warmth })))
    },
    sharpen: () => {
      if (!s.sharpen) return
      const r = Math.max(1, Math.round(scale / 2))
      ch = blend(ch.map((c) => {
        const blurred = boxBlur(c, w, h, r)
        return c.map((v, i) => clamp01(v + s.sharpen * (v - blurred[i])))
      }))
    },
    outline: () => {
      if (!s.outline) return
      const l = Float32Array.from({ length: n }, (_, i) => luma(ch[0][i], ch[1][i], ch[2][i]))
      const soft = boxBlur(l, w, h, Math.max(1, Math.round(scale / 3)))
      const edge = new Float32Array(n)
      for (let y = 1; y < h - 1; y++)
        for (let x = 1; x < w - 1; x++) {
          const at = (dx: number, dy: number) => soft[(y + dy) * w + x + dx]
          const gx = at(1, -1) + 2 * at(1, 0) + at(1, 1) - at(-1, -1) - 2 * at(-1, 0) - at(-1, 1)
          const gy = at(-1, 1) + 2 * at(0, 1) + at(1, 1) - at(-1, -1) - 2 * at(0, -1) - at(1, -1)
          // a strong edge at stitch scale is about 0.3 here
          edge[y * w + x] = clamp01(Math.hypot(gx, gy) * (scale / 1.2))
        }
      ch = blend(ch.map((c) => c.map((v, i) => v * (1 - s.outline * edge[i]))))
    },
  }
  for (const id of validOrder(s.order)) {
    if (isOn(s, id)) run[id]()
    if (id === stopAfter) break
  }
  const out = new Uint8ClampedArray(n * 4)
  for (let i = 0; i < n; i++) {
    out[i * 4] = ch[0][i] * 255
    out[i * 4 + 1] = ch[1][i] * 255
    out[i * 4 + 2] = ch[2][i] * 255
    out[i * 4 + 3] = rgba[i * 4 + 3]
  }
  return out
}

function oklabMap(ch: Float32Array[], n: number, f: (lab: { L: number; a: number; b: number }) => { L: number; a: number; b: number }) {
  const out = ch.map(() => new Float32Array(n))
  for (let i = 0; i < n; i++) {
    const [r, g, b] = oklabToRgb(f(rgbToOklab(ch[0][i] * 255, ch[1][i] * 255, ch[2][i] * 255)))
    out[0][i] = r / 255
    out[1][i] = g / 255
    out[2][i] = b / 255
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
