import type { KnitPattern, Machine, StatusFn } from './types.ts'

/** Passap E6000: the pattern is pushed as one text message at 1200 baud, even parity. */
export class Passap implements Machine {
  // the id is what's saved as the chosen machine: kept as it was
  readonly id = 'passap'
  readonly name = 'Passap E6000'
  readonly shortName = 'PSP'
  readonly serialOptions: SerialOptions = {
    baudRate: 1200,
    parity: 'even',
    stopBits: 1,
    dataBits: 8,
  }
  private port: SerialPort | null = null

  constructor(private status: StatusFn) {}

  get connected() {
    return this.port !== null
  }

  async connect(port: SerialPort) {
    await port.open(this.serialOptions)
    this.port = port
    this.status(`${this.name} connected`)
  }

  async disconnect() {
    await this.port?.close().catch(() => {})
    this.port = null
  }

  async send({ width, height, indexes }: KnitPattern) {
    if (!this.port?.writable) throw new Error('Not connected')
    const pad = (num: number, places: number) => String(num).padStart(places, ' ')
    // format: "4" + needles(4) + rows(4) + " " + one palette index digit per cell
    const message = `4${pad(width, 4)}${pad(height, 4)} ${indexes.join('')}`

    const writer = this.port.writable.getWriter()
    const encoded = new TextEncoder().encode(message)
    const len = 8
    try {
      for (let i = 0; i < encoded.length; ) {
        const chunk = encoded.slice(i, i + len)
        await writer.write(chunk)
        i += chunk.length
      }
    } finally {
      // Allow the serial port to be closed later.
      writer.releaseLock()
    }
    this.status(`Sent ${width}x${height} pattern`)
  }
}
