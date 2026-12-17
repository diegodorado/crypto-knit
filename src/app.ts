import { KnitRenderer } from './knit-render.ts'
import { type Hsv, hexToHsv, hsvToHex, rgbToOklab } from './color.ts'
import { type GalleryImage, loadGallery } from './gallery.ts'
import { type Box, keepAround, personIsYarn, portraitPalette } from './portrait.ts'
import type { Detection } from './portrait-detect.ts'
import {
  type Affine,
  type ImageStepId,
  type Knob,
  type View,
  NO_VIEW,
  VIEW_INFO,
  applyAffine,
  panBy,
  viewTransform,
  type PipelineSettings,
  type StepCache,
  CLEANUP_KNOB,
  IMAGE_STEP_INFO,
  PHOTO_DEFAULTS,
  PIXEL_DEFAULTS,
  cleanup,
  isOn,
  newStepCache,
  processImage,
  validOrder,
  withStep,
  STEP_SCALE,
  coverBox,
  resampleArea,
  workSize,
} from './pipeline.ts'
import { History } from './history.ts'
import './app.sass'
import { Passap } from './machines/passap.ts'
import { Brother, BROTHER_MODELS } from './machines/brother.ts'
import type { KnitPattern, Machine, StatusLevel } from './machines/types.ts'
import { createMachinePage } from './machine-page.ts'
import { findInMemory, syncToDraft } from './brother-draft.ts'
import {
  DEFAULT_THREADS,
  DEFAULT_CATALOG,
  normalizeColor,
  sortByHue,
  pickThread,
  DEFAULT_ASPECT,
  MAX_ASPECT,
  MAX_HEIGHT,
  MIN_ASPECT,
  MAX_WIDTH,
  MIN_SIZE,
  MIN_COLORS,
  NO_CROP,
  SLOTS,
  type Crop,
  type ImageColors,
  brushRect,
  cropCells,
  floodFill,
  stamp,
  strokeLine,
  cellsFromImage,
  threadsForColors,
  decodeState,
  encodeState,
  moveSlot,
  indexImage,
  reduceColors,
  resample,
  toRgba,
  yarnMatches,
  oklabToHex,
  SAME_COLOR,
} from './pattern.ts'

// custom $ simple function
const $ = <T extends HTMLElement>(id: string) => {
  const element = document.getElementById(id) as T
  if (element === null) {
    throw new Error(`Missing element with id ${id}`)
  }
  return element
}

const getContext = (canvas: HTMLCanvasElement): CanvasRenderingContext2D => {
  const context = canvas.getContext('2d', { willReadFrequently: true })
  if (context === null) {
    throw new Error(`Couldn't get canvas context`)
  }
  return context
}

const clamp = (val: number, min: number, max: number) => Math.max(min, Math.min(max, val))

// get all required html elements
const canvas = $<HTMLCanvasElement>('canvas')
const glslCanvas = $<HTMLCanvasElement>('glslCanvas')
const cursor = $('cursor')
const ctx = getContext(canvas)

// the knitted look over the drawing canvas
const knitView = new KnitRenderer(glslCanvas)
const filepicker = $<HTMLInputElement>('filepicker')
const serialBtn = $('serialBtn')
const importViewBtn = $('importViewBtn')
const exportBtn = $('exportBtn')
const exportMenu = $<HTMLUListElement>('exportMenu')
const paletteBtns = [$('paletteBtn0'), $('paletteBtn1'), $('paletteBtn2'), $('paletteBtn3')]
const threadPicker = $('threadPicker')
const threadSwatches = $('threadSwatches')
const yarnEditor = $('yarnEditor')
const svArea = $('svArea')
const svMarker = $('svMarker')
const hueBar = $('hueBar')
const hueMarker = $('hueMarker')
const hexInput = $<HTMLInputElement>('hexInput')
const yarnOkBtn = $('yarnOkBtn')
const yarnCancelBtn = $('yarnCancelBtn')
const canvasWrapper = $('canvasWrapper')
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
const statusEl = $('status')
const patternInfo = $('patternInfo')
const machineInfo = $('machineInfo')

const setStatus = (message: string, level: StatusLevel = 'info') => {
  if (level === 'debug') {
    console.debug(message)
    return
  }
  console.log(message)
  statusEl.textContent = message
  // long messages are cut off; the full text on hover
  statusEl.title = message
  statusEl.className = level
}

const machines: Machine[] = [new Passap(setStatus), ...BROTHER_MODELS.map((model) => new Brother(setStatus, model))]
const findMachine = (id: string | null) => machines.find((m) => m.id === id)
let machine: Machine = findMachine(localStorage.getItem('machine')) ?? machines[0]

// the pattern: the source of truth, the canvas only shows it
let width = 64
let height = 64
let aspect = DEFAULT_ASPECT
let cells = new Uint8Array(width * height)
let threads = [...DEFAULT_THREADS]
/** How many colors the pattern is knitted with: slots past it are hidden and unused. */
let colors = SLOTS

// the user's yarns: what the picker offers. Starts as DEFAULT_CATALOG, kept in localStorage.
const loadCatalog = () => {
  try {
    const saved = JSON.parse(localStorage.getItem('yarns') ?? 'null')
    const colors = Array.isArray(saved) ? saved.map((c) => normalizeColor(String(c))).filter(Boolean) : []
    if (colors.length) return [...new Set(colors as string[])]
  } catch {
    // ignore a broken entry
  }
  return [...DEFAULT_CATALOG]
}
let catalog = loadCatalog()

const addYarn = (color: string) => {
  const c = normalizeColor(color)
  if (!c || catalog.includes(c)) return
  catalog = [...catalog, c]
  localStorage.setItem('yarns', JSON.stringify(catalog))
}

// ui state
let mouseDown = false
/** Threads shown while choosing a color in the picker; null when not previewing. */
let previewThreads: string[] | null = null
let x = 0
let y = 0
let cellWidth: number
let cellHeight: number
let paletteIndex = 0

/** Draw the pattern on a 2d context of the pattern's size. */
const drawPattern = (context: CanvasRenderingContext2D, shown = shownThreads()) => {
  const image = context.createImageData(width, height)
  toRgba(cells, shown, image.data)
  context.putImageData(image, 0, 0)
}

const updateTextureUniform = () => knitView.draw(canvas)

/** Redraw the canvas (and the knit preview) from the pattern. */
const render = () => {
  drawPattern(ctx)
  updateTextureUniform()
}

const shownThreads = () => previewThreads ?? threads

// --- drawing tools

type Tool = 'pencil' | 'fill'
const BRUSH_SIZES = [1, 2, 3, 4, 5, 6, 8]

let tool: Tool = 'pencil'
let brushSize = BRUSH_SIZES.includes(Number(localStorage.getItem('brushSize')))
  ? Number(localStorage.getItem('brushSize'))
  : 1

const pencilBtn = $('pencilBtn')
const fillBtn = $('fillBtn')
const brushSizeBtn = $('brushSizeBtn')
const brushMenu = $('brushMenu')

/** The cells the current tool covers at the cursor: the pencil square, or one cell for fill. */
const cursorRect = () => brushRect(x, y, tool === 'pencil' ? brushSize : 1, width, height)

const placeCursor = () => {
  const r = cursorRect()
  cursor.style.left = `${canvas.offsetLeft + r.x * cellWidth}px`
  cursor.style.top = `${canvas.offsetTop + r.y * cellHeight}px`
  cursor.style.width = `${Math.floor(r.w * cellWidth)}px`
  cursor.style.height = `${Math.floor(r.h * cellHeight)}px`
}

const updateToolUI = () => {
  pencilBtn.classList.toggle('active', tool === 'pencil')
  fillBtn.classList.toggle('active', tool === 'fill')
  brushSizeBtn.textContent = `${brushSize}`
  for (const b of brushMenu.children)
    b.classList.toggle('selected', Number((b as HTMLElement).dataset.size) === brushSize)
  placeCursor()
}

const setTool = (t: Tool) => {
  tool = t
  updateToolUI()
}

const setBrushSize = (size: number) => {
  brushSize = size
  localStorage.setItem('brushSize', `${size}`)
  tool = 'pencil'
  updateToolUI()
}

const stepBrushSize = (dir: 1 | -1) => {
  const i = clamp(BRUSH_SIZES.indexOf(brushSize) + dir, 0, BRUSH_SIZES.length - 1)
  setBrushSize(BRUSH_SIZES[i])
}

const toggleBrushMenu = (open = brushMenu.hidden) => {
  brushMenu.hidden = !open
  brushSizeBtn.classList.toggle('open', open)
  if (open) brushMenu.style.top = `${brushSizeBtn.offsetTop}px`
}

const updateCursorSize = () => {
  const { clientWidth, clientHeight, width, height } = canvas
  cellWidth = clientWidth / width
  cellHeight = clientHeight / height
  placeCursor()
}

/** After a stroke or fill: the cells are now the pattern, not the imported image. */
const commitDrawing = () => {
  // the first change of a stroke makes it one undo step
  if (strokeBefore) {
    undoHistory.push(strokeBefore)
    strokeBefore = null
    updateHistoryUI()
  }
  if (importedImage) {
    importedImage = null
    updatePatternInfo()
  }
  render()
  saveState()
}

const handleCanvasMouseDown = (ev: MouseEvent) => {
  if (ev.button !== 0) return
  moveCursor(ev)
  // no painting while resizing: cancel would throw the strokes away
  if (sizeStart) return
  strokeBefore = snapshot()
  if (tool === 'fill') {
    if (floodFill(cells, width, height, x, y, paletteIndex)) commitDrawing()
    return
  }
  mouseDown = true
  if (stamp(cells, width, height, x, y, brushSize, paletteIndex)) commitDrawing()
}

const handleCanvasMouseUp = () => {
  mouseDown = false
  strokeBefore = null
}

