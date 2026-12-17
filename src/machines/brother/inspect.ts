// Read a knitting machine's memory (a saved "floppy" track) and check that it is sound:
// the pattern table, the pointers and every stored pattern. Used by scripts/brother-pull.ts.
import { decodeRows, encodeRows, patternBytes, toSlots, type Pattern } from './pattern.ts'
import { FIRST_PATTERN_NUMBER, Track, VARIATIONS, trackSize, type Model } from './track.ts'

const ENTRY_SIZE = 7
const INITIAL_AVAILABLE = 288

export interface StoredPattern extends Pattern {
  number: number
  /** Where its data starts, counted from the end of memory (the table's offset). */
  offset: number
  bytes: number
  /** Colors the memo says it is knitted with (2: no color memo). */
  colors: number
  /** Palette slot per cell (top row first), when the memo reads as a multicolor pattern. */
  slots?: Uint8Array
  problems: string[]
  /** Harmless oddities (the pattern reads fine), e.g. padding bits the machine left set. */
  warnings: string[]
}

export interface Inspection {
  model: Model
  size: number
  tableEntries: number
  availableOffset: number
  freeBytes: number
  variations: string[]
  /** Selector and pattern number the machine has selected. */
  selected: { selector: string; pattern: string } | null
  patterns: StoredPattern[]
  /** Problems with the memory as a whole; each pattern has its own too. */
  problems: string[]
  /** Oddities that don't stop a load. */
  warnings: string[]
}

const hex = (n: number) => `0x${n.toString(16).padStart(4, '0')}`

/** Everything in a saved memory, with what is wrong with it. Never throws on bad data. */
export function inspectMemory(model: Model, data: Uint8Array): Inspection {
  const problems: string[] = []
  const warnings: string[] = []
  const size = trackSize(model)
  if (data.length !== size) {
    problems.push(`memory is ${data.length} bytes, a ${model} has ${size}`)
    const fixed = new Uint8Array(size)
    fixed.set(data.slice(0, size))
    data = fixed
  }
  const t = new Track(model)
  t.data = new Uint8Array(data)

  const tableBytes = t.tableBytes()
  const okTable = tableBytes > 0 && tableBytes % ENTRY_SIZE === 0 && tableBytes <= 100 * ENTRY_SIZE
  if (!okTable)
    problems.push(`pattern table pointer ${hex(t.getWord(-240))} gives ${tableBytes} bytes, not a whole table`)
  const avail = t.availableOffset()
  if (avail < INITIAL_AVAILABLE || avail > size) problems.push(`free-memory pointer ${avail} is out of range`)

  const result: Inspection = {
    model,
    size,
    tableEntries: okTable ? tableBytes / ENTRY_SIZE : 0,
    availableOffset: avail,
    freeBytes: t.freeBytes(),
    variations: VARIATIONS.filter((v) => t.variation(v)),
    selected: null,
    patterns: [],
    problems,
    warnings,
  }
  if (result.freeBytes < 0) problems.push(`pattern table and pattern data overlap (${result.freeBytes} bytes free)`)

  try {
    const sel = t.getBcd(-22, 4)
    result.selected = { selector: sel[0], pattern: sel.slice(1) }
  } catch {
    // no selection stored (e.g. fresh memory): fine
  }
  if (!okTable) return result

  const used: [number, number, number][] = []
  const numbers = new Set<number>()
  for (let i = 0; i < result.tableEntries; i++) {
    const loc = ENTRY_SIZE * i
    const offset = t.getWord(loc)
    let digits: string
    try {
      digits = t.getBcd(loc + 2, 10)
    } catch {
      problems.push(
        `table entry ${i}: not BCD (${Array.from(t.getBytes(loc, 7), (b) => b.toString(16).padStart(2, '0')).join(' ')})`,
      )
      continue
    }
    const rows = +digits.slice(0, 3)
    const stitches = +digits.slice(3, 6)
    const number = +digits.slice(7, 10)
    const last = i === result.tableEntries - 1
    // an empty entry: offset 0 (img2track, this app) or past the end (the KM writes 0xffe8)
    if (offset === 0 || offset > size) {
      if (!last) problems.push(`table entry ${i} (pattern ${number}) is empty but not the last`)
      continue
    }
    // the last entry is the empty slot for the next pattern; after a memory clear (888, or a load
    // the machine refused) it keeps the bytes of whatever was there: leftovers, not a pattern
    if (last) {
      warnings.push(`the empty table slot still holds old bytes (pattern ${number}): leftovers of a cleared memory`)
      continue
    }
    const p = inspectPattern(t, { number, offset, rows, stitches })
    if (numbers.has(number)) p.problems.push(`pattern number ${number} appears twice in the table`)
    numbers.add(number)
    if (offset + p.bytes > avail)
      p.problems.push(`its data runs past the free-memory pointer (${offset + p.bytes} > ${avail})`)
    for (const [o, len, n] of used) {
      if (offset < o + len && o < offset + p.bytes) p.problems.push(`its data overlaps pattern ${n}`)
    }
    used.push([offset, p.bytes, number])
    result.patterns.push(p)
  }
  return result
}

