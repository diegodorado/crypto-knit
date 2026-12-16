import { BROTHER_SERIAL, WebSerialLink } from '../serial.ts'
import { FloppyEmulator } from './brother/fdd.ts'
import { GUIDES, type ModelGuide } from './brother/guide.ts'
import { buildTracks, fromSlots, verifyTracks } from './brother/pattern.ts'
import { MODELS, type Model } from './brother/track.ts'
import type { KnitPattern, Machine, StatusFn } from './types.ts'

export { MODELS as BROTHER_MODELS }

/** What the knitting machine is doing, for the connect guide. */
export type BrotherEvent =
  | { type: 'connected' }
  | { type: 'disconnected' }
  /** Tracks are ready for the machine to load. */
  | { type: 'ready'; tracks: number; width: number; height: number; colors: number }
  /** A command arrived from the machine (it's on and talking). */
  | { type: 'command'; command: string }
  | { type: 'progress'; track: number; sent: number; total: number }
  | { type: 'loaded'; track: number; tracks: number }
  | { type: 'wrongModel' }
  | { type: 'error'; message: string }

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

  constructor(
    private status: StatusFn,
    readonly model: Model,
  ) {
    this.id = `brother-${model.toLowerCase()}`
    this.name = `Brother ${model}`
    this.shortName = model.replace('KH-', '')
    this.guide = GUIDES[model]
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
        this.status(track < n ? `Track ${track} loaded, load track ${track + 1} next` : `Track ${track} loaded`)
        this.emit({ type: 'loaded', track, tracks: n })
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

  async disconnect() {
    this.fdd?.stop()
    await this.link?.disconnect()
    this.fdd = null
    this.link = null
    this.emit({ type: 'disconnected' })
  }

  async send(p: KnitPattern) {
    if (!this.fdd) throw new Error('Not connected')
    const pattern = fromSlots(p.width, p.height, p.indexes, p.colors)
    const tracks = buildTracks(this.model, pattern)
    // read every track back before the machine can ask for it
    verifyTracks(tracks, pattern)
    this.fdd.load(tracks)
    const n = tracks.length
    const how = p.colors === 2 ? '2 colors, single bed' : `${p.colors} colors, double bed, ${p.colors} passes per row`
    this.status(`Ready (${how}): ${n} track${n > 1 ? 's' : ''}, checked. Now load track 1 on the machine`)
    this.emit({ type: 'ready', tracks: n, width: p.width, height: p.height, colors: p.colors })
  }
}