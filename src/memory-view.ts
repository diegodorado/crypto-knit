// What is in the knitting machine's memory: pull it (the machine saves to us with 552), then each
// pattern previewed with the yarns it was sent with, checked, and ready to open in the editor.
import type { Brother, BrotherEvent } from './machines/brother.ts'
import { asciiArt, inspectMemory, type StoredPattern } from './machines/brother/inspect.ts'
import type { SavedMemory } from './machines/brother/library.ts'
import { discErrorsHtml } from './machines/brother/errors.ts'
import { DEFAULT_THREADS, DEFAULT_ASPECT, SLOTS, toRgba, validSize } from './pattern.ts'

export interface EditorPattern {
  width: number
  height: number
  cells: Uint8Array
  threads: string[]
  colors: number
  aspect: number
}

export interface MemoryViewOptions {
  modal: HTMLElement
  machines: Brother[]
  connect(machine: Brother): Promise<boolean>
  openInEditor(p: EditorPattern, label: string): void
  changed(): void
}

interface PullState {
  sent: number
  total: number
  error: string | null
  busy: boolean
}

const PREVIEW_W = 220
const PREVIEW_H = 200

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`)
const keys = (ks: string[]) => `<span class="keys">${ks.map((k) => `<kbd>${esc(k)}</kbd>`).join('')}</span>`
const when = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

/** The slots and yarns to show a stored pattern with: the remembered ones, else the defaults. */
function picture(p: StoredPattern, machine: Brother) {
  const meta = machine.library.metaFor(p)
  const colors = p.slots ? p.colors : 2
  const cells = p.slots ?? Uint8Array.from(p.stitches)
  const height = p.slots ? p.height / p.colors : p.height
  const threads = meta && meta.colors === colors ? meta.threads : DEFAULT_THREADS.slice(0, colors)
  return { meta: meta && meta.colors === colors ? meta : undefined, colors, cells, height, threads, aspect: meta?.aspect ?? DEFAULT_ASPECT }
}

export function createMemoryView(o: MemoryViewOptions) {
  const title = o.modal.querySelector<HTMLElement>('#memoryTitle')!
  const body = o.modal.querySelector<HTMLElement>('#memoryBody')!
  const downloadBtn = o.modal.querySelector<HTMLButtonElement>('#memoryDownloadBtn')!
  const closeBtn = o.modal.querySelector<HTMLButtonElement>('#memoryCloseBtn')!

  let machine: Brother | null = null
  /** The error list stays open across redraws. */
  let errorsOpen = false
  const pulls = new Map<string, PullState>()
  const pull = (m: Brother) => {
    if (!pulls.has(m.id)) pulls.set(m.id, { sent: 0, total: 0, error: null, busy: false })
    return pulls.get(m.id)!
  }

  const onEvent = (m: Brother, e: BrotherEvent) => {
    const s = pull(m)
    if (e.type === 'pulling') Object.assign(s, { sent: 0, total: 0, error: null })
    else if (e.type === 'receiving') Object.assign(s, { sent: e.sent, total: e.total })
    else if (e.type === 'error' && m.isPulling) s.error = e.message
    else if (e.type === 'disconnected') m.cancelPull()
    if (m === machine && !o.modal.hidden) render()
  }
  for (const m of o.machines) m.listen((e) => onEvent(m, e))

  // ---- rendering ----

  const render = () => {
    const m = machine!
    const mem = m.library.memory()
    title.textContent = `${m.name} memory`
    downloadBtn.disabled = !mem
    body.innerHTML = pullSection(m, mem) + (mem ? contents(m, mem) : '')
    // previews are drawn after the markup is in
    body.querySelectorAll<HTMLCanvasElement>('canvas[data-pattern]').forEach((c) => drawPreview(c, m, mem!))
    body.querySelector<HTMLDetailsElement>('details.discErrors')!.open = errorsOpen
  }

  const pullSection = (m: Brother, mem: SavedMemory | null) => {
    const s = pull(m)
    const g = m.guide
    const asOf = mem
      ? `<p>As of ${esc(when(mem.at))}: ${mem.source === 'pulled' ? 'pulled from the machine' : 'what the machine loaded from this app'}. Changes made on the machine since then don't show here.</p>`
      : `<p>Nothing known yet about what is in the machine: pull its memory.</p>`
    let action: string
    if (!navigator.serial) action = `<p class="warn">Pulling needs Web Serial: open this page in Chrome or Edge on a computer.</p>`
    else if (!m.connected) {
      action = `<p>Connect the cable first (with the machine off), then:</p>
        <div class="do"><button data-act="port" class="primary" ${s.busy ? 'disabled' : ''}>Choose port</button></div>`
    } else if (!m.isPulling) {
      action = `<div class="do"><button data-act="pull" class="${mem ? '' : 'primary'}">Pull from machine</button>
        <span class="note">The machine sends its whole memory; nothing in it changes.</span></div>`
    } else {
      const how = g.save
        ? `On the machine, type ${keys(g.save.keys)}. It shows the track number it will save to; press ${keys(g.save.confirm)}.`
        : esc(g.saveText!)
      action = `<ol class="guide pull"><li class="current"><p>Turn the machine on if it isn't.</p></li>
        <li class="current"><p>${how}</p>
        ${s.total ? `<div class="progress"><span style="width:${(100 * s.sent) / s.total}%"></span></div><span class="ok">${s.sent} of ${s.total} sectors</span>` : `<p class="note">Waiting for the machine (a full memory takes about 35 seconds)…</p>`}
        </li></ol>
        <div class="do"><button data-act="cancel">Cancel</button></div>`
    }
    return `<section class="pullBox">${asOf}${action}${s.error ? `<p class="error">${esc(s.error)}</p>` : ''}${discErrorsHtml()}</section>`
  }

  const contents = (m: Brother, mem: SavedMemory) => {
    const r = inspectMemory(m.model, mem.data)
    const problems = r.problems.length + r.patterns.reduce((n, p) => n + p.problems.length, 0)
    const summary = [
      `${r.patterns.length} pattern${r.patterns.length === 1 ? '' : 's'}`,
      `${r.freeBytes} bytes free`,
      ...(r.selected && r.selected.pattern !== '000' ? [`selected: selector ${r.selected.selector}, pattern ${r.selected.pattern}`] : []),
      ...(r.variations.length ? [`variations: ${r.variations.join(', ')}`] : []),
    ].join(' · ')
    const check = problems
      ? r.problems.map((p) => `<p class="error">✗ ${esc(p)}</p>`).join('') + (r.problems.length ? '' : `<p class="error">✗ ${problems} problem${problems > 1 ? 's' : ''} in the patterns below</p>`)
      : `<p class="ok">✓ Memory checks out: pattern table, pointers and every pattern are consistent.</p>`
    const cards = r.patterns.map((p, i) => card(m, p, i)).join('')
    return `<section class="memSummary"><p>${esc(summary)}</p>${check}</section>
      ${r.patterns.length ? `<ul class="memPatterns">${cards}</ul>` : `<p class="note">No patterns of yours (901 and up) in this memory.</p>`}`
  }

  const card = (m: Brother, p: StoredPattern, i: number) => {
    if (!p.stitches.length) {
      return `<li class="memPattern"><div class="info"><h3>${p.number}</h3>${p.problems.map((x) => `<p class="error">✗ ${esc(x)}</p>`).join('')}</div></li>`
    }
    const pic = picture(p, m)
    const lines = [
      `${p.width} stitches × ${pic.height} rows`,
      pic.colors > 2 ? `${pic.colors} colors, double bed (${p.height} knitted rows)` : '2 colors, single bed',
    ]
    const yarns = pic.meta
      ? `<p class="yarns">${pic.threads.map((t) => `<span class="swatch" style="background:${t}" title="${t}"></span>`).join('')} yarns as sent ${esc(when(pic.meta.sentAt))}</p>${
          pic.meta.tracks > 1 ? `<p class="note">Track ${pic.meta.track} of ${pic.meta.tracks} of a ${pic.meta.width} × ${pic.meta.height} picture</p>` : ''
        }`
      : `<p class="note">Yarns unknown (not sent from this browser): shown in the default colors.</p>`
    const canOpen = validSize(p.width, pic.height)
    return `<li class="memPattern">
      <canvas data-pattern="${i}"></canvas>
      <div class="info">
        <h3>${p.number}</h3>
        ${lines.map((l) => `<p>${esc(l)}</p>`).join('')}
        ${yarns}
        ${p.problems.length ? p.problems.map((x) => `<p class="error">✗ ${esc(x)}</p>`).join('') : `<p class="ok">✓ checks out</p>`}
        <div class="do"><button data-act="open" data-pattern="${i}" ${canOpen ? '' : `disabled title="The editor takes 8 to 200 stitches by 8 to 400 rows"`}>Open in editor</button>
        <button data-act="text" data-pattern="${i}">Download text</button></div>
      </div></li>`
  }

  const drawPreview = (c: HTMLCanvasElement, m: Brother, mem: SavedMemory) => {
    const p = inspectMemory(m.model, mem.data).patterns[Number(c.dataset.pattern)]
    const pic = picture(p, m)
    c.width = p.width
    c.height = pic.height
    const ctx = c.getContext('2d')!
    const img = ctx.createImageData(p.width, pic.height)
    toRgba(pic.cells, pic.threads, img.data)
    ctx.putImageData(img, 0, 0)
    // each stitch drawn `aspect` times taller than wide, as in the editor
    const tall = pic.height * pic.aspect
    const w = Math.min(PREVIEW_W, (PREVIEW_H * p.width) / tall)
    c.style.width = `${w}px`
    c.style.height = `${(w * tall) / p.width}px`
  }

  // ---- actions ----

  const patternAt = (i: number) => inspectMemory(machine!.model, machine!.library.memory()!.data).patterns[i]

  const download = (name: string, data: BlobPart, type: string) => {
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob([data], { type }))
    a.download = name
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 1000)
  }

  const stamp = (iso: string) => iso.replace(/[:.]/g, '-').slice(0, 19)

  const act = async (what: string, index: number) => {
    const m = machine!
    const s = pull(m)
    try {
      if (what === 'port') {
        s.busy = true
        render()
        if (await o.connect(m)) s.error = null
      } else if (what === 'pull') {
        m.pull()
      } else if (what === 'cancel') {
        m.cancelPull()
      } else if (what === 'open') {
        const p = patternAt(index)
        const pic = picture(p, m)
        // the editor has 4 slots: the pattern's yarns, then defaults it doesn't use
        const threads = [...pic.threads, ...DEFAULT_THREADS.filter((t) => !pic.threads.includes(t))].slice(0, SLOTS)
        o.openInEditor(
          { width: p.width, height: pic.height, cells: Uint8Array.from(pic.cells), threads, colors: pic.colors, aspect: pic.aspect },
          `pattern ${p.number} from the ${m.model}`,
        )
        close()
        return
      } else if (what === 'text') {
        const mem = m.library.memory()!
        const p = patternAt(index)
        const pic = picture(p, m)
        const text = [
          `Pattern ${p.number} (${m.model} memory as of ${mem.at}, ${mem.source})`,
          `Width: ${p.width} stitches`,
          `Height: ${pic.height} rows${pic.colors > 2 ? ` (${p.height} knitted rows, ${pic.colors} passes per row)` : ''}`,
          `Colors: ${pic.colors}${pic.meta ? ` (${pic.threads.join(', ')}, as sent ${pic.meta.sentAt})` : ' (yarns unknown)'}`,
          `Stored: ${p.bytes} bytes, ${p.offset}..${p.offset + p.bytes} from the end of memory`,
          `Check: ${p.problems.length ? p.problems.join('; ') : 'OK'}`,
          '',
          pic.colors > 2 ? 'Top row first; digits are color numbers (memo).' : 'Top row first; # contrast, . background.',
          '',
          asciiArt(p),
          '',
        ].join('\n')
        download(`${m.model.toLowerCase()}-${p.number}-${stamp(mem.at)}.txt`, text, 'text/plain')
      }
    } catch (e) {
      s.error = e instanceof Error ? e.message : String(e)
    } finally {
      s.busy = false
      o.changed()
      if (machine) render()
    }
  }

  body.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-act]')
    if (btn && !btn.disabled) act(btn.dataset.act!, Number(btn.dataset.pattern ?? -1))
  })
  body.addEventListener('toggle', (e) => (errorsOpen = (e.target as HTMLDetailsElement).open), true)
  downloadBtn.addEventListener('click', () => {
    const mem = machine?.library.memory()
    if (mem) download(`${machine!.model.toLowerCase()}-memory-${stamp(mem.at)}.dat`, mem.data, 'application/octet-stream')
  })
  closeBtn.addEventListener('click', () => close())
  o.modal.addEventListener('click', (e) => {
    if (e.target === o.modal) close()
  })

  const open = (m: Brother) => {
    machine = m
    o.modal.hidden = false
    render()
    closeBtn.focus()
  }

  /** Closing does not stop a pull: the machine may already be sending. */
  const close = () => {
    o.modal.hidden = true
    machine = null
  }

  return { open, close, get isOpen() { return !o.modal.hidden } }
}