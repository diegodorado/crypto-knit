import { KnitRenderer } from './knit-render.ts'
import { type Hsv, hexToHsv, hsvToHex } from './color.ts'
import { type GalleryImage, loadGallery } from './gallery.ts'
import { NO_VIEW } from './pipeline.ts'
import { History } from './history.ts'
import './app.sass'
import { Passap } from './machines/passap.ts'
import { Brother, BROTHER_MODELS } from './machines/brother.ts'
import type { KnitPattern, Machine, StatusLevel } from './machines/types.ts'
import { ask, asking } from './ask.ts'
import { $, clamp, getContext } from './util.ts'
import { createImportDialog } from './import-dialog.ts'
import { type Held, loadSettings, pipelineCells } from './import-image.ts'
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
  decodeState,
  encodeState,
  moveSlot,
  reduceColors,
  resample,
  toRgba,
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

let importedImage: Held | null = null

/** Show the current pattern in the app (canvas, palette, info line) and keep it. */
const showPattern = () => {
  updatePatternInfo()
  updateSelectedColor()
  render()
  saveState()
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
    importDialog.open(true)
    importDialog.detect()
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
    ? pipelineCells(importedImage, { width: w, height: h, aspect, colors }, catalog, false).cells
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
  if (sizeStart || mouseDown || asking() || view !== 'draw') return
  closeThreadPicker()
  const s = redo ? undoHistory.redo(snapshot()) : undoHistory.undo(snapshot())
  if (s) restore(s)
  updateHistoryUI()
}

// --- clear: every stitch to slot 0, after a confirmation; one undo step

const askClear = async () => {
  closeThreadPicker()
  const ok = await ask({
    title: 'Clear the canvas?',
    text: 'Every stitch goes back to the background color (slot 1). You can undo it.',
    ok: 'Clear',
  })
  if (ok) clearCanvas()
}

const clearCanvas = () => {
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
  if (!(machine instanceof Brother) || importDialog.isOpen) return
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

const onExportClick = () => downloadDataUrl('knit.jpg', knitCanvas.toDataURL('image/jpeg', 1.0))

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
  replacing: () => (machine instanceof Brother ? editing : null),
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
  presetButtons: () => presetButtons(),
  markPreset: (root) => markPreset(root),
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
 * needs a picture: without one, it's the drawing (the import button opens the file picker instead).
 */
const setView = (next: ViewId, push = true) => {
  if (next === 'import' && !importedImage) next = 'draw'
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
 * Done: yarns taken from the picture join the catalog. As new: the canvas leaves its pattern
 * (kept as it was) and becomes the next number.
 */
const finishImport = (asNew = false) => {
  if (asNew) editing = null
  if (importedImage?.settings.yarns === 'picture') threads.slice(0, colors).forEach(addYarn)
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
  const mac = /Mac|iPhone|iPad/.test(navigator.userAgent)
  undoBtn.dataset.tooltip = `Undo (${mac ? '⌘Z' : 'Ctrl+Z'})`
  redoBtn.dataset.tooltip = `Redo (${mac ? '⇧⌘Z' : 'Ctrl+Shift+Z'})`
  $('clearBtn').addEventListener('click', (e) => {
    e.stopPropagation()
    if (!sizeStart) askClear()
  })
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
      if (editing === null) machinePage.showFirst(b)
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
