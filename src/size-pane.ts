// The size pane: width, height, stitch ratio and crop, with live preview. Everything is computed
// from the pattern as it was when the pane opened, so going down and back up loses nothing.
//
// Crop cuts the edges of what you see. While an imported image is held it frames the image
// (percent of it, lossless, the result is redrawn at width x height); otherwise it trims stitches
// 1:1, and a negative amount adds an empty margin. Trimming stitches changes the size.

import type { Held } from './import-image.ts'
import { cropCells, type Crop, MAX_ASPECT, MAX_HEIGHT, MAX_WIDTH, MIN_ASPECT, MIN_SIZE, NO_CROP } from './pattern.ts'
import { $, clamp } from './util.ts'

/** A pattern's stitches and size. */
export interface Sized {
  cells: Uint8Array
  width: number
  height: number
  aspect: number
}

/** What the pane reads and changes of the app; `S` is the app's undo snapshot. */
export interface SizeHost<S> {
  readonly width: number
  readonly height: number
  readonly aspect: number
  readonly cells: Uint8Array
  /** The imported picture, if one is held: the crop frames it. */
  readonly held: Held | null
  /** Resize to w x h, resampling `from` (by default the current pattern), or redrawn from the held picture. */
  setCanvasSize(w: number, h: number, from?: Omit<Sized, 'aspect'>): void
  setAspect(a: number): void
  closeThreadPicker(): void
  snapshot(): S
  /** The pane's change was applied: `before` is its one undo step. */
  committed(before: S): void
}

/** Square sizes offered as one-click shortcuts, in the Size pane and the import dialog. */
export const SIZE_PRESETS = [32, 48, 64, 96, 128]

export const presetButtons = () =>
  SIZE_PRESETS.map((n) => `<button data-preset="${n}" title="${n} × ${n} stitches">${n}</button>`).join('')

/** Highlight the preset matching the current size, if any. */
export const markPreset = (root: HTMLElement, width: number, height: number) => {
  for (const b of root.querySelectorAll<HTMLElement>('[data-preset]'))
    b.classList.toggle('selected', width === height && Number(b.dataset.preset) === width)
}

