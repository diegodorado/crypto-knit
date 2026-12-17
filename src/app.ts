import { KnitRenderer } from './knit-render.ts'
import { type GalleryImage, loadGallery } from './gallery.ts'
import { NO_VIEW } from './pipeline.ts'
import { PREVIEW_BACKGROUND, PREVIEW_H, PREVIEW_W, previewLayout } from './share-preview.ts'
import { History } from './history.ts'
import './app.sass'
import { Passap } from './machines/passap.ts'
import { Brother, BROTHER_MODELS } from './machines/brother.ts'
import type { KnitPattern, Machine, StatusLevel } from './machines/types.ts'
import { asking } from './ask.ts'
import { $, clamp, getContext } from './util.ts'
import { createImportDialog } from './import-dialog.ts'
import { createSizePane, type Sized } from './size-pane.ts'
import { createThreadPicker } from './thread-picker.ts'
import { type Held, loadSettings, pipelineCells, readIndexed } from './import-image.ts'
import { createMachinePage } from './machine-page.ts'
import { FIRST_NUMBER, patternsIn } from './machines/brother/compose.ts'
import { CanvasLink, working } from './machines/brother/draft.ts'
import {
  DEFAULT_THREADS,
  DEFAULT_CATALOG,
  normalizeColor,
  DEFAULT_ASPECT,
  MIN_COLORS,
  NO_CROP,
  SLOTS,
  type ImageColors,
  brushRect,
  floodFill,
  stamp,
  strokeLine,
  decodeState,
  encodeState,
  moveSlot,
  reduceColors,
  resample,
  toRgba,
  patternPng,
} from './pattern.ts'

// get all required html elements
const canvas = $<HTMLCanvasElement>('canvas')
const knitCanvas = $<HTMLCanvasElement>('knitCanvas')
const cursor = $('cursor')
const ctx = getContext(canvas)

// the knitted look over the drawing canvas
const knitView = new KnitRenderer(knitCanvas)
const filepicker = $<HTMLInputElement>('filepicker')
const serialBtn = $('serialBtn')
const importViewBtn = $('importViewBtn')
const exportBtn = $('exportBtn')
const exportMenu = $<HTMLUListElement>('exportMenu')
const paletteBtns = [$('paletteBtn0'), $('paletteBtn1'), $('paletteBtn2'), $('paletteBtn3')]
const canvasWrapper = $('canvasWrapper')
const sizeBtn = $('sizeBtn')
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

const drawKnit = () => knitView.draw(canvas)

