// A simulated Brother knitting machine on the other end of the serial cable: it runs the
// "load from floppy" command sequences that img2track's emulator answers (src/machines/brother/
// PROTOCOL.md) and rebuilds its pattern memory from the sectors it receives.
import { BufferedLink } from '../src/serial.ts'
import { SECTOR_SIZE, Track, sectorsPerTrack, trackSize, type Model } from '../src/machines/brother/track.ts'

const enc = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0))
const str = (b: Uint8Array) => String.fromCharCode(...b)
const two = (n: number) => String(n).padStart(2, '0')

export const OK = '00000000'

/** How long the KM waits for the drive before it gives up (generous: tests run in parallel). */
const REPLY_MS = 2000

export class KnittingMachineSim {
  /** Everything the drive answered, for debugging a failed run. */
  transcript: string[] = []

  /**
   * @param send puts bytes on the wire towards the drive (the emulator)
   * @param rx   receives what the drive writes back
   */
  constructor(
    readonly model: Model,
    readonly send: (bytes: Uint8Array) => void,
    readonly rx: BufferedLink,
  ) {}

  private async reply(n: number): Promise<Uint8Array> {
    const b = await this.rx.read(n, REPLY_MS)
    if (b.length !== n)
      throw new Error(`KM expected ${n} bytes, got ${b.length}; ${this.transcript.slice(-6).join(' | ')}`)
    return b
  }

  /** Send a command and expect OK. */
  async command(cmd: string | Uint8Array): Promise<void> {
    this.send(typeof cmd === 'string' ? enc(cmd) : cmd)
    const r = str(await this.reply(8))
    this.transcript.push(`${typeof cmd === 'string' ? JSON.stringify(cmd) : `<${cmd.length} bytes>`} → ${r}`)
    if (r !== OK) throw new Error(`KM: ${JSON.stringify(cmd)} answered ${r}`)
  }

  /** A nn, then \r for the 12-byte ID; returns the track number in the ID (BCD). */
  private async askId(sector: number): Promise<number> {
    await this.command(`A${two(sector)}\r`)
    this.send(enc('\r'))
    const id = await this.reply(12)
    return Number(id[0].toString(16))
  }

  private async readSector(sector: number): Promise<Uint8Array> {
    await this.command(`R${two(sector)}\r`)
    this.send(enc('\r'))
    return this.reply(SECTOR_SIZE)
  }

  /**
   * Load track `n` the way this model does and return the KM memory afterwards (as a Track).
   * KH-930: mode switch, S + ID, every sector. KH-940/950i: A + ID, every sector.
   * KH-965i/970 (page models; the sequence is assumed, from what img2track's counters expect):
   * A + ID, the table sector, the last sector (pointers), then only the sectors holding the
   * pattern, from the end of the track.
   */
  async loadTrack(n: number): Promise<Track> {
    const spt = sectorsPerTrack(this.model)
    const first = (n - 1) * spt
    const mem = new Uint8Array(trackSize(this.model))
    const put = (s: number, data: Uint8Array) => mem.set(data, (s % spt) * SECTOR_SIZE)

    if (this.model === 'KH-930') {
      await this.command('ZZ\x08\r')
      await this.command('S\r')
      const id = new Uint8Array(12)
      id[0] = parseInt(String(n), 16)
      await this.command(id)
      for (let s = first; s < first + spt; s++) put(s, await this.readSector(s))
    } else if (this.model === 'KH-940' || this.model === 'KH-950i') {
      const track = await this.askId(first)
      if (track !== n) throw new Error(`ID says track ${track}, wanted ${n}`)
      for (let s = first; s < first + spt; s++) put(s, await this.readSector(s))
    } else {
      // 965i asks A00 once, the 970 asks three times (never A00, see fdd.ts)
      const asks = this.model === 'KH-970' ? 3 : 1
      for (let i = 0; i < asks; i++) await this.askId(this.model === 'KH-970' ? first + 1 : first)
      put(first, await this.readSector(first)) // table + pointers at the start
      // the pointer to where pattern data ends sits 256 bytes from the end: read the last sector
      const last = await this.readSector(first + spt - 1)
      put(first + spt - 1, last)
      const avail = (last[SECTOR_SIZE - 256] << 8) | last[SECTOR_SIZE - 255]
      // then the pattern's sectors from the end; img2track counts exactly these to call it loaded
      const dataSectors = 1 + Math.floor((avail - 1) / SECTOR_SIZE)
      for (let s = first + spt - 1; s >= first + spt - dataSectors; s--) put(s, await this.readSector(s))
    }
    return new Track(this.model, mem)
  }

  /** The KM saving its memory to "floppy" (W00..): what the drive must store unchanged. */
  async saveTrack(t: Track): Promise<void> {
    for (let s = 0; s < sectorsPerTrack(this.model); s++) {
      await this.command(`W${two(s)}\r`)
      await this.command(t.sector(s))
    }
  }
}

/** A KM and an emulator wired to each other through two buffers. */
export function wire(model: Model) {
  const kmRx = new BufferedLink(async () => {})
  const fddLink = new BufferedLink(async (b) => kmRx.push(b))
  const km = new KnittingMachineSim(model, (b) => fddLink.push(b), kmRx)
  return {
    km,
    fddLink,
    close: () => {
      fddLink.close()
      kmRx.close()
    },
  }
}
