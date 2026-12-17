// The machine page, in three sections, top to bottom:
//   Connection: the cable and the port (and what to do on an error)
//   In the machine: what it is known to have (pulled with 552, or last loaded from here); Pull
//   To send: the memory as it will be after loading (the draft: the canvas is one of its
//            patterns), each pattern marked against the machine; Load (551), then knitting
// A machine without a memory to pull (the Passap E6000) has Connection and a plain Send.
import { Brother, type BrotherEvent } from './machines/brother.ts'
import {
  bytesNeeded,
  deletePattern,
  emptyMemory,
  freeBytes,
  type MemoryPattern,
  numberAfterDelete,
  patternsIn,
  replacePattern,
} from './machines/brother/compose.ts'
import { hasUnloadedChanges, saveDraft, syncToDraft, working } from './machines/brother/draft.ts'
import { patternKey } from './machines/brother/library.ts'
import { ask } from './ask.ts'
import { escapeHtml as esc, fileStamp } from './util.ts'
import { discErrorsHtml } from './machines/brother/errors.ts'
import { inspectMemory, type Inspection, type StoredPattern } from './machines/brother/inspect.ts'
import { fromSlots } from './machines/brother/pattern.ts'
import type { KnitPattern, Machine } from './machines/types.ts'
import { DEFAULT_ASPECT, DEFAULT_THREADS, SLOTS, toRgba, validSize } from './pattern.ts'

export interface EditorPattern {
  width: number
  height: number
  cells: Uint8Array
  threads: string[]
  colors: number
  aspect: number
}

export interface MachinePageOptions {
  modal: HTMLElement
  machines: Machine[]
  /** The pattern on the canvas (with its yarns and stitch ratio). */
  getPattern(): KnitPattern
  /** Ask for a serial port and connect the machine to it; false if none was picked. */
  connect(machine: Machine): Promise<boolean>
  /** The number the canvas is in the memory draft, or null if it isn't in it. */
  editing(): number | null
  setEditing(n: number | null): void
  /** Put the canvas's latest change into the draft now (it's otherwise a moment later). */
  flush(): void
  /** Put a stored pattern on the canvas, as that number; `stay` keeps this page open. */
  openInEditor(p: EditorPattern, label: string, number: number, stay?: boolean): void
  /** Connection or memory changed: the toolbar and status bar follow. */
  changed(): void
  /** Called once it closes (Done, Escape, or the app switching views). */
  closed?(): void
}

interface LinkState {
  /** The machine saving to us (552): sectors so far. */
  pull: { sent: number; total: number }
  /** Served for the machine to load (551): the memory (1 track) or the canvas alone (n tracks). */
  load: { tracks: number; track: number; sent: number; total: number; loaded: number[]; alone: boolean } | null
  /** The machine sent a command since the load was ready. */
  talking: boolean
  /** No word from the machine a while after the load was ready. */
  quiet: boolean
  lastCommand: string
  error: string | null
  busy: boolean
  /** The canvas's last change didn't fit in its pattern. */
  syncError: string | null
}

/** After this long with no word from the machine, suggest checking the cable. */
const QUIET_HINT_MS = 15000
const PREVIEW_W = 200
const PREVIEW_H = 180
const ROW_PREVIEW = 48

