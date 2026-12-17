import { BROTHER_SERIAL, WebSerialLink } from '../serial.ts'
import { FloppyEmulator } from './brother/fdd.ts'
import { GUIDES, type ModelGuide } from './brother/guide.ts'
import { MachineLibrary, type KeyValue, type SavedMemory } from './brother/library.ts'
import { buildTracks, fromSlots, verifyTracks } from './brother/pattern.ts'
import { inspectMemory } from './brother/inspect.ts'
import { readYarns, writeYarns } from './brother/yarns.ts'
import { MODELS, Track, isPageModel, type Model } from './brother/track.ts'
import { DEFAULT_ASPECT } from '../pattern.ts'
import type { KnitPattern, Machine, StatusFn } from './types.ts'

export { MODELS as BROTHER_MODELS }

/** What the knitting machine is doing, for the connect guide. */
export type BrotherEvent =
  | { type: 'connected' }
  | { type: 'disconnected' }
  /** Tracks are ready for the machine to load. */
  | { type: 'ready'; tracks: number; width: number; height: number; colors: number }
  /** A whole memory image (several patterns) is ready for the machine to load as track 1. */
  | { type: 'memoryReady'; patterns: number }
  /** A command arrived from the machine (it's on and talking). */
  | { type: 'command'; command: string }
  | { type: 'progress'; track: number; sent: number; total: number }
  | { type: 'loaded'; track: number; tracks: number }
  | { type: 'wrongModel' }
  | { type: 'error'; message: string }
  /** Waiting for the machine to save its memory (552). */
  | { type: 'pulling' }
  /** The machine is saving: sectors received so far. */
  | { type: 'receiving'; sent: number; total: number }
  /** The machine's memory arrived (and is kept, see MachineLibrary). */
  | { type: 'pulled'; memory: SavedMemory }
  | { type: 'pullCancelled' }

/**
 * Brother KH-9xx: we emulate the FB-100 floppy drive at 9600 baud; the knitting machine
 * pulls the pattern when you run its "load from disk" command.
 */
export class Brother implements Machine {
  readonly id: string
  readonly name: string
  readonly shortName: string
  readonly serialOptions = BROTHER_SERIAL
  readonly guide: ModelGuide
  private link: WebSerialLink | null = null
  private fdd: FloppyEmulator | null = null
  private listeners = new Set<(e: BrotherEvent) => void>()
  readonly library: MachineLibrary
  /** Tracks served since the last send. */
  private tracks: Track[] = []
  /** Serving a memory image from the Memory panel (its draft is cleared once loaded). */
  private servingMemory = false
  private pulling = false

  constructor(
    private status: StatusFn,
    readonly model: Model,
    storage?: KeyValue,
  ) {
    this.id = `brother-${model.toLowerCase()}`
    this.name = `Brother ${model}`
    this.shortName = model.replace('KH-', '')
    this.guide = GUIDES[model]
    this.library = new MachineLibrary(model, storage)
  }

  get isPulling() {
    return this.pulling
  }

  get connected() {
    return this.link !== null && !this.link.closed
  }

  /** Follow what the machine does; returns the unsubscribe function. */
  listen(fn: (e: BrotherEvent) => void): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  private emit(e: BrotherEvent) {
    for (const fn of this.listeners) fn(e)
  }

