// The link-preview image of a shared pattern: its size and where the pattern sits in it. The app
// draws it knitted when sharing (app.ts); the Worker draws it flat when there's none
// (worker/share.ts). Both lay the pattern out the same way.

/** The size link previews use (1.91:1). */
export const PREVIEW_W = 1200
export const PREVIEW_H = 630
export const PREVIEW_BACKGROUND = '#ebe7df'
const MARGIN = 40

/**
 * Where a width x height pattern of stitches `aspect` times taller than wide sits in the preview:
 * as large as fits within the margin, centered. `sx` is a stitch's width in pixels (whole pixels
 * when there's room), `sy` its height.
 */
export function previewLayout(width: number, height: number, aspect: number, W = PREVIEW_W, H = PREVIEW_H) {
  let sx = Math.min((W - 2 * MARGIN) / width, (H - 2 * MARGIN) / (height * aspect))
  if (sx >= 2) sx = Math.floor(sx)
  const sy = sx * aspect
  const pw = Math.round(sx * width)
  const ph = Math.round(sy * height)
  return { sx, sy, pw, ph, x0: Math.floor((W - pw) / 2), y0: Math.floor((H - ph) / 2) }
}