export function createSizePane<S>(app: SizeHost<S>) {
  const sizeBtn = $('sizeBtn')
  const sizePane = $('sizePane')
  const sizePresets = $('sizePresets')
  const widthRange = $<HTMLInputElement>('widthRange')
  const heightRange = $<HTMLInputElement>('heightRange')
  const widthNumber = $<HTMLInputElement>('widthNumber')
  const heightNumber = $<HTMLInputElement>('heightNumber')
  const aspectRange = $<HTMLInputElement>('aspectRange')
  const aspectNumber = $<HTMLInputElement>('aspectNumber')
  const sizeOkBtn = $('sizeOkBtn')
  const sizeCancelBtn = $('sizeCancelBtn')

  const SIDES = ['top', 'left', 'right', 'bottom'] as const
  /** Image crop: keep at least this percent of the image on each axis. */
  const MIN_IMAGE_KEEP = 10
  /** Image crop: up to this percent of the image added as margin on a side (white, as when zoomed out). */
  const MAX_IMAGE_MARGIN = 50
  /** Canvas crop: up to this many empty stitches added on a side. */
  const MAX_MARGIN = 50

  interface PaneStart<S> extends Sized {
    imageCrop: Crop | null
    /** The whole state when the pane opened: one undo step if the change is applied. */
    before: S
  }

  let sizeStart: PaneStart<S> | null = null
  let paneCrop: Crop = { ...NO_CROP }

  const cropRanges = SIDES.map((side) => sizePane.querySelector<HTMLInputElement>(`.cropRange[data-side="${side}"]`)!)
  const cropNumbers = SIDES.map((side) => sizePane.querySelector<HTMLInputElement>(`.cropNumber[data-side="${side}"]`)!)

  /** Slider bounds for the crop, by mode. */
  const setCropBounds = () => {
    const start = sizeStart!
    SIDES.forEach((side, i) => {
      const vertical = side === 'top' || side === 'bottom'
      const [min, max] = app.held
        ? [-MAX_IMAGE_MARGIN, 100 - MIN_IMAGE_KEEP]
        : [-MAX_MARGIN, (vertical ? start.height : start.width) - MIN_SIZE]
      for (const input of [cropRanges[i], cropNumbers[i]]) {
        input.min = `${min}`
        input.max = `${max}`
        input.step = '1'
      }
    })
    $('cropTitle').textContent = app.held ? 'Crop · % of the image (− adds margin)' : 'Crop · stitches (− adds margin)'
  }

  const showSizeValues = () => {
    markPreset(sizePresets, app.width, app.height)
    widthRange.value = widthNumber.value = `${app.width}`
    heightRange.value = heightNumber.value = `${app.height}`
    aspectRange.value = aspectNumber.value = `${app.aspect}`
    SIDES.forEach((side, i) => (cropRanges[i].value = cropNumbers[i].value = `${paneCrop[side]}`))
  }

  const openSizePane = () => {
    app.closeThreadPicker()
    sizeStart = {
      cells: app.cells,
      width: app.width,
      height: app.height,
      aspect: app.aspect,
      imageCrop: app.held ? { ...app.held.crop } : null,
      before: app.snapshot(),
    }
    paneCrop = app.held ? { ...app.held.crop } : { ...NO_CROP }
    setCropBounds()
    showSizeValues()
    sizePane.hidden = false
    // next to the button, moved up if it would go under the status bar
    const statusTop = $('statusBar').getBoundingClientRect().top
    sizePane.style.top = `${sizeBtn.offsetTop}px`
    const overflow = sizePane.getBoundingClientRect().bottom - (statusTop - 8)
    if (overflow > 0) sizePane.style.top = `${Math.max(0, sizeBtn.offsetTop - overflow)}px`
    sizeBtn.classList.add('open')
  }

  const closeSizePane = () => {
    sizeStart = null
    sizePane.hidden = true
    sizeBtn.classList.remove('open')
  }

  /** The start pattern with the canvas crop applied (no image held). */
  const croppedStart = () => cropCells(sizeStart!.cells, sizeStart!.width, sizeStart!.height, paneCrop)

  /** Redraw at w x h from the start pattern (or the held image) with the current crop. */
  const applyPane = (w: number, h: number) => {
    if (app.held) app.setCanvasSize(w, h)
    else app.setCanvasSize(w, h, croppedStart())
  }

  const previewSize = (w: number, h: number) => {
    if (!sizeStart) return
    w = clamp(Math.round(w) || app.width, MIN_SIZE, MAX_WIDTH)
    h = clamp(Math.round(h) || app.height, MIN_SIZE, MAX_HEIGHT)
    if (w !== app.width || h !== app.height) applyPane(w, h)
  }

  const previewAspect = (a: number) => {
    if (!sizeStart || !Number.isFinite(a)) return
    app.setAspect(clamp(Math.round(a * 100) / 100, MIN_ASPECT, MAX_ASPECT))
  }

  const previewCrop = (side: (typeof SIDES)[number], value: number) => {
    if (!sizeStart || !Number.isFinite(value)) return
    const opposite = ({ top: 'bottom', bottom: 'top', left: 'right', right: 'left' } as const)[side]
    const vertical = side === 'top' || side === 'bottom'
    value = Math.round(value)
    if (app.held) {
      // keep MIN_IMAGE_KEEP percent between this side and the opposite one
      paneCrop[side] = clamp(value, -MAX_IMAGE_MARGIN, 100 - MIN_IMAGE_KEEP - paneCrop[opposite])
      app.held.crop = { ...paneCrop }
      app.setCanvasSize(app.width, app.height)
    } else {
      // the trimmed size must stay within the allowed sizes
      const full = vertical ? sizeStart.height : sizeStart.width
      const max = vertical ? MAX_HEIGHT : MAX_WIDTH
      const rest = full - paneCrop[opposite]
      paneCrop[side] = clamp(value, Math.max(-MAX_MARGIN, rest - max), rest - MIN_SIZE)
      // trimming changes the size: show the trimmed pattern 1:1
      const c = croppedStart()
      app.setCanvasSize(c.width, c.height, c)
    }
  }

  const confirmSize = () => {
    if (!sizeStart) return
    const start = sizeStart
    const cropChanged = app.held
      ? SIDES.some((s) => app.held!.crop[s] !== start.imageCrop?.[s])
      : SIDES.some((s) => paneCrop[s] !== 0)
    const changed =
      app.width !== start.width || app.height !== start.height || app.aspect !== start.aspect || cropChanged
    closeSizePane()
    if (changed) {
      app.committed(start.before)
    }
  }

  const cancelSize = () => {
    if (!sizeStart) return
    if (app.held && sizeStart.imageCrop) app.held.crop = sizeStart.imageCrop
    app.setCanvasSize(sizeStart.width, sizeStart.height, sizeStart)
    app.setAspect(sizeStart.aspect)
    closeSizePane()
  }

  // ---- listeners

  for (const range of [widthRange, heightRange]) range.max = `${range === widthRange ? MAX_WIDTH : MAX_HEIGHT}`
  for (const input of [widthRange, heightRange, widthNumber, heightNumber]) input.min = `${MIN_SIZE}`
  widthNumber.max = `${MAX_WIDTH}`
  heightNumber.max = `${MAX_HEIGHT}`
  for (const input of [aspectRange, aspectNumber]) {
    input.min = `${MIN_ASPECT}`
    input.max = `${MAX_ASPECT}`
  }
  aspectRange.addEventListener('input', () => {
    previewAspect(Number(aspectRange.value))
    aspectNumber.value = `${app.aspect}`
  })
  aspectNumber.addEventListener('change', () => {
    previewAspect(Number(aspectNumber.value))
    showSizeValues()
  })
  sizeBtn.addEventListener('click', (e) => {
    e.stopPropagation()
    if (sizeStart) cancelSize()
    else openSizePane()
  })
  sizePane.addEventListener('click', (e) => e.stopPropagation())
  // a press anywhere else cancels, like Escape (caught first: some buttons keep their clicks to themselves)
  document.addEventListener(
    'pointerdown',
    (e) => {
      const target = e.target as Node
      if (sizeStart && !sizePane.contains(target) && !sizeBtn.contains(target)) cancelSize()
    },
    true,
  )
  sizePresets.innerHTML = presetButtons()
  sizePresets.addEventListener('click', (e) => {
    const n = Number((e.target as HTMLElement).closest<HTMLElement>('[data-preset]')?.dataset.preset)
    if (!n) return
    previewSize(n, n)
    showSizeValues()
  })
  widthRange.addEventListener('input', () => {
    previewSize(Number(widthRange.value), app.height)
    widthNumber.value = `${app.width}`
    markPreset(sizePresets, app.width, app.height)
  })
  heightRange.addEventListener('input', () => {
    previewSize(app.width, Number(heightRange.value))
    heightNumber.value = `${app.height}`
    markPreset(sizePresets, app.width, app.height)
  })
  widthNumber.addEventListener('change', () => {
    previewSize(Number(widthNumber.value), app.height)
    showSizeValues()
  })
  heightNumber.addEventListener('change', () => {
    previewSize(app.width, Number(heightNumber.value))
    showSizeValues()
  })
  SIDES.forEach((side, i) => {
    cropRanges[i].addEventListener('input', () => {
      previewCrop(side, Number(cropRanges[i].value))
      showSizeValues()
    })
    cropNumbers[i].addEventListener('change', () => {
      previewCrop(side, Number(cropNumbers[i].value))
      showSizeValues()
    })
  })
  for (const n of [widthNumber, heightNumber, aspectNumber, ...cropNumbers])
    n.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        n.dispatchEvent(new Event('change'))
        confirmSize()
      }
    })
  sizeOkBtn.addEventListener('click', confirmSize)
  sizeCancelBtn.addEventListener('click', cancelSize)

  return {
    get isOpen() {
      return sizeStart !== null
    },
    cancel: cancelSize,
  }
}
