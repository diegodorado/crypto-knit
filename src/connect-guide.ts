// The Brother connect guide: the steps from plugging the cable to knitting, in order, with
// Choose port and Send pattern where they go, following what the machine does as it does it.
import type { Brother, BrotherEvent } from './machines/brother.ts'
import type { KnitPattern } from './machines/types.ts'
import { discErrorsHtml } from './machines/brother/errors.ts'

interface State {
  ready: { tracks: number; width: number; height: number; colors: number } | null
  /** The machine sent a command since Send pattern. */
  talking: boolean
  lastCommand: string
  progress: { track: number; sent: number; total: number } | null
  loaded: number[]
  error: string | null
  busy: boolean
}

const fresh = (): State => ({
  ready: null,
  talking: false,
  lastCommand: '',
  progress: null,
  loaded: [],
  error: null,
  busy: false,
})

/** After this long with no word from the machine, suggest checking the cable. */
const QUIET_HINT_MS = 15000

export interface ConnectGuideOptions {
  modal: HTMLElement
  machines: Brother[]
  getPattern(): KnitPattern
  /** Ask for a serial port and connect `machine` to it; false if cancelled. */
  connect(machine: Brother): Promise<boolean>
  /** Connection changed: the toolbar follows. */
  changed(): void
  /** Open the machine memory view. */
  openMemory(machine: Brother): void
}

