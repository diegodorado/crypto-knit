// The imported picture, held until the first stroke, and the pipeline run over it: the picture
// framed (crop and view), the image steps, down to one pixel per stitch, the palette and the
// cleanup. No dialog here: the import view (app.ts) shows what this makes.
import {
  applyAffine,
  type Affine,
  cleanup,
  coverBox,
  type ImageStepId,
  isOn,
  newStepCache,
  PHOTO_DEFAULTS,
  type PipelineSettings,
  PIXEL_DEFAULTS,
  processImage,
  resampleArea,
  STEP_SCALE,
  type StepCache,
  validOrder,
  type View,
  viewTransform,
  workSize,
} from './pipeline.ts'
import { rgbToOklab } from './color.ts'
import {
  cellsFromImage,
  type Crop,
  type ImageColors,
  indexImage,
  oklabToHex,
  pickThread,
  threadsForColors,
} from './pattern.ts'
import { type Box, keepAround, personIsYarn, portraitPalette } from './portrait.ts'
import type { Detection } from './portrait-detect.ts'
import { getContext } from './util.ts'

/** The pattern the picture is made into: its size in stitches, stitch ratio and number of colors. */
export interface Fit {
  width: number
  height: number
  aspect: number
  colors: number
}

/**
 * The last imported image, kept until the first stroke: resizing, cropping and the import
 * pipeline's knobs redraw it instead of resampling the cells (no detail lost).
 */
export interface Held {
  image: HTMLImageElement | HTMLCanvasElement
  /** The palette from the last pipeline run; kept when only the size or crop changes. */
  colors: ImageColors
  /** Percent per edge of the image (the Size pane's crop). */
  crop: Crop
  /** Zoom, pan and rotation, for this picture only. */
  view: View
  pixelated: boolean
  settings: PipelineSettings
  /** Face and person, found once Background is turned on. */
  detection: Detection | null
  /** Why there is no detection: still loading, or what went wrong. */
  detectionNote?: string
}

const imageSize = (image: HTMLImageElement | HTMLCanvasElement) =>
  image instanceof HTMLImageElement ? [image.naturalWidth, image.naturalHeight] : [image.width, image.height]

/**
 * Draw an image-sized source through `m` (from image pixels to the w x h canvas), as RGBA.
 * `source` covers the whole image at its own resolution (the photo, or the person mask). What
 * falls outside the image is `fill` (or transparent). Pixel art scales with nearest neighbor.
 */
const rasterizeView = (
  source: HTMLImageElement | HTMLCanvasElement,
  imageW: number,
  imageH: number,
  m: Affine,
  w: number,
  h: number,
  pixelated: boolean,
  fill: string | null,
) => {
  const tmp = document.createElement('canvas')
  tmp.width = w
  tmp.height = h
  const tmpCtx = getContext(tmp)
  if (fill) {
    tmpCtx.fillStyle = fill
    tmpCtx.fillRect(0, 0, w, h)
  }
  tmpCtx.imageSmoothingEnabled = !pixelated
  tmpCtx.imageSmoothingQuality = 'high'
  const [sw, sh] = imageSize(source)
  tmpCtx.setTransform(...m)
  tmpCtx.drawImage(source, 0, 0, sw, sh, 0, 0, imageW, imageH)
  return tmpCtx.getImageData(0, 0, w, h).data
}

/** A 0..1 mask as the alpha channel of an RGBA image (so it can be averaged down like one). */
const maskToRgba = (mask: Float32Array) => {
  const out = new Uint8ClampedArray(mask.length * 4)
  mask.forEach((a, i) => (out[i * 4 + 3] = a * 255))
  return out
}

/**
 * The part of the picture that fills the frame before the view (zoom, pan, rotation): the
 * picture less the crop. It doesn't depend on the pattern's size; stage 2 cuts the pattern's
 * shape out of the frame.
 */
export const sourceRect = (held: Held): Box => {
  const [iw, ih] = imageSize(held.image)
  const c = held.crop
  return {
    x: (iw * c.left) / 100,
    y: (ih * c.top) / 100,
    w: (iw * (100 - c.left - c.right)) / 100,
    h: (ih * (100 - c.top - c.bottom)) / 100,
  }
}

/**
 * Per image: the last frame of it (and of its person mask) at work resolution, and what the image
 * steps made of it. A knob then reruns only from its own step, and the frame is redrawn only when
 * the view, the crop or (for pixel art) the size change. Kept the same arrays, so the step cache can tell.
 */
