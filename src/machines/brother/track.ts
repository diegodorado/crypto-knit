// One "floppy track" = a snapshot of the knitting machine's pattern RAM.
// Pattern table grows forward from 0; pattern data grows backward from the end.
import { Memory } from './memory.ts'

export const SECTOR_SIZE = 1024
export const FIRST_PATTERN_NUMBER = 901

export const MODELS = ['KH-930', 'KH-940', 'KH-950i', 'KH-965i', 'KH-970'] as const
export type Model = (typeof MODELS)[number]

const TRACK_SIZE: Record<Model, number> = {
  'KH-930': 2 * 1024,
  'KH-940': 32 * 1024,
  'KH-950i': 32 * 1024,
  'KH-965i': 32 * 1024,
  'KH-970': 32 * 1024,
}

export const VARIATIONS = [
  'REVERSE',
  'MIRROR',
  'UPSIDE DOWN',
  'DOUBLE WIDTH',
  'DOUBLE LENGTH',
  'KHC',
  'KRC',
  'M',
] as const
export type Variation = (typeof VARIATIONS)[number]

export const trackSize = (model: Model) => TRACK_SIZE[model]
export const sectorsPerTrack = (model: Model) => TRACK_SIZE[model] / SECTOR_SIZE
export const trackNumber = (model: Model, sector: number) =>
  1 + Math.floor(sector / sectorsPerTrack(model))
/** KH-965i / KH-970 load a single pattern ("page" models) instead of the whole track. */
export const isPageModel = (model: Model) => model === 'KH-965i' || model === 'KH-970'

const LOC_TABLE_END = -240 // u16: track size - pattern table bytes
const LOC_AVAILABLE = -256 // u16: end of pattern data, measured from end of track
const LOC_VARIATIONS = -243 // u8 bitmask
const INITIAL_AVAILABLE = 288
const ENTRY_SIZE = 7

const pad = (n: number, width: number) => String(n).padStart(width, '0')

export interface PatternEntry {
  offset: number
  rows: number
  stitches: number
  flag: number
  number: number
}

export class Track extends Memory {
  readonly model: Model

  constructor(model: Model, data?: Uint8Array) {
    super(TRACK_SIZE[model])
    this.model = model
    this.setWord(LOC_TABLE_END, this.size)
    this.growTable()
    this.setWord(LOC_AVAILABLE, INITIAL_AVAILABLE)
    if (data) {
      if (data.length !== this.size) {
        throw new Error(`Data is ${data.length} bytes, ${model} track is ${this.size} bytes`)
      }
      this.data = new Uint8Array(data)
      if (this.entry(0).number < FIRST_PATTERN_NUMBER) {
        throw new Error(`Data is not a valid ${model} track`)
      }
    }
  }

  // ---- pattern table ----

  tableBytes(): number {
    return this.size - this.getWord(LOC_TABLE_END)
  }

  tableLength(): number {
    return Math.floor(this.tableBytes() / ENTRY_SIZE)
  }

  entry(i: number): PatternEntry {
    if (i >= this.tableLength()) throw new Error(`Pattern table index ${i} out of range`)
    const loc = ENTRY_SIZE * i
    const d = this.getBcd(loc + 2, 10)
    return {
      offset: this.getWord(loc),
      rows: +d.slice(0, 3),
      stitches: +d.slice(3, 6),
      flag: +d.slice(6, 7),
      number: +d.slice(7, 10),
    }
  }

  entries(): PatternEntry[] {
    return Array.from({ length: this.tableLength() }, (_, i) => this.entry(i)).filter(
      (e) => e.offset !== 0,
    )
  }

  private setEntry(i: number, e: PatternEntry): void {
    const digits = pad(e.rows, 3) + pad(e.stitches, 3) + pad(e.flag, 1) + pad(e.number, 3)
    if (digits.length !== 10) throw new Error(`Pattern table info out of range (${digits})`)
    const loc = ENTRY_SIZE * i
    this.setWord(loc, e.offset)
    this.setNibbles(loc + 2, digits)
  }

  /**
   * Append an empty entry; the last table entry is always empty, numbered with the number the
   * next pattern gets: the lowest one not in use (the KM does the same, see the KH-930 dumps).
   */
  private growTable(): void {
    const i = this.tableLength()
    this.setWord(LOC_TABLE_END, this.getWord(LOC_TABLE_END) - ENTRY_SIZE)
    this.setEntry(i, { offset: 0, rows: 0, stitches: 0, flag: 0, number: this.nextNumber(i) })
  }

  /** Lowest pattern number not used by the first `n` entries. */
  private nextNumber(n = this.tableLength()): number {
    const used = new Set<number>()
    for (let j = 0; j < n; j++) {
      const e = this.entry(j)
      if (e.offset !== 0) used.add(e.number)
    }
    let number = FIRST_PATTERN_NUMBER
    while (used.has(number)) number++
    return number
  }

  // ---- pattern data ----

  availableOffset(): number {
    return this.getWord(LOC_AVAILABLE)
  }

  freeBytes(): number {
    return this.size - (this.tableBytes() + ENTRY_SIZE) - this.availableOffset()
  }

  /**
   * Store an encoded pattern (see pattern.ts) in the first empty table entry, as `number` or the
   * lowest number not in use; return its number.
   */
  addPattern(data: Uint8Array, rows: number, stitches: number, number = this.nextNumber()): number {
    if (data.length > this.freeBytes()) throw new Error('Not enough space in track for pattern')
    if (number < FIRST_PATTERN_NUMBER || number > 999) throw new Error(`Pattern number ${number} is not 901..999`)
    const offset = this.availableOffset()
    const n = this.tableLength()
    for (let i = 0; i < n; i++) {
      if (this.entry(i).offset !== 0) continue
      this.setEntry(i, { offset, rows, stitches, flag: 0, number })
      if (i === n - 1) this.growTable()
      this.setBytes(-(offset + data.length), data)
      this.setWord(LOC_AVAILABLE, offset + data.length)
      return number
    }
    throw new Error('Pattern table has no empty entry')
  }

  /** Select a pattern (901 by default) on selector 2, centered at `position`, one copy, row 1. */
  setSelector(position: number, number = FIRST_PATTERN_NUMBER): void {
    this.setNibbles(-22, `2${pad(number, 3)}`)
    // motif2 copies, motif1 position, motif1 copies, selector1 position
    this.setNibbles(-6, pad(0, 3) + pad(position, 3) + pad(1, 3) + pad(position, 3))
    this.setNibbles(-254, '0001')
    this.setNibbles(-242, '83')
  }

  setVariation(name: Variation, on = true): void {
    const mask = 1 << VARIATIONS.indexOf(name)
    const b = this.getBytes(LOC_VARIATIONS, 1)[0]
    this.setBytes(LOC_VARIATIONS, [on ? b | mask : b & ~mask])
  }

  variation(name: Variation): boolean {
    return !!(this.getBytes(LOC_VARIATIONS, 1)[0] & (1 << VARIATIONS.indexOf(name)))
  }

  sector(sectorNumber: number): Uint8Array {
    const loc = (sectorNumber % sectorsPerTrack(this.model)) * SECTOR_SIZE
    return this.data.slice(loc, loc + SECTOR_SIZE)
  }

  /** Sectors the KM reads to load this track (assumes a single pattern). */
  dataSectors(): number {
    return isPageModel(this.model)
      ? 1 + Math.floor((this.availableOffset() - 1) / SECTOR_SIZE)
      : sectorsPerTrack(this.model)
  }
}
