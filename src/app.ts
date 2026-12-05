import knitShader from './knit.frag?raw'
import { type Hsv, hexToHsv, hsvToHex, rgbToOklab } from './color.ts'
import { type GalleryImage, loadGallery } from './gallery.ts'
import { type Box, type Point, despeckle, keepAround, personIsYarn, portraitPalette } from './portrait.ts'
import { History } from './history.ts'
import './app.sass'
import { Passap } from './machines/passap.ts'
import { Brother, BROTHER_MODELS } from './machines/brother.ts'
import type { KnitPattern, Machine, StatusLevel } from './machines/types.ts'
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

const clamp = (val: number, min: number, max: number) =>
  Math.max(min, Math.min(max, val))

// get all required html elements
const canvas = $<HTMLCanvasElement>('canvas')
const glslCanvas = $<HTMLCanvasElement>('glslCanvas')
const cursor = $('cursor')
const ctx = getContext(canvas)

// preserveDrawingBuffer lets the export read back the rendered frame
const glslViewer = new GlslCanvas(glslCanvas, { preserveDrawingBuffer: true })
const filepicker = $<HTMLInputElement>('filepicker')
const serialBtn = $('serialBtn')
const exportBtn = $('exportBtn')
const exportMenu = $<HTMLUListElement>('exportMenu')
const paletteBtns = [
  $('paletteBtn0'),
  $('paletteBtn1'),
  $('paletteBtn2'),
  $('paletteBtn3'),
]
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
const widthRange = $<HTMLInputElement>('widthRange')
const heightRange = $<HTMLInputElement>('heightRange')
const widthNumber = $<HTMLInputElement>('widthNumber')
const heightNumber = $<HTMLInputElement>('heightNumber')
const aspectRange = $<HTMLInputElement>('aspectRange')
const aspectNumber = $<HTMLInputElement>('aspectNumber')
const sizeOkBtn = $('sizeOkBtn')
const sizeCancelBtn = $('sizeCancelBtn')
const machineBtn = $('machineBtn')
const machineMenu = $<HTMLUListElement>('machineMenu')
const statusEl = $('status')
const patternInfo = $('patternInfo')
const machineInfo = $('machineInfo')

const setStatus = (message: string, level: StatusLevel = 'info') => {
  if (level === 'debug') {
    console.debug(message)
    return
  }
  console.log(message)
  statusEl.innerText = message
  // long messages are cut off; the full text on hover
  statusEl.title = message
  statusEl.className = level
}

const machines: Machine[] = [
  new Passap(setStatus),
  ...BROTHER_MODELS.map((model) => new Brother(setStatus, model)),
]
const findMachine = (id: string | null) => machines.find((m) => m.id === id)
let machine: Machine = findMachine(localStorage.getItem('machine')) ?? machines[0]

// the pattern: the source of truth, the canvas only shows it
let width = 32
let height = 32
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

const updateTextureUniform = () => {
  glslViewer.setUniform('u_tex0', canvas.toDataURL())
}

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
  brushSizeBtn.innerText = `${brushSize}`
  for (const b of brushMenu.children) b.classList.toggle('selected', Number((b as HTMLElement).dataset.size) === brushSize)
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
 * The last imported image, kept until the first stroke so resizing redraws it at the new size
 * instead of resampling the cells (no detail lost going down and back up).
 */
let importedImage: {
  image: HTMLImageElement | HTMLCanvasElement
  colors: ImageColors
  crop: Crop
  pixelated: boolean
  /** A prepared portrait: knitting cleanup after each redraw, keeping the eyes and mouth. */
  portrait?: { features: Point[]; mask: HTMLCanvasElement; face: Box }
} | null = null

/**
 * The image, cropped (percent per edge), scaled to w x h, as RGBA. Pixel art scales with nearest
 * neighbor so its pixels stay crisp; anything else is smoothed.
 */
const rasterize = (
  image: HTMLImageElement | HTMLCanvasElement,
  w: number,
  h: number,
  crop: Crop = NO_CROP,
  pixelated = false
) => {
  const tmp = document.createElement('canvas')
  tmp.width = w
  tmp.height = h
  const tmpCtx = getContext(tmp)
  tmpCtx.imageSmoothingEnabled = !pixelated
  tmpCtx.imageSmoothingQuality = 'high'
  const iw = image instanceof HTMLImageElement ? image.naturalWidth : image.width
  const ih = image instanceof HTMLImageElement ? image.naturalHeight : image.height
  const sx = (iw * crop.left) / 100
  const sy = (ih * crop.top) / 100
  const sw = (iw * (100 - crop.left - crop.right)) / 100
  const sh = (ih * (100 - crop.top - crop.bottom)) / 100
  tmpCtx.drawImage(image, sx, sy, sw, sh, 0, 0, w, h)
  return tmpCtx.getImageData(0, 0, w, h).data
}

