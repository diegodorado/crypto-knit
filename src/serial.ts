// Byte link abstraction + Web Serial implementation.
// The Brother FDD protocol is request/response with short timeouts, so reads are pull-based:
// a background loop fills a buffer and read()/readFrame() wait on it.

export interface ByteLink {
  readonly closed: boolean
  write(bytes: Uint8Array): Promise<void>
  /** Up to n bytes; returns early if no byte arrives for `idleMs`. */
  read(n: number, idleMs?: number): Promise<Uint8Array>
  /** Bytes up to and including '\n', or until the line is quiet for `idleMs` (pyserial readline). */
  readFrame(idleMs?: number): Promise<Uint8Array>
}

export const DEFAULT_IDLE_MS = 110 // img2track used a 0.11 s serial timeout

export class BufferedLink implements ByteLink {
  private buf: number[] = []
  private wake: (() => void) | null = null
  closed = false

  constructor(private writeFn: (bytes: Uint8Array) => Promise<void>) {}

  /** Feed received bytes in. */
  push(bytes: Uint8Array): void {
    for (const b of bytes) this.buf.push(b)
    this.wake?.()
  }

  write(bytes: Uint8Array): Promise<void> {
    return this.writeFn(bytes)
  }

  private waitByte(ms: number): Promise<boolean> {
    if (this.buf.length) return Promise.resolve(true)
    if (this.closed) return Promise.resolve(false)
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.wake = null
        resolve(false)
      }, ms)
      this.wake = () => {
        clearTimeout(timer)
        this.wake = null
        resolve(true)
      }
    })
  }

  async read(n: number, idleMs = DEFAULT_IDLE_MS): Promise<Uint8Array> {
    const out: number[] = []
    while (out.length < n && (await this.waitByte(idleMs))) {
      out.push(...this.buf.splice(0, n - out.length))
    }
    return Uint8Array.from(out)
  }

  async readFrame(idleMs = DEFAULT_IDLE_MS): Promise<Uint8Array> {
    const out: number[] = []
    while (await this.waitByte(idleMs)) {
      const b = this.buf.shift()!
      out.push(b)
      if (b === 0x0a) break
    }
    return Uint8Array.from(out)
  }

  close(): void {
    this.closed = true
    this.wake?.()
  }
}

/** FTDI, which is what the Brother cables (and img2track) use. */
export const FTDI_FILTER: SerialPortFilter = { usbVendorId: 0x0403 }

export const BROTHER_SERIAL: SerialOptions = {
  baudRate: 9600,
  dataBits: 8,
  stopBits: 1,
  parity: 'none',
}

export class WebSerialLink extends BufferedLink {
  private reader?: ReadableStreamDefaultReader<Uint8Array>
  private readLoop: Promise<void>

  private constructor(
    readonly port: SerialPort,
    private writer: WritableStreamDefaultWriter<Uint8Array>,
  ) {
    super((bytes) => writer.write(bytes))
    this.readLoop = this.pump()
  }

  static async open(port: SerialPort, options = BROTHER_SERIAL): Promise<WebSerialLink> {
    await port.open(options)
    return new WebSerialLink(port, port.writable!.getWriter())
  }

  private async pump(): Promise<void> {
    while (this.port.readable && !this.closed) {
      const reader = (this.reader = this.port.readable.getReader())
      try {
        for (;;) {
          const { value, done } = await reader.read()
          if (done) break
          if (value) this.push(value)
        }
      } catch {
        // framing/parity errors etc.: the stream is recreated by the outer loop
      } finally {
        reader.releaseLock()
      }
    }
    this.close()
  }

  async disconnect(): Promise<void> {
    this.close()
    await this.reader?.cancel().catch(() => {})
    await this.readLoop
    this.writer.releaseLock()
    await this.port.close().catch(() => {})
  }
}
