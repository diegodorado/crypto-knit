// Portraits, the pure parts: a palette weighted toward the face. Finding the face and the person
// is in portrait-detect.ts; the image steps and the cleanup in pipeline.ts.

import { type Oklab, oklabDistance, rgbToOklab } from './color.ts'
import { type ImageColors, SLOTS } from './pattern.ts'

export interface Box {
  x: number
  y: number
  w: number
  h: number
}

export interface Point {
  x: number
  y: number
}

/**
 * Colors for a portrait, SLOTS long (null past `colors`): slot 0 is the background, the others
 * come from a weighted k-means of the person's pixels in OKLab (face pixels count more). The
 * clusters start at the darkest tones, then the farthest ones, so the dark features (eyes, brows,
 * mouth) keep a color of their own instead of being averaged into the skin.
 *
 * With 2 colors there is one yarn besides the background: the darker of two clusters, so the
 * light skin goes to the background and hair, eyes and shadows are knitted (see `personIsYarn`).
 */
export function portraitPalette(
  rgba: Uint8ClampedArray | Uint8Array,
  weight: Float32Array,
  background: Oklab,
  colors = SLOTS,
  iterations = 12,
): ImageColors {
  const pad = (list: (Oklab | null)[]) => [...list, ...new Array(SLOTS - list.length).fill(null)]
  const pts: { c: Oklab; w: number }[] = []
  for (let i = 0; i < weight.length; i++)
    if (weight[i] > 0.5) pts.push({ c: rgbToOklab(rgba[i * 4], rgba[i * 4 + 1], rgba[i * 4 + 2]), w: weight[i] })
  const k = Math.max(2, colors - 1)
  if (pts.length < k) return pad([background, ...pts.map((p) => p.c)].slice(0, colors))

  const byL = [...pts].sort((p, q) => p.c.L - q.c.L)
  const meanOf = (list: typeof pts) => {
    let L = 0,
      a = 0,
      b = 0,
      sw = 0
    for (const p of list) {
      L += p.c.L * p.w
      a += p.c.a * p.w
      b += p.c.b * p.w
      sw += p.w
    }
    return { L: L / sw, a: a / sw, b: b / sw }
  }
  // start at the darkest tones, then repeatedly at the pixel farthest from the colors so far
  let centers: Oklab[] = [meanOf(byL.slice(0, Math.max(1, Math.floor(byL.length * 0.03))))]
  while (centers.length < k) {
    let far = pts[0].c
    let farDistance = -1
    for (const p of pts) {
      const d = Math.min(...centers.map((c) => oklabDistance(p.c, c)))
      if (d > farDistance) [far, farDistance] = [p.c, d]
    }
    centers.push(far)
  }

  for (let it = 0; it < iterations; it++) {
    const groups: (typeof pts)[] = centers.map(() => [])
    for (const p of pts) {
      let best = 0
      for (let j = 1; j < k; j++) if (oklabDistance(p.c, centers[j]) < oklabDistance(p.c, centers[best])) best = j
      groups[best].push(p)
    }
    centers = centers.map((c, j) => (groups[j].length ? meanOf(groups[j]) : c))
  }
  if (colors === 2) return pad([background, centers.reduce((d, c) => (c.L < d.L ? c : d))])
  return pad([background, ...centers])
}

/**
 * Whether every stitch of the person must be a yarn (never the background). True with 3 or more
 * colors, so skin highlights don't become holes; with 2 the background is part of the picture.
 */
export const personIsYarn = (colors: number) => colors > 2

/** Stitches within `radius` of the given points (in 0..1 coordinates of the pattern). */
export function keepAround(points: Point[], w: number, h: number, radius = 1): Uint8Array {
  const keep = new Uint8Array(w * h)
  for (const p of points) {
    const cx = Math.floor(p.x * w)
    const cy = Math.floor(p.y * h)
    for (let y = cy - radius; y <= cy + radius; y++)
      for (let x = cx - radius; x <= cx + radius; x++) if (x >= 0 && y >= 0 && x < w && y < h) keep[y * w + x] = 1
  }
  return keep
}