const keys = (ks: string[]) => `<span class="keys">${ks.map((k) => `<kbd>${esc(k)}</kbd>`).join('')}</span>`
const when = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
const kb = (bytes: number) => (bytes < 1024 ? `${bytes} bytes` : `${(bytes / 1024).toFixed(1)} KB`)
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`
const progressBar = (sent: number, total: number) =>
  `<div class="progress"><span style="width:${total ? (100 * sent) / total : 0}%"></span></div>`

/** The slots and yarns to show a stored pattern with: the remembered ones, else the defaults. */
function picture(p: StoredPattern, machine: Brother) {
  const colors = p.slots ? p.colors : 2
  const found = machine.library.metaFor(p)
  const meta = found && found.colors === colors ? found : undefined
  return {
    meta,
    colors,
    cells: p.slots ?? Uint8Array.from(p.stitches),
    height: p.slots ? p.height / p.colors : p.height,
    threads: meta ? meta.threads : DEFAULT_THREADS.slice(0, colors),
    aspect: meta?.aspect ?? DEFAULT_ASPECT,
  }
}

export function createMachinePage(o: MachinePageOptions) {
  const body = o.modal.querySelector<HTMLElement>('#machineBody')!
  const closeBtn = o.modal.querySelector<HTMLButtonElement>('#machineCloseBtn')!

  let machine: Machine | null = null
  /** The error list stays open across redraws. */
  let errorsOpen = false
  let quietTimer = 0
  const openPattern = (p: StoredPattern, b: Brother, stay = false) => {
    const pic = picture(p, b)
    // the editor has 4 slots: the pattern's yarns, then defaults it doesn't use
    const threads = [...pic.threads, ...DEFAULT_THREADS.filter((t) => !pic.threads.includes(t))].slice(0, SLOTS)
    o.openInEditor(
      {
        width: p.width,
        height: pic.height,
        cells: Uint8Array.from(pic.cells),
        threads,
        colors: pic.colors,
        aspect: pic.aspect,
      },
      `pattern ${p.number} from the ${b.model} memory`,
      p.number,
      stay,
    )
  }

  /**
   * Put the memory's first pattern on the canvas (it always shows one of them), staying here; an
   * empty memory leaves the canvas as it is, to be added on its next stroke.
   */
  const showFirst = (b: Brother) => {
    const w = working(b)
    const first = w ? inspectMemory(b.model, w.data).patterns.find((p) => p.stitches.length) : undefined
    if (first && validSize(first.width, picture(first, b).height)) openPattern(first, b, true)
    else o.setEditing(null)
  }

  /** The memories shown, for the previews and actions: the machine's and the one to send. */
  let shown: { machine: Inspection | null; send: Inspection | null } = { machine: null, send: null }

  const links = new Map<string, LinkState>()
  const link = (m: Machine) => {
    if (!links.has(m.id))
      links.set(m.id, {
        pull: { sent: 0, total: 0 },
        load: null,
        talking: false,
        quiet: false,
        lastCommand: '',
        error: null,
        busy: false,
        syncError: null,
      })
    return links.get(m.id)!
  }

  const startQuietTimer = (s: LinkState) => {
    clearTimeout(quietTimer)
    s.quiet = false
    quietTimer = window.setTimeout(() => {
      s.quiet = true
      refresh()
    }, QUIET_HINT_MS)
  }

  const onEvent = (m: Brother, e: BrotherEvent) => {
    const s = link(m)
    switch (e.type) {
      case 'connected':
        s.error = null
        break
      case 'disconnected':
        m.cancelPull()
        s.load = null
        s.talking = false
        break
      case 'pulling':
        s.pull = { sent: 0, total: 0 }
        s.load = null
        s.error = null
        break
      case 'receiving':
        s.pull = { sent: e.sent, total: e.total }
        break
      case 'memoryReady':
      case 'ready': {
        const tracks = e.type === 'ready' ? e.tracks : 1
        s.load = { tracks, track: 1, sent: 0, total: 0, loaded: [], alone: e.type === 'ready' }
        s.talking = false
        s.error = null
        startQuietTimer(s)
        break
      }
      case 'command':
        s.lastCommand = e.command
        if (s.load && e.command !== '\\r') s.talking = true
        break
      case 'progress':
        if (s.load) Object.assign(s.load, { track: e.track, sent: e.sent, total: e.total })
        s.error = null
        break
      case 'loaded':
        if (s.load && !s.load.loaded.includes(e.track)) s.load.loaded.push(e.track)
        break
      case 'wrongModel':
        s.load = null
        s.error = `The machine answered like a different model than the ${m.model}. Pick the right one above, then load again.`
        break
      case 'error':
        s.error = e.message
        break
    }
    if (m === machine) refresh()
  }
  for (const m of o.machines) if (m instanceof Brother) m.listen((e) => onEvent(m, e))

  // ---- rendering ----

  const refresh = () => {
    if (machine && !o.modal.hidden) render()
  }

  const render = () => {
    const m = machine!
    if (!(m instanceof Brother)) {
      body.innerHTML = connectionSection(m) + plainSendSection(m)
      return
    }
    const known = m.library.memory()
    const w = working(m)
    shown = {
      machine: known ? inspectMemory(m.model, known.data) : null,
      send: w ? inspectMemory(m.model, w.data) : null,
    }
    body.innerHTML = connectionSection(m) + machineSection(m) + sendSection(m)
    body.querySelectorAll<HTMLCanvasElement>('canvas[data-pattern]').forEach((c) => drawPreview(c, m))
    const details = body.querySelector<HTMLDetailsElement>('details.discErrors')
    if (details) details.open = errorsOpen
  }

  // 1. Connection

  const connectionSection = (m: Machine) => {
    const s = link(m)
    const brother = m instanceof Brother ? m : null
    let html: string
    if (!navigator.serial) {
      html = `<p class="warn">Connecting needs Web Serial: open this page in Chrome or Edge on a computer.</p>`
    } else if (m.connected) {
      html = `<div class="do"><span class="ok">✓ Connected</span><button data-act="disconnect" ${s.busy ? 'disabled' : ''}>Disconnect</button></div>
        ${brother?.guide.before ? `<p class="note">Machine on. ${esc(brother.guide.before.text)} ${brother.guide.before.keys ? keys(brother.guide.before.keys) : ''}</p>` : ''}`
    } else if (brother) {
      html = `<ol class="guide steps">
          <li class="current"><p>Turn the knitting machine <b>off</b>. Plug the cable into its floppy-drive socket, ${esc(brother.guide.socket)}: key to the notch, centered over the 8 pins.</p></li>
          <li class="current"><p>Plug the USB end into this computer and choose its port.</p>
            <div class="do"><button data-act="port" class="primary" ${s.busy ? 'disabled' : ''}>Choose port</button></div></li>
          <li class="todo"><p>Then turn the knitting machine <b>on</b>.</p></li>
        </ol>`
    } else {
      html = `<p>Plug the cable in, then choose its port.</p>
        <div class="do"><button data-act="port" class="primary" ${s.busy ? 'disabled' : ''}>Choose port</button></div>`
    }
    const trouble = brother
      ? `${discErrorsHtml()}<p class="note">Unplug the cable from the machine only with the machine off.</p>${
          m.connected && s.lastCommand
            ? `<p class="note trace">Last from the machine: <code>${esc(s.lastCommand)}</code></p>`
            : ''
        }`
      : ''
    return `<section class="pageSection">
      <h3>Connection</h3>
      ${html}
      ${s.error ? `<p class="error">${esc(s.error)}</p>` : ''}
      ${trouble}
    </section>`
  }

  // 2. In the machine

  const machineSection = (m: Brother) => {
    const s = link(m)
    const g = m.guide
    const known = m.library.memory()
    const r = shown.machine
    let pull: string
    if (m.isPulling) {
      const how = g.save
        ? `On the machine, type ${keys(g.save.keys)}. It shows the track number it will save to; press ${keys(g.save.confirm)}.`
        : esc(g.saveText!)
      pull = `<div class="task"><p>${how}</p>
        ${s.pull.total ? `${progressBar(s.pull.sent, s.pull.total)}<span class="ok">${s.pull.sent} of ${s.pull.total} sectors</span>` : `<p class="note">Waiting for the machine (a full memory takes about 35 seconds)…</p>`}
        <div class="do"><button data-act="cancelPull">Cancel</button></div></div>`
    } else {
      // not while a load is under way (the machine is busy with it); a finished one doesn't count
      const loading = s.load !== null && s.load.loaded.length < s.load.tracks
      pull = `<div class="do"><button data-act="pull" ${m.connected && !loading ? '' : 'disabled'} title="${m.connected ? 'The machine sends its whole memory (nothing in it changes); it replaces what is shown here, changes included' : 'Connect first'}">Pull from machine</button>
        ${known ? `<button data-act="downloadMachine" class="quiet">Download .dat</button>` : ''}</div>`
    }
    const asOf = known
      ? `<p>As of ${esc(when(known.at))}, ${known.source === 'pulled' ? 'pulled from the machine' : 'loaded from here'}. Changes made on the machine since don't show.</p>`
      : `<p>Nothing known yet: pull to see what's in the machine.</p>`
    const rows = r
      ? r.patterns.length
        ? `<ul class="memRows">${r.patterns.map((p, i) => row(m, p, i)).join('')}</ul>`
        : `<p class="note">No patterns of yours (901 and up).</p>`
      : ''
    const problems = r ? r.problems.length + r.patterns.reduce((n, p) => n + p.problems.length, 0) : 0
    return `<section class="pageSection">
      <h3>In the machine</h3>
      ${asOf}
      ${rows}
      ${problems ? `<p class="error">✗ ${plural(problems, 'problem')} in this memory${r!.problems.length ? `: ${esc(r!.problems.join('; '))}` : ''}</p>` : ''}
      ${pull}
    </section>`
  }

  /** One pattern in the machine, compact. */
  const row = (m: Brother, p: StoredPattern, i: number) => {
    const pic = picture(p, m)
    return `<li><canvas data-pattern="${i}" data-src="machine" data-size="${ROW_PREVIEW}"></canvas>
      <b>${p.number}</b> <span>${p.width} × ${pic.height} · ${plural(pic.colors, 'color')}</span></li>`
  }

  // 3. To send

  const sendSection = (m: Brother) => {
    const w = working(m)
    const r = shown.send
    const unloaded = hasUnloadedChanges(m)
    const state = !w
      ? `<p>An empty memory: the canvas is added to it as you draw. Loading it replaces what the machine has.</p>`
      : unloaded
        ? `<p class="changed"><b>Changed here</b> ${esc(when(w.at))}: ${esc(diffText())}. Load to send it.</p>
           <div class="do"><button data-act="discard" class="quiet">Discard changes</button></div>`
        : `<p class="ok">Same as the machine.</p>`
    const cards = r ? r.patterns.map((p, i) => card(m, p, i)).join('') : ''
    // free for patterns added here: past the table and the yarns kept in memory
    const free = w ? freeBytes(m.model, w.data) : 0
    const used = r ? r.size - 288 - free : 0
    const problems = r ? r.problems.length + r.patterns.reduce((n, p) => n + p.problems.length, 0) : 0
    const summary = r
      ? `<p class="note">${plural(r.patterns.length, 'pattern')} · ${kb(used)} used, ${kb(free)} free${r.variations.length ? ` · ${esc(r.variations.join(', '))}` : ''}</p>
         ${progressBar(used, r.size - 288)}
         ${problems ? `<p class="error">✗ ${plural(problems, 'problem')}: fix or delete before loading${r.problems.length ? ` (${esc(r.problems.join('; '))})` : ''}</p>` : ''}`
      : ''
    return `<section class="pageSection">
      <h3>To send</h3>
      ${state}
      ${loadBlock(m, w !== null && !problems, unloaded)}
      ${summary}
      ${canvasLine(m, r)}
      ${cards ? `<ul class="memPatterns">${cards}</ul>` : ''}
    </section>`
  }

  /** What the draft changes against the machine: new, changed, removed pattern numbers. */
  const diffText = () => {
    const before = new Map((shown.machine?.patterns ?? []).map((p) => [p.number, patternKey(p)]))
    const after = new Map((shown.send?.patterns ?? []).map((p) => [p.number, patternKey(p)]))
    const added = [...after.keys()].filter((n) => !before.has(n))
    const changed = [...after.keys()].filter((n) => before.has(n) && before.get(n) !== after.get(n))
    const removed = [...before.keys()].filter((n) => !after.has(n))
    const parts = [
      added.length ? `new ${added.join(', ')}` : '',
      changed.length ? `changed ${changed.join(', ')}` : '',
      removed.length ? `removed ${removed.join(', ')}` : '',
    ].filter(Boolean)
    // same stitches: the yarns noted with them (or the machine's own selection) differ
    return parts.join(', ') || 'yarns'
  }

  /** The canvas: which number it is, or that it isn't in this memory yet. */
  const canvasLine = (m: Brother, r: Inspection | null) => {
    const kp = o.getPattern()
    const pattern = fromSlots(kp.width, kp.height, kp.indexes, kp.colors)
    const n = o.editing()
    const s = link(m)
    const needed = bytesNeeded(pattern, m.model)
    const size = `${kp.width} × ${kp.height}, ${plural(kp.colors, 'color')}, ${kb(needed)}`
    // on the canvas: its card says so
    if (n !== null && r?.patterns.some((p) => p.number === n)) {
      return s.syncError
        ? `<p class="warn">The canvas's last change doesn't fit, so ${n} keeps the one before: ${esc(s.syncError)}</p>`
        : ''
    }
    const free = freeBytes(m.model, working(m)?.data ?? emptyMemory(m.model))
    const fits = needed <= free && pattern.height <= 999
    const used = new Set(r?.patterns.map((p) => p.number) ?? [])
    let next = 901
    while (used.has(next)) next++
    return `<div class="do canvasLine"><p>The canvas (${size}) isn't in it yet.</p>
      <button data-act="add" ${fits ? '' : 'disabled'}>Add as ${next}</button>
      ${fits ? '' : `<span class="warn">doesn't fit: ${pattern.height > 999 ? `${pattern.height} knitted rows, the machine takes 999` : `needs ${kb(needed)}, ${kb(free)} free`}</span>`}</div>
      ${fits ? '' : `<p class="note">Too big for the memory: <button data-act="sendAlone" class="quiet" ${m.connected ? '' : 'disabled'}>send the canvas alone</button> instead, over as many tracks as it needs (it replaces every pattern in the machine).</p>`}`
  }

  /** A pattern as it will be in the machine, with what can be done with it. */
  const card = (m: Brother, p: StoredPattern, i: number) => {
    if (!p.stitches.length) {
      return `<li class="memPattern"><div class="info"><h3>${p.number}</h3>${p.problems.map((x) => `<p class="error">✗ ${esc(x)}</p>`).join('')}
        <div class="do"><button data-act="delete" data-number="${p.number}">Delete</button></div></div></li>`
    }
    const pic = picture(p, m)
    const yarns = pic.meta
      ? `<p class="yarns">${pic.threads.map((t) => `<span class="swatch" style="background:${t}" title="${t}"></span>`).join('')} yarns as sent ${esc(when(pic.meta.sentAt))}</p>`
      : `<p class="note">Yarns unknown (not sent from this browser): default colors.</p>`
    const canOpen = validSize(p.width, pic.height)
    const onCanvas = p.number === o.editing()
    const inMachine = shown.machine?.patterns.find((q) => q.number === p.number)
    const state = !inMachine ? 'new' : patternKey(inMachine) === patternKey(p) ? '' : 'changed'
    const badges = [
      onCanvas ? `<span class="badge canvas">on the canvas</span>` : '',
      state ? `<span class="badge new" title="Load to send it">${state}</span>` : '',
    ].join('')
    return `<li class="memPattern${onCanvas ? ' onCanvas' : ''}">
      <canvas data-pattern="${i}" data-src="send" ${canOpen ? `data-act-open="${i}" title="Edit it on the canvas"` : ''}></canvas>
      <div class="info">
        <h3>${p.number} ${badges}</h3>
        <p>${p.width} stitches × ${pic.height} rows · ${pic.colors > 2 ? `${pic.colors} colors, double bed (${p.height} knitted rows)` : '2 colors, single bed'}</p>
        ${yarns}
        ${p.problems.map((x) => `<p class="error">✗ ${esc(x)}</p>`).join('')}
        ${p.warnings.map((x) => `<p class="note">! ${esc(x)}</p>`).join('')}
        <div class="do">
          <button data-act="open" data-pattern="${i}" ${canOpen ? '' : `disabled title="The editor takes 8 to 200 stitches by 8 to 400 rows"`}>Edit</button>
          <button data-act="delete" data-number="${p.number}">Delete</button>
          ${state === 'changed' ? `<button data-act="restore" data-number="${p.number}" class="quiet" title="Back to what the machine has">Restore</button>` : ''}
        </div>
      </div></li>`
  }

  /** Load: the button, then the keys on the machine and its progress, then knitting. */
  const loadBlock = (m: Brother, canLoad: boolean, unloaded: boolean) => {
    const s = link(m)
    const g = m.guide
    const loadKeys = (n: number) => (g.load ? keys(g.load(n)) : esc(g.loadText!.replace('page 1', `page ${n}`)))
    const l = s.load
    if (!l) {
      return `<div class="do loadLine"><button data-act="load" class="${unloaded ? 'primary' : ''}" ${canLoad && m.connected && !m.isPulling ? '' : 'disabled'}>Load into machine</button>
        <span class="note">${m.connected ? (unloaded ? 'sends the patterns above' : 'sends them again') : 'connect first'}</span>
        ${working(m) ? `<button data-act="downloadSend" class="quiet left">Download .dat</button>` : ''}</div>`
    }
    const first = l.loaded.includes(1)
    const all = l.loaded.length >= l.tracks
    // what gets knitted: the canvas sent alone, else the memory's first pattern (the selected one)
    const knitting = l.alone ? null : shown.send?.patterns.find((p) => p.stitches.length)
    const colors = l.alone ? o.getPattern().colors : knitting ? (knitting.slots ? knitting.colors : 2) : 2
    const kg = g.knit?.(colors)
    const list = (items: string[]) => `<ol class="knitSteps">${items.map((x) => `<li>${esc(x)}</li>`).join('')}</ol>`
    const knitStep = kg
      ? `<p>${knitting ? `Pattern ${knitting.number}` : 'The pattern'} is set up on selector 2, centered on the needle bed, from row 1. <b>${esc(kg.title)}</b>:</p>
         ${list(kg.steps)}
         ${kg.notes.map((x) => `<p class="note">${esc(x)}</p>`).join('')}
         ${l.alone ? '' : `<p class="note">To knit another pattern, pick its number on the machine as usual.</p>`}`
      : `<p>${esc(g.select?.text ?? 'Knit as usual.')} ${g.select?.keys ? keys(g.select.keys) : ''}</p>${
          colors > 2 && g.doubleLength ? `<p class="note">${esc(g.doubleLength)}</p>` : ''
        }`
    const steps: { done: boolean; html: string }[] = [
      {
        done: true,
        html: `<p>${l.alone ? `The canvas alone is ready: ${plural(l.tracks, 'track')}, checked.` : 'Ready to load, checked.'}</p>`,
      },
      {
        done: s.talking || first,
        html: `${kg ? `<p class="before">Before, at the machine: ${kg.before.map(esc).join(' ')}</p>` : ''}<p>On the machine, type ${loadKeys(1)}</p>${g.loadNote ? `<p class="note">${esc(g.loadNote)}</p>` : ''}${
          !s.talking && !first && s.quiet
            ? `<p class="warn">Nothing from the machine yet. Check that it is on, the cable is in all the way, and type the command again.</p>`
            : ''
        }`,
      },
      {
        done: first,
        html: `<p>Wait while it loads (${esc(g.loadTime)}): it beeps, READY lights and the display shows 1.</p>${
          l.total && l.track === 1 && !first
            ? `${progressBar(l.sent, l.total)}<span class="ok">${l.sent} of ${l.total} sectors</span>`
            : ''
        }${first ? `<span class="ok">Loaded</span>` : ''}`,
      },
      {
        done: false,
        html: `${knitStep}${l.tracks > 1 ? nextTracks(l, loadKeys) : ''}`,
      },
    ]
    const current = steps.findIndex((st) => !st.done)
    return `<div class="task"><ol class="guide">${steps
      .map((st, i) => `<li class="${st.done ? 'done' : i === current ? 'current' : 'todo'}">${st.html}</li>`)
      .join('')}</ol>
      <div class="do"><button data-act="stopLoad">${all ? 'Close' : 'Cancel'}</button></div></div>`
  }

  const nextTracks = (l: NonNullable<LinkState['load']>, loadKeys: (n: number) => string) => {
    const rows = []
    for (let t = 2; t <= l.tracks; t++) {
      const state = l.loaded.includes(t)
        ? `<span class="ok">loaded</span>`
        : l.track === t && l.total
          ? `<span class="ok">${l.sent} of ${l.total}</span>`
          : ''
      rows.push(`<li>Track ${t}: ${loadKeys(t)} ${state}</li>`)
    }
    return `<p class="note">This pattern has ${l.tracks} tracks; track 1 is its bottom. When the machine beeps near the end of a track, knit the next-to-last row, stop, and load the next track before knitting the last row. Keep this computer awake.</p>
      <ul class="tracks">${rows.join('')}</ul>`
  }

  // a machine with no memory to show: send the canvas
  const plainSendSection = (m: Machine) => {
    const s = link(m)
    const p = o.getPattern()
    return `<section class="pageSection">
      <h3>To send</h3>
      <p>The canvas: ${p.width} × ${p.height}, ${plural(p.colors, 'color')}.</p>
      <div class="do"><button data-act="sendPlain" class="${m.connected ? 'primary' : ''}" ${m.connected && !s.busy ? '' : 'disabled'}>Send pattern</button>
      ${m.connected ? '' : '<span class="note">connect first</span>'}</div>
    </section>`
  }

  const drawPreview = (c: HTMLCanvasElement, m: Brother) => {
    const r = c.dataset.src === 'machine' ? shown.machine : shown.send
    const p = r!.patterns[Number(c.dataset.pattern)]
    if (!p?.stitches.length) return
    const pic = picture(p, m)
    c.width = p.width
    c.height = pic.height
    const ctx = c.getContext('2d')!
    const img = ctx.createImageData(p.width, pic.height)
    toRgba(pic.cells, pic.threads, img.data)
    ctx.putImageData(img, 0, 0)
    // each stitch drawn `aspect` times taller than wide, as on the canvas
    const maxW = c.dataset.size ? Number(c.dataset.size) : PREVIEW_W
    const maxH = c.dataset.size ? Number(c.dataset.size) : PREVIEW_H
    const tall = pic.height * pic.aspect
    const w = Math.min(maxW, (maxH * p.width) / tall)
    c.style.width = `${w}px`
    c.style.height = `${(w * tall) / p.width}px`
  }

  // ---- actions ----

  const download = (name: string, data: BlobPart, type: string) => {
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob([data], { type }))
    a.download = name
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 1000)
  }

  const act = async (what: string, btn: HTMLElement) => {
    const m = machine!
    const s = link(m)
    const b = m instanceof Brother ? m : null
    const w = b && working(b)
    const number = Number(btn.dataset.number)
    s.error = null
    try {
      switch (what) {
        case 'port':
          s.busy = true
          render()
          await o.connect(m)
          break
        case 'disconnect':
          s.busy = true
          render()
          await m.disconnect()
          break
        case 'sendPlain':
          s.busy = true
          render()
          await m.send(o.getPattern())
          break
        case 'pull':
          // what the machine has is the truth: the pull replaces any changes made here
          b!.pull()
          break
        case 'cancelPull':
          b!.cancelPull()
          break
        case 'load': {
          o.flush()
          const now = working(b!)
          // the yarns go along, noted in the memory (a memory pulled without them gets them here)
          if (now) b!.loadMemory(saveDraft(b!, now.data))
          break
        }
        case 'sendAlone':
          await b!.send(o.getPattern())
          break
        case 'stopLoad':
          s.load = null
          break
        case 'discard': {
          if (
            !(await ask({
              title: 'Discard the changes?',
              text: 'The memory goes back to what the machine has, and so does the canvas.',
              ok: 'Discard',
            }))
          )
            break
          // the canvas's latest strokes go into the draft first, so none lands after the discard
          o.flush()
          b!.library.clearDraft()
          // the canvas follows: its pattern as the machine has it, or unbound if it was new here
          const n = o.editing()
          const p = n === null ? undefined : shown.machine?.patterns.find((q) => q.number === n)
          if (p) openPattern(p, b!, true)
          else showFirst(b!)
          break
        }
        case 'restore': {
          const p = shown.machine?.patterns.find((q) => q.number === number)
          if (!p) break
          if (
            !(await ask({
              title: `Restore pattern ${number}?`,
              text: 'It goes back to what the machine has; the changes made to it here are lost.',
              ok: 'Restore',
            }))
          )
            break
          // the canvas's latest strokes go into the draft first, so none lands after the restore
          o.flush()
          const data = replacePattern(b!.model, working(b!)!.data, number, p).data
          // nothing else changed: no draft at all, as after Discard
          const key = (ps: MemoryPattern[]) => ps.map((q) => `${q.number}:${patternKey(q)}`).join()
          if (key(patternsIn(b!.model, data)) === key(shown.machine!.patterns)) b!.library.clearDraft()
          else saveDraft(b!, data)
          // the canvas showing it follows
          if (o.editing() === number) openPattern(p, b!, true)
          break
        }
        case 'add': {
          const r = syncToDraft(b!, o.getPattern(), null)
          if (r.error) throw new Error(r.error)
          o.setEditing(r.number)
          break
        }
        case 'delete':
          if (
            !(await ask({
              title: `Delete pattern ${number}?`,
              text: 'It leaves the machine on the next load; the patterns after it move down a number.',
              ok: 'Delete',
            }))
          )
            break
          {
            // the canvas follows its pattern to its new number; if its own is gone, the first
            const was = o.editing()
            o.setEditing(was === null ? null : numberAfterDelete(was, number))
            saveDraft(b!, deletePattern(b!.model, w!.data, number).data)
            if (was === number) showFirst(b!)
          }
          break
        case 'open': {
          const p = shown.send!.patterns[Number(btn.dataset.pattern)]
          // already on the canvas: just go draw it
          if (p.number === o.editing()) close()
          else openPattern(p, b!)
          return
        }
        case 'downloadMachine': {
          const known = b!.library.memory()
          if (known)
            download(
              `${b!.model.toLowerCase()}-memory-${fileStamp(known.at)}.dat`,
              known.data,
              'application/octet-stream',
            )
          break
        }
        case 'downloadSend':
          if (w)
            download(
              `${b!.model.toLowerCase()}-memory-${w.draft ? 'draft-' : ''}${fileStamp(w.at)}.dat`,
              w.data,
              'application/octet-stream',
            )
          break
      }
    } catch (e) {
      if (!(e instanceof DOMException && e.name === 'NotFoundError'))
        s.error = e instanceof Error ? e.message : String(e)
    } finally {
      s.busy = false
      o.changed()
      refresh()
    }
  }

  body.addEventListener('click', (e) => {
    const preview = (e.target as HTMLElement).closest<HTMLCanvasElement>('canvas[data-act-open]')
    if (preview) {
      act('open', preview)
      return
    }
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-act]')
    if (btn && !btn.disabled) act(btn.dataset.act!, btn)
  })
  // toggle doesn't bubble: listen on the way down
  body.addEventListener(
    'toggle',
    (e) => {
      if ((e.target as HTMLElement).matches('details.discErrors')) errorsOpen = (e.target as HTMLDetailsElement).open
    },
    true,
  )
  closeBtn.addEventListener('click', () => close())

  const open = (m: Machine) => {
    machine = m
    o.modal.hidden = false
    render()
  }

  /** Closing does not stop a pull or a load: the machine may already be at it. */
  const close = () => {
    if (o.modal.hidden) return
    o.modal.hidden = true
    machine = null
    o.closed?.()
  }

  /** The app synced the canvas into the draft (or couldn't). */
  const synced = (m: Machine, error: string | null) => {
    link(m).syncError = error
    if (m === machine) refresh()
  }

  return {
    open,
    close,
    refresh,
    synced,
    showFirst,
    get isOpen() {
      return !o.modal.hidden
    },
  }
}