/** Load an image and make it the pattern: scaled to the current size, reduced to slots. */
const importImage = (src: string, name: string, done?: () => void, pixelated = false) => {
  const img = new Image()
  // gallery images come from another origin: ask for CORS so the pixels can be read
  img.crossOrigin = 'anonymous'
  img.onload = () => {
    checkpoint()
    const imported = indexImage(rasterize(img, width, height, NO_CROP, pixelated), width, height, catalog, colors)
    cells = imported.cells
    threads = imported.threads
    importedImage = { image: img, colors: imported.imageColors, crop: { ...NO_CROP }, pixelated }
    updatePatternInfo()
    updateSelectedColor()
    render()
    saveState()
    done?.()
    showYarnMatch()
  }
  img.onerror = () => setStatus(`Could not load ${name}`, 'error')
  img.src = src
}

/** Eye/nose/mouth points moved into pattern coordinates through a crop (percent per edge). */
const featuresIn = (features: Point[], crop: Crop) =>
  features.map((p) => ({
    x: (p.x - crop.left / 100) / (1 - (crop.left + crop.right) / 100),
    y: (p.y - crop.top / 100) / (1 - (crop.top + crop.bottom) / 100),
  }))

/** A held portrait's cells at w x h: nearest palette color, then lone stitches cleaned up. */
const portraitCells = (w: number, h: number) => {
  const held = importedImage!
  const portrait = held.portrait!
  const alpha = rasterize(portrait.mask, w, h, held.crop)
  const person = personIsYarn(colors)
    ? Uint8Array.from({ length: w * h }, (_, i) => +(alpha[i * 4 + 3] >= 128))
    : undefined
  const cells = cellsFromImage(rasterize(held.image, w, h, held.crop), held.colors, person)
  return despeckle(cells, w, h, keepAround(featuresIn(portrait.features, held.crop), w, h))
}

/** Palette for a prepared portrait at the pattern size, `colors` long; face pixels count double. */
const portraitColors = (image: HTMLCanvasElement, mask: HTMLCanvasElement, face: Box) => {
  const rgba = rasterize(image, width, height)
  const alpha = rasterize(mask, width, height)
  const weight = Float32Array.from({ length: width * height }, (_, i) => {
    const x = (i % width) / width
    const y = Math.floor(i / width) / height
    const inFace = x >= face.x && x < face.x + face.w && y >= face.y && y < face.y + face.h
    return (alpha[i * 4 + 3] / 255) * (inFace ? 2 : 1)
  })
  return portraitPalette(rgba, weight, rgbToOklab(255, 255, 255), colors)
}

const portraitPicker = $<HTMLInputElement>('portraitPicker')

/** Photo of a face: cut out, framed, sharpened, 4 colors chosen for the face, cleaned up. */
const handlePortraitChange = () => {
  const [file] = portraitPicker.files ?? []
  portraitPicker.value = ''
  if (!file) return
  const url = URL.createObjectURL(file)
  const img = new Image()
  img.onload = async () => {
    URL.revokeObjectURL(url)
    setStatus('Finding the face… (the first time downloads ~15 MB)')
    try {
      const { preparePortrait } = await import('./portrait-detect.ts')
      const prepared = await preparePortrait(img, width / (height * aspect))
      const { image, mask, face, features } = prepared
      checkpoint()
      const palette = portraitColors(image, mask, face)
      importedImage = { image, colors: palette, crop: { ...NO_CROP }, pixelated: false, portrait: { features, mask, face } }
      cells = portraitCells(width, height)
      threads = threadsForColors(palette, catalog)
      updatePatternInfo()
      updateSelectedColor()
      render()
      saveState()
      setStatus(`Portrait from ${file.name}`)
      showYarnMatch()
    } catch (e) {
      setStatus(`Portrait: ${(e as Error).message}`, 'error')
    }
  }
  img.onerror = () => setStatus(`Could not load ${file.name}`, 'error')
  img.src = url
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
      .map((g, i) => `<img src="${g.thumbnail}" data-index="${i}" alt="" title="${g.title.replace(/"/g, '&quot;')}" loading="lazy" />`)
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
  cells = importedImage?.portrait
    ? portraitCells(w, h)
    : importedImage
    ? cellsFromImage(
        rasterize(importedImage.image, w, h, importedImage.crop, importedImage.pixelated),
        importedImage.colors
      )
    : resample(from.cells, from.width, from.height, w, h)
  width = w
  height = h
  showSize()
  render()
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
}

