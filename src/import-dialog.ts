// The import dialog, both stages always in view. 1, Image: the view (zoom, pan, rotation, always
// first), then the image steps (can be turned off and reordered), each with a knob and an eye,
// beside the image before the colors. 2, Stitches: size, stitch ratio, how many colors, yarns from
// the picture or the catalog, the dithering, the outline and the cleanup, beside the final stitches. Opened by every import;
// everything in it is one undo step, which Cancel (in the app) takes back.
import {
  type Held,
  type Indexed,
  needsDetection,
  pipelineCells,
  pipelineImage,
  saveSettings,
  sourceRect,
  yarnsFor,
} from './import-image.ts'
import { hexToOklab } from './color.ts'
import { DITHER_INFO, DITHER_METHODS, type DitherMethod } from './dither.ts'
import { KnitRenderer } from './knit-render.ts'
import type { StatusLevel } from './machines/types.ts'
import {
  MAX_ASPECT,
  MAX_HEIGHT,
  MAX_WIDTH,
  MIN_ASPECT,
  MIN_SIZE,
  pickThread,
  SAME_COLOR,
  yarnMatches,
  threadsForColors,
} from './pattern.ts'
import {
  CLEANUP_KNOB,
  DITHER_STRENGTH_KNOB,
  IMAGE_STEP_INFO,
  type ImageStepId,
  isOn,
  type Knob,
  NO_VIEW,
  OUTLINE_KNOB,
  panBy,
  type PipelineSettings,
  validOrder,
  type View,
  VIEW_INFO,
  withStep,
  workSize,
} from './pipeline.ts'
import { markPreset, presetButtons } from './size-pane.ts'
import { $, clamp, getContext } from './util.ts'

/** What the dialog reads and changes of the app: the pattern on the canvas, and a few of its actions. */
export interface ImportHost {
  width: number
  height: number
  aspect: number
  colors: number
  cells: Uint8Array
  threads: string[]
  readonly catalog: string[]
  /** The picture being imported. */
  readonly held: Held | null
  /**
   * Where the picture goes: a machine memory (its model, the number a new pattern gets, and the
   * pattern on the canvas it can replace instead), or null for a machine without one.
   */
  memory(): { model: string; next: number | null; replacing: number | null } | null
  /** The dialog opened (the app shows its view) or closed by itself (back to drawing). */
  opened(): void
  closed(): void
  showPattern(): void
  setColors(n: number): void
  addYarn(color: string): void
  closeThreadPicker(): void
  setStatus(message: string, level?: StatusLevel): void
  drawPattern(context: CanvasRenderingContext2D, threads: string[]): void
}

