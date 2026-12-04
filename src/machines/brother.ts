import { BROTHER_SERIAL, WebSerialLink } from '../serial.ts'
import { FloppyEmulator } from './brother/fdd.ts'
import { buildTracks, expandColors, type Pattern } from './brother/pattern.ts'
import { MODELS, type Model } from './brother/track.ts'
import type { KnitPattern, Machine, StatusFn } from './types.ts'

export { MODELS as BROTHER_MODELS }

const LOAD_HINT: Record<Model, string> = {
  'KH-930': 'CE 551 STEP 1 STEP',
  'KH-940': 'CE 551 STEP 1 STEP',
  'KH-950i': '551 M 1 M',
  'KH-965i': '551 STEP 1 STEP 901 STEP STEP',
  'KH-970': 'load page 1, pattern 901 from floppy (manual p. 93)',
}

/**
 * Brother KH-9xx: we emulate the FB-100 floppy drive at 9600 baud; the knitting machine
 * pulls the pattern when you run its "load from disk" command.
 */
export class Brother implements Machine {
  readonly id: string
  readonly name: string
  readonly shortName: string
  readonly serialOptions = BROTHER_SERIAL
  private link: WebSerialLink | null = null
  private fdd: FloppyEmulator | null = null

  constructor(
    private status: StatusFn,
    readonly model: Model,
  ) {
    this.id = `brother-${model.toLowerCase()}`
    this.name = `Brother ${model}`
    this.shortName = model.replace('KH-', '')
  }

  get connected() {
    return this.link !== null && !this.link.closed
  }

  async connect(port: SerialPort) {
    this.link = await WebSerialLink.open(port, this.serialOptions)
    this.fdd = new FloppyEmulator(this.link, this.model, {
      log: (level, message) => this.status(message, level),
      progress: (track, sent, total) => this.status(`Track ${track}: ${sent}/${total} sectors`),
      trackLoaded: (track) => {
        const n = this.fdd?.tracks.length ?? 0
        this.status(track < n ? `Track ${track} loaded, load track ${track + 1} next` : `Track ${track} loaded`)
      },
      wrongModel: () => this.status('Wrong model selected: pick the right machine and send again', 'error'),
    })
    this.fdd.run().then(() => {
      if (this.link?.closed) this.status('Serial port closed', 'warn')
    })
    this.status(`${this.name} connected (floppy emulation)`)
  }

  async disconnect() {
    this.fdd?.stop()
    await this.link?.disconnect()
    this.fdd = null
    this.link = null
  }

  async send(p: KnitPattern) {
    if (!this.fdd) throw new Error('Not connected')
    const tracks = buildTracks(this.model, toBrotherPattern(p))
    this.fdd.load(tracks)
    const hint = LOAD_HINT[this.model]
    const n = tracks.length
    this.status(`Ready: ${n} track${n > 1 ? 's' : ''}. On the machine: ${hint}`)
  }
}

/**
 * Two colors used → single-bed pattern (the lowest palette index is the background).
 * More colors → double-bed jacquard: each row becomes one pass per color, and the machine's
 * memo display shows which color (1..n, in palette order) to feed.
 */
function toBrotherPattern({ width, height, indexes }: KnitPattern): Pattern {
  const used = [...new Set(indexes)].sort((a, b) => a - b)
  if (used.length <= 2) {
    const background = used[0]
    return { width, height, stitches: indexes.map((i) => (i === background ? 0 : 1)) }
  }
  const remap = new Map(used.map((c, i) => [c, i]))
  return expandColors(width, height, indexes.map((i) => remap.get(i)!), used.length)
}