/** Track the cell under the mouse; returns whether it changed. */
const moveCursor = (ev: MouseEvent) => {
  const newX = clamp(Math.floor(ev.offsetX / cellWidth), 0, width - 1)
  const newY = clamp(Math.floor(ev.offsetY / cellHeight), 0, height - 1)
  if (x === newX && y === newY) return false
  x = newX
  y = newY
  placeCursor()
  return true
}

const handleCanvasMouseMove = (ev: MouseEvent) => {
  const [px, py] = [x, y]
  if (!moveCursor(ev) || !mouseDown || tool !== 'pencil') return
  // fill in from the previous cell, the mouse may have skipped some
  if (strokeLine(cells, width, height, px, py, x, y, brushSize, paletteIndex)) commitDrawing()
}

const handleCanvasMouseEnter = () => {
  cursor.style.display = 'block'
}

const handleCanvasMouseLeave = () => {
  cursor.style.display = 'none'
}

/**
 * The last imported image, kept until the first stroke: resizing, cropping and the import
 * pipeline's knobs redraw it instead of resampling the cells (no detail lost).
 */
let importedImage: {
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
} | null = null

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

type Held = NonNullable<typeof importedImage>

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
const sourceRect = (held: Held): Box => {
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
const pipelineImage = (held: Held, w: number, h: number, stopAfter?: ImageStepId | 'view') => {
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
const pipelineCells = (held: Held, w: number, h: number, repalette: boolean) => {
  const s = held.settings
  const { rgba, W, H, box, mask, view } = pipelineImage(held, w, h)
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
const yarnsFor = (held: Held) => {
  let out = threadsForColors(held.colors, catalog)
  if (held.settings.yarns === 'picture')
    held.colors.forEach((c, slot) => {
      if (c && slot < colors) out = pickThread(out, slot, oklabToHex(c))
    })
  return out
}

/** Show the current pattern in the app (canvas, palette, info line) and keep it. */
const showPattern = () => {
  updatePatternInfo()
  updateSelectedColor()
  render()
  saveState()
}

/**
 * Redraw the pattern from the held image; a new palette (and yarns) if `repalette`. While the
 * import dialog is open only its previews change: the app shows the result on Done.
 */
const rerunPipeline = (repalette: boolean) => {
  const held = importedImage
  if (!held) return
  cells = pipelineCells(held, width, height, repalette).cells
  if (repalette) threads = yarnsFor(held)
  if (importModal.hidden) showPattern()
  else renderImportPreview()
}

// pipeline settings: the last used, one set for photos and one for pixel art
const settingsKey = (pixelated: boolean) => (pixelated ? 'pipeline-pixel' : 'pipeline-photo')

const loadSettings = (pixelated: boolean): PipelineSettings => {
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

const saveSettings = (held: Held) => localStorage.setItem(settingsKey(held.pixelated), JSON.stringify(held.settings))

/** Background needs the person (and the face, which weighs the palette). */
const needsDetection = (s: PipelineSettings) => isOn(s, 'background')

/** Find the person and the face once, when Background is turned on; then redraw. */
const ensureDetection = async () => {
  const held = importedImage
  if (!held || held.detection || held.detectionNote === 'loading' || !needsDetection(held.settings)) return
  held.detectionNote = 'loading'
  updateImportControls()
  setStatus('Finding the person… (the first time downloads ~15 MB)')
  try {
    const { detect } = await import('./portrait-detect.ts')
    const detection = await detect(held.image)
    held.detection = detection
    held.detectionNote = undefined
    setStatus('Person found')
  } catch (e) {
    held.detectionNote = 'could not load the models'
    setStatus(`Person detection: ${(e as Error).message}`, 'error')
  }
  if (importedImage === held) {
    updateImportControls()
    rerunPipeline(true)
  }
}

/** Load an image and make it the pattern through the import pipeline, then open its dialog. */
const importImage = (src: string, name: string, done?: () => void, pixelated = false) => {
  const img = new Image()
  // gallery images come from another origin: ask for CORS so the pixels can be read
  img.crossOrigin = 'anonymous'
  img.onload = () => {
    checkpoint()
    // the canvas's number is kept until Done says whether the picture replaces it or is a new one
    importedImage = {
      image: img,
      colors: [],
      crop: { ...NO_CROP },
      view: { ...NO_VIEW },
      pixelated,
      settings: loadSettings(pixelated),
      detection: null,
    }
    done?.()
    openImportDialog(true)
    ensureDetection()
  }
  img.onerror = () => setStatus(`Could not load ${name}`, 'error')
  img.src = src
}

const handleFileChange = () => {
  const [file] = filepicker.files ?? []
  if (!file) return
  const url = URL.createObjectURL(file)
  importImage(url, file.name, () => URL.revokeObjectURL(url))
  // reset so picking the same file again still triggers change
  filepicker.value = ''
}

// --- sample gallery (Pixel Atlas, see gallery.ts)

const galleryBtn = $('galleryBtn')
const galleryPane = $('galleryPane')
let galleryImages: GalleryImage[] = []

const toggleGallery = async (open = galleryPane.hidden) => {
  galleryPane.hidden = !open
  galleryBtn.classList.toggle('open', open)
  if (!open) return
  galleryPane.style.top = `${galleryBtn.offsetTop}px`
  if (galleryImages.length) return
  galleryPane.innerHTML = '<div class="message">Loading images…</div>'
  try {
    galleryImages = await loadGallery()
    galleryPane.innerHTML = galleryImages
      .map(
        (g, i) =>
          `<img src="${g.thumbnail}" data-index="${i}" alt="" title="${g.title.replace(/"/g, '&quot;')}" loading="lazy" />`,
      )
      .join('')
  } catch (e) {
    galleryPane.innerHTML = `<div class="message">Could not load the gallery: ${(e as Error).message}</div>`
  }
}

const pickGalleryImage = (g: GalleryImage) => {
  toggleGallery(false)
  setStatus(`Loading "${g.title}"…`)
  // credit stays in the status bar (CC BY / BY-SA require it)
  importImage(g.thumbnail, g.title, () => setStatus(g.attribution), g.pixelated)
}

interface Sized {
  cells: Uint8Array
  width: number
  height: number
  aspect: number
}

/** The canvas keeps its width (CSS); its height follows the rows and the stitch ratio. */
const layoutCanvas = () => {
  canvasWrapper.style.aspectRatio = `${width} / ${height * aspect}`
  updatePatternInfo()
  updateCursorSize()
}

const setAspect = (a: number) => {
  aspect = a
  layoutCanvas()
}

/** Resize to w x h, resampling `from` (by default the current pattern). */
const setCanvasSize = (w: number, h: number, from: Omit<Sized, 'aspect'> = { cells, width, height }) => {
  cells = importedImage
    ? pipelineCells(importedImage, w, h, false).cells
    : resample(from.cells, from.width, from.height, w, h)
  width = w
  height = h
  showSize()
  render()
}

/** Square sizes offered as one-click shortcuts, in the Size pane and the import dialog. */
const SIZE_PRESETS = [32, 48, 64, 96, 128]

const presetButtons = () =>
  SIZE_PRESETS.map((n) => `<button data-preset="${n}" title="${n} × ${n} stitches">${n}</button>`).join('')

/** Highlight the preset matching the current size, if any. */
const markPreset = (root: HTMLElement) => {
  for (const b of root.querySelectorAll<HTMLElement>('[data-preset]'))
    b.classList.toggle('selected', width === height && Number(b.dataset.preset) === width)
}

/** Canvas resolution, size button and layout for the current width and height. */
const showSize = () => {
  canvas.width = width
  canvas.height = height
  sizeBtn.innerHTML = `<span>${width}</span><span>${height}</span>`
  sizeBtn.dataset.tooltip = `Size: ${width} × ${height} stitches`
  layoutCanvas()
}

// --- undo / redo: whole-pattern snapshots, including the held image, so undoing back past the
// first stroke makes the image held again (lossless resizing and recoloring come back with it)

interface Snapshot {
  width: number
  height: number
  aspect: number
  cells: Uint8Array
  threads: string[]
  colors: number
  held: typeof importedImage
  /** The memory pattern number the canvas was (Brother), so undo puts it back as that one. */
  editing: number | null
}

const undoHistory = new History<Snapshot>()
/** The state when the current stroke started; pushed on the stroke's first change. */
let strokeBefore: Snapshot | null = null

/** A copy of the held image record: crop and colors are changed in place while it's held. */
const copyHeld = (h: typeof importedImage) =>
  h
    ? {
        ...h,
        crop: { ...h.crop },
        view: { ...h.view },
        colors: [...h.colors],
        settings: { ...h.settings, order: [...h.settings.order], off: [...h.settings.off] },
      }
    : null

const snapshot = (): Snapshot => ({
  width,
  height,
  aspect,
  cells: cells.slice(),
  threads: [...threads],
  colors,
  held: copyHeld(importedImage),
  editing,
})

/** Remember the current state as an undo step, before a change. */
const checkpoint = () => {
  undoHistory.push(snapshot())
  updateHistoryUI()
}

const restore = (s: Snapshot) => {
  ;({ width, height, aspect, colors } = s)
  cells = s.cells.slice()
  threads = [...s.threads]
  importedImage = copyHeld(s.held)
  editing = s.editing
  paletteIndex = Math.min(paletteIndex, colors - 1)
  if (previewThreads) previewThreads = null
  showSize()
  updateColorsUI()
  updateSelectedColor()
  render()
  saveState()
}

/** Undo (or redo); not while resizing or in the middle of a stroke. */
const stepHistory = (redo: boolean) => {
  // not inside a dialog: the import dialog has its own Cancel
  if (sizeStart || mouseDown || !clearModal.hidden || view !== 'draw') return
  closeThreadPicker()
  const s = redo ? undoHistory.redo(snapshot()) : undoHistory.undo(snapshot())
  if (s) restore(s)
  updateHistoryUI()
}

// --- clear: every stitch to slot 0, after a confirmation; one undo step

const clearModal = $('clearModal')

const openClearPrompt = () => {
  closeThreadPicker()
  clearModal.hidden = false
  // Enter confirms, Escape cancels
  $('clearOkBtn').focus()
}

const closeClearPrompt = () => {
  clearModal.hidden = true
}

const clearCanvas = () => {
  closeClearPrompt()
  checkpoint()
  cells = new Uint8Array(width * height)
  // nothing of the image is left to redraw
  importedImage = null
  updatePatternInfo()
  render()
  saveState()
  setStatus('Canvas cleared (undo brings it back)')
}

const undoBtn = $<HTMLButtonElement>('undoBtn')
const redoBtn = $<HTMLButtonElement>('redoBtn')

const updateHistoryUI = () => {
  undoBtn.disabled = !undoHistory.canUndo
  redoBtn.disabled = !undoHistory.canRedo
}

// the pattern lives in the url hash, see encodeState
let saveId: ReturnType<typeof setTimeout> | undefined

const saveState = () => {
  clearTimeout(saveId)
  saveId = setTimeout(() => {
    saveStateNow()
    syncDraft()
  }, 500)
}

// ---- Brother: the canvas is one numbered pattern of the memory draft (see brother-draft.ts) ----

/** The number the canvas is in the memory draft; null if it isn't in it (added on the next change). */
let editing: number | null = null
/** Why the canvas's last change couldn't go into the draft, if it couldn't. */
let syncError: string | null = null

/** A change to the canvas: into the draft, as its number (or a new one). */
const syncDraft = () => {
  if (!(machine instanceof Brother) || !importModal.hidden) return
  const r = syncToDraft(machine, getPattern(), editing)
  editing = r.number
  syncError = r.error ?? null
  machinePage.synced(machine, syncError)
  updateMachineInfo()
}

/** Which memory pattern the canvas is, by its stitches (on load, a machine change, a pull). */
const bindCanvas = () => {
  editing = machine instanceof Brother ? findInMemory(machine, getPattern()) : null
  syncError = null
  updateMachineInfo()
  machinePage.refresh()
}

const saveStateNow = async () => {
  clearTimeout(saveId)
  const hash = await encodeState({ width, height, aspect, cells, threads, colors })
  window.history.replaceState(null, '', `#${hash}`)
}

const tryLoadState = async () => {
  if (location.hash.length < 2) return
  try {
    const state = await decodeState(location.hash)
    undoHistory.clear()
    updateHistoryUI()
    threads = state.threads
    colors = state.colors
    paletteIndex = Math.min(paletteIndex, colors - 1)
    updateColorsUI()
    aspect = state.aspect
    setCanvasSize(state.width, state.height, state)
    updateSelectedColor()
  } catch (e) {
    setStatus(`Could not load the shared pattern: ${(e as Error).message}`, 'warn')
  }
}

const downloadDataUrl = (filename: string, url: string) => {
  const link = document.createElement('a')
  link.download = filename
  link.href = url
  link.click()
}

const onDownloadClick = () => {
  // the saved threads, not a color preview
  const tmp = document.createElement('canvas')
  tmp.width = width
  tmp.height = height
  drawPattern(getContext(tmp), threads)
  downloadDataUrl('pattern.png', tmp.toDataURL())
}

const onExportClick = () => downloadDataUrl('knit.jpg', glslCanvas.toDataURL('image/jpeg', 1.0))

const onShareClick = async () => {
  await saveStateNow()
  try {
    await navigator.clipboard.writeText(location.href)
    setStatus('Share link copied')
  } catch {
    setStatus('Could not copy the share link', 'error')
  }
}

const toggleExportMenu = (open = exportMenu.hidden) => {
  exportMenu.hidden = !open
  exportBtn.classList.toggle('open', open)
  if (open) exportMenu.style.top = `${exportBtn.offsetTop}px`
}

const EXPORT_ACTIONS: Record<string, () => void> = {
  share: onShareClick,
  pattern: onDownloadClick,
  preview: onExportClick,
}

const getPattern = (): KnitPattern => ({
  width,
  height,
  indexes: cells.slice(),
  colors,
  threads: threads.slice(0, colors),
  aspect,
})

const updateSerialBtn = () => {
  serialBtn.dataset.tooltip = `Machine: ${machine.name}${machine.connected ? ' (connected)' : ''}`
  machinePage.refresh()
  updateViewButtons()
  updateMachineInfo()
}

/** Status bar, right side: the pattern number on the canvas (Brother), the machine, connected or not. */
const updateMachineInfo = () => {
  const number =
    machine instanceof Brother
      ? syncError
        ? `<span class="warn" title="${syncError.replace(/"/g, '&quot;')}">${editing ?? 'new'}: doesn't fit</span> · `
        : editing !== null
          ? `<span title="The canvas is this pattern of the memory">${editing}</span> · `
          : `<span title="Added to the memory on the next change">not in memory</span> · `
      : ''
  machineInfo.innerHTML = `${number}${machine.name} · ${
    machine.connected ? '<span class="connected">connected</span>' : 'not connected'
  }`
}

/** Status bar, middle: size, stitch ratio, and whether the imported image is still kept. */
const updatePatternInfo = () => {
  patternInfo.textContent = [
    `${width} × ${height}`,
    `${colors} colors`,
    `ratio ${aspect}`,
    ...(importedImage ? ['image kept for resizing until you draw'] : []),
  ].join(' · ')
}

/** Ask for a serial port and connect the machine to it; false if no port was picked. */
const connectMachine = async (m: Machine) => {
  if (!navigator.serial) return false
  let port: SerialPort
  try {
    port = await navigator.serial.requestPort({ filters: m.portFilters })
  } catch {
    return false // no port picked
  }
  await m.connect(port)
  return true
}

const brothers = machines.filter((m): m is Brother => m instanceof Brother)

// the machine page: connection, what is in the machine, what goes to it
const machinePage = createMachinePage({
  modal: $('machineModal'),
  machines,
  getPattern,
  connect: connectMachine,
  editing: () => editing,
  setEditing(n) {
    editing = n
    syncError = null
    updateMachineInfo()
  },
  flush() {
    if (saveId === undefined) return
    clearTimeout(saveId)
    saveId = undefined
    saveStateNow()
    syncDraft()
  },
  openInEditor(p, label, number, stay = false) {
    checkpoint()
    restore({ ...p, held: null, editing: number })
    if (!stay) setView('draw')
    setStatus(stay ? `The canvas is back to ${label}` : `Editing ${label}`)
  },
  changed: updateSerialBtn,
  closed: () => viewClosed('machine'),
})

const onSerialClick = () => setView('machine')

/** A blank canvas, the same size and colors, as the memory's next number on its first stroke. */
const newPattern = () => {
  checkpoint()
  editing = null
  importedImage = null
  cells = new Uint8Array(width * height)
  showPattern()
  updateMachineInfo()
  setStatus(`New pattern: ${width} × ${height}, ${colors} colors (added to the memory on your first stroke)`)
}

const tryConnectSerial = async () => {
  const ports = await navigator.serial.getPorts()

  // try to connect to the first non failing serial port allowed
  for (let i = 0; i < ports.length; i++) {
    try {
      await machine.connect(ports[i])
      // exit if connected succesfully
      break
    } catch {
      // silently ignore
    }
  }
  updateSerialBtn()
}

/** The machine pickers in the machine page's views show the machine. */
const updateMachineUI = () => {
  for (const pick of document.querySelectorAll<HTMLSelectElement>('select.machinePick')) pick.value = machine.id
  // a memory of numbered patterns: a Brother's
  $('newBtn').hidden = !(machine instanceof Brother)
  updateMachineInfo()
}

const changeMachine = async (id: string) => {
  await machine.disconnect()
  machine = findMachine(id) ?? machines[0]
  localStorage.setItem('machine', machine.id)
  updateMachineUI()
  bindCanvas()
  setStatus(`${machine.name} selected`)
  updateSerialBtn()
  // on the machine page: it shows the new machine
  if (view === 'machine') machinePage.open(machine)
  // reopen the previously allowed port with the new machine's settings
  if (navigator.serial) await tryConnectSerial()
}

const changePaletteIndex = (i: number) => {
  // a pending preview belongs to the previous slot
  if (previewThreads) setPreview(null)
  paletteIndex = i
  updateSelectedColor()
}

const updateSelectedColor = () => {
  const shown = shownThreads()
  paletteBtns.forEach((btn, i) => {
    btn.classList.toggle('selected', i === paletteIndex)
    btn.style.backgroundColor = shown[i]
  })
  cursor.style.background = shown[paletteIndex]
  updateThreadPicker()
}

// --- thread picker: a grid of every yarn, floating left of the color toolbar, at its top.
// Hovering a color previews it (swapping with the slot that uses it, if any), clicking keeps it.

/** Catalog swatches as a color chart (grays, then by hue), then the add button. */
const renderSwatches = () => {
  const swatches = sortByHue(catalog)
    .map((c) => `<button class="swatch" data-thread="${c}" style="background-color:${c}"></button>`)
    .join('')
  threadSwatches.innerHTML = `${swatches}<button class="swatch add" data-tooltip="Add a yarn"><i class="las la-plus"></i></button>`
}

const updateThreadPicker = () => {
  if (threadPicker.hidden) return
  const current = shownThreads()[paletteIndex]
  for (const swatch of threadSwatches.children as HTMLCollectionOf<HTMLElement>) {
    swatch.classList.toggle('selected', swatch.dataset.thread === current)
  }
}

const setPreview = (next: string[] | null) => {
  previewThreads = next?.some((t, i) => t !== threads[i]) ? next : null
  updateSelectedColor()
  render()
}

const openThreadPicker = (slot: number) => {
  changePaletteIndex(slot)
  threadPicker.hidden = false
  paletteBtns.forEach((btn, i) => btn.classList.toggle('open', i === slot))
  renderSwatches()
  updateThreadPicker()
}

const closeThreadPicker = () => {
  if (threadPicker.hidden) return
  closeYarnEditor()
  threadPicker.hidden = true
  paletteBtns.forEach((btn) => btn.classList.remove('open'))
  if (previewThreads) setPreview(null)
}

const pickThreadColor = (thread: string) => {
  const next = pickThread(threads, paletteIndex, thread)
  previewThreads = null
  if (next.some((t, i) => t !== threads[i])) {
    checkpoint()
    threads = next
    saveState()
  }
  closeThreadPicker()
  updateSelectedColor()
  render()
}

// --- yarn editor: opened by [+], previews the color on the canvas while it is chosen

let editingYarn = false
/** A press that started in the picker; its click must not close the picker, wherever it ends. */
let pointerFromPicker = false
let editorHsv: Hsv = { h: 0, s: 0, v: 0 }

const editorColor = () => hsvToHex(editorHsv)

const updateYarnEditor = (fromHexInput = false) => {
  const { h, s, v } = editorHsv
  svArea.style.background = `linear-gradient(to top, #000, transparent), linear-gradient(to right, #fff, transparent), hsl(${h}, 100%, 50%)`
  svMarker.style.left = `${s * 100}%`
  svMarker.style.top = `${(1 - v) * 100}%`
  hueMarker.style.left = `${(h / 360) * 100}%`
  const color = editorColor()
  if (!fromHexInput) hexInput.value = color
  setPreview(pickThread(threads, paletteIndex, color))
}

const openYarnEditor = () => {
  editingYarn = true
  editorHsv = hexToHsv(threads[paletteIndex])
  yarnEditor.hidden = false
  updateYarnEditor()
}

const closeYarnEditor = () => {
  if (!editingYarn) return
  editingYarn = false
  yarnEditor.hidden = true
  setPreview(null)
}

/** Add the color to the catalog and give it to the slot. */
const confirmYarn = () => {
  const color = editorColor()
  addYarn(color)
  editingYarn = false
  yarnEditor.hidden = true
  pickThreadColor(color)
}

/** Track a pointer dragged over `el`, reporting its position as fractions of the element. */
const dragArea = (el: HTMLElement, onMove: (x: number, y: number) => void) => {
  const report = (e: PointerEvent) => {
    const r = el.getBoundingClientRect()
    onMove(clamp((e.clientX - r.left) / r.width, 0, 1), clamp((e.clientY - r.top) / r.height, 0, 1))
  }
  el.addEventListener('pointerdown', (e) => {
    e.preventDefault()
    el.setPointerCapture(e.pointerId)
    report(e)
    el.addEventListener('pointermove', report)
    el.addEventListener('pointerup', () => el.removeEventListener('pointermove', report), { once: true })
  })
}

const LONG_PRESS_MS = 500
const DRAG_THRESHOLD = 8

/** The palette slot whose button is under clientY (clamped to the first and last shown). */
const slotAtY = (clientY: number) => {
  const tops = paletteBtns.slice(0, colors).map((b) => b.getBoundingClientRect())
  if (clientY < tops[0].top) return 0
  const i = tops.findIndex((r) => clientY >= r.top && clientY < r.bottom)
  return i === -1 ? tops.length - 1 : i
}

// --- number of colors (2..4): fewer colors hide the last slots

const colorsBtn = $('colorsBtn')
const colorsMenu = $('colorsMenu')

const updateColorsUI = () => {
  paletteBtns.forEach((btn, i) => (btn.hidden = i >= colors))
  colorsBtn.innerHTML = `<span>${colors}</span><span>colors</span>`
  for (const b of colorsMenu.children)
    b.classList.toggle('selected', Number((b as HTMLElement).dataset.colors) === colors)
  updatePatternInfo()
}

const toggleColorsMenu = (open = colorsMenu.hidden) => {
  colorsMenu.hidden = !open
  colorsBtn.classList.toggle('open', open)
  if (open) colorsMenu.style.top = `${colorsBtn.offsetTop}px`
}

/**
 * Knit with n colors. A held image goes through the pipeline again with a new palette (in the
 * import dialog, which opens if it isn't); drawn stitches of a dropped slot take the kept yarn
 * nearest to theirs.
 */
const setColors = (n: number) => {
  if (n === colors) return
  closeThreadPicker()
  const inDialog = !importModal.hidden
  // inside the dialog it's part of the import; its Cancel takes it back
  if (!inDialog) checkpoint()
  colors = n
  paletteIndex = Math.min(paletteIndex, n - 1)
  updateColorsUI()
  if (importedImage) {
    if (inDialog) {
      rerunPipeline(true)
      updateStitchControls()
    } else openImportDialog(true)
  } else {
    cells = reduceColors(cells, threads, n)
    updateSelectedColor()
    render()
    saveState()
  }
}

// --- import dialog, both stages always in view. 1, Image: the view (zoom, pan, rotation, always
// first), then the image steps (can be turned off and reordered), each with a knob and an eye,
// beside the image before the colors. 2, Stitches: size, stitch ratio, how many colors, yarns from
// the picture or the catalog, the cleanup, beside the final stitches. Opened by every import; everything in it is one undo step, which
// Cancel takes back.

const importModal = $('importModal')
const importPreview = $<HTMLCanvasElement>('importPreview')
const stepPreview = $<HTMLCanvasElement>('stepPreview')
const previewLabel = $('previewLabel')
const stitchLabel = $('stitchLabel')
const stepList = $('stepList')
const viewList = $('viewList')
const viewSummary = $('viewSummary')
const imageControls = $('imageControls')
const stitchControls = $('stitchControls')
const matchRows = $('matchRows')
const matchAddAllBtn = $<HTMLButtonElement>('matchAddAllBtn')

/** The image step whose output the stage 1 preview shows ('view': before the steps); null for all of them. */
let previewStep: ImageStepId | 'view' | null = null

const currentMatches = () => (importedImage ? yarnMatches(importedImage.colors, threads, colors) : [])

const formatKnob = (value: number, step: number) => (step >= 1 ? `${value}` : value.toFixed(2))

const knobInput = (k: Knob) =>
  `<input type="range" data-knob="${k.key}" min="${k.min}" max="${k.max}" step="${k.step}" /><span class="value"></span>`

/**
 * Paint a preview, fitting half the window's height (the two stages are stacked) and keeping the
 * pattern's shape on screen.
 */
const paintPreview = (
  target: HTMLCanvasElement,
  rgba: ArrayLike<number>,
  w: number,
  h: number,
  ratio = width / (height * aspect),
) => {
  target.width = w
  target.height = h
  const context = getContext(target)
  const image = context.createImageData(w, h)
  image.data.set(rgba)
  context.putImageData(image, 0, 0)
  const boxH = Math.max(200, (window.innerHeight - 200) / 2)
  const cssW = Math.min(380, boxH * ratio)
  target.style.width = `${cssW}px`
  target.style.height = `${cssW / ratio}px`
}

/** The stitches knitted, as on the drawing canvas (same shader), at the preview's size. */
const importKnit = new KnitRenderer(importPreview)
const importPattern = document.createElement('canvas')
const paintKnitPreview = () => {
  importPattern.width = width
  importPattern.height = height
  drawPattern(getContext(importPattern), threads)
  const ratio = width / (height * aspect)
  const boxH = Math.max(200, (window.innerHeight - 200) / 2)
  const cssW = Math.min(380, boxH * ratio)
  importPreview.style.width = `${cssW}px`
  importPreview.style.height = `${cssW / ratio}px`
  importKnit.draw(importPattern, cssW, cssW / ratio)
}

/** Both previews: the image after the previewed step (or all of them), and the final stitches. */
const renderImportPreview = () => {
  const held = importedImage
  if (!held) return
  const { rgba, W, H, box } = pipelineImage(held, width, height, previewStep ?? undefined)
  if (held.pixelated) paintPreview(stepPreview, rgba, W, H)
  else {
    // the picture as it is, with what the pattern's shape leaves out dimmed
    paintPreview(stepPreview, rgba, W, H, W / H)
    const context = getContext(stepPreview)
    context.fillStyle = 'rgba(0, 0, 0, 0.6)'
    context.fillRect(0, 0, W, box.y)
    context.fillRect(0, box.y + box.h, W, H - box.y - box.h)
    context.fillRect(0, box.y, box.x, box.h)
    context.fillRect(box.x + box.w, box.y, W - box.x - box.w, box.h)
  }
  previewLabel.textContent =
    previewStep === 'view'
      ? 'Before the steps · drag to pan, scroll to zoom'
      : previewStep
        ? `After “${IMAGE_STEP_INFO[previewStep].label}”`
        : 'After all the steps that are on · drag to pan, scroll to zoom'
  for (const li of stepList.children as HTMLCollectionOf<HTMLElement>)
    li.classList.toggle('previewing', li.dataset.step === previewStep)
  imageControls.querySelector('.viewGroup > summary')!.classList.toggle('previewing', previewStep === 'view')
  paintKnitPreview()
  stitchLabel.textContent = `${width} × ${height} stitches, ${colors} colors`
  renderMatchRows()
}

const renderMatchRows = () => {
  const held = importedImage
  if (!held) return
  const fromPicture = held.settings.yarns === 'picture'
  const matches = currentMatches()
  const swatch = (c: string) => `<span class="swatch" style="background-color:${c}"></span>`
  matchRows.innerHTML = matches
    .map(({ slot, exact, yarn, distance }) => {
      const head = `<span class="slot">${slot + 1}</span>`
      if (!exact)
        return `<li>${head}${swatch(yarn)}<code>${yarn}</code><span class="note">transparent in the image</span></li>`
      if (fromPicture)
        return `<li>${head}${swatch(yarn)}<code>${yarn}</code><span class="note">${
          catalog.includes(yarn) ? 'in your catalog' : 'added to your catalog on Done'
        }</span></li>`
      const same = distance < SAME_COLOR
      const inCatalog = catalog.includes(exact)
      return `<li>${head}${swatch(exact)}<code>${exact}</code><span class="arrow">→</span>${swatch(yarn)}<code>${yarn}</code><span class="note">${
        same ? 'same color' : `ΔE ${Math.round(distance * 100)}`
      }</span><button data-slot="${slot}" ${same ? 'disabled' : ''}>${inCatalog ? 'Use' : 'Add'}</button></li>`
    })
    .join('')
  matchAddAllBtn.hidden = fromPicture
  matchAddAllBtn.disabled = !matches.some((m) => m.exact && m.distance >= SAME_COLOR)
}

/** Stage 1 rows: the view (fixed, always on, in its collapsible group), then the image steps in their order, each with a drag handle. */
const buildStepList = () => {
  const held = importedImage!
  const eye = (id: string, title: string) =>
    `<button class="eye" data-eye="${id}" title="${title}"><i class="las la-eye"></i></button>`
  const viewRows = VIEW_INFO.map(
    (k) =>
      `<li data-view="${k.key}" title="${k.hint}"><span class="handle fixed"></span><span class="eyeSpace"></span><span class="name">${k.label}</span><span class="control"><input type="range" data-view-knob="${k.key}" min="${k.min}" max="${k.max}" step="${k.step}" /><span class="value"></span></span><span class="note"><button class="reset" data-reset="${k.key}" title="Reset"><i class="las la-undo"></i></button></span></li>`,
  )
  const stepRow = (id: ImageStepId) => {
    const info = IMAGE_STEP_INFO[id]
    return `<li data-step="${id}" title="${info.hint}"><span class="handle" title="Drag to reorder"><i class="las la-grip-lines"></i></span>${eye(id, 'Preview after this step')}<label class="name"><input type="checkbox" data-toggle="${id}" /> ${info.label}</label><span class="control">${knobInput(info.knob)}</span><span class="note"></span></li>`
  }
  viewList.innerHTML = viewRows.join('')
  stepList.innerHTML = validOrder(held.settings.order).map(stepRow).join('')
  updateStepList()
}

/** The view rows from the held view: sliders, values, reset buttons. */
const updateViewRows = () => {
  const held = importedImage
  if (!held) return
  for (const k of VIEW_INFO) {
    const li = viewList.querySelector<HTMLElement>(`[data-view="${k.key}"]`)
    if (!li) continue
    const value = held.view[k.key]
    li.querySelector<HTMLInputElement>('input')!.value = `${value}`
    li.querySelector<HTMLElement>('.value')!.textContent =
      k.key === 'rotate' ? `${Math.round(value)}°` : k.key === 'zoom' ? `${value.toFixed(2)}×` : value.toFixed(2)
    li.querySelector<HTMLButtonElement>('.reset')!.disabled = value === NO_VIEW[k.key]
  }
  // the group's line, for when it's closed
  const { zoom, rotate } = held.view
  viewSummary.textContent = `${zoom.toFixed(2)}× · ${Math.round(rotate)}°`
}

/** The view changed (a slider, a drag or a scroll on the preview): redraw on the next frame. */
const changeView = (view: View) => {
  const held = importedImage
  if (!held) return
  held.view = view
  updateViewRows()
  scheduleRerun()
}

/** Drag the stage 1 preview to pan, scroll on it to zoom. */
const setupPreviewPan = () => {
  stepPreview.addEventListener('pointerdown', (e) => {
    const held = importedImage
    if (!held || e.button !== 0) return
    e.preventDefault()
    stepPreview.setPointerCapture(e.pointerId)
    stepPreview.classList.add('panning')
    let last = { x: e.clientX, y: e.clientY }
    const move = (ev: PointerEvent) => {
      const held = importedImage
      if (!held) return
      const rect = sourceRect(held)
      const [W, H] = held.pixelated ? [width, height] : workSize(rect.w, rect.h)
      const dx = ((ev.clientX - last.x) * stepPreview.width) / stepPreview.clientWidth
      const dy = ((ev.clientY - last.y) * stepPreview.height) / stepPreview.clientHeight
      last = { x: ev.clientX, y: ev.clientY }
      changeView(panBy(held.view, rect, W, H, dx, dy))
    }
    const end = () => {
      stepPreview.classList.remove('panning')
      stepPreview.removeEventListener('pointermove', move)
      stepPreview.removeEventListener('pointerup', end)
      stepPreview.removeEventListener('pointercancel', end)
    }
    stepPreview.addEventListener('pointermove', move)
    stepPreview.addEventListener('pointerup', end)
    stepPreview.addEventListener('pointercancel', end)
  })
  stepPreview.addEventListener(
    'wheel',
    (e) => {
      const held = importedImage
      if (!held) return
      e.preventDefault()
      const { min, max } = VIEW_INFO[0]
      const zoom = clamp(Math.round(held.view.zoom * Math.exp(-e.deltaY * 0.002) * 100) / 100, min, max)
      changeView({ ...held.view, zoom })
    },
    { passive: false },
  )
}

/** Stage 2 controls: colors, where the yarns come from, cleanup. */
const buildStitchControls = () => {
  stitchControls.innerHTML = `
    <div class="field" title="Pattern size in stitches"><span class="name">Size</span><span class="size">
      <input type="number" data-size="width" min="${MIN_SIZE}" max="${MAX_WIDTH}" /> ×
      <input type="number" data-size="height" min="${MIN_SIZE}" max="${MAX_HEIGHT}" />
    </span><span class="choices presets">${presetButtons()}</span></div>
    <div class="field" title="Stitch height / width: depends on yarn and gauge. The picture is fitted to it, so it isn't stretched once knit"><span class="name">Ratio</span><span class="control">
      <input type="range" data-aspect min="${MIN_ASPECT}" max="${MAX_ASPECT}" step="0.01" />
      <input type="number" data-aspect min="${MIN_ASPECT}" max="${MAX_ASPECT}" step="0.01" />
    </span></div>
    <div class="field"><span class="name">Colors</span><span class="choices">${[2, 3, 4]
      .map((n) => `<button data-colors="${n}">${n}</button>`)
      .join('')}</span></div>
    <div class="field" title="Patches smaller than this many stitches take the color around them"><span class="name">Cleanup</span><span class="control">${knobInput(CLEANUP_KNOB)}</span></div>
    <details class="group yarnGroup"><summary class="field" title="Show the yarn for each color"><span class="name">Yarns</span><span class="choices">
      <button data-yarns="picture" title="Each color exactly as in the picture">from the picture</button>
      <button data-yarns="catalog" title="The nearest yarn in your catalog for each color">from your catalog</button>
    </span><span class="addAllSlot"></span></summary></details>`
  stitchControls.querySelector('.addAllSlot')!.append(matchAddAllBtn)
  // the color rows fold into the Yarns group; its buttons stay in view
  stitchControls.querySelector('.yarnGroup')!.append(matchRows)
  updateStitchControls()
}

const updateKnob = (root: HTMLElement, k: Knob, settings: PipelineSettings, on = true) => {
  const input = root.querySelector<HTMLInputElement>(`[data-knob="${k.key}"]`)
  if (!input) return
  const value = settings[k.key] as number
  input.value = `${value}`
  input.disabled = !on
  ;(input.nextElementSibling as HTMLElement).textContent = formatKnob(value, k.step)
}

/** Stage 1 rows from the held settings: switches, knobs, values, notes. */
const updateStepList = () => {
  const held = importedImage
  if (!held) return
  updateViewRows()
  for (const li of stepList.querySelectorAll<HTMLElement>('li[data-step]')) {
    const id = li.dataset.step as ImageStepId
    const on = isOn(held.settings, id)
    li.querySelector<HTMLInputElement>('[data-toggle]')!.checked = on
    updateKnob(li, IMAGE_STEP_INFO[id].knob, held.settings, on)
    const detecting = id === 'background' && on && held.detectionNote
    li.querySelector<HTMLElement>('.note')!.textContent = detecting
      ? held.detectionNote === 'loading'
        ? 'loading…'
        : held.detectionNote!
      : ''
    li.classList.toggle('off', !on)
  }
}

const updateStitchControls = () => {
  const held = importedImage
  if (!held) return
  for (const b of stitchControls.querySelectorAll<HTMLElement>('[data-colors]'))
    b.classList.toggle('selected', Number(b.dataset.colors) === colors)
  for (const b of stitchControls.querySelectorAll<HTMLElement>('[data-yarns]'))
    b.classList.toggle('selected', b.dataset.yarns === held.settings.yarns)
  updateKnob(stitchControls, CLEANUP_KNOB, held.settings)
  for (const input of stitchControls.querySelectorAll<HTMLInputElement>('[data-size]'))
    input.value = `${input.dataset.size === 'width' ? width : height}`
  for (const input of stitchControls.querySelectorAll<HTMLInputElement>('[data-aspect]')) input.value = `${aspect}`
  markPreset(stitchControls)
}

/**
 * Stitch ratio changed in the dialog: the pattern is cut out of the picture at its knitted shape
 * (taller stitches, fewer rows for the same picture), so it isn't stretched once knit. The canvas
 * follows on Done.
 */
const setImportAspect = (a: number) => {
  a = clamp(Math.round(a * 100) / 100 || aspect, MIN_ASPECT, MAX_ASPECT)
  if (a !== aspect) {
    aspect = a
    rerunPipeline(false)
  }
  updateStitchControls()
}

/** Size changed in the dialog: rerun at the new size; the canvas follows on Done. */
const setImportSize = (w: number, h: number) => {
  w = clamp(Math.round(w) || width, MIN_SIZE, MAX_WIDTH)
  h = clamp(Math.round(h) || height, MIN_SIZE, MAX_HEIGHT)
  if (w !== width || h !== height) {
    width = w
    height = h
    rerunPipeline(false)
  }
  updateStitchControls()
}

const updateImportControls = () => {
  updateStepList()
  updateStitchControls()
}

/** Open the dialog; with `rerun`, run the pipeline first (a new palette) for its previews. */
const openImportDialog = (rerun = false) => {
  previewStep = null
  closeThreadPicker()
  // shown first, so switching to the view doesn't open it again
  importModal.hidden = false
  setImportEmpty(false)
  if (view !== 'import') setView('import')
  if (rerun) {
    const held = importedImage!
    cells = pipelineCells(held, width, height, true).cells
    threads = yarnsFor(held)
  }
  buildStepList()
  buildStitchControls()
  renderImportPreview()
}

const closeImportDialog = () => {
  if (importModal.hidden) return
  importModal.hidden = true
  viewClosed('import')
}

// ---- views: drawing, and full-page views over it, opened from the left toolbar ----

type ViewId = 'draw' | 'import' | 'machine'
const VIEWS: ViewId[] = ['draw', 'import', 'machine']
let view: ViewId = 'draw'

const viewFromUrl = (): ViewId => {
  const v = new URLSearchParams(location.search).get('view')
  // send and memory were the machine page's two tabs
  if (v === 'send' || v === 'memory') return 'machine'
  return v && VIEWS.includes(v as ViewId) ? (v as ViewId) : 'draw'
}

/** The toolbar button of the open view lit; the machine's two views share the plug. */
const updateViewButtons = () => {
  importViewBtn.classList.toggle('open', view === 'import')
  serialBtn.classList.toggle('open', view === 'machine')
  document.body.dataset.view = view
}

/** The view in the address (?view=…), kept beside the pattern's hash; `push` adds a Back step. */
const writeViewUrl = (push: boolean) => {
  const url = new URL(location.href)
  if (view === 'draw') url.searchParams.delete('view')
  else url.searchParams.set('view', view)
  if (url.href === location.href) return
  if (push) history.pushState(null, '', url)
  else history.replaceState(null, '', url)
}

/** The import view before there's an image: only a way to pick one. */
const importEmpty = $('importEmpty')
const setImportEmpty = (empty: boolean) => {
  importEmpty.hidden = !empty
  for (const el of importModal.querySelectorAll<HTMLElement>('.stage, #importDoneBtn, #importOtherBtn'))
    el.hidden = empty
  updateImportDone()
}

/** For a Brother pattern on the canvas, Done replaces it, or the picture is added as a new one. */
const updateImportDone = () => {
  const replacing = machine instanceof Brother && editing !== null
  $('importDoneBtn').textContent = replacing ? `Replace ${editing}` : 'Done'
  $('importNewBtn').hidden = !replacing || !importEmpty.hidden
}

/**
 * Switch views. Leaving the import keeps it (as Done; its Cancel takes it back); without an image
 * the import view only offers to pick one.
 */
const setView = (next: ViewId, push = true) => {
  if (next === view) return
  const prev = view
  // set first: closing the old view reports back, and must not switch again
  view = next
  if (prev === 'import') {
    // left for another view: the picture is kept as a new pattern (nothing is replaced unasked)
    if (importEmpty.hidden) finishImport(true)
    else closeImportDialog()
  }
  if (prev === 'machine') machinePage.close()
  closeThreadPicker()
  if (next === 'import' && importModal.hidden) {
    if (importedImage) openImportDialog(false)
    else {
      importModal.hidden = false
      setImportEmpty(true)
    }
  }
  if (next === 'machine') machinePage.open(machine)
  updateViewButtons()
  writeViewUrl(push)
}

/** A view closed by itself (its Done, Cancel or Escape): back to drawing. */
const viewClosed = (id: ViewId) => {
  if (view !== id) return
  view = 'draw'
  updateViewButtons()
  writeViewUrl(true)
}

/**
 * Done: yarns taken from the picture join the catalog. As new: the canvas leaves its pattern
 * (kept as it was) and becomes the next number.
 */
const finishImport = (asNew = false) => {
  if (asNew) editing = null
  if (importedImage?.settings.yarns === 'picture') threads.slice(0, colors).forEach(addYarn)
  closeImportDialog()
  showSize()
  showPattern()
}

/** Take back the import (or the change that opened the dialog); with no image, just leave. */
const cancelImport = () => {
  const empty = !importEmpty.hidden
  closeImportDialog()
  if (empty) return
  const before = undoHistory.drop()
  if (before) restore(before)
  updateHistoryUI()
  setStatus('Import cancelled')
}

let rerunFrame = 0

/** A knob moved: redraw on the next frame (a dragged slider fires faster than that). */
const scheduleRerun = () => {
  cancelAnimationFrame(rerunFrame)
  rerunFrame = requestAnimationFrame(() => rerunPipeline(true))
}

/** A setting changed in the dialog: keep it for next time and redraw. */
const changeSettings = (settings: PipelineSettings, now = false) => {
  const held = importedImage
  if (!held) return
  held.settings = settings
  saveSettings(held)
  updateImportControls()
  if (now) rerunPipeline(true)
  else scheduleRerun()
  ensureDetection()
}

/**
 * Drag a step row by its handle to reorder the image steps; the view rows stay first. Listens on the
 * window: moving the row in the page would drop a pointer capture on its handle.
 */
const setupStepDrag = () => {
  stepList.addEventListener('pointerdown', (e) => {
    const handle = (e.target as HTMLElement).closest<HTMLElement>('.handle:not(.fixed)')
    const li = handle?.closest<HTMLElement>('li')
    if (!handle || !li || e.button !== 0) return
    e.preventDefault()
    li.classList.add('dragging')
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== e.pointerId) return
      const rows = [...stepList.querySelectorAll<HTMLElement>('li[data-step]')].filter((r) => r !== li)
      // the first row whose middle is below the pointer: the dragged row goes before it
      const next = rows.find((r) => {
        const b = r.getBoundingClientRect()
        return ev.clientY < b.top + b.height / 2
      })
      if (next ? li.nextElementSibling !== next : stepList.lastElementChild !== li)
        next ? next.before(li) : stepList.append(li)
    }
    const end = (ev: PointerEvent) => {
      if (ev.pointerId !== e.pointerId) return
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', end)
      window.removeEventListener('pointercancel', end)
      li.classList.remove('dragging')
      const order = [...stepList.querySelectorAll<HTMLElement>('li[data-step]')].map(
        (r) => r.dataset.step as ImageStepId,
      )
      if (importedImage && order.join() !== importedImage.settings.order.join())
        changeSettings({ ...importedImage.settings, order }, true)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', end)
    window.addEventListener('pointercancel', end)
  })
}

/** Add the slot's image color to the catalog (unless it's there) and knit the slot with it. */
const useExactColor = (slot: number) => {
  const m = currentMatches()[slot]
  if (!m?.exact || m.distance < SAME_COLOR) return
  addYarn(m.exact)
  threads = pickThread(threads, slot, m.exact)
}

/** A yarn picked in the dialog: only its previews change until Done. */
const afterMatchChange = () => renderImportPreview()

/** Move a slot to another position: same image, different slot numbers (what the machine gets). */
const reorderSlot = (from: number, to: number) => {
  const moved = moveSlot({ cells, threads }, from, to)
  cells = moved.cells
  threads = moved.threads
  paletteIndex = moved.newSlotOf[paletteIndex]
  // the image colors follow their slots
  if (importedImage) {
    const colors: ImageColors = []
    importedImage.colors.forEach((c, old) => (colors[moved.newSlotOf[old]] = c))
    importedImage.colors = colors
  }
  updateSelectedColor()
  render()
}

/**
 * Click selects the slot, drag moves it to another position, right click or long press opens
 * the picker for it.
 */
const setupPaletteButton = (btn: HTMLElement, slot: number) => {
  let timer: ReturnType<typeof setTimeout> | undefined
  let suppressClick = false
  let drag: { startY: number; at: number; active: boolean; before?: Snapshot } | null = null
  btn.addEventListener('click', (e) => {
    if (suppressClick) {
      // the click that ends a long press or a drag
      suppressClick = false
      e.stopPropagation()
      return
    }
    changePaletteIndex(slot)
  })
  btn.addEventListener('contextmenu', (e) => {
    e.preventDefault()
    e.stopPropagation()
    if (!drag?.active) openThreadPicker(slot)
  })
  btn.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return
    drag = { startY: e.clientY, at: slot, active: false }
    btn.setPointerCapture(e.pointerId)
    if (e.pointerType !== 'mouse')
      timer = setTimeout(() => {
        suppressClick = true
        drag = null
        openThreadPicker(slot)
      }, LONG_PRESS_MS)
  })
  btn.addEventListener('pointermove', (e) => {
    if (!drag) return
    if (!drag.active) {
      if (Math.abs(e.clientY - drag.startY) < DRAG_THRESHOLD) return
      drag.active = true
      drag.before = snapshot()
      clearTimeout(timer)
      closeThreadPicker()
      paletteBtns[drag.at].classList.add('dragging')
    }
    const to = slotAtY(e.clientY)
    if (to === drag.at) return
    paletteBtns[drag.at].classList.remove('dragging')
    reorderSlot(drag.at, to)
    drag.at = to
    paletteBtns[to].classList.add('dragging')
  })
  const endDrag = () => {
    clearTimeout(timer)
    if (drag?.active) {
      paletteBtns[drag.at].classList.remove('dragging')
      suppressClick = true
      if (drag.at !== slot) {
        undoHistory.push(drag.before!)
        updateHistoryUI()
        saveState()
      }
    }
    drag = null
  }
  btn.addEventListener('pointerup', endDrag)
  btn.addEventListener('pointercancel', endDrag)
}

// --- size pane: width, height, stitch ratio and crop, with live preview. Everything is computed
// from the pattern as it was when the pane opened, so going down and back up loses nothing.
//
// Crop cuts the edges of what you see. While an imported image is held it frames the image
// (percent of it, lossless, the result is redrawn at width x height); otherwise it trims stitches
// 1:1, and a negative amount adds an empty margin. Trimming stitches changes the size.

const SIDES = ['top', 'left', 'right', 'bottom'] as const
/** Image crop: keep at least this percent of the image on each axis. */
const MIN_IMAGE_KEEP = 10
/** Image crop: up to this percent of the image added as margin on a side (white, as when zoomed out). */
const MAX_IMAGE_MARGIN = 50
/** Canvas crop: up to this many empty stitches added on a side. */
const MAX_MARGIN = 50

interface PaneStart extends Sized {
  imageCrop: Crop | null
  /** The whole state when the pane opened: one undo step if the change is applied. */
  before: Snapshot
}

let sizeStart: PaneStart | null = null
let paneCrop: Crop = { ...NO_CROP }

const cropRanges = SIDES.map((side) => sizePane.querySelector<HTMLInputElement>(`.cropRange[data-side="${side}"]`)!)
const cropNumbers = SIDES.map((side) => sizePane.querySelector<HTMLInputElement>(`.cropNumber[data-side="${side}"]`)!)

/** Slider bounds for the crop, by mode. */
const setCropBounds = () => {
  const start = sizeStart!
  SIDES.forEach((side, i) => {
    const vertical = side === 'top' || side === 'bottom'
    const [min, max] = importedImage
      ? [-MAX_IMAGE_MARGIN, 100 - MIN_IMAGE_KEEP]
      : [-MAX_MARGIN, (vertical ? start.height : start.width) - MIN_SIZE]
    for (const input of [cropRanges[i], cropNumbers[i]]) {
      input.min = `${min}`
      input.max = `${max}`
      input.step = '1'
    }
  })
  $('cropTitle').textContent = importedImage
    ? 'Crop · % of the image (− adds margin)'
    : 'Crop · stitches (− adds margin)'
}

const showSizeValues = () => {
  markPreset(sizePresets)
  widthRange.value = widthNumber.value = `${width}`
  heightRange.value = heightNumber.value = `${height}`
  aspectRange.value = aspectNumber.value = `${aspect}`
  SIDES.forEach((side, i) => (cropRanges[i].value = cropNumbers[i].value = `${paneCrop[side]}`))
}

const openSizePane = () => {
  closeThreadPicker()
  sizeStart = {
    cells,
    width,
    height,
    aspect,
    imageCrop: importedImage ? { ...importedImage.crop } : null,
    before: snapshot(),
  }
  paneCrop = importedImage ? { ...importedImage.crop } : { ...NO_CROP }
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
  if (importedImage) setCanvasSize(w, h)
  else setCanvasSize(w, h, croppedStart())
}

const previewSize = (w: number, h: number) => {
  if (!sizeStart) return
  w = clamp(Math.round(w) || width, MIN_SIZE, MAX_WIDTH)
  h = clamp(Math.round(h) || height, MIN_SIZE, MAX_HEIGHT)
  if (w !== width || h !== height) applyPane(w, h)
}

const previewAspect = (a: number) => {
  if (!sizeStart || !Number.isFinite(a)) return
  setAspect(clamp(Math.round(a * 100) / 100, MIN_ASPECT, MAX_ASPECT))
}

const previewCrop = (side: (typeof SIDES)[number], value: number) => {
  if (!sizeStart || !Number.isFinite(value)) return
  const opposite = ({ top: 'bottom', bottom: 'top', left: 'right', right: 'left' } as const)[side]
  const vertical = side === 'top' || side === 'bottom'
  value = Math.round(value)
  if (importedImage) {
    // keep MIN_IMAGE_KEEP percent between this side and the opposite one
    paneCrop[side] = clamp(value, -MAX_IMAGE_MARGIN, 100 - MIN_IMAGE_KEEP - paneCrop[opposite])
    importedImage.crop = { ...paneCrop }
    setCanvasSize(width, height)
  } else {
    // the trimmed size must stay within the allowed sizes
    const full = vertical ? sizeStart.height : sizeStart.width
    const max = vertical ? MAX_HEIGHT : MAX_WIDTH
    const rest = full - paneCrop[opposite]
    paneCrop[side] = clamp(value, Math.max(-MAX_MARGIN, rest - max), rest - MIN_SIZE)
    // trimming changes the size: show the trimmed pattern 1:1
    const c = croppedStart()
    setCanvasSize(c.width, c.height, c)
  }
}

const confirmSize = () => {
  if (!sizeStart) return
  const start = sizeStart
  const cropChanged = importedImage
    ? SIDES.some((s) => importedImage!.crop[s] !== start.imageCrop?.[s])
    : SIDES.some((s) => paneCrop[s] !== 0)
  const changed = width !== start.width || height !== start.height || aspect !== start.aspect || cropChanged
  closeSizePane()
  if (changed) {
    undoHistory.push(start.before)
    updateHistoryUI()
    saveState()
  }
}

const cancelSize = () => {
  if (!sizeStart) return
  if (importedImage && sizeStart.imageCrop) importedImage.crop = sizeStart.imageCrop
  setCanvasSize(sizeStart.width, sizeStart.height, sizeStart)
  setAspect(sizeStart.aspect)
  closeSizePane()
}

const init = () => {
  // machine selection, on the machine page
  for (const pick of document.querySelectorAll<HTMLSelectElement>('select.machinePick')) {
    pick.innerHTML = machines.map((m) => `<option value="${m.id}">${m.name}</option>`).join('')
    pick.addEventListener('change', () => {
      if (pick.value !== machine.id) changeMachine(pick.value)
    })
  }
  updateMachineUI()
  exportBtn.addEventListener('click', (e) => {
    e.stopPropagation()
    toggleGallery(false)
    toggleExportMenu()
  })
  galleryBtn.addEventListener('click', (e) => {
    e.stopPropagation()
    toggleExportMenu(false)
    toggleGallery()
  })
  galleryPane.addEventListener('click', (e) => {
    e.stopPropagation()
    const index = (e.target as HTMLElement).dataset.index
    if (index !== undefined) pickGalleryImage(galleryImages[Number(index)])
  })
  exportMenu.addEventListener('click', (e) => {
    e.stopPropagation()
    const li = (e.target as HTMLElement).closest('li')
    if (!li) return
    toggleExportMenu(false)
    EXPORT_ACTIONS[li.dataset.action!]?.()
  })
  brushMenu.innerHTML = BRUSH_SIZES.map((n) => `<button data-size="${n}">${n}</button>`).join('')
  const mac = /Mac|iPhone|iPad/.test(navigator.platform)
  undoBtn.dataset.tooltip = `Undo (${mac ? '⌘Z' : 'Ctrl+Z'})`
  redoBtn.dataset.tooltip = `Redo (${mac ? '⇧⌘Z' : 'Ctrl+Shift+Z'})`
  $('clearBtn').addEventListener('click', (e) => {
    e.stopPropagation()
    if (!sizeStart) openClearPrompt()
  })
  clearModal.addEventListener('click', (e) => {
    e.stopPropagation()
    if (e.target === clearModal) closeClearPrompt()
  })
  $('clearCancelBtn').addEventListener('click', closeClearPrompt)
  $('clearOkBtn').addEventListener('click', clearCanvas)
  undoBtn.addEventListener('click', () => stepHistory(false))
  redoBtn.addEventListener('click', () => stepHistory(true))
  updateHistoryUI()
  pencilBtn.addEventListener('click', () => setTool('pencil'))
  fillBtn.addEventListener('click', () => setTool('fill'))
  brushSizeBtn.addEventListener('click', (e) => {
    e.stopPropagation()
    toggleColorsMenu(false)
    toggleBrushMenu()
  })
  brushMenu.addEventListener('click', (e) => {
    e.stopPropagation()
    const b = (e.target as HTMLElement).closest('button')
    if (!b) return
    setBrushSize(Number(b.dataset.size))
    toggleBrushMenu(false)
  })
  colorsMenu.innerHTML = Array.from({ length: SLOTS - MIN_COLORS + 1 }, (_, i) => MIN_COLORS + i)
    .map((n) => `<button data-colors="${n}">${n}</button>`)
    .join('')
  colorsBtn.addEventListener('click', (e) => {
    e.stopPropagation()
    toggleBrushMenu(false)
    toggleColorsMenu()
  })
  colorsMenu.addEventListener('click', (e) => {
    e.stopPropagation()
    const b = (e.target as HTMLElement).closest('button')
    if (!b) return
    setColors(Number(b.dataset.colors))
    toggleColorsMenu(false)
  })
  updateColorsUI()
  importModal.addEventListener('click', (e) => e.stopPropagation())
  // knobs, in both stages
  importModal.addEventListener('input', (e) => {
    const input = e.target as HTMLInputElement
    const key = input.dataset.knob as keyof PipelineSettings | undefined
    if (key && importedImage) changeSettings({ ...importedImage.settings, [key]: Number(input.value) })
    const viewKey = input.dataset.viewKnob as keyof View | undefined
    if (viewKey && importedImage) changeView({ ...importedImage.view, [viewKey]: Number(input.value) })
    if (input.dataset.aspect !== undefined && input.type === 'range') setImportAspect(Number(input.value))
  })
  stepList.addEventListener('change', (e) => {
    const input = e.target as HTMLInputElement
    const id = input.dataset.toggle as ImageStepId | undefined
    if (!id || !importedImage) return
    changeSettings(withStep(importedImage.settings, id, input.checked), true)
  })
  imageControls.addEventListener('click', (e) => {
    const target = e.target as HTMLElement
    // a button in a group's line: not a click on the line, which opens or closes the group
    if (target.closest('summary button')) e.preventDefault()
    const reset = target.closest<HTMLElement>('[data-reset]')?.dataset.reset as keyof View | undefined
    if (reset && importedImage) changeView({ ...importedImage.view, [reset]: NO_VIEW[reset] })
    const eye = target.closest<HTMLElement>('[data-eye]')
    if (!eye) return
    const id = eye.dataset.eye as ImageStepId | 'view'
    previewStep = previewStep === id ? null : id
    renderImportPreview()
  })
  setupStepDrag()
  setupPreviewPan()
  // size: on Enter, blur or the arrows (typing digit by digit would rerun at every partial number)
  stitchControls.addEventListener('change', (e) => {
    const input = e.target as HTMLInputElement
    if (input.dataset.aspect !== undefined && input.type === 'number') setImportAspect(Number(input.value))
    if (!input.dataset.size) return
    const value = Number(input.value)
    if (input.dataset.size === 'width') setImportSize(value, height)
    else setImportSize(width, value)
  })
  stitchControls.addEventListener('click', (e) => {
    const target = e.target as HTMLElement
    if (target.closest('summary button')) e.preventDefault()
    const preset = target.closest<HTMLElement>('[data-preset]')
    if (preset) setImportSize(Number(preset.dataset.preset), Number(preset.dataset.preset))
    const count = target.closest<HTMLElement>('[data-colors]')
    if (count) setColors(Number(count.dataset.colors))
    const yarns = target.closest<HTMLElement>('[data-yarns]')?.dataset.yarns as 'picture' | 'catalog' | undefined
    if (yarns && importedImage && yarns !== importedImage.settings.yarns)
      changeSettings({ ...importedImage.settings, yarns }, true)
  })
  matchRows.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-slot]')
    if (!b || b.disabled) return
    useExactColor(Number(b.dataset.slot))
    afterMatchChange()
  })
  matchAddAllBtn.addEventListener('click', () => {
    for (let slot = 0; slot < colors; slot++) useExactColor(slot)
    afterMatchChange()
  })
  $('importDoneBtn').addEventListener('click', () => finishImport())
  $('importNewBtn').addEventListener('click', () => finishImport(true))
  $('newBtn').addEventListener('click', (e) => {
    e.stopPropagation()
    if (!sizeStart) newPattern()
  })
  $('importOtherBtn').addEventListener('click', () => filepicker.click())
  $('importCancelBtn').addEventListener('click', cancelImport)
  // a stroke ends wherever the button is released
  window.addEventListener('mouseup', handleCanvasMouseUp)
  updateToolUI()

  document.addEventListener('click', () => {
    toggleGallery(false)
    toggleBrushMenu(false)
    toggleColorsMenu(false)
    toggleExportMenu(false)
    if (!pointerFromPicker) closeThreadPicker()
    pointerFromPicker = false
  })
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return
    if (!clearModal.hidden) {
      closeClearPrompt()
      return
    }
    if (machinePage.isOpen) {
      machinePage.close()
      return
    }
    if (!importModal.hidden) {
      cancelImport()
      return
    }
    toggleGallery(false)
    toggleBrushMenu(false)
    toggleColorsMenu(false)
    toggleExportMenu(false)
    // first Escape leaves the yarn editor, the next one closes the picker
    if (sizeStart) cancelSize()
    else if (editingYarn) closeYarnEditor()
    else closeThreadPicker()
  })
  updateSerialBtn()

  if (navigator.serial) {
    tryConnectSerial()
  }

  updateSelectedColor()
  setCanvasSize(width, height)

  const resizeObserver = new ResizeObserver(onResize)
  resizeObserver.observe(canvas, { box: 'content-box' })

  // Add event listeners for canvas
  canvas.addEventListener('mousedown', handleCanvasMouseDown, false)
  canvas.addEventListener('mouseup', handleCanvasMouseUp, false)
  canvas.addEventListener('mousemove', handleCanvasMouseMove, false)
  canvas.addEventListener('mouseenter', handleCanvasMouseEnter, false)
  canvas.addEventListener('mouseleave', handleCanvasMouseLeave, false)

  filepicker.addEventListener('change', handleFileChange)
  serialBtn.addEventListener('click', onSerialClick)
  importViewBtn.addEventListener('click', () => setView('import'))
  $('importPickBtn').addEventListener('click', () => filepicker.click())
  // an image dropped on the import view (or on the drawing) is imported
  for (const target of [importModal, document.body]) {
    target.addEventListener('dragover', (e) => {
      if (e.dataTransfer?.types.includes('Files')) e.preventDefault()
    })
  }
  document.body.addEventListener('drop', (e) => {
    const file = e.dataTransfer?.files[0]
    if (!file || !/^image\/(png|jpeg)$/.test(file.type)) return
    e.preventDefault()
    const url = URL.createObjectURL(file)
    importImage(url, file.name, () => URL.revokeObjectURL(url))
  })
  // Back and Forward move between views; the pattern stays as it is (its hash is written again)
  window.addEventListener('popstate', () => {
    setView(viewFromUrl(), false)
    saveStateNow()
  })
  paletteBtns.forEach(setupPaletteButton)

  const swatchThread = (e: Event) => (e.target as HTMLElement).closest<HTMLElement>('.swatch')?.dataset.thread ?? null
  // clicks inside the picker (including drags that end outside it) don't close it
  threadPicker.addEventListener('click', (e) => e.stopPropagation())
  threadPicker.addEventListener('pointerdown', () => (pointerFromPicker = true))
  threadSwatches.addEventListener('click', (e) => {
    if ((e.target as HTMLElement).closest('.add')) {
      if (editingYarn) closeYarnEditor()
      else openYarnEditor()
      return
    }
    const thread = swatchThread(e)
    if (thread !== null) pickThreadColor(thread)
  })
  // while the editor is open the canvas shows its color, not the hovered swatch
  threadSwatches.addEventListener('mouseover', (e) => {
    const thread = swatchThread(e)
    if (thread !== null && !editingYarn) setPreview(pickThread(threads, paletteIndex, thread))
  })
  threadSwatches.addEventListener('mouseleave', () => {
    if (!editingYarn) setPreview(null)
  })
  dragArea(svArea, (x, y) => {
    editorHsv = { ...editorHsv, s: x, v: 1 - y }
    updateYarnEditor()
  })
  dragArea(hueBar, (x) => {
    editorHsv = { ...editorHsv, h: Math.min(x * 360, 359.9) }
    updateYarnEditor()
  })
  hexInput.addEventListener('input', () => {
    const c = normalizeColor(hexInput.value)
    if (!c) return
    editorHsv = hexToHsv(c)
    updateYarnEditor(true)
  })
  hexInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') confirmYarn()
  })
  yarnOkBtn.addEventListener('click', confirmYarn)
  yarnCancelBtn.addEventListener('click', closeYarnEditor)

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
    aspectNumber.value = `${aspect}`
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
  sizePresets.innerHTML = presetButtons()
  sizePresets.addEventListener('click', (e) => {
    const n = Number((e.target as HTMLElement).closest<HTMLElement>('[data-preset]')?.dataset.preset)
    if (!n) return
    previewSize(n, n)
    showSizeValues()
  })
  widthRange.addEventListener('input', () => {
    previewSize(Number(widthRange.value), height)
    widthNumber.value = `${width}`
    markPreset(sizePresets)
  })
  heightRange.addEventListener('input', () => {
    previewSize(width, Number(heightRange.value))
    heightNumber.value = `${height}`
    markPreset(sizePresets)
  })
  widthNumber.addEventListener('change', () => {
    previewSize(Number(widthNumber.value), height)
    showSizeValues()
  })
  heightNumber.addEventListener('change', () => {
    previewSize(width, Number(heightNumber.value))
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

  window.addEventListener(
    'keydown',
    (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement) return
      // Ctrl/Cmd+Z undo, Ctrl/Cmd+Shift+Z or Ctrl/Cmd+Y redo
      if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.code === 'KeyZ' || e.code === 'KeyY')) {
        e.preventDefault()
        stepHistory(e.code === 'KeyY' || e.shiftKey)
        return
      }
      if (!clearModal.hidden || view !== 'draw') return
      const digit = ['Digit1', 'Digit2', 'Digit3', 'Digit4'].indexOf(e.code)
      if (digit !== -1 && digit < colors) changePaletteIndex(digit)
      else if (e.code === 'KeyP') setTool('pencil')
      else if (e.code === 'KeyF') setTool('fill')
      else if (e.code === 'BracketLeft') stepBrushSize(-1)
      else if (e.code === 'BracketRight') stepBrushSize(1)
    },
    true,
  )

  tryLoadState().then(bindCanvas)
  // after a pull the canvas is whichever pulled pattern has its stitches, if any
  // pulled: the canvas is the same pattern if the machine has it, else its first one
  for (const b of brothers) {
    b.listen((e) => {
      if (e.type !== 'pulled' || b !== machine) return
      bindCanvas()
      if (editing === null) machinePage.showFirst(b)
    })
  }
  // a reload keeps the view (import needs its image, which isn't kept)
  const start = viewFromUrl()
  if (start !== 'import') setView(start, false)

  // deshabilitar click derecho ( menu contextual)
  // window.oncontextmenu = (ev) => ev.preventDefault()
}

const onResize = () => {
  updateCursorSize()
  updateTextureUniform()
}

init()

/** Show the page (hidden by the inline style) once the fonts are in, or after 1.5s at most. */
Promise.race([document.fonts.ready, new Promise((r) => setTimeout(r, 1500))]).then(() =>
  requestAnimationFrame(() => document.body.classList.add('ready')),
)