function inspectPattern(
  t: Track,
  e: { number: number; offset: number; rows: number; stitches: number },
): StoredPattern {
  const problems: string[] = []
  const { number, offset, rows, stitches } = e
  if (number < FIRST_PATTERN_NUMBER || number > 999) problems.push(`pattern number ${number} is not 901..999`)
  if (stitches < 1 || stitches > 200) problems.push(`${stitches} stitches is not 1..200`)
  if (rows < 1 || rows > 999) problems.push(`${rows} rows is not 1..999`)
  if (offset < INITIAL_AVAILABLE) problems.push(`its data offset ${offset} is inside the machine's working area`)
  const bytes = patternBytes(rows, stitches)
  const base = { number, offset, bytes, width: stitches, height: rows, colors: 2 }
  if (problems.length || offset + bytes > t.size) {
    return {
      ...base,
      stitches: new Uint8Array(0),
      memo: [],
      problems: problems.length ? problems : ['its data runs past the end of memory'],
      warnings: [],
    }
  }
  const raw = t.getBytes(-(offset + bytes), bytes)
  const p = decodeRows(raw, rows, stitches)
  // what we would write for these rows: any difference is padding bits the machine left set
  const again = encodeRows(p, 0, rows)
  const differ = raw.reduce((n, b, i) => n + (b !== again[i] ? 1 : 0), 0)
  const warnings = differ ? [`${differ} bytes have padding bits set (the rows themselves read fine)`] : []
  const memo = Array.from(p.memo!)
  if (memo.some((m) => m > 9))
    problems.push(`memo has non-digit values (${[...new Set(memo.filter((m) => m > 9))].join(', ')})`)

  // a multicolor pattern: memo cycles N..1 every N rows (what img2track and this app write)
  const top = Math.max(...memo)
  let colors = 2
  let slots: Uint8Array | undefined
  if (top >= 3 && top <= 9 && rows % top === 0) {
    try {
      slots = toSlots(p, top)
      colors = top
    } catch {
      // the memo is notes, not a color cycle
    }
  }
  return { ...base, ...p, colors, slots, problems, warnings }
}

/** Pattern as text, one character per stitch (# contrast, . background; for 3+ colors the color number 1..N, as the memo shows it). */
export function asciiArt(p: StoredPattern): string {
  const rows: string[] = []
  if (p.slots) {
    const h = p.height / p.colors
    for (let r = 0; r < h; r++)
      rows.push(Array.from(p.slots.slice(r * p.width, (r + 1) * p.width), (c) => c + 1).join(''))
  } else {
    for (let r = 0; r < p.height; r++) {
      rows.push(Array.from(p.stitches.slice(r * p.width, (r + 1) * p.width), (s) => (s ? '#' : '.')).join(''))
    }
  }
  return rows.join('\n')
}