const undoHistory = new History<Snapshot>()
/** The state when the current stroke started; pushed on the stroke's first change. */
let strokeBefore: Snapshot | null = null

/** A copy of the held image record: crop and colors are changed in place while it's held. */
const copyHeld = (h: typeof importedImage) => (h ? { ...h, crop: { ...h.crop }, colors: [...h.colors] } : null)

const snapshot = (): Snapshot => ({
  width,
  height,
  aspect,
  cells: cells.slice(),
  threads: [...threads],
  colors,
  held: copyHeld(importedImage),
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
  paletteIndex = Math.min(paletteIndex, colors - 1)
  if (previewThreads) previewThreads = null
  showSize()
  updateColorsUI()
  updateSelectedColor()
  render()
  saveState()
  // the yarn dialog follows the held image, and closes once there is none
  if (!matchModal.hidden) {
    if (importedImage) renderYarnMatch()
    else closeYarnMatch()
  }
}

/** Undo (or redo); not while resizing or in the middle of a stroke. */
const stepHistory = (redo: boolean) => {
  if (sizeStart || mouseDown || !clearModal.hidden) return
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
  saveId = setTimeout(saveStateNow, 500)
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

const onExportClick = () =>
  downloadDataUrl('knit.jpg', glslCanvas.toDataURL('image/jpeg', 1.0))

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

const getPattern = (): KnitPattern => ({ width, height, indexes: cells.slice(), colors })

const updateSerialBtn = () => {
  serialBtn.dataset.tooltip = machine.connected
    ? `Send pattern to ${machine.name}`
    : `Connect ${machine.name}`
  serialBtn.classList.toggle('connected', machine.connected)
  updateMachineInfo()
}

/** Status bar, right side: the machine and whether it's connected. */
const updateMachineInfo = () => {
  machineInfo.innerHTML = `${machine.name} · ${
    machine.connected ? '<span class="connected">connected</span>' : 'not connected'
  }`
}

/** Status bar, middle: size, stitch ratio, and whether the imported image is still kept. */
const updatePatternInfo = () => {
  patternInfo.innerText = [
    `${width} × ${height}`,
    `${colors} colors`,
    `ratio ${aspect}`,
    ...(importedImage ? ['image kept for resizing until you draw'] : []),
  ].join(' · ')
}

const onSerialClick = async () => {
  if (!navigator.serial) {
    alert(
      `Sólo funciona en chrome\n\nHabilita el puerto serie:\n\nchrome://flags/#enable-experimental-web-platform-features`
    )
    return
  }

  try {
    if (machine.connected) {
      await machine.send(getPattern())
    } else {
      // request the serial port
      const port = await navigator.serial.requestPort({
        filters: machine.portFilters,
      })
      await machine.connect(port)
    }
  } catch (e) {
    console.log(e)
    setStatus(e instanceof Error ? e.message : String(e), 'error')
  }
  updateSerialBtn()
}

const tryConnectSerial = async () => {
  const ports = await navigator.serial.getPorts()

  // try to connect to the first non failing serial port allowed
  for (let i = 0; i < ports.length; i++) {
    try {
      await machine.connect(ports[i])
      // exit if connected succesfully
      break
    } catch (e) {
      // silently ignore
    }
  }
  updateSerialBtn()
}

const updateMachineUI = () => {
  machineBtn.dataset.tooltip = `Machine: ${machine.name}`
  updateMachineInfo()
  for (const li of machineMenu.children) {
    li.classList.toggle('selected', (li as HTMLElement).dataset.id === machine.id)
  }
}

const toggleMachineMenu = (open = machineMenu.hidden) => {
  machineMenu.hidden = !open
  machineBtn.classList.toggle('open', open)
  if (open) machineMenu.style.top = `${machineBtn.offsetTop}px`
}

const changeMachine = async (id: string) => {
  await machine.disconnect()
  machine = findMachine(id) ?? machines[0]
  localStorage.setItem('machine', machine.id)
  updateMachineUI()
  setStatus(`${machine.name} selected`)
  updateSerialBtn()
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
  threadSwatches.innerHTML =
    sortByHue(catalog)
      .map((c) => `<button class="swatch" data-thread="${c}" style="background-color:${c}"></button>`)
      .join('') +
    `<button class="swatch add" data-tooltip="Add a yarn"><i class="las la-plus"></i></button>`
}

const updateThreadPicker = () => {
  if (threadPicker.hidden) return
  const current = shownThreads()[paletteIndex]
  for (const swatch of threadSwatches.children as HTMLCollectionOf<HTMLElement>) {
    swatch.classList.toggle('selected', swatch.dataset.thread === current)
  }
}

const setPreview = (next: string[] | null) => {
  previewThreads = next && next.some((t, i) => t !== threads[i]) ? next : null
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
  for (const b of colorsMenu.children) b.classList.toggle('selected', Number((b as HTMLElement).dataset.colors) === colors)
  updatePatternInfo()
}

const toggleColorsMenu = (open = colorsMenu.hidden) => {
  colorsMenu.hidden = !open
  colorsBtn.classList.toggle('open', open)
  if (open) colorsMenu.style.top = `${colorsBtn.offsetTop}px`
}

/**
 * Knit with n colors. A held image is quantized again to n colors (its slots and yarns are chosen
 * anew); drawn stitches of a dropped slot take the kept yarn nearest to theirs.
 */
const setColors = (n: number) => {
  if (n === colors) return
  closeThreadPicker()
  checkpoint()
  colors = n
  const held = importedImage
  if (held?.portrait) {
    held.colors = portraitColors(held.image as HTMLCanvasElement, held.portrait.mask, held.portrait.face)
    cells = portraitCells(width, height)
    threads = threadsForColors(held.colors, catalog)
  } else if (held) {
    const imported = indexImage(rasterize(held.image, width, height, held.crop, held.pixelated), width, height, catalog, n)
    held.colors = imported.imageColors
    cells = imported.cells
    threads = imported.threads
  } else {
    cells = reduceColors(cells, threads, n)
  }
  paletteIndex = Math.min(paletteIndex, n - 1)
  updateColorsUI()
  updateSelectedColor()
  render()
  saveState()
  if (held) showYarnMatch()
}

// --- yarn match: after an import, the image's own colors next to the yarns picked for them

const matchModal = $('matchModal')
const matchRows = $('matchRows')
const matchExactCanvas = $<HTMLCanvasElement>('matchExactCanvas')
const matchYarnCanvas = $<HTMLCanvasElement>('matchYarnCanvas')
const matchAddAllBtn = $<HTMLButtonElement>('matchAddAllBtn')

const currentMatches = () => (importedImage ? yarnMatches(importedImage.colors, threads, colors) : [])

/** Paint the pattern with the given colors per slot onto a preview canvas. */
const paintPreview = (target: HTMLCanvasElement, slotColors: string[]) => {
  target.width = width
  target.height = height
  // fit a box of the figure's width and a third of the window's height, keeping the stitch ratio
  const ratio = width / (height * aspect)
  const w = Math.min(250, (window.innerHeight * 0.34) * ratio)
  target.style.width = `${w}px`
  target.style.height = `${w / ratio}px`
  const context = getContext(target)
  const image = context.createImageData(width, height)
  toRgba(cells, slotColors, image.data)
  context.putImageData(image, 0, 0)
}

const renderYarnMatch = () => {
  const matches = currentMatches()
  paintPreview(matchExactCanvas, threads.map((t, slot) => matches[slot]?.exact ?? t))
  paintPreview(matchYarnCanvas, threads)
  const swatch = (c: string) => `<span class="swatch" style="background-color:${c}"></span>`
  matchRows.innerHTML = matches
    .map(({ slot, exact, yarn, distance }) => {
      if (!exact)
        return `<li><span class="slot">${slot + 1}</span>${swatch(yarn)}<code>${yarn}</code><span class="note">transparent in the image</span></li>`
      const same = distance < SAME_COLOR
      const inCatalog = catalog.includes(exact)
      return `<li><span class="slot">${slot + 1}</span>${swatch(exact)}<code>${exact}</code><span class="arrow">→</span>${swatch(yarn)}<code>${yarn}</code><span class="note">${
        same ? 'same color' : `ΔE ${Math.round(distance * 100)}`
      }</span><button data-slot="${slot}" ${same ? 'disabled' : ''}>${inCatalog ? 'Use' : 'Add'}</button></li>`
    })
    .join('')
  matchAddAllBtn.disabled = !matches.some((m) => m.exact && m.distance >= SAME_COLOR)
}

/** Shown only when some yarn is not the image color itself. */
const showYarnMatch = () => {
  if (!currentMatches().some((m) => m.exact && m.distance >= SAME_COLOR)) return
  renderYarnMatch()
  matchModal.hidden = false
}

const closeYarnMatch = () => {
  matchModal.hidden = true
}

/** Add the slot's image color to the catalog (unless it's there) and knit the slot with it. */
const useExactColor = (slot: number) => {
  const m = currentMatches()[slot]
  if (!m?.exact || m.distance < SAME_COLOR) return
  addYarn(m.exact)
  threads = pickThread(threads, slot, m.exact)
}

const afterMatchChange = () => {
  renderYarnMatch()
  updateSelectedColor()
  render()
  saveState()
}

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
      ? [0, 100 - MIN_IMAGE_KEEP]
      : [-MAX_MARGIN, (vertical ? start.height : start.width) - MIN_SIZE]
    for (const input of [cropRanges[i], cropNumbers[i]]) {
      input.min = `${min}`
      input.max = `${max}`
      input.step = '1'
    }
  })
  $('cropTitle').innerText = importedImage
    ? 'Crop · % of the image'
    : 'Crop · stitches (− adds margin)'
}