const pipelineCaches = new WeakMap<
  HTMLImageElement | HTMLCanvasElement,
  { key: string; raw: Uint8ClampedArray; mask: Float32Array | null; steps: StepCache }
>()

/**
 * The pipeline's image after `stopAfter` (or all image steps), and the box in it that becomes the
 * w x h pattern. A photo is worked at its own proportions (WORK_LONG_SIDE), the same for any
 * pattern size, and the pattern is the largest centered box of its shape. Pixel art is drawn
 * straight at one pixel per stitch.
 */
export const pipelineImage = (held: Held, { width: w, height: h, aspect }: Fit, stopAfter?: ImageStepId | 'view') => {
  const rect = sourceRect(held)
  const [W, H] = held.pixelated ? [w, h] : workSize(rect.w, rect.h)
  const box = held.pixelated ? { x: 0, y: 0, w: W, h: H } : coverBox(W, H, w / (h * aspect))
  const view = viewTransform(held.view, rect, W, H)
  const [iw, ih] = imageSize(held.image)
  const det = held.detection
  const withMask = !!det && isOn(held.settings, 'background')
  const key = JSON.stringify([W, H, view, held.pixelated, withMask && det.mask.width])
  let cached = pipelineCaches.get(held.image)
  if (!cached || cached.key !== key) {
    const raw = rasterizeView(held.image, iw, ih, view, W, H, held.pixelated, '#ffffff')
    const mask = withMask
      ? (() => {
          const m = rasterizeView(det.mask, iw, ih, view, W, H, false, null)
          return Float32Array.from({ length: W * H }, (_, i) => m[i * 4 + 3] / 255)
        })()
      : null
    cached = { key, raw, mask, steps: cached?.steps ?? newStepCache() }
    pipelineCaches.set(held.image, cached)
  }
  const { raw, mask } = cached
  const scale = held.pixelated ? 1 : STEP_SCALE
  const rgba = stopAfter === 'view' ? raw : processImage(raw, W, H, scale, held.settings, mask, stopAfter, cached.steps)
  return { rgba, W, H, box, mask, rect, view }
}

/** The box around a picture box's corners once mapped (turned by the view, it's no longer square). */
const unitBounds = (b: Box, toUnit: (x: number, y: number) => { x: number; y: number }): Box => {
  const ps = [toUnit(b.x, b.y), toUnit(b.x + b.w, b.y), toUnit(b.x, b.y + b.h), toUnit(b.x + b.w, b.y + b.h)]
  const xs = ps.map((p) => p.x)
  const ys = ps.map((p) => p.y)
  const x = Math.min(...xs)
  const y = Math.min(...ys)
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y }
}

/**
 * Run the pipeline at w x h: the image steps, down to one pixel per stitch, the colors (a new
 * palette if `repalette`, else the held one) and the cleanup. Returns the cells before and after
 * the cleanup.
 */
export const pipelineCells = (held: Held, fit: Fit, catalog: string[], repalette: boolean) => {
  const { width: w, height: h, colors } = fit
  const s = held.settings
  const { rgba, W, H, box, mask, view } = pipelineImage(held, fit)
  const same = box.w === w && box.h === h && box.x === 0 && box.y === 0
  const small = same ? rgba : resampleArea(rgba, W, H, box, w, h)
  const alpha = mask ? (same ? maskToRgba(mask) : resampleArea(maskToRgba(mask), W, H, box, w, h)) : null
  // picture pixels to 0..1 of the pattern, for the face and its features
  const [iw, ih] = imageSize(held.image)
  const det = held.detection
  const toUnit = (x: number, y: number) => {
    const p = applyAffine(view, x, y)
    return { x: (p.x - box.x) / box.w, y: (p.y - box.y) / box.h }
  }
  const features = det?.face ? det.features.map((p) => toUnit(p.x * iw, p.y * ih)) : []
  if (repalette || !held.colors.length) {
    if (alpha && det) {
      // the person's colors, face pixels counting double, with white for the background
      const face = det.face ? unitBounds(det.face, toUnit) : null
      const weight = Float32Array.from({ length: w * h }, (_, i) => {
        const x = (i % w) / w
        const y = Math.floor(i / w) / h
        const inFace = face && x >= face.x && x < face.x + face.w && y >= face.y && y < face.y + face.h
        return (alpha[i * 4 + 3] / 255) * (inFace ? 2 : 1)
      })
      held.colors = portraitPalette(small, weight, rgbToOklab(255, 255, 255), colors)
    } else {
      held.colors = indexImage(small, w, h, catalog, colors).imageColors
    }
  }
  const person =
    alpha && personIsYarn(colors) ? Uint8Array.from({ length: w * h }, (_, i) => +(alpha[i * 4 + 3] >= 128)) : undefined
  const raw = cellsFromImage(small, held.colors, person)
  // outside the picture (a negative crop, or zoomed out past its edges): the yarn most used
  // along the picture's edge, so its background carries on
  const inside = coverage(held, view, W, H, box, w, h)
  if (inside) {
    const fill = edgeYarn(raw, inside, w, h)
    raw.forEach((_, i) => inside[i] || (raw[i] = fill))
  }
  const keep = features.length ? keepAround(features, w, h) : undefined
  return { raw, cells: cleanup(raw, w, h, s.cleanup, keep) }
}

