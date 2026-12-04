import knitShader from './knit.frag?raw'
import './app.sass'
import { Passap } from './machines/passap.ts'
import { Brother, BROTHER_MODELS } from './machines/brother.ts'
import type { KnitPattern, Machine, StatusLevel } from './machines/types.ts'
import {
  DEFAULT_THREADS,
  THREAD_COLORS,
  pickThread,
  decodeState,
  encodeState,
  indexImage,
  resample,
  toRgba,
} from './pattern.ts'

const CANVAS_SIZES = [32, 48, 64, 96, 128]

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
const downloadBtn = $('downloadBtn')
const exportBtn = $('exportBtn')
const shareBtn = $('shareBtn')
const paletteBtns = [
  $('paletteBtn0'),
  $('paletteBtn1'),
  $('paletteBtn2'),
  $('paletteBtn3'),
]
const threadPicker = $('threadPicker')
const threadSwatches = $('threadSwatches')
const canvasSizeBtn0 = $('canvasSizeBtn0')
const canvasSizeSpan = $('canvasSizeSpan')
const canvasSizeBtn1 = $('canvasSizeBtn1')
const machineBtn = $('machineBtn')
const machineMenu = $<HTMLUListElement>('machineMenu')
const statusEl = $('status')

const setStatus = (message: string, level: StatusLevel = 'info') => {
  if (level === 'debug') {
    console.debug(message)
    return
  }
  console.log(message)
  statusEl.innerText = message
  statusEl.className = level
}

const machines: Machine[] = [
  new Passap(setStatus),
  ...BROTHER_MODELS.map((model) => new Brother(setStatus, model)),
]
const findMachine = (id: string | null) => machines.find((m) => m.id === id)
let machine: Machine = findMachine(localStorage.getItem('machine')) ?? machines[0]

// the pattern: the source of truth, the canvas only shows it
let size = CANVAS_SIZES[0]
let cells = new Uint8Array(size * size)
let threads = [...DEFAULT_THREADS]

// ui state
let mouseDown = false
/** Threads shown while choosing a color in the picker; null when not previewing. */
let previewThreads: number[] | null = null
let x = 0
let y = 0
let cellWidth: number
let cellHeight: number
let paletteIndex = 0