const showSizeValues = () => {
  widthRange.value = widthNumber.value = `${width}`
  heightRange.value = heightNumber.value = `${height}`
  aspectRange.value = aspectNumber.value = `${aspect}`
  SIDES.forEach((side, i) => (cropRanges[i].value = cropNumbers[i].value = `${paneCrop[side]}`))
}

const openSizePane = () => {
  closeThreadPicker()
  sizeStart = { cells, width, height, aspect, imageCrop: importedImage ? { ...importedImage.crop } : null, before: snapshot() }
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
    paneCrop[side] = clamp(value, 0, 100 - MIN_IMAGE_KEEP - paneCrop[opposite])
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
  // machine selection
  machineMenu.innerHTML = machines
    .map(
      (m) =>
        `<li role="menuitem" data-id="${m.id}"><span class="short">${m.shortName}</span>${m.name}</li>`
    )
    .join('')
  updateMachineUI()
  machineBtn.addEventListener('click', (e) => {
    e.stopPropagation()
    toggleExportMenu(false)
    toggleMachineMenu()
  })
  exportBtn.addEventListener('click', (e) => {
    e.stopPropagation()
    toggleMachineMenu(false)
    toggleGallery(false)
    toggleExportMenu()
  })
  galleryBtn.addEventListener('click', (e) => {
    e.stopPropagation()
    toggleMachineMenu(false)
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
  machineMenu.addEventListener('click', (e) => {
    e.stopPropagation()
    const li = (e.target as HTMLElement).closest('li')
    if (!li) return
    toggleMachineMenu(false)
    if (li.dataset.id !== machine.id) changeMachine(li.dataset.id!)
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
  matchModal.addEventListener('click', (e) => {
    e.stopPropagation()
    // a click on the dimmed backdrop closes it
    if (e.target === matchModal) closeYarnMatch()
  })
  matchRows.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-slot]')
    if (!b || b.disabled) return
    checkpoint()
    useExactColor(Number(b.dataset.slot))
    afterMatchChange()
  })
  matchAddAllBtn.addEventListener('click', () => {
    checkpoint()
    for (let slot = 0; slot < colors; slot++) useExactColor(slot)
    afterMatchChange()
  })
  $('matchDoneBtn').addEventListener('click', closeYarnMatch)
  // a stroke ends wherever the button is released
  window.addEventListener('mouseup', handleCanvasMouseUp)
  updateToolUI()

  document.addEventListener('click', () => {
    toggleMachineMenu(false)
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
    if (!matchModal.hidden) {
      closeYarnMatch()
      return
    }
    toggleMachineMenu(false)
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

  // Load only the Fragment Shader
  glslViewer.load(knitShader)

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
  portraitPicker.addEventListener('change', handlePortraitChange)
  serialBtn.addEventListener('click', onSerialClick)
  paletteBtns.forEach(setupPaletteButton)

  const swatchThread = (e: Event) =>
    (e.target as HTMLElement).closest<HTMLElement>('.swatch')?.dataset.thread ?? null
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
  widthRange.addEventListener('input', () => {
    previewSize(Number(widthRange.value), height)
    widthNumber.value = `${width}`
  })
  heightRange.addEventListener('input', () => {
    previewSize(width, Number(heightRange.value))
    heightNumber.value = `${height}`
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
      if (!matchModal.hidden || !clearModal.hidden) return
      const digit = ['Digit1', 'Digit2', 'Digit3', 'Digit4'].indexOf(e.code)
      if (digit !== -1 && digit < colors) changePaletteIndex(digit)
      else if (e.code === 'KeyP') setTool('pencil')
      else if (e.code === 'KeyF') setTool('fill')
      else if (e.code === 'BracketLeft') stepBrushSize(-1)
      else if (e.code === 'BracketRight') stepBrushSize(1)
    },
    true
  )

  tryLoadState()

  // deshabilitar click derecho ( menu contextual)
  // window.oncontextmenu = (ev) => ev.preventDefault()
}

const onResize = () => {
  updateCursorSize()
}

init()