/** Redraw the canvas (and the knit preview) from the pattern. */
const render = () => {
  drawPattern(ctx)
  drawKnit()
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
  if (sizePane.isOpen) return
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

let importedImage: Held | null = null

/** Show the current pattern in the app (canvas, palette, info line) and keep it. */
const showPattern = () => {
  updatePatternInfo()
  updateSelectedColor()
  render()
  saveState()
}

/**
 * Load an image and make it the pattern: a picture that already is one is shown as it is (with a
 * way to the importer), any other goes through the importer. `direct` (the gallery): no view, the
 * result goes straight on the canvas as a new pattern.
 */
const importImage = (src: string, name: string, done?: () => void, pixelated = false, direct = false) => {
  const img = new Image()
  // an image from another origin needs CORS for its pixels to be read
  img.crossOrigin = 'anonymous'
  /** Hand the picture to the importer: held, and redrawn from it by the pipeline. */
  const process = (pixelated: boolean) => {
    importedImage = {
      image: img,
      colors: [],
      crop: { ...NO_CROP },
      view: { ...NO_VIEW },
      pixelated,
      settings: loadSettings(pixelated),
      detection: null,
    }
    if (direct) importDialog.rerun(true)
    else importDialog.open(true)
    importDialog.detect()
  }
  img.onload = () => {
    checkpoint()
    // the canvas's number is kept until Done says whether the picture replaces it or is a new one
    importedImage = null
    done?.()
    // already a pattern (pixel art in a few colors): as it is, or to the importer as pixel art
    const ix = readIndexed(img)
    if (direct) {
      if (typeof ix === 'string') process(pixelated)
      else importDialog.useIndexed(ix)
      finishImport(true, false)
    } else if (typeof ix === 'string') {
      process(pixelated)
      setStatus(`Not a ready pattern (${ix}): processed by the importer`)
    } else importDialog.openIndexed(ix, () => process(true))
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
  importImage(g.thumbnail, g.title, () => setStatus(g.attribution), g.pixelated, true)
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
    ? pipelineCells(importedImage, { width: w, height: h, aspect, colors }, catalog, false).cells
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
  held: Held | null
  /** The memory pattern number the canvas was (Brother), so undo puts it back as that one. */
  editing: number | null
}

const undoHistory = new History<Snapshot>()
/** The state when the current stroke started; pushed on the stroke's first change. */
let strokeBefore: Snapshot | null = null

/** A copy of the held image record: crop and colors are changed in place while it's held. */
const copyHeld = (h: Held | null) =>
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
  editing: link.number,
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
  link.set(s.editing)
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
  if (sizePane.isOpen || mouseDown || asking() || view !== 'draw') return
  closeThreadPicker()
  const s = redo ? undoHistory.redo(snapshot()) : undoHistory.undo(snapshot())
  if (s) restore(s)
  updateHistoryUI()
}

// --- clear: every stitch to slot 0, after a confirmation; one undo step

const undoBtn = $<HTMLButtonElement>('undoBtn')
const redoBtn = $<HTMLButtonElement>('redoBtn')

const updateHistoryUI = () => {
  undoBtn.disabled = !undoHistory.canUndo
  redoBtn.disabled = !undoHistory.canRedo
}

// the pattern lives in the url hash (see encodeState), or on Cloudflare in localStorage: saveStateNow
let saveId: ReturnType<typeof setTimeout> | undefined

const saveState = () => {
  clearTimeout(saveId)
  saveId = setTimeout(() => {
    saveStateNow()
    syncDraft()
  }, 500)
}

// ---- Brother: the canvas is one numbered pattern of the memory draft (see machines/brother/draft.ts) ----

/** Which pattern of the memory draft the canvas is. */
const link = new CanvasLink()

/** A change to the canvas: into the draft (not while importing: Done decides). */
const syncDraft = () => {
  if (!(machine instanceof Brother) || importDialog.isOpen) return
  // a blank canvas not in the memory yet (New): it joins on the first stroke that draws something
  if (link.number === null && cells.every((c) => c === 0)) return
  link.sync(machine, getPattern())
  machinePage.synced(machine, link.error)
  updateMachineInfo()
}

/** Which memory pattern the canvas is, by its stitches (on load, a machine change, a pull). */
const bindCanvas = () => {
  link.bind(machine instanceof Brother ? machine : null, getPattern())
  updateMachineInfo()
  machinePage.refresh()
}

/** Built for Cloudflare: Share makes a short link (worker/index.ts); elsewhere the link is the pattern. */
const SHORT_LINKS = import.meta.env.VITE_SHORT_LINKS === '1'

/** On Cloudflare the pattern is kept here between visits, not in the address. */
const PATTERN_KEY = 'pattern'

/**
 * On Cloudflare, the pattern as opened from (or made into) a short link: while the pattern is
 * still this, the address is that link; the first edit takes the address back to the plain page,
 * so the address bar only ever shows a link that has a preview.
 */
let sharedText: string | null = null

/** The plain page, keeping the view (?view=…). */
const plainUrl = () => `${import.meta.env.BASE_URL}${location.search}`

/** Keep the pattern: in the address (the link is the pattern), or on Cloudflare in localStorage. */
const saveStateNow = async () => {
  clearTimeout(saveId)
  const hash = await encodeState({ width, height, aspect, cells, threads, colors })
  if (!SHORT_LINKS) window.history.replaceState(null, '', `#${hash}`)
  else {
    localStorage.setItem(PATTERN_KEY, hash)
    if (sharedText !== null && hash !== sharedText) {
      sharedText = null
      window.history.replaceState(null, '', plainUrl())
    }
  }
  return hash
}

/**
 * The pattern to open: a long link's (after the #); on Cloudflare a short link's, which the Worker
 * puts in the page, or else the one kept from the last visit.
 */
const linkedPattern = (): { text: string; from: 'hash' | 'short' | 'kept' } | null => {
  if (location.hash.length > 1) return { text: location.hash, from: 'hash' }
  if (!SHORT_LINKS) return null
  const shared = document.getElementById('sharedPattern')?.textContent?.trim()
  if (shared) return { text: shared, from: 'short' }
  if (/^\/p\/[^/]+$/.test(location.pathname)) {
    setStatus('This shared link was not found', 'warn')
    window.history.replaceState(null, '', plainUrl())
  }
  const kept = localStorage.getItem(PATTERN_KEY)
  return kept ? { text: kept, from: 'kept' } : null
}

const tryLoadState = async () => {
  const linked = linkedPattern()
  if (!linked) return
  try {
    const state = await decodeState(linked.text)
    // a short link stays in the address until the pattern changes; a long one leaves it on Cloudflare
    if (linked.from === 'short') sharedText = await encodeState(state)
    if (SHORT_LINKS && linked.from === 'hash') window.history.replaceState(null, '', plainUrl())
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
    if (linked.from !== 'kept') setStatus(`Could not load the shared pattern: ${(e as Error).message}`, 'warn')
  }
}

const downloadDataUrl = (filename: string, url: string) => {
  const link = document.createElement('a')
  link.download = filename
  link.href = url
  link.click()
}

const onDownloadClick = () => {
  // the saved threads, not a color preview; an indexed PNG, exact
  const png = patternPng(cells, threads, width, height)
  const url = URL.createObjectURL(new Blob([png], { type: 'image/png' }))
  downloadDataUrl('pattern.png', url)
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

const onExportClick = () => downloadDataUrl('knit.jpg', knitCanvas.toDataURL('image/jpeg', 1.0))

/** A short link for a pattern, or null if it can't be made. */
/** The pattern knitted (the shader of the knit view), laid out as the link preview: a JPEG. */
const knitPreview = async (): Promise<Blob | null> => {
  const { pw, ph, x0, y0 } = previewLayout(width, height, aspect)
  const pattern = new ImageData(toRgba(cells, threads), width, height)
  const knitted = document.createElement('canvas')
  const renderer = new KnitRenderer(knitted)
  renderer.draw(pattern, pw, ph, 1)
  const out = document.createElement('canvas')
  out.width = PREVIEW_W
  out.height = PREVIEW_H
  const context = getContext(out)
  context.fillStyle = PREVIEW_BACKGROUND
  context.fillRect(0, 0, PREVIEW_W, PREVIEW_H)
  context.drawImage(knitted, x0, y0)
  renderer.dispose()
  return new Promise((resolve) => out.toBlob(resolve, 'image/jpeg', 0.9))
}

/**
 * A short link for a pattern, or null if it can't be made. A new one gets its knitted preview
 * before the link is given out, so a pasted link already shows it.
 */
const shortLink = async (hash: string): Promise<string | null> => {
  const api = `${import.meta.env.BASE_URL}api/share`
  try {
    const res = await fetch(api, { method: 'POST', body: hash })
    if (!res.ok) return null
    const { id, url, hasPreview } = (await res.json()) as { id: string; url: string; hasPreview: boolean }
    if (!hasPreview) {
      // without it the link still works, with a flat preview
      const preview = await knitPreview().catch(() => null)
      if (preview) await fetch(`${api}/${id}/preview`, { method: 'POST', body: preview }).catch(() => null)
    }
    return url
  } catch {
    return null
  }
}

const onShareClick = async () => {
  const hash = await saveStateNow()
  if (!SHORT_LINKS) {
    try {
      await navigator.clipboard.writeText(location.href)
      setStatus('Share link copied')
    } catch {
      setStatus('Could not copy the share link', 'error')
    }
    return
  }
  // unchanged since opened or shared: the address is the link. Else one is made, which takes a
  // request; Safari copies only within the click, which a ClipboardItem given the promise keeps.
  // Without a short link: the long one.
  const current = sharedText === hash ? `${location.origin}${location.pathname}` : null
  if (!current) setStatus('Making a short link…')
  const link = (current ? Promise.resolve(current) : shortLink(hash)).then((url) => ({
    url: url ?? `${location.origin}${import.meta.env.BASE_URL}#${hash}`,
    short: !!url,
  }))
  try {
    if (typeof ClipboardItem !== 'undefined' && navigator.clipboard.write)
      await navigator.clipboard.write([
        new ClipboardItem({ 'text/plain': link.then(({ url }) => new Blob([url], { type: 'text/plain' })) }),
      ])
    else await navigator.clipboard.writeText((await link).url)
    const { url, short } = await link
    if (short && !current) {
      // the address becomes the link, until the next edit
      sharedText = hash
      window.history.replaceState(null, '', `${new URL(url).pathname}${location.search}`)
    }
    setStatus(short ? 'Short link copied' : 'Share link copied (the short link could not be made)')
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
      ? link.error
        ? `<span class="warn" title="${link.error.replace(/"/g, '&quot;')}">${link.number ?? 'new'}: doesn't fit</span> · `
        : link.number !== null
          ? `<span title="The canvas is this pattern of the memory">${link.number}</span> · `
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
  editing: () => link.number,
  setEditing(n) {
    link.set(n)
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
  link.set(null)
  importedImage = null
  cells = new Uint8Array(width * height)
  showPattern()
  updateMachineInfo()
  closeThreadPicker()
  setStatus(
    `New pattern: ${width} × ${height}, ${colors} colors (${machine instanceof Brother ? 'added to the memory on your first stroke; ' : ''}undo brings the last one back)`,
  )
}

const tryConnectSerial = async () => {
  const ports = await navigator.serial.getPorts()

  // try to connect to the first non failing serial port allowed
  for (let i = 0; i < ports.length; i++) {
    try {
      await machine.connect(ports[i])
      // connected: stop trying the others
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
  picker.update()
}

// --- thread picker and yarn editor (thread-picker.ts)

const setPreview = (next: string[] | null) => {
  previewThreads = next?.some((t, i) => t !== threads[i]) ? next : null
  updateSelectedColor()
  render()
}

const picker = createThreadPicker({
  get threads() {
    return threads
  },
  get catalog() {
    return catalog
  },
  get paletteIndex() {
    return paletteIndex
  },
  get previewing() {
    return previewThreads !== null
  },
  shownThreads: () => shownThreads(),
  setPreview: (next) => setPreview(next),
  selectSlot: (slot) => changePaletteIndex(slot),
  keepThreads: (next) => {
    previewThreads = null
    if (next.some((t, i) => t !== threads[i])) {
      checkpoint()
      threads = next
      saveState()
    }
    updateSelectedColor()
    render()
  },
  addYarn: (c) => addYarn(c),
})
const closeThreadPicker = () => picker.close()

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
  const inDialog = importDialog.isOpen
  // inside the dialog it's part of the import; its Cancel takes it back
  if (!inDialog) checkpoint()
  colors = n
  paletteIndex = Math.min(paletteIndex, n - 1)
  updateColorsUI()
  if (importedImage) {
    if (inDialog) {
      importDialog.rerun(true)
      importDialog.updateStitchControls()
    } else importDialog.open(true)
  } else {
    cells = reduceColors(cells, threads, n)
    updateSelectedColor()
    render()
    saveState()
  }
}

// --- import dialog (import-dialog.ts), over the app's pattern

const importDialog = createImportDialog({
  get width() {
    return width
  },
  set width(v) {
    width = v
  },
  get height() {
    return height
  },
  set height(v) {
    height = v
  },
  get aspect() {
    return aspect
  },
  set aspect(v) {
    aspect = v
  },
  get colors() {
    return colors
  },
  set colors(v) {
    colors = v
  },
  get cells() {
    return cells
  },
  set cells(v) {
    cells = v
  },
  get threads() {
    return threads
  },
  set threads(v) {
    threads = v
  },
  get catalog() {
    return catalog
  },
  get held() {
    return importedImage
  },
  memory: () => {
    if (!(machine instanceof Brother)) return null
    // numbers run 901, 902, … with no gaps: a new one is the next after them
    let next: number | null = null
    try {
      const w = working(machine)
      next = FIRST_NUMBER + (w ? patternsIn(machine.model, w.data).length : 0)
    } catch {
      // a memory with problems: no number to promise
    }
    return { model: machine.model, next, replacing: link.number }
  },
  opened: () => {
    if (view !== 'import') setView('import')
  },
  closed: () => viewClosed('import'),
  showPattern: () => showPattern(),
  setColors: (n) => setColors(n),
  addYarn: (c) => addYarn(c),
  closeThreadPicker: () => closeThreadPicker(),
  setStatus: (m, level) => setStatus(m, level),
  drawPattern: (context, t) => drawPattern(context, t),
})

// ---- views: drawing, and full-page views over it, opened from the right toolbar ----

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

/**
 * Switch views. Leaving the import keeps it (as Done; its Cancel takes it back). The import view
 * needs a picture (held, or shown as it is): without one, it's the drawing (the import button opens
 * the file picker instead).
 */
const setView = (next: ViewId, push = true) => {
  if (next === 'import' && !importedImage && !importDialog.isOpen) next = 'draw'
  if (next === view) return
  const prev = view
  // set first: closing the old view reports back, and must not switch again
  view = next
  if (prev === 'import') {
    // left for another view: the picture is kept as a new pattern (nothing is replaced unasked)
    finishImport(true)
  }
  if (prev === 'machine') machinePage.close()
  closeThreadPicker()
  if (next === 'import' && !importDialog.isOpen) importDialog.open(false)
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
 * Done: yarns taken from the picture join the catalog (unless not `keepYarns`: the gallery's). As
 * new: the canvas leaves its pattern (kept as it was) and becomes the next number.
 */
const finishImport = (asNew = false, keepYarns = true) => {
  if (asNew) link.set(null)
  if (keepYarns && (importedImage?.settings.yarns === 'picture' || importDialog.indexed))
    threads.slice(0, colors).forEach(addYarn)
  paletteIndex = Math.min(paletteIndex, colors - 1)
  updateColorsUI()
  importDialog.close()
  showSize()
  showPattern()
}

/** Take back the import (or the change that opened the dialog). */
const cancelImport = () => {
  importDialog.close()
  const before = undoHistory.drop()
  if (before) restore(before)
  updateHistoryUI()
  setStatus('Import cancelled')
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
    if (!drag?.active) picker.open(slot)
  })
  btn.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return
    drag = { startY: e.clientY, at: slot, active: false }
    btn.setPointerCapture(e.pointerId)
    if (e.pointerType !== 'mouse')
      timer = setTimeout(() => {
        suppressClick = true
        drag = null
        picker.open(slot)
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

// --- size pane (size-pane.ts): width, height, stitch ratio and crop, one undo step

const sizePane = createSizePane({
  get width() {
    return width
  },
  get height() {
    return height
  },
  get aspect() {
    return aspect
  },
  get cells() {
    return cells
  },
  get held() {
    return importedImage
  },
  setCanvasSize: (w, h, from) => setCanvasSize(w, h, from),
  setAspect: (a) => setAspect(a),
  closeThreadPicker: () => closeThreadPicker(),
  snapshot: () => snapshot(),
  committed: (before) => {
    undoHistory.push(before)
    updateHistoryUI()
    saveState()
  },
})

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
  const mac = /Mac|iPhone|iPad/.test(navigator.userAgent)
  undoBtn.dataset.tooltip = `Undo (${mac ? '⌘Z' : 'Ctrl+Z'})`
  redoBtn.dataset.tooltip = `Redo (${mac ? '⇧⌘Z' : 'Ctrl+Shift+Z'})`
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
  // the default: a new pattern (nothing is replaced unasked)
  $('importDoneBtn').addEventListener('click', () => finishImport(true))
  $('importReplaceBtn').addEventListener('click', () => finishImport())
  $('newBtn').addEventListener('click', (e) => {
    e.stopPropagation()
    if (!sizePane.isOpen) newPattern()
  })
  $('importCancelBtn').addEventListener('click', cancelImport)
  // a stroke ends wherever the button is released
  window.addEventListener('mouseup', handleCanvasMouseUp)
  updateToolUI()
  // toolbar buttons don't keep the focus when clicked: no focus ring, and Space or Enter later
  // doesn't press the last one again (fields in the panes still take it)
  for (const bar of document.querySelectorAll<HTMLElement>('.toolbar'))
    bar.addEventListener('mousedown', (e) => {
      const t = e.target as HTMLElement
      if (t.closest('button') && !t.closest('input, select, textarea')) e.preventDefault()
    })

  document.addEventListener('click', () => {
    toggleGallery(false)
    toggleBrushMenu(false)
    toggleColorsMenu(false)
    toggleExportMenu(false)
    picker.clickOutside()
  })
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return
    if (machinePage.isOpen) {
      machinePage.close()
      return
    }
    if (importDialog.isOpen) {
      cancelImport()
      return
    }
    toggleGallery(false)
    toggleBrushMenu(false)
    toggleColorsMenu(false)
    toggleExportMenu(false)
    // first Escape leaves the yarn editor, the next one closes the picker
    if (sizePane.isOpen) sizePane.cancel()
    else picker.escape()
  })
  updateSerialBtn()

  if (navigator.serial) {
    tryConnectSerial()
  }

  updateSelectedColor()
  setCanvasSize(width, height)

  const resizeObserver = new ResizeObserver(onResize)
  resizeObserver.observe(canvas, { box: 'content-box' })

  canvas.addEventListener('mousedown', handleCanvasMouseDown, false)
  canvas.addEventListener('mouseup', handleCanvasMouseUp, false)
  canvas.addEventListener('mousemove', handleCanvasMouseMove, false)
  canvas.addEventListener('mouseenter', handleCanvasMouseEnter, false)
  canvas.addEventListener('mouseleave', handleCanvasMouseLeave, false)

  filepicker.addEventListener('change', handleFileChange)
  serialBtn.addEventListener('click', onSerialClick)
  // a picture held from the last import: back to its dialog; otherwise straight to picking one
  importViewBtn.addEventListener('click', () => (importedImage ? setView('import') : filepicker.click()))
  // an image dropped on the import view (or on the drawing) is imported
  for (const target of [importDialog.el, document.body]) {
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
      if (asking() || view !== 'draw') return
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
  // pulled: the canvas is the same pattern if the machine has it, else its first one
  for (const b of brothers) {
    b.listen((e) => {
      if (e.type !== 'pulled' || b !== machine) return
      bindCanvas()
      if (link.number === null) machinePage.showFirst(b)
    })
  }
  // a reload keeps the view (not the import: its picture isn't kept)
  setView(viewFromUrl(), false)
  writeViewUrl(false)
}

const onResize = () => {
  updateCursorSize()
  drawKnit()
}

init()

/** Show the page (hidden by the inline style) once the fonts are in, or after 1.5s at most. */
Promise.race([document.fonts.ready, new Promise((r) => setTimeout(r, 1500))]).then(() =>
  requestAnimationFrame(() => document.body.classList.add('ready')),
)
