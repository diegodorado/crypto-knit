// Brother FB-100 floppy disk drive emulator.
// The knitting machine is the master: it sends a command, we answer.
import type { ByteLink } from '../../serial.ts'
import { MODELS, SECTOR_SIZE, Track, sectorsPerTrack, trackNumber, type Model } from './track.ts'

const enc = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0))
const latin1 = (b: Uint8Array) => String.fromCharCode(...b)

const OK = enc('00000000')
const ERROR = enc('30000000')

/** Command history suffix (per model) after which an R command selects the requested track. */
const SELECT_AFTER: Record<Model, string> = {
  'KH-930': 'S',
  'KH-940': 'A',
  'KH-950i': 'A',
  'KH-965i': 'A',
  'KH-970': 'AAA',
}
/** Command history suffix after which the KM starts reading the selected track. */
const SENDING_AFTER: Record<Model, string> = {
  'KH-930': 'S',
  'KH-940': 'A',
  'KH-950i': 'A',
  'KH-965i': 'ARR',
  'KH-970': 'ARR',
}

export type LogLevel = 'debug' | 'info' | 'warn' | 'error'

export interface FddEvents {
  log?(level: LogLevel, message: string): void
  /** A raw command frame was received (for debugging). */
  command?(command: string, sector: number): void
  progress?(track: number, sectorsSent: number, sectorsTotal: number): void
  trackLoaded?(track: number): void
  /** The KM wrote a full track (saved its memory to "disk"). */
  trackReceived?(data: Uint8Array): void
  /** Wrong model detected; tracks were cleared. */
  wrongModel?(): void
}

class FddError extends Error {}

export class FloppyEmulator {
  tracks: Track[] = []
  running = false
  private current: Track | null = null
  private lastCmds = ''
  private count = 0
  private written: number[] = []

  constructor(
    private link: ByteLink,
    public model: Model,
    private events: FddEvents = {},
  ) {}

  /** Tracks to serve; tracks[0] is track 1. */
  load(tracks: Track[]): void {
    if (tracks.some((t) => t.model !== this.model)) throw new Error('Track model mismatch')
    this.tracks = tracks
    this.current = null
    this.lastCmds = ''
    const n = tracks.length
    if (n) this.log('info', `>>> Load track${n === 1 ? ' 1' : `s 1 thru ${n}`} (pattern 901)`)
  }

  setModel(model: Model): void {
    this.model = model
    this.load([])
  }

  async run(): Promise<void> {
    this.running = true
    while (this.running && !this.link.closed) await this.step()
    this.running = false
  }

  stop(): void {
    this.running = false
  }

  /** Wait for and handle one command. Resolves after ~110 ms if the line is quiet. */
  async step(): Promise<void> {
    const { cmd, sector } = await this.listen()
    if (!cmd) return
    this.events.command?.(cmd === '\r' ? '\\r' : cmd, sector)
    try {
      switch (cmd[0]) {
        case '\r':
          await this.send(OK)
          break
        case 'A':
          await this.handleA(sector)
          break
        case 'S':
        case 'B':
          await this.handleSorB(cmd[0])
          break
        case 'R':
          await this.handleR(sector)
          break
        case 'W':
          await this.handleW(sector)
          break
        case 'F':
          this.log('info', 'Formatting not needed.')
          await this.send(ERROR)
          break
        case 'D':
          await this.send(OK)
          break
        default:
          this.log('error', `Unrecognized command received (${JSON.stringify(cmd)}, ${sector})`)
          await this.send(ERROR)
      }
    } catch (e) {
      this.log('error', e instanceof Error ? e.message : String(e))
    }
    if (cmd[0] !== '\r') this.lastCmds = (this.lastCmds + cmd[0]).slice(-8)
  }

  // ---- framing ----

  private async listen(): Promise<{ cmd: string; sector: number }> {
    let cmd = latin1(await this.link.readFrame())
    let sector = -1
    if (cmd.startsWith('\0')) {
      cmd = ''
    } else if (cmd.startsWith('ZZ\x08')) {
      // the KM switching the drive to FDC mode; keep whatever follows the first \r
      const i = cmd.indexOf('\r')
      cmd = i >= 0 ? cmd.slice(i + 1) : ''
      if (cmd === '') cmd = '\r'
    } else if (cmd && cmd !== '\r') {
      cmd = cmd.replace(/\r+$/, '')
      if ('ABRW'.includes(cmd[0])) {
        const digits = cmd.slice(-2)
        if (!/^\d\d$/.test(digits)) {
          await this.send(ERROR)
          this.log('error', `Received bad sector number (${JSON.stringify(digits)}) from KM.`)
          return { cmd: '', sector }
        }
        sector = Number(digits)
      }
    }
    return { cmd, sector }
  }