  async connect(port: SerialPort) {
    this.link = await WebSerialLink.open(port, this.serialOptions)
    this.fdd = new FloppyEmulator(this.link, this.model, {
      log: (level, message) => {
        this.status(message, level)
        if (level === 'error') this.emit({ type: 'error', message })
      },
      command: (command) => this.emit({ type: 'command', command }),
      progress: (track, sent, total) => {
        this.status(`Track ${track}: ${sent}/${total} sectors`)
        this.emit({ type: 'progress', track, sent, total })
      },
      trackLoaded: (track) => {
        const n = this.fdd?.tracks.length ?? 0
        // the whole memory came from us (page models only add a pattern to theirs)
        if (!isPageModel(this.model) && this.tracks[track - 1]) {
          this.library.saveMemory(this.tracks[track - 1].data, 'loaded')
          if (this.servingMemory) this.library.clearDraft()
        }
        this.status(track < n ? `Track ${track} loaded, load track ${track + 1} next` : `Track ${track} loaded`)
        this.emit({ type: 'loaded', track, tracks: n })
      },
      receiving: (_track, sent, total) => {
        if (this.pulling) this.emit({ type: 'receiving', sent, total })
      },
      trackReceived: (data) => {
        const memory = this.library.saveMemory(data, 'pulled')
        // the yarns noted in the memory win over what this browser remembers (or doesn't)
        const patterns = inspectMemory(this.model, data).patterns.filter((p) => p.stitches.length)
        const yarns = readYarns(this.model, data, patterns)
        for (const p of patterns) {
          const y = yarns.get(p.number)
          if (y) this.library.rememberPattern(p, y, y.track, y.tracks)
        }
        // the machine's memory is what's true now: changes not loaded are dropped (the app asks first)
        this.library.clearDraft()
        this.endPull()
        this.status(`Memory received from the ${this.model} (${data.length} bytes)`)
        this.emit({ type: 'pulled', memory })
      },
      wrongModel: () => {
        this.status('Wrong model selected: pick the right machine and send again', 'error')
        this.emit({ type: 'wrongModel' })
      },
    })
    this.fdd.run().then(() => {
      if (this.link?.closed) {
        this.status('Serial port closed', 'warn')
        this.emit({ type: 'disconnected' })
      }
    })
    this.status(`${this.name} connected (floppy emulation)`)
    this.emit({ type: 'connected' })
  }

  /**
   * Serve a whole memory image (the Memory panel's, with several patterns) as track 1. Checked
   * first: a memory with problems is not served.
   */
  loadMemory(data: Uint8Array) {
    if (!this.fdd) throw new Error('Not connected')
    const r = inspectMemory(this.model, data)
    const problems = [...r.problems, ...r.patterns.flatMap((p) => p.problems.map((x) => `${p.number}: ${x}`))]
    if (problems.length) throw new Error(`Memory check failed: ${problems.join('; ')}`)
    const track = new Track(this.model, data)
    this.endPull()
    this.fdd.load([track])
    this.tracks = [track]
    this.servingMemory = true
    this.status(`Memory ready (${r.patterns.length} patterns, checked). Now load track 1 on the machine`)
    this.emit({ type: 'memoryReady', patterns: r.patterns.length })
  }

  /**
   * Get ready for the machine to save its memory to us (it runs 552 on its keypad). The tracks
   * sent before are dropped: the "disc" looks blank, and nothing the machine asks is refused.
   */
  pull() {
    if (!this.fdd) throw new Error('Not connected')
    this.fdd.load([])
    this.tracks = []
    this.fdd.blankDisk = true
    this.fdd.detectWrongModel = false
    this.pulling = true
    this.status(`Waiting for the ${this.model} to save its memory`)
    this.emit({ type: 'pulling' })
  }

  cancelPull() {
    if (!this.pulling) return
    this.endPull()
    this.emit({ type: 'pullCancelled' })
  }

  private endPull() {
    this.pulling = false
    if (this.fdd) {
      this.fdd.blankDisk = false
      this.fdd.detectWrongModel = true
    }
  }

  async disconnect() {
    this.pulling = false
    this.fdd?.stop()
    await this.link?.disconnect()
    this.fdd = null
    this.link = null
    this.emit({ type: 'disconnected' })
  }

  async send(p: KnitPattern) {
    if (!this.fdd) throw new Error('Not connected')
    const pattern = fromSlots(p.width, p.height, p.indexes, p.colors)
    const built = buildTracks(this.model, pattern)
    if (p.threads) {
      this.library.rememberSent(built, {
        threads: p.threads,
        colors: p.colors,
        aspect: p.aspect ?? DEFAULT_ASPECT,
        width: p.width,
        height: p.height,
      })
    }
    // the yarns go in each track too, as in a memory loaded from the Machine page
    const tracks = built.map((t) => {
      const stored = inspectMemory(this.model, t.data).patterns
      return new Track(
        this.model,
        writeYarns(this.model, t.data, stored, (q) => this.library.metaFor(q)),
      )
    })
    // read every track back, as served, before the machine can ask for it
    verifyTracks(tracks, pattern)
    this.endPull()
    this.fdd.load(tracks)
    this.tracks = tracks
    this.servingMemory = false
    const n = tracks.length
    const how = p.colors === 2 ? '2 colors, single bed' : `${p.colors} colors, double bed, ${p.colors} passes per row`
    this.status(`Ready (${how}): ${n} track${n > 1 ? 's' : ''}, checked. Now load track 1 on the machine`)
    this.emit({ type: 'ready', tracks: n, width: p.width, height: p.height, colors: p.colors })
  }
}