/** Draw the pattern on a 2d context of the pattern's size. */
const drawPattern = (context: CanvasRenderingContext2D, shown = shownThreads()) => {
  const image = context.createImageData(size, size)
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

const updateCursorSize = () => {
  const { clientWidth, clientHeight, width, height } = canvas

  cellWidth = clientWidth / width
  cellHeight = clientHeight / height

  cursor.style.width = `${Math.floor(cellWidth)}px`
  cursor.style.height = `${Math.floor(cellHeight)}px`
}

const handleCanvasMouseDown = (ev: MouseEvent) => {
  moveCursor(ev)
  mouseDown = true
  paintCell()
}

const handleCanvasMouseUp = () => {
  mouseDown = false
}

/** Track the cell under the mouse; returns whether it changed. */
const moveCursor = (ev: MouseEvent) => {
  const newX = clamp(Math.floor(ev.offsetX / cellWidth), 0, size - 1)
  const newY = clamp(Math.floor(ev.offsetY / cellHeight), 0, size - 1)
  if (x === newX && y === newY) return false
  x = newX
  y = newY
  cursor.style.top = `${canvas.offsetTop + y * cellHeight}px`
  cursor.style.left = `${canvas.offsetLeft + x * cellWidth}px`
  return true
}

const handleCanvasMouseMove = (ev: MouseEvent) => {
  if (moveCursor(ev) && mouseDown) paintCell()
}

const handleCanvasMouseEnter = () => {
  cursor.style.display = 'block'
}

const handleCanvasMouseLeave = () => {
  cursor.style.display = 'none'
}

const paintCell = () => {
  const i = y * size + x
  if (cells[i] === paletteIndex) return
  cells[i] = paletteIndex
  render()
  saveState()
}

const handleFileChange = () => {
  const [file] = filepicker.files ?? []
  if (!file) return
  const url = URL.createObjectURL(file)
  const img = new Image()
  img.onload = () => {
    URL.revokeObjectURL(url)
    // scale the image to the pattern size, then reduce it to slots
    const tmp = document.createElement('canvas')
    tmp.width = tmp.height = size
    const tmpCtx = getContext(tmp)
    tmpCtx.drawImage(img, 0, 0, size, size)
    const imported = indexImage(tmpCtx.getImageData(0, 0, size, size).data, size)
    cells = imported.cells
    threads = imported.threads
    updateSelectedColor()
    render()
    saveState()
  }
  img.onerror = () => setStatus(`Could not load ${file.name}`, 'error')
  img.src = url
  // reset so picking the same file again still triggers change
  filepicker.value = ''
}

const setCanvasSize = (newSize: number) => {
  cells = resample(cells, size, newSize)
  size = newSize
  canvas.width = canvas.height = size
  canvasSizeSpan.innerText = `${size}`
  render()
  updateCursorSize()
}

// the pattern lives in the url hash, see encodeState
let saveId: ReturnType<typeof setTimeout> | undefined

const saveState = () => {
  clearTimeout(saveId)
  saveId = setTimeout(saveStateNow, 500)
}

const saveStateNow = async () => {
  clearTimeout(saveId)
  const hash = await encodeState({ size, cells, threads })
  window.history.replaceState(null, '', `#${hash}`)
}

const tryLoadState = async () => {
  if (location.hash.length < 2) return
  try {
    const state = await decodeState(location.hash, CANVAS_SIZES)
    threads = state.threads
    size = state.size
    cells = state.cells
    setCanvasSize(size)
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
  tmp.width = tmp.height = size
  drawPattern(getContext(tmp), threads)
  downloadDataUrl('pattern.png', tmp.toDataURL())
}

const onExportClick = () =>
  downloadDataUrl('knit.jpg', glslCanvas.toDataURL('image/jpeg', 1.0))

const onShareClick = async () => {
  await saveStateNow()
  const label = shareBtn.dataset.tooltip
  try {
    await navigator.clipboard.writeText(location.href)
    shareBtn.dataset.tooltip = 'Link copied!'
  } catch {
    shareBtn.dataset.tooltip = 'Could not copy the link'
  }
  setTimeout(() => (shareBtn.dataset.tooltip = label), 1500)
}

const getPattern = (): KnitPattern => ({ width: size, height: size, indexes: cells.slice() })

const updateSerialBtn = () => {
  serialBtn.dataset.tooltip = machine.connected
    ? `Send pattern to ${machine.name}`
    : `Connect ${machine.name}`
  serialBtn.classList.toggle('connected', machine.connected)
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
  machineBtn.innerText = machine.shortName
  machineBtn.dataset.tooltip = `Machine: ${machine.name}`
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
    btn.style.backgroundColor = THREAD_COLORS[shown[i]]
  })
  cursor.style.background = THREAD_COLORS[shown[paletteIndex]]
  updateThreadPicker()
}

// --- thread picker: a grid of every thread color, left of the palette slot being changed.
// Hovering a color previews it (swapping with the slot that uses it, if any), clicking keeps it.

const updateThreadPicker = () => {
  if (threadPicker.hidden) return
  const current = shownThreads()[paletteIndex]
  for (const swatch of threadSwatches.children as HTMLCollectionOf<HTMLElement>) {
    swatch.classList.toggle('selected', Number(swatch.dataset.thread) === current)
  }
}

const setPreview = (next: number[] | null) => {
  previewThreads = next && next.some((t, i) => t !== threads[i]) ? next : null
  updateSelectedColor()
  render()
}

const openThreadPicker = (slot: number) => {
  changePaletteIndex(slot)
  threadPicker.hidden = false
  threadPicker.style.top = `${paletteBtns[slot].offsetTop}px`
  paletteBtns.forEach((btn, i) => btn.classList.toggle('open', i === slot))
  updateThreadPicker()
}