  private send(bytes: Uint8Array): Promise<void> {
    return this.link.write(bytes)
  }

  /** 12-byte ID: track number as BCD, zero padded. */
  private sendId(track: number): Promise<void> {
    const id = new Uint8Array(12)
    id[0] = parseInt(String(track).padStart(2, '0'), 16)
    return this.send(id)
  }

  // ---- commands ----

  private async handleA(sector: number): Promise<void> {
    await this.send(OK)
    const m = this.model
    const wrong =
      m === 'KH-930' ||
      (m === 'KH-970' && sector === 0) ||
      (m === 'KH-965i' && (sector === 1 || sector === 2)) ||
      ((m === 'KH-940' || m === 'KH-950i') && (sector === 31 || sector === 63))
    if (wrong) this.wrongModel()
    if (latin1(await this.link.read(1)) === '\r') await this.sendId(trackNumber(m, sector))
  }

  private async handleSorB(cmd: string): Promise<void> {
    if (cmd === 'S' && (this.model === 'KH-965i' || this.model === 'KH-970')) {
      await this.send(ERROR)
      this.wrongModel()
    }
    await this.send(OK)
    const id = await this.link.read(12)
    if (id.length === 12) {
      await this.send(OK)
      this.log('debug', `received ID ${Array.from(id, (b) => b.toString(16).padStart(2, '0')).join(' ')}`)
    } else {
      await this.send(ERROR)
      throw new FddError(`Bad ID (${id.length} bytes) received from KM.`)
    }
  }

  private async handleR(sector: number): Promise<void> {
    const track = trackNumber(this.model, sector)
    if (track < 1 || track > this.tracks.length) {
      this.log('error', this.tracks.length ? `Track ${track} is not available.` : 'No pattern available.')
      await this.send(ERROR)
      return
    }
    await this.send(OK)
    if (latin1(await this.link.read(1)) !== '\r') return
    if (this.lastCmds.endsWith(SELECT_AFTER[this.model])) {
      this.log('info', `Track ${track} requested`)
      this.current = this.tracks[track - 1]
      this.count = 0
    }
    if (!this.current) this.wrongModel()
    await this.readSector(track, sector)
  }

  private async readSector(track: number, sector: number): Promise<void> {
    const t = this.current!
    if (this.lastCmds.endsWith(SENDING_AFTER[this.model])) this.log('info', 'Sending track to knitting machine')
    await this.send(t.sector(sector))
    if (MODELS.indexOf(this.model) < 3 || this.lastCmds.endsWith('RR')) {
      const total = t.dataSectors()
      this.count++
      this.events.progress?.(track, this.count, total)
      if (this.count === total) {
        this.log('info', 'Track is loaded')
        this.events.trackLoaded?.(track)
        this.lastCmds = ''
      }
    }
  }

  private async handleW(sector: number): Promise<void> {
    await this.send(OK)
    if (sector === 0) {
      this.log('info', 'Reading sectors from knitting machine ...')
      this.written = []
    }
    // the KM needs ~1.1 s to send a sector at 9600 baud; wait on gaps, not total time
    const data = await this.link.read(SECTOR_SIZE)
    if (data.length !== SECTOR_SIZE) {
      await this.send(ERROR)
      throw new FddError(`Sector ${sector}: received ${data.length} of ${SECTOR_SIZE} bytes`)
    }
    this.written.push(...data)
    await this.send(OK)
    if (sector === sectorsPerTrack(this.model) - 1) {
      this.log('info', `${this.written.length / SECTOR_SIZE} sectors received`)
      this.events.trackReceived?.(Uint8Array.from(this.written))
    }
  }

  private wrongModel(): never {
    this.tracks = []
    this.current = null
    this.events.wrongModel?.()
    throw new FddError('Wrong model selected. Change model and re-select pattern.')
  }

  private log(level: LogLevel, message: string): void {
    this.events.log?.(level, message)
  }
}