/** A plain opaque canvas, drawn in place of the picture to see what it covers. */
const solid = (() => {
  let c: HTMLCanvasElement | null = null
  return () => {
    if (!c) {
      c = document.createElement('canvas')
      c.width = c.height = 1
      const ctx = getContext(c)
      ctx.fillStyle = '#000'
      ctx.fillRect(0, 0, 1, 1)
    }
    return c
  }
})()

/**
 * Which stitches the picture covers (at least half), or null if it covers them all: the
 * picture's area rasterized like the picture itself, then resampled to the pattern.
 */
const coverage = (held: Held, view: Affine, W: number, H: number, box: Box, w: number, h: number) => {
  const [iw, ih] = imageSize(held.image)
  const a = rasterizeView(solid(), iw, ih, view, W, H, true, null)
  const same = box.w === w && box.h === h && box.x === 0 && box.y === 0
  const small = same ? a : resampleArea(a, W, H, box, w, h)
  const inside = Uint8Array.from({ length: w * h }, (_, i) => +(small[i * 4 + 3] >= 128))
  return inside.every(Boolean) ? null : inside
}

/** The slot most used by the covered stitches next to an uncovered one (0 if there are none). */
const edgeYarn = (cells: Uint8Array, inside: Uint8Array, w: number, h: number) => {
  const count = new Map<number, number>()
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x
      if (!inside[i]) continue
      const edge =
        (x > 0 && !inside[i - 1]) ||
        (x < w - 1 && !inside[i + 1]) ||
        (y > 0 && !inside[i - w]) ||
        (y < h - 1 && !inside[i + w])
      if (edge) count.set(cells[i], (count.get(cells[i]) ?? 0) + 1)
    }
  let best = 0
  let most = 0
  for (const [slot, n] of count) if (n > most) [best, most] = [slot, n]
  return best
}

/**
 * The yarns for the held palette: the nearest catalog yarns, or the picture's own colors (each
 * slot its exact color, spare slots keeping catalog yarns so all stay different).
 */
export const yarnsFor = (held: Held, colors: number, catalog: string[]) => {
  let out = threadsForColors(held.colors, catalog)
  if (held.settings.yarns === 'picture')
    held.colors.forEach((c, slot) => {
      if (c && slot < colors) out = pickThread(out, slot, oklabToHex(c))
    })
  return out
}

// pipeline settings: the last used, one set for photos and one for pixel art
const settingsKey = (pixelated: boolean) => (pixelated ? 'pipeline-pixel' : 'pipeline-photo')

export const loadSettings = (pixelated: boolean): PipelineSettings => {
  const defaults = pixelated ? PIXEL_DEFAULTS : PHOTO_DEFAULTS
  try {
    const saved = JSON.parse(localStorage.getItem(settingsKey(pixelated)) ?? 'null')
    if (saved && typeof saved === 'object') {
      const out = { ...defaults }
      for (const key of Object.keys(defaults) as (keyof PipelineSettings)[])
        if (typeof saved[key] === typeof defaults[key] && !Array.isArray(defaults[key]))
          (out as Record<string, unknown>)[key] = saved[key]
      out.order = validOrder(saved.order)
      if (Array.isArray(saved.off)) out.off = defaults.order.filter((id) => saved.off.includes(id))
      if (out.yarns !== 'picture') out.yarns = 'catalog'
      return out
    }
  } catch {
    // ignore a broken entry
  }
  return { ...defaults }
}

export const saveSettings = (held: Held) =>
  localStorage.setItem(settingsKey(held.pixelated), JSON.stringify(held.settings))

/** Background needs the person (and the face, which weighs the palette). */
export const needsDetection = (s: PipelineSettings) => isOn(s, 'background')
