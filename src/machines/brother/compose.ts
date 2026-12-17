// Several patterns in one memory image (one track): add, replace, delete, select. Every change
// rebuilds the track from its decoded patterns; the machine's working state starts clean (see
// rebuild). The numbers run 901, 902, … with no gaps: a deleted pattern's followers move down.

/** The first number the machine gives your own patterns. */
export const FIRST_NUMBER = 901
import { inspectMemory } from './inspect.ts'
import { encodeRows, patternBytes, type Pattern } from './pattern.ts'
import { Track, trackSize, VARIATIONS, type Model } from './track.ts'
import { carriesYarns, reservedBytes, YARN_ENTRY_MAX } from './yarns.ts'

export interface MemoryPattern extends Pattern {
  number: number
}

/** The patterns stored in a memory image, as they'd be rebuilt. */
export function patternsIn(model: Model, data: Uint8Array): MemoryPattern[] {
  const r = inspectMemory(model, data)
  if (r.problems.length) throw new Error(`Memory has problems: ${r.problems.join('; ')}`)
  return r.patterns.map((p) => {
    if (p.problems.length && !p.stitches.length) throw new Error(`Pattern ${p.number}: ${p.problems.join('; ')}`)
    return { width: p.width, height: p.height, stitches: p.stitches, memo: p.memo, number: p.number }
  })
}

/** An empty memory, as after the machine's memory clear (888), with no pattern selected. */
export const emptyMemory = (model: Model) => new Track(model).data

/**
 * A track holding `patterns` (in this order, with their numbers), from a clean working state.
 * The machine's own state in `base` (row counters and pointers into its pattern data) isn't kept:
 * the pointers would land where the old patterns were, and a KH-940 given such a memory clears
 * it. Only what was chosen survives: the selected pattern (if still there) and the variations.
 */
export function rebuild(
  model: Model,
  base: Uint8Array,
  patterns: MemoryPattern[],
  /** Old number to new, when patterns were renumbered (a number left out: that pattern is gone). */
  renumbered?: Map<number, number>,
): Track {
  if (base.length !== trackSize(model)) throw new Error(`Memory is ${base.length} bytes, not ${trackSize(model)}`)
  const t = new Track(model)
  for (const p of patterns) {
    // three BCD digits in the pattern table
    if (p.height > 999) throw new Error(`Pattern ${p.number}: ${p.height} rows, the machine takes 999`)
    t.addPattern(encodeRows(p, 0, p.height), p.height, p.width, p.number)
  }
  // the yarn note's place stays clear (yarns.ts)
  const over = reservedBytes(model, patterns.length) - (t.size - t.availableOffset())
  if (over > 0) throw new Error(`Doesn't fit: ${over} bytes more than the memory has free`)
  const old = new Track(model, base)
  const was = selectedNumber(model, base)
  const selected = was !== null && renumbered ? (renumbered.get(was) ?? null) : was
  if (selected !== null && patterns.some((p) => p.number === selected)) {
    select(t, selected)
    for (const v of VARIATIONS) t.setVariation(v, old.variation(v))
  }
  return t
}

/** Bytes a pattern needs in memory: its data and one more table entry (or, where the memory keeps yarns, its yarn note, the table having its own room). */
export const bytesNeeded = (p: Pattern, model?: Model) =>
  patternBytes(p.height, p.width) + (model && carriesYarns(model) ? YARN_ENTRY_MAX : 7)

/** Free bytes in a memory image, for patterns added here: past the table and the yarn note's place. */
export function freeBytes(model: Model, data: Uint8Array): number {
  const t = new Track(model, data)
  const below = Math.max(t.tableBytes() + 7, reservedBytes(model, t.tableLength() - 1))
  return t.size - t.availableOffset() - below
}

export function addPattern(model: Model, base: Uint8Array, p: Pattern): { track: Track; number: number } {
  const patterns = patternsIn(model, base)
  if (patterns.length >= 98) throw new Error('The machine holds 98 patterns of yours at most')
  const free = freeBytes(model, base)
  if (bytesNeeded(p, model) > free) throw new Error(`Needs ${bytesNeeded(p, model)} bytes, ${free} free`)
  const used = new Set(patterns.map((q) => q.number))
  let number = FIRST_NUMBER
  while (used.has(number)) number++
  const track = rebuild(model, base, [...patterns, { ...p, number }])
  return { track: select(track, number), number }
}

export function replacePattern(model: Model, base: Uint8Array, number: number, p: Pattern): Track {
  const patterns = patternsIn(model, base)
  if (!patterns.some((q) => q.number === number)) throw new Error(`No pattern ${number}`)
  return rebuild(
    model,
    base,
    patterns.map((q) => (q.number === number ? { ...p, number } : q)),
  )
}

/** Delete pattern `number`; the ones after it move down a number, so they stay 901, 902, … */
export function deletePattern(model: Model, base: Uint8Array, number: number): Track {
  const patterns = patternsIn(model, base)
  if (!patterns.some((q) => q.number === number)) throw new Error(`No pattern ${number}`)
  const kept = patterns.filter((q) => q.number !== number).sort((a, b) => a.number - b.number)
  const renumbered = new Map(kept.map((q, i) => [q.number, FIRST_NUMBER + i]))
  return rebuild(
    model,
    base,
    kept.map((q) => ({ ...q, number: renumbered.get(q.number)! })),
    renumbered,
  )
}

/** The number pattern `n` has after deleting `deleted` (null: it was the one deleted). */
export const numberAfterDelete = (n: number, deleted: number) => (n === deleted ? null : n > deleted ? n - 1 : n)

/**
 * Select a pattern to knit after loading: selector 2, centered, row 1; DOUBLE LENGTH on for a
 * multicolor pattern (memo cycling 3+ colors) and off otherwise, since it applies to whatever is selected.
 */
export function select(t: Track, number: number): Track {
  const p = inspectMemory(t.model, t.data).patterns.find((q) => q.number === number)
  if (!p) throw new Error(`No pattern ${number}`)
  t.setSelector(Math.floor(p.width / 2), number)
  t.setVariation('DOUBLE LENGTH', p.colors > 2)
  return t
}

export const selectPattern = (model: Model, base: Uint8Array, number: number) => select(new Track(model, base), number)

/** The pattern number selected in a memory image, if one of the stored ones. */
export function selectedNumber(model: Model, data: Uint8Array): number | null {
  const r = inspectMemory(model, data)
  const n = Number(r.selected?.pattern)
  return r.patterns.some((p) => p.number === n) ? n : null
}