export function createImportDialog(app: ImportHost) {
  /**
   * Redraw the pattern from the held image; a new palette (and yarns) if `repalette`. While the
   * import dialog is open only its previews change: the app shows the result on Done.
   */
  const rerunPipeline = (repalette: boolean) => {
    const held = app.held
    if (!held) return
    app.cells = pipelineCells(held, app, app.catalog, repalette).cells
    if (repalette) app.threads = yarnsFor(held, app.colors, app.catalog)
    if (importModal.hidden) app.showPattern()
    else renderImportPreview()
  }

  /** Find the person and the face once, when Background is turned on; then redraw. */
  const ensureDetection = async () => {
    const held = app.held
    if (!held || held.detection || held.detectionNote === 'loading' || !needsDetection(held.settings)) return
    held.detectionNote = 'loading'
    updateImportControls()
    app.setStatus('Finding the person… (the first time downloads ~15 MB)')
    try {
      const { detect } = await import('./portrait-detect.ts')
      const detection = await detect(held.image)
      held.detection = detection
      held.detectionNote = undefined
      app.setStatus('Person found')
    } catch (e) {
      held.detectionNote = 'could not load the models'
      app.setStatus(`Person detection: ${(e as Error).message}`, 'error')
    }
    if (app.held === held) {
      updateImportControls()
      rerunPipeline(true)
    }
  }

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

  const currentMatches = () => (app.held ? yarnMatches(app.held.colors, app.threads, app.colors) : [])

  /** Knobs that only change how the same yarns go on the stitches: no new palette. */
  const STITCH_ONLY: (keyof PipelineSettings)[] = [DITHER_STRENGTH_KNOB.key, OUTLINE_KNOB.key]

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
    ratio = app.width / (app.height * app.aspect),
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
    importPattern.width = app.width
    importPattern.height = app.height
    app.drawPattern(getContext(importPattern), app.threads)
    const ratio = app.width / (app.height * app.aspect)
    const boxH = Math.max(200, (window.innerHeight - 200) / 2)
    const cssW = Math.min(380, boxH * ratio)
    importPreview.style.width = `${cssW}px`
    importPreview.style.height = `${cssW / ratio}px`
    importKnit.draw(importPattern, cssW, cssW / ratio)
  }

  /** Both previews: the image after the previewed step (or all of them), and the final stitches. */
  const renderImportPreview = () => {
    const held = app.held
    if (!held) return
    const { rgba, W, H, box } = pipelineImage(held, app, previewStep ?? undefined)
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
    stitchLabel.textContent = `${app.width} × ${app.height} stitches, ${app.colors} colors`
    renderMatchRows()
  }

  const renderMatchRows = () => {
    const held = app.held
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
            app.catalog.includes(yarn) ? 'in your catalog' : 'added to your catalog on Done'
          }</span></li>`
        const same = distance < SAME_COLOR
        const inCatalog = app.catalog.includes(exact)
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
    const held = app.held!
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
    const held = app.held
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
    const held = app.held
    if (!held) return
    held.view = view
    updateViewRows()
    scheduleRerun(true)
  }

  /** Drag the stage 1 preview to pan, scroll on it to zoom. */
  const setupPreviewPan = () => {
    stepPreview.addEventListener('pointerdown', (e) => {
      const held = app.held
      if (!held || e.button !== 0) return
      e.preventDefault()
      stepPreview.setPointerCapture(e.pointerId)
      stepPreview.classList.add('panning')
      let last = { x: e.clientX, y: e.clientY }
      const move = (ev: PointerEvent) => {
        const held = app.held
        if (!held) return
        const rect = sourceRect(held)
        const [W, H] = held.pixelated ? [app.width, app.height] : workSize(rect.w, rect.h)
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
        const held = app.held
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
    <div class="field wrap" title="Mix two yarns stitch by stitch for the tones between them"><span class="name">Dither</span><span class="choices">${DITHER_METHODS.map(
      (m) => `<button data-dither="${m}" title="${DITHER_INFO[m].hint}">${DITHER_INFO[m].label}</button>`,
    ).join('')}</span></div>
    <div class="field" title="How much of the in-between tones the dithering makes: 0 is the nearest yarn"><span class="name">Strength</span><span class="control">${knobInput(DITHER_STRENGTH_KNOB)}</span></div>
    <div class="field" title="The darker side of edges in the darkest yarn, one stitch thick; the dithering goes around it. Higher: more edges"><span class="name">Outline</span><span class="control">${knobInput(OUTLINE_KNOB)}</span></div>
    <div class="field" title="Patches smaller than this many stitches take the color around them (off while dithering: it would erase the dither)"><span class="name">Cleanup</span><span class="control">${knobInput(CLEANUP_KNOB)}</span></div>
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
    const held = app.held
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
    const held = app.held
    if (!held) return
    for (const b of stitchControls.querySelectorAll<HTMLElement>('[data-colors]'))
      b.classList.toggle('selected', Number(b.dataset.colors) === app.colors)
    for (const b of stitchControls.querySelectorAll<HTMLElement>('[data-yarns]'))
      b.classList.toggle('selected', b.dataset.yarns === held.settings.yarns)
    const dithering = held.settings.dither !== 'off'
    for (const b of stitchControls.querySelectorAll<HTMLElement>('[data-dither]'))
      b.classList.toggle('selected', b.dataset.dither === held.settings.dither)
    updateKnob(stitchControls, CLEANUP_KNOB, held.settings, !dithering)
    if (dithering)
      stitchControls.querySelector(`[data-knob="${CLEANUP_KNOB.key}"]`)!.nextElementSibling!.textContent = 'off'
    updateKnob(stitchControls, DITHER_STRENGTH_KNOB, held.settings, dithering)
    updateKnob(stitchControls, OUTLINE_KNOB, held.settings)
    if (!held.settings.outline)
      stitchControls.querySelector(`[data-knob="${OUTLINE_KNOB.key}"]`)!.nextElementSibling!.textContent = 'off'
    for (const input of stitchControls.querySelectorAll<HTMLInputElement>('[data-size]'))
      input.value = `${input.dataset.size === 'width' ? app.width : app.height}`
    for (const input of stitchControls.querySelectorAll<HTMLInputElement>('[data-aspect]'))
      input.value = `${app.aspect}`
    markPreset(stitchControls, app.width, app.height)
  }

  /**
   * Stitch ratio changed in the dialog: the pattern is cut out of the picture at its knitted shape
   * (taller stitches, fewer rows for the same picture), so it isn't stretched once knit. The canvas
   * follows on Done.
   */
  const setImportAspect = (a: number) => {
    a = clamp(Math.round(a * 100) / 100 || app.aspect, MIN_ASPECT, MAX_ASPECT)
    if (a !== app.aspect) {
      app.aspect = a
      rerunPipeline(false)
    }
    updateStitchControls()
  }

  /** Size changed in the dialog: rerun at the new size; the canvas follows on Done. */
  const setImportSize = (w: number, h: number) => {
    w = clamp(Math.round(w) || app.width, MIN_SIZE, MAX_WIDTH)
    h = clamp(Math.round(h) || app.height, MIN_SIZE, MAX_HEIGHT)
    if (w !== app.width || h !== app.height) {
      app.width = w
      app.height = h
      rerunPipeline(false)
    }
    updateStitchControls()
  }

  const updateImportControls = () => {
    updateStepList()
    updateStitchControls()
  }

  /** Open the dialog; with `rerun`, run the pipeline first (a new palette) for its previews. */
  /** A picture that already is a pattern is shown as it would be knitted, with no knobs (see openIndexed). */
  const dialogBox = importModal.querySelector<HTMLElement>('.dialog.import')!
  let indexed = false
  let onProcess: (() => void) | null = null
  const setIndexed = (on: boolean) => {
    indexed = on
    dialogBox.classList.toggle('indexed', on)
    $('indexedNote').hidden = !on
  }

  /** Put a picture that already is a pattern on the canvas as it is (no view; the app shows it). */
  const useIndexed = (ix: Indexed) => {
    shown = ix
    // the nearest catalog yarn for each color, all different
    nearest = threadsForColors(ix.colors.map(hexToOklab), app.catalog).slice(0, ix.colors.length)
    fromCatalog = ix.colors.map(() => false)
    app.width = ix.width
    app.height = ix.height
    app.colors = ix.colors.length
    app.cells = ix.cells
    applyIndexedYarns()
  }

  /** The picture shown as a pattern, the nearest catalog yarn for each of its colors, and which slots use it. */
  let shown: Indexed | null = null
  let nearest: string[] = []
  let fromCatalog: boolean[] = []

  /** Each slot knitted in its picture color or its nearest catalog yarn, as chosen. */
  const applyIndexedYarns = () => {
    let threads = app.threads
    shown!.colors.forEach((c, slot) => (threads = pickThread(threads, slot, fromCatalog[slot] ? nearest[slot] : c)))
    app.threads = threads
  }

  /** The yarn rows: for each slot its picture color or the nearest catalog yarn, and the switch for all. */
  const renderIndexedYarns = () => {
    const ix = shown!
    const all = (v: boolean) => fromCatalog.every((f) => f === v)
    const swatch = (c: string) => `<span class="swatch" style="background-color:${c}"></span>`
    const choice = (slot: number, catalog: boolean, c: string) =>
      `<button class="yarnChoice${fromCatalog[slot] === catalog ? ' selected' : ''}" data-slot="${slot}" data-from="${
        catalog ? 'catalog' : 'picture'
      }" title="${catalog ? 'The nearest yarn in your catalog' : 'Exactly as in the picture'}">${swatch(c)}<code>${c}</code></button>`
    $('indexedYarnsFrom').innerHTML =
      `<button data-all="picture" class="${all(false) ? 'selected' : ''}" title="Each color exactly as in the picture">from the picture</button><button data-all="catalog" class="${all(true) ? 'selected' : ''}" title="The nearest yarn in your catalog for each color">from your catalog</button>`
    $('indexedYarns').innerHTML = ix.colors
      .map((c, slot) => {
        const same = nearest[slot] === c
        const note = fromCatalog[slot] || app.catalog.includes(c) ? 'in your catalog' : 'added to your catalog on Done'
        // empty cells keep the columns lined up
        return `<li><span class="slot">${slot + 1}</span>${choice(slot, false, c)}${
          same ? '<span></span><span></span>' : `<span class="arrow">or</span>${choice(slot, true, nearest[slot])}`
        }<span class="note">${note}</span></li>`
      })
      .join('')
  }

  /** A yarn choice clicked: for one slot, or all of them. */
  const chooseIndexedYarns = (e: Event) => {
    const t = e.target as HTMLElement
    const all = t.closest<HTMLElement>('[data-all]')?.dataset.all
    const one = t.closest<HTMLElement>('[data-slot]')
    if (all) fromCatalog = fromCatalog.map(() => all === 'catalog')
    else if (one) fromCatalog[Number(one.dataset.slot)] = one.dataset.from === 'catalog'
    else return
    applyIndexedYarns()
    renderIndexedYarns()
    paintKnitPreview()
  }

  /**
   * A picture that already is a pattern: it goes on the canvas as it is (its colors as yarns, the
   * most used one the background) and the view shows it knitted. Done keeps it; `process` hands it
   * to the importer instead.
   */
  const openIndexed = (ix: Indexed, process: () => void) => {
    previewStep = null
    app.closeThreadPicker()
    useIndexed(ix)
    setIndexed(true)
    onProcess = process
    importModal.hidden = false
    updateImportDone()
    app.opened()
    $('indexedSize').textContent = `${ix.width} × ${ix.height} stitches, ${ix.colors.length} colors`
    renderIndexedYarns()
    paintKnitPreview()
    stitchLabel.textContent = `${app.width} × ${app.height} stitches, ${app.colors} colors`
  }

  const openImportDialog = (rerun = false) => {
    setIndexed(false)
    previewStep = null
    app.closeThreadPicker()
    // shown first, so switching to the view doesn't open it again
    importModal.hidden = false
    updateImportDone()
    app.opened()
    if (rerun) {
      const held = app.held!
      app.cells = pipelineCells(held, app, app.catalog, true).cells
      app.threads = yarnsFor(held, app.colors, app.catalog)
    }
    buildStepList()
    buildStitchControls()
    renderImportPreview()
  }

  const closeImportDialog = () => {
    if (importModal.hidden) return
    importModal.hidden = true
    app.closed()
  }

  /** For a Brother pattern on the canvas, Done replaces it, or the picture is added as a new one. */
  /** The action row: what Done does (a new pattern in the memory, by default), and Replace when it can. */
  const updateImportDone = () => {
    const mem = app.memory()
    const n = mem?.replacing ?? null
    $('importInto').textContent = mem
      ? `Adds a new pattern to the ${mem.model} memory${n === null ? '' : `, or replaces ${n}, the one on the canvas`}.`
      : ''
    $('importDoneBtn').textContent = mem
      ? mem.next === null
        ? 'Add as new pattern'
        : `Add as ${mem.next}`
      : indexed
        ? 'Use as is'
        : 'Done'
    $('importReplaceBtn').textContent = `Replace ${n}`
    $('importReplaceBtn').hidden = n === null
  }

  let rerunFrame = 0
  /** Whether the redraw waiting for the next frame makes a new palette. */
  let pendingRepalette = false

  /** A knob moved: redraw on the next frame (a dragged slider fires faster than that). */
  const scheduleRerun = (repalette: boolean) => {
    cancelAnimationFrame(rerunFrame)
    pendingRepalette ||= repalette
    rerunFrame = requestAnimationFrame(() => {
      const again = pendingRepalette
      pendingRepalette = false
      rerunPipeline(again)
    })
  }

  /**
   * A setting changed in the dialog: keep it for next time and redraw, with a new palette unless
   * `repalette` is false (the dithering only spreads the same yarns differently, so comparing
   * methods keeps the yarns).
   */
  const changeSettings = (settings: PipelineSettings, now = false, repalette = true) => {
    const held = app.held
    if (!held) return
    held.settings = settings
    saveSettings(held)
    updateImportControls()
    if (now) {
      cancelAnimationFrame(rerunFrame)
      rerunPipeline(repalette || pendingRepalette)
      pendingRepalette = false
    } else scheduleRerun(repalette)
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
        if (app.held && order.join() !== app.held.settings.order.join())
          changeSettings({ ...app.held.settings, order }, true)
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
    app.addYarn(m.exact)
    app.threads = pickThread(app.threads, slot, m.exact)
  }

  /** A yarn picked in the dialog: only its previews change until Done. */
  const afterMatchChange = () => renderImportPreview()

  // ---- listeners

  importModal.addEventListener('click', (e) => e.stopPropagation())
  $('indexedProcessBtn').addEventListener('click', () => onProcess?.())
  $('indexedNote').addEventListener('click', chooseIndexedYarns)
  // knobs, in both stages
  importModal.addEventListener('input', (e) => {
    const input = e.target as HTMLInputElement
    const key = input.dataset.knob as keyof PipelineSettings | undefined
    if (key && app.held)
      changeSettings({ ...app.held.settings, [key]: Number(input.value) }, false, !STITCH_ONLY.includes(key))
    const viewKey = input.dataset.viewKnob as keyof View | undefined
    if (viewKey && app.held) changeView({ ...app.held.view, [viewKey]: Number(input.value) })
    if (input.dataset.aspect !== undefined && input.type === 'range') setImportAspect(Number(input.value))
  })
  stepList.addEventListener('change', (e) => {
    const input = e.target as HTMLInputElement
    const id = input.dataset.toggle as ImageStepId | undefined
    if (!id || !app.held) return
    changeSettings(withStep(app.held.settings, id, input.checked), true)
  })
  imageControls.addEventListener('click', (e) => {
    const target = e.target as HTMLElement
    // a button in a group's line: not a click on the line, which opens or closes the group
    if (target.closest('summary button')) e.preventDefault()
    const reset = target.closest<HTMLElement>('[data-reset]')?.dataset.reset as keyof View | undefined
    if (reset && app.held) changeView({ ...app.held.view, [reset]: NO_VIEW[reset] })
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
    if (input.dataset.size === 'width') setImportSize(value, app.height)
    else setImportSize(app.width, value)
  })
  stitchControls.addEventListener('click', (e) => {
    const target = e.target as HTMLElement
    if (target.closest('summary button')) e.preventDefault()
    const preset = target.closest<HTMLElement>('[data-preset]')
    if (preset) setImportSize(Number(preset.dataset.preset), Number(preset.dataset.preset))
    const count = target.closest<HTMLElement>('[data-colors]')
    if (count) app.setColors(Number(count.dataset.colors))
    const yarns = target.closest<HTMLElement>('[data-yarns]')?.dataset.yarns as 'picture' | 'catalog' | undefined
    if (yarns && app.held && yarns !== app.held.settings.yarns) changeSettings({ ...app.held.settings, yarns }, true)
    const dither = target.closest<HTMLElement>('[data-dither]')?.dataset.dither as DitherMethod | undefined
    if (dither && app.held && dither !== app.held.settings.dither)
      changeSettings({ ...app.held.settings, dither }, true, false)
  })
  matchRows.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-slot]')
    if (!b || b.disabled) return
    useExactColor(Number(b.dataset.slot))
    afterMatchChange()
  })
  matchAddAllBtn.addEventListener('click', () => {
    for (let slot = 0; slot < app.colors; slot++) useExactColor(slot)
    afterMatchChange()
  })

  return {
    el: importModal,
    get isOpen() {
      return !importModal.hidden
    },
    open: openImportDialog,
    openIndexed,
    useIndexed,
    /** Showing a picture that already is a pattern. */
    get indexed() {
      return indexed
    },
    close: closeImportDialog,
    /** Redraw from the held picture; a new palette (and yarns) if `repalette`. */
    rerun: rerunPipeline,
    /** Find the person if Background needs it. */
    detect: ensureDetection,
    updateStitchControls,
  }
}
