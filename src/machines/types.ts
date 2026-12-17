export interface KnitPattern {
  /** Needles. */
  width: number
  /** Rows, top row first. */
  height: number
  /** Palette index per cell, row-major, each below `colors`. */
  indexes: Uint8Array
  /** How many colors it is knitted with (2..4), whether or not every one is used. */
  colors: number
  /** Yarn color per slot (hex), kept by the app so a pattern read back shows its yarns. */
  threads?: string[]
  /** Stitch height / width. */
  aspect?: number
}

export type StatusLevel = 'debug' | 'info' | 'warn' | 'error'
export type StatusFn = (message: string, level?: StatusLevel) => void

export interface Machine {
  readonly id: string
  readonly name: string
  /** Fits a toolbar button. */
  readonly shortName: string
  readonly serialOptions: SerialOptions
  readonly portFilters?: SerialPortFilter[]
  readonly connected: boolean
  connect(port: SerialPort): Promise<void>
  disconnect(): Promise<void>
  /** Passap E6000: streams the pattern. Brother: makes it available for the KM to load. */
  send(pattern: KnitPattern): Promise<void>
}
