// The yarns of each pattern, kept in the machine's own memory so a pull brings them back on any
// computer: the machine stores only stitches and color numbers, and never reads this note.
//
// The note sits in the free space at a fixed place, past the largest pattern table the machine
// can have (98 patterns + the empty slot): the table never grows into it, and this app keeps its
// pattern data clear of it (see reservedBytes). A pattern entered on the machine could still fill
// memory up to it; a checksum tells, and the note is then ignored.
//
//   "CKY1"  u8 count  count × entry  u32 FNV-1a of all before
//   entry:  u16 number, u32 stitch fingerprint (patternKey), u8 colors, u16 aspect × 1000,
//           u16 picture width, u16 picture height, u8 track, u8 tracks, colors × rgb
import { fnv1a } from '../../util.ts'
import { patternKey, type PatternMeta } from './library.ts'
import type { Pattern } from './pattern.ts'
import { isPageModel, Track, trackSize, type Model } from './track.ts'

/** Past 99 table entries of 7 bytes. */
export const YARNS_AT = 704
const MAGIC = [0x43, 0x4b, 0x59, 0x31] // CKY1
const HEADER = 4 + 1
const CHECKSUM = 4
const MAX_COLORS = 9
const ENTRY_FIXED = 15
/** The most one entry takes (its colors as many as a memo digit allows). */
export const YARN_ENTRY_MAX = ENTRY_FIXED + 3 * MAX_COLORS

/** Whether this model's memory carries the note: whole-memory models with room for it. */
export const carriesYarns = (model: Model) => !isPageModel(model) && trackSize(model) >= 16 * 1024

/** Bytes from the start of memory kept for the table and the note, for `patterns` patterns. */
export const reservedBytes = (model: Model, patterns: number) =>
  carriesYarns(model) ? YARNS_AT + HEADER + patterns * YARN_ENTRY_MAX + CHECKSUM : 0

export type Yarns = Pick<PatternMeta, 'threads' | 'colors' | 'aspect' | 'width' | 'height' | 'track' | 'tracks'>

interface Numbered extends Pattern {
  number: number
}

const fingerprint = (p: Pattern) => parseInt(patternKey(p).split('-')[1], 16)

/**
 * The memory with the note written over its old one (the area cleared first), for the patterns
 * whose yarns are known. A copy; unchanged if the model carries none.
 */
export function writeYarns(
  model: Model,
  data: Uint8Array,
  patterns: Numbered[],
  yarnsOf: (p: Pattern) => Yarns | undefined,
): Uint8Array {
  const out = Uint8Array.from(data)
  if (!carriesYarns(model)) return out
  const bytes: number[] = [...MAGIC, 0]
  const u16 = (n: number) => bytes.push((n >> 8) & 0xff, n & 0xff)
  const u32 = (n: number) => bytes.push((n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff)
  let count = 0
  for (const p of patterns) {
    const y = yarnsOf(p)
    if (!y || y.colors < 1 || y.colors > MAX_COLORS || y.threads.length < y.colors) continue
    u16(p.number)
    u32(fingerprint(p))
    bytes.push(y.colors)
    u16(Math.round(y.aspect * 1000))
    u16(y.width)
    u16(y.height)
    bytes.push(y.track, y.tracks)
    for (const t of y.threads.slice(0, y.colors)) {
      const n = parseInt(t.replace('#', ''), 16)
      bytes.push((n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff)
    }
    count++
  }
  bytes[4] = count
  u32(fnv1a(bytes))
  // never over pattern data: a memory built without the room (a full track of one tall pattern) gets no note
  const dataStart = out.length - new Track(model, out).availableOffset()
  if (YARNS_AT + bytes.length > dataStart) return out
  const end = Math.min(reservedBytes(model, patterns.length), dataStart)
  out.fill(0, YARNS_AT, end)
  out.set(bytes, YARNS_AT)
  return out
}

/** The yarns noted for each stored pattern (by number), if the note is there, whole, and the pattern unchanged. */
export function readYarns(model: Model, data: Uint8Array, patterns: Numbered[]): Map<number, Yarns> {
  const found = new Map<number, Yarns>()
  if (!carriesYarns(model) || data.length !== trackSize(model)) return found
  const d = data
  if (MAGIC.some((b, i) => d[YARNS_AT + i] !== b)) return found
  const u16 = (i: number) => (d[i] << 8) | d[i + 1]
  const u32 = (i: number) => ((d[i] << 24) | (d[i + 1] << 16) | (d[i + 2] << 8) | d[i + 3]) >>> 0
  const count = d[YARNS_AT + 4]
  const entries: { number: number; key: number; yarns: Yarns }[] = []
  let i = YARNS_AT + HEADER
  for (let n = 0; n < count; n++) {
    if (i + ENTRY_FIXED > d.length) return found
    const colors = d[i + 6]
    if (colors < 1 || colors > MAX_COLORS || i + ENTRY_FIXED + 3 * colors > d.length) return found
    const threads = Array.from({ length: colors }, (_, c) => {
      const at = i + ENTRY_FIXED + 3 * c
      return `#${[d[at], d[at + 1], d[at + 2]].map((b) => b.toString(16).padStart(2, '0')).join('')}`
    })
    entries.push({
      number: u16(i),
      key: u32(i + 2),
      yarns: {
        colors,
        threads,
        aspect: u16(i + 7) / 1000,
        width: u16(i + 9),
        height: u16(i + 11),
        track: d[i + 13],
        tracks: d[i + 14],
      },
    })
    i += ENTRY_FIXED + 3 * colors
  }
  if (i + CHECKSUM > d.length || u32(i) !== fnv1a(d, YARNS_AT, i)) return found
  for (const e of entries) {
    const p = patterns.find((q) => q.number === e.number)
    // a pattern changed on the machine keeps its number but not its stitches: its note no longer applies
    if (p && fingerprint(p) === e.key) found.set(e.number, e.yarns)
  }
  return found
}