export function createConnectGuide(o: ConnectGuideOptions) {
  const title = o.modal.querySelector<HTMLElement>('#connectTitle')!
  const steps = o.modal.querySelector<HTMLOListElement>('#connectSteps')!
  const trouble = o.modal.querySelector<HTMLElement>('#connectTrouble')!
  const disconnectBtn = o.modal.querySelector<HTMLButtonElement>('#connectDisconnectBtn')!
  const closeBtn = o.modal.querySelector<HTMLButtonElement>('#connectCloseBtn')!
  const memoryBtn = o.modal.querySelector<HTMLButtonElement>('#connectMemoryBtn')!

  const states = new Map<string, State>()
  let machine: Brother | null = null
  let quietTimer = 0
  let quiet = false
  /** The error list stays open across redraws. */
  let errorsOpen = false

  const state = (m: Brother) => {
    if (!states.has(m.id)) states.set(m.id, fresh())
    return states.get(m.id)!
  }

  const onEvent = (m: Brother, e: BrotherEvent) => {
    const s = state(m)
    switch (e.type) {
      case 'connected':
        s.error = null
        break
      case 'disconnected':
        s.talking = false
        s.progress = null
        break
      case 'pulling':
        // the tracks sent before are dropped while the machine saves to us
        Object.assign(s, fresh())
        break
      case 'ready':
        Object.assign(s, fresh(), { ready: e })
        startQuietTimer()
        break
      case 'command':
        s.lastCommand = e.command
        if (s.ready && e.command !== '\\r') s.talking = true
        break
      case 'progress':
        s.progress = e
        s.error = null
        break
      case 'loaded':
        if (!s.loaded.includes(e.track)) s.loaded.push(e.track)
        s.progress = null
        break
      case 'wrongModel':
        s.ready = null
        s.error = `The machine answered like a different model than the ${m.model}. Close this, pick the right model in the machine menu, then send again.`
        break
      case 'error':
        s.error = e.message
        break
    }
    if (m === machine) render()
  }
  for (const m of o.machines) m.listen((e) => onEvent(m, e))

  const startQuietTimer = () => {
    clearTimeout(quietTimer)
    quiet = false
    quietTimer = window.setTimeout(() => {
      quiet = true
      if (machine) render()
    }, QUIET_HINT_MS)
  }

  // ---- rendering ----

  const esc = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`)
  const keys = (ks: string[]) => `<span class="keys">${ks.map((k) => `<kbd>${esc(k)}</kbd>`).join('')}</span>`

  type Status = 'done' | 'current' | 'todo'
  interface Step {
    done: boolean
    /** Steps that finish together are done together, so they light up together. */
    group: string
    html: string
  }

  const render = () => {
    const m = machine!
    const g = m.guide
    const s = state(m)
    const p = o.getPattern()
    const connected = m.connected
    const sent = connected && s.ready !== null
    const firstLoaded = s.loaded.includes(1)
    const loadKeys = (n: number) => (g.load ? keys(g.load(n)) : esc(g.loadText!.replace('page 1', `page ${n}`)))
    const tracks = s.ready?.tracks ?? 0

    const list: Step[] = [
      {
        group: 'port',
        done: connected,
        html: `<p>Turn the knitting machine <b>off</b>. Plug the cable into its floppy-drive socket, ${esc(g.socket)}: key to the notch, centered over the 8 pins.</p>`,
      },
      {
        group: 'port',
        done: connected,
        html: navigator.serial
          ? `<p>Plug the USB end into this computer and choose its port.</p>
             <div class="do">${
               connected
                 ? `<span class="ok">Connected</span>`
                 : `<button data-act="port" class="primary" ${s.busy ? 'disabled' : ''}>Choose port</button>`
             }</div>`
          : `<p>Connecting needs Web Serial: open this page in Chrome or Edge on a computer.</p>`,
      },
      {
        group: 'send',
        done: sent,
        html: `<p>Turn the knitting machine <b>on</b>.</p>${
          g.before ? `<p class="note">${esc(g.before.text)} ${g.before.keys ? keys(g.before.keys) : ''}</p>` : ''
        }`,
      },
      {
        group: 'send',
        done: sent,
        html: `<p>Send the pattern to the drive: ${p.width} × ${p.height}, ${p.colors} colors${
          p.colors > 2 ? `, double bed, ${p.colors} passes per row` : ''
        }.</p>
           <div class="do"><button data-act="send" class="${sent ? '' : 'primary'}" ${connected ? '' : 'disabled'}>${
             sent ? 'Send again' : 'Send pattern'
           }</button>${
             sent ? `<span class="ok">${tracks} track${tracks > 1 ? 's' : ''} ready, checked</span>` : ''
           }</div>${p.colors > 2 ? `<p class="note">${esc(g.doubleLength)}</p>` : ''}`,
      },
      {
        group: 'type',
        done: s.talking || firstLoaded,
        html: `<p>On the machine, type ${loadKeys(1)}</p>${g.loadNote ? `<p class="note">${esc(g.loadNote)}</p>` : ''}${
          sent && !s.talking && quiet
            ? `<p class="warn">Nothing from the machine yet. Check that it is on, the cable is in all the way, and type the command again.</p>`
            : ''
        }`,
      },
      {
        group: 'load',
        done: firstLoaded,
        html: `<p>Wait while it loads (${esc(g.loadTime)}): it beeps, READY lights and the display shows 1.</p>${
          s.progress && !firstLoaded ? progressBar(s.progress) : ''
        }${firstLoaded ? `<span class="ok">Track 1 loaded</span>` : ''}`,
      },
      {
        group: 'knit',
        done: false,
        html: `<p>${esc(g.select.text)} ${g.select.keys ? keys(g.select.keys) : ''}</p>${
          tracks > 1 ? nextTracks(tracks, s, loadKeys) : ''
        }`,
      },
    ]

    const current = list.find((st) => !st.done)?.group
    steps.innerHTML = list
      .map((st) => {
        const status: Status = st.done ? 'done' : st.group === current ? 'current' : 'todo'
        return `<li class="${status}">${st.html}</li>`
      })
      .join('')

    trouble.innerHTML =
      (s.error ? `<p class="error">${esc(s.error)}</p>` : '') +
      discErrorsHtml() +
      `<p>Unplug the cable from the machine only with the machine off.</p>` +
      (connected && s.lastCommand ? `<p class="trace">Last from the machine: <code>${esc(s.lastCommand)}</code></p>` : '')
    trouble.querySelector('details')!.open = errorsOpen
    disconnectBtn.hidden = !connected
  }

  const progressBar = ({ track, sent, total }: { track: number; sent: number; total: number }) =>
    `<div class="progress"><span style="width:${(100 * sent) / total}%"></span></div>
     <span class="ok">Track ${track}: ${sent} of ${total} sectors</span>`

  const nextTracks = (n: number, s: State, loadKeys: (n: number) => string) => {
    const rows = []
    for (let t = 2; t <= n; t++) {
      const state = s.loaded.includes(t)
        ? `<span class="ok">loaded</span>`
        : s.progress?.track === t
          ? `<span class="ok">${s.progress.sent} of ${s.progress.total}</span>`
          : ''
      rows.push(`<li>Track ${t}: ${loadKeys(t)} ${state}</li>`)
    }
    return `<p class="note">This pattern has ${n} tracks; track 1 is its bottom. When the machine beeps near the end of a track, knit the next-to-last row, stop, and load the next track before knitting the last row. Keep this computer awake.</p>
      <ul class="tracks">${rows.join('')}</ul>`
  }

  // ---- actions ----

  const act = async (what: string) => {
    const m = machine!
    const s = state(m)
    s.busy = true
    render()
    try {
      if (what === 'port') {
        if (await o.connect(m)) s.error = null
      } else if (what === 'send') {
        await m.send(o.getPattern())
      }
    } catch (e) {
      s.error = e instanceof Error ? e.message : String(e)
    } finally {
      s.busy = false
      o.changed()
      if (machine) render()
    }
  }

  steps.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-act]')
    if (btn && !btn.disabled) act(btn.dataset.act!)
  })
  disconnectBtn.addEventListener('click', async () => {
    await machine?.disconnect()
    o.changed()
    if (machine) render()
  })
  // toggle doesn't bubble: listen on the way down
  trouble.addEventListener('toggle', (e) => (errorsOpen = (e.target as HTMLDetailsElement).open), true)
  closeBtn.addEventListener('click', () => close())
  memoryBtn.addEventListener('click', () => {
    const m = machine
    close()
    if (m) o.openMemory(m)
  })
  o.modal.addEventListener('click', (e) => {
    if (e.target === o.modal) close()
  })

  const open = (m: Brother) => {
    machine = m
    title.textContent = `Connect ${m.name}`
    o.modal.hidden = false
    render()
    closeBtn.focus()
  }

  const close = () => {
    o.modal.hidden = true
    machine = null
  }

  return { open, close, get isOpen() { return !o.modal.hidden } }
}