const closeThreadPicker = () => {
  if (threadPicker.hidden) return
  threadPicker.hidden = true
  paletteBtns.forEach((btn) => btn.classList.remove('open'))
  if (previewThreads) setPreview(null)
}

const pickThreadColor = (thread: number) => {
  const next = pickThread(threads, paletteIndex, thread)
  previewThreads = null
  if (next.some((t, i) => t !== threads[i])) {
    threads = next
    saveState()
  }
  closeThreadPicker()
  updateSelectedColor()
  render()
}

const LONG_PRESS_MS = 500

/** Right click or long press on a palette slot opens the picker for it. */
const setupPaletteButton = (btn: HTMLElement, slot: number) => {
  let timer: ReturnType<typeof setTimeout> | undefined
  let longPressed = false
  btn.addEventListener('click', (e) => {
    if (longPressed) {
      // the click that ends a long press
      longPressed = false
      e.stopPropagation()
      return
    }
    changePaletteIndex(slot)
  })
  btn.addEventListener('contextmenu', (e) => {
    e.preventDefault()
    e.stopPropagation()
    openThreadPicker(slot)
  })
  btn.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse') return
    timer = setTimeout(() => {
      longPressed = true
      openThreadPicker(slot)
    }, LONG_PRESS_MS)
  })
  for (const type of ['pointerup', 'pointercancel', 'pointerleave'])
    btn.addEventListener(type, () => clearTimeout(timer))
}

const onDecreaseCanvasSize = () => {
  const i = CANVAS_SIZES.indexOf(size)
  if (i > 0) {
    setCanvasSize(CANVAS_SIZES[i - 1])
    saveState()
  }
}

const onIncreaseCanvasSize = () => {
  const i = CANVAS_SIZES.indexOf(size)
  if (i < CANVAS_SIZES.length - 1) {
    setCanvasSize(CANVAS_SIZES[i + 1])
    saveState()
  }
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
    toggleMachineMenu()
  })
  machineMenu.addEventListener('click', (e) => {
    e.stopPropagation()
    const li = (e.target as HTMLElement).closest('li')
    if (!li) return
    toggleMachineMenu(false)
    if (li.dataset.id !== machine.id) changeMachine(li.dataset.id!)
  })
  document.addEventListener('click', () => {
    toggleMachineMenu(false)
    closeThreadPicker()
  })
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return
    toggleMachineMenu(false)
    closeThreadPicker()
  })
  updateSerialBtn()

  if (navigator.serial) {
    tryConnectSerial()
  }

  // Load only the Fragment Shader
  glslViewer.load(knitShader)

  updateSelectedColor()
  setCanvasSize(size)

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
  downloadBtn.addEventListener('click', onDownloadClick)
  exportBtn.addEventListener('click', onExportClick)
  shareBtn.addEventListener('click', onShareClick)
  paletteBtns.forEach(setupPaletteButton)

  threadSwatches.innerHTML = THREAD_COLORS.map(
    (c, i) => `<button class="swatch" data-thread="${i}" style="background-color:${c}"></button>`
  ).join('')
  const swatchThread = (e: Event) => {
    const swatch = (e.target as HTMLElement).closest<HTMLElement>('.swatch')
    return swatch ? Number(swatch.dataset.thread) : null
  }
  threadSwatches.addEventListener('click', (e) => {
    e.stopPropagation()
    const thread = swatchThread(e)
    if (thread !== null) pickThreadColor(thread)
  })
  threadSwatches.addEventListener('mouseover', (e) => {
    const thread = swatchThread(e)
    if (thread !== null) setPreview(pickThread(threads, paletteIndex, thread))
  })
  threadSwatches.addEventListener('mouseleave', () => setPreview(null))

  canvasSizeBtn0.addEventListener('click', onDecreaseCanvasSize)
  canvasSizeBtn1.addEventListener('click', onIncreaseCanvasSize)

  window.addEventListener(
    'keydown',
    (e: KeyboardEvent) => {
      const digit = ['Digit1', 'Digit2', 'Digit3', 'Digit4'].indexOf(e.code)
      if (digit !== -1) changePaletteIndex(digit)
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
