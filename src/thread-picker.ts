// The thread picker: a grid of every yarn, floating left of the color toolbar, at its top.
// Hovering a color previews it (swapping with the slot that uses it, if any), clicking keeps it.

/** Catalog swatches as a color chart (grays, then by hue), then the add button. */
//
// The yarn editor, opened by [+], previews the color on the canvas while it is chosen.
import { type Hsv, hexToHsv, hsvToHex } from './color.ts'
import { normalizeColor, pickThread, sortByHue } from './pattern.ts'
import { $, clamp } from './util.ts'

/** What the picker reads and changes of the app. */
export interface PickerHost {
  readonly threads: string[]
  readonly catalog: string[]
  readonly paletteIndex: number
  /** A preview is on the canvas. */
  readonly previewing: boolean
  /** The yarns as shown: a preview while hovering or editing, else the threads. */
  shownThreads(): string[]
  /** Show these yarns on the canvas for now (null: back to the threads). */
  setPreview(next: string[] | null): void
  selectSlot(slot: number): void
  /** Knit with these yarns (one undo step if they changed). */
  keepThreads(next: string[]): void
  addYarn(color: string): void
}

export function createThreadPicker(app: PickerHost) {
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
  const paletteBtns = [0, 1, 2, 3].map((i) => $(`paletteBtn${i}`))

  const renderSwatches = () => {
    const swatches = sortByHue(app.catalog)
      .map((c) => `<button class="swatch" data-thread="${c}" style="background-color:${c}"></button>`)
      .join('')
    threadSwatches.innerHTML = `${swatches}<button class="swatch add" data-tooltip="Add a yarn"><i class="las la-plus"></i></button>`
  }

  const updateThreadPicker = () => {
    if (threadPicker.hidden) return
    const current = app.shownThreads()[app.paletteIndex]
    for (const swatch of threadSwatches.children as HTMLCollectionOf<HTMLElement>) {
      swatch.classList.toggle('selected', swatch.dataset.thread === current)
    }
  }

  const openThreadPicker = (slot: number) => {
    app.selectSlot(slot)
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
    if (app.previewing) app.setPreview(null)
  }

  const pickThreadColor = (thread: string) => {
    app.keepThreads(pickThread(app.threads, app.paletteIndex, thread))
    closeThreadPicker()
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
    app.setPreview(pickThread(app.threads, app.paletteIndex, color))
  }

  const openYarnEditor = () => {
    editingYarn = true
    editorHsv = hexToHsv(app.threads[app.paletteIndex])
    yarnEditor.hidden = false
    updateYarnEditor()
  }

  const closeYarnEditor = () => {
    if (!editingYarn) return
    editingYarn = false
    yarnEditor.hidden = true
    app.setPreview(null)
  }

  /** Add the color to the catalog and give it to the slot. */
  const confirmYarn = () => {
    const color = editorColor()
    app.addYarn(color)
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

  // ---- listeners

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
    if (thread !== null && !editingYarn) app.setPreview(pickThread(app.threads, app.paletteIndex, thread))
  })
  threadSwatches.addEventListener('mouseleave', () => {
    if (!editingYarn) app.setPreview(null)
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

  return {
    open: openThreadPicker,
    close: closeThreadPicker,
    /** Mark the slot's yarn (after the slot or its yarn changed). */
    update: updateThreadPicker,
    /** Escape: leaves the yarn editor first, then the picker. */
    escape: () => (editingYarn ? closeYarnEditor() : closeThreadPicker()),
    /** A click on the page: closes the picker, unless the press began inside it. */
    clickOutside: () => {
      if (!pointerFromPicker) closeThreadPicker()
      pointerFromPicker = false
    },
  }
}
