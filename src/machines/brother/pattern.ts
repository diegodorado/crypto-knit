// Turn a stitch grid into knitting-machine tracks.
import { Track, trackSize, type Model } from './track.ts'

export const MAX_ROWS_PER_TRACK = 998

export interface Pattern {
  /** Needles (≤ 200). */
  width: number
  /** Rows, top row first. */
  height: number
  /** width*height cells, row-major, 1 = contrast yarn, 0 = background. */
  stitches: Uint8Array
  /** One memo digit (0-9) per row, shown on the KM display (e.g. the yarn color). Defaults to 0. */
  memo?: ArrayLike<number>
  /** Set DOUBLE LENGTH (what img2track does for multicolor). */
  doubleLength?: boolean
}

/**
 * Expand an indexed-color grid (values 0..ncolors-1, top row first) into a multicolor
 * double-bed jacquard pattern: each row becomes `ncolors` passes, highest color index first,
 * with the memo showing the 1-based color to feed.
 */
export function expandColors(
  width: number,
  height: number,
  indices: ArrayLike<number>,
  ncolors: number,
): Pattern {
  const order = Array.from({ length: ncolors }, (_, i) => ncolors - 1 - i)
  const stitches = new Uint8Array(width * height * ncolors)
  const memo: number[] = []
  let k = 0
  for (let r = 0; r < height; r++) {
    for (const color of order) {
      for (let x = 0; x < width; x++) stitches[k++] = indices[r * width + x] === color ? 1 : 0
      memo.push(color + 1)
    }
  }
  return { width, height: height * ncolors, stitches, memo, doubleLength: true }
}

/**
 * A pattern of `colors` palette slots (0..colors-1) for the machine. Two colors: single-bed
 * fair isle, slot 0 the background (main yarn), slot 1 the contrast yarn. Three or four:
 * double-bed jacquard, every row knitted once per color (see expandColors), even a color the row
 * doesn't use, so the passes per row stay the same for the whole piece.
 */
export function fromSlots(width: number, height: number, slots: ArrayLike<number>, colors: number): Pattern {
  if (colors < 2 || colors > 4) throw new Error(`Brother machines knit 2 to 4 colors, not ${colors}`)
  if (colors === 2) return { width, height, stitches: Uint8Array.from(slots, (s) => (s ? 1 : 0)) }
  return expandColors(width, height, slots, colors)
}

/**
 * Tracks the machine can load: an FB-100 disc has 80 sectors of 1 KB, so 40 tracks of 2 KB on
 * the KH-930 and 2 of 32 KB on the others (KH-940 service manual: "930 max 40 tracks, 940 max 2").
 */
export const maxTracks = (model: Model) => (model === 'KH-930' ? 40 : 2)

/** Largest even row count that fits one track for this width. */
export function maxRowsPerTrack(model: Model, width: number): number {
  const free = new Track(model).freeBytes()
  const nibblesPerRow = Math.floor((width - 1) / 4) + 1 + 1 // stitch nibbles + 1 memo nibble
  let rows = Math.min(Math.floor(((free - 1) * 2) / nibblesPerRow), MAX_ROWS_PER_TRACK)
  rows -= rows % 2
  return rows
}

/**
 * Encode rows [start, start+count) as the KM pattern blob: each row left-padded to a multiple
 * of 4 bits, the whole bitstream left-padded to a multiple of 8, packed MSB first; then one memo
 * nibble per row (left-padded to an even count), two per byte.
 */
export function encodeRows(p: Pattern, start: number, count: number): Uint8Array {
  const w = p.width
  const rowPad = (4 - (w % 4)) % 4
  const nbits = count * (w + rowPad)
  const lead = (8 - (nbits % 8)) % 8
  const bits = new Uint8Array(lead + nbits)
  let k = lead
  for (let r = start; r < start + count; r++) {
    k += rowPad
    for (let x = 0; x < w; x++) bits[k++] = p.stitches[r * w + x] ? 1 : 0
  }
  const nibs: number[] = []
  for (let r = start; r < start + count; r++) nibs.push(p.memo?.[r] ?? 0)
  if (nibs.length % 2) nibs.unshift(0)

  const out = new Uint8Array(bits.length / 8 + nibs.length / 2)
  for (let i = 0; i < bits.length; i += 8) {
    let b = 0
    for (let j = 0; j < 8; j++) b = (b << 1) | bits[i + j]
    out[i / 8] = b
  }
  for (let i = 0; i < nibs.length; i += 2) out[bits.length / 8 + i / 2] = (nibs[i] << 4) | nibs[i + 1]
  return out
}

/**
 * Split a pattern into tracks, ready to serve. tracks[0] is "track 1", which holds the BOTTOM
 * of the pattern (rows are split from the top, and the last chunk is loaded first).
 */
export function buildTracks(model: Model, p: Pattern): Track[] {
  if (p.width < 1 || p.width > 200) throw new Error(`Width ${p.width} out of range 1..200`)
  if (p.height < 1) throw new Error('Empty pattern')
  const maxRows = maxRowsPerTrack(model, p.width)
  const nsegments = Math.floor((p.height - 1) / maxRows) + 1
  const tracks: Track[] = []
  for (let n = 1; n <= nsegments; n++) {
    const seg = nsegments - n
    const start = seg * maxRows
    const count = Math.min(maxRows, p.height - start)
    const t = new Track(model)
    t.addPattern(encodeRows(p, start, count), count, p.width)
    t.setSelector(Math.floor(p.width / 2))
    if (p.doubleLength) t.setVariation('DOUBLE LENGTH')
    tracks.push(t)
  }
  const max = maxTracks(model)
  if (tracks.length > max) {
    throw new Error(`Pattern too tall for ${model}: needs ${tracks.length} tracks, max ${max}`)
  }
  return tracks
}

export const isTrackData = (model: Model, data: Uint8Array) => data.length === trackSize(model)

// ---- reading back (what the knitting machine sees) ----

/** Bytes a pattern takes in the track: stitch nibbles (rows padded to 4), then memo nibbles. */
export const patternBytes = (rows: number, stitches: number) =>
  Math.ceil((rows * Math.ceil(stitches / 4)) / 2) + Math.ceil(rows / 2)

/** Inverse of encodeRows: the rows of an encoded blob, top row first, and their memo digits. */
export function decodeRows(data: Uint8Array, rows: number, stitches: number): Pattern {
  const rowBits = Math.ceil(stitches / 4) * 4
  const stitchBytes = Math.ceil((rows * rowBits) / 8)
  if (data.length !== stitchBytes + Math.ceil(rows / 2)) {
    throw new Error(`${data.length} bytes is not a ${stitches} × ${rows} pattern`)
  }
  const bit = (i: number) => (data[i >> 3] >> (7 - (i & 7))) & 1
  const lead = stitchBytes * 8 - rows * rowBits
  const out = new Uint8Array(rows * stitches)
  for (let r = 0; r < rows; r++) {
    const start = lead + r * rowBits + (rowBits - stitches)
    for (let x = 0; x < stitches; x++) out[r * stitches + x] = bit(start + x)
  }
  // memo nibbles, high first, left-padded to an even count
  const memo: number[] = []
  const skip = rows % 2
  for (let i = skip; i < rows + skip; i++) {
    const b = data[stitchBytes + (i >> 1)]
    memo.push(i % 2 ? b & 0x0f : b >> 4)
  }
  return { width: stitches, height: rows, stitches: out, memo }
}

/** Every pattern stored in a track, as the machine would read it. */
export function readTrack(t: Track): (Pattern & { number: number })[] {
  return t.entries().map((e) => {
    const len = patternBytes(e.rows, e.stitches)
    return { ...decodeRows(t.getBytes(-(e.offset + len), len), e.rows, e.stitches), number: e.number }
  })
}

/**
 * The whole pattern back from its tracks (tracks[0] = track 1 = the bottom of the pattern), with
 * DOUBLE LENGTH as the tracks have it. Throws if a track does not hold exactly one pattern.
 */
export function joinTracks(tracks: Track[]): Pattern {
  const parts = tracks.map((t, i) => {
    const ps = readTrack(t)
    if (ps.length !== 1) throw new Error(`Track ${i + 1} holds ${ps.length} patterns, not 1`)
    return ps[0]
  })
  const width = parts[0]?.width ?? 0
  if (parts.some((p) => p.width !== width)) throw new Error('Tracks have different widths')
  const top = parts.slice().reverse()
  const height = top.reduce((h, p) => h + p.height, 0)
  const stitches = new Uint8Array(width * height)
  const memo: number[] = []
  let row = 0
  for (const p of top) {
    stitches.set(p.stitches, row * width)
    memo.push(...Array.from(p.memo!))
    row += p.height
  }
  const doubleLength = tracks.every((t) => t.variation('DOUBLE LENGTH'))
  return { width, height, stitches, memo, doubleLength }
}

/** Inverse of fromSlots: the palette slot per cell, top row first. */
export function toSlots(p: Pattern, colors: number): Uint8Array {
  if (colors === 2) return Uint8Array.from(p.stitches)
  if (p.height % colors) throw new Error(`${p.height} rows is not a whole number of ${colors}-color rows`)
  const rows = p.height / colors
  const slots = new Uint8Array(p.width * rows)
  for (let r = 0; r < rows; r++) {
    for (let pass = 0; pass < colors; pass++) {
      const k = r * colors + pass
      const color = (p.memo?.[k] ?? 0) - 1
      if (color !== colors - 1 - pass) throw new Error(`Row ${k}: memo ${color + 1}, expected ${colors - pass}`)
      for (let x = 0; x < p.width; x++) {
        if (!p.stitches[k * p.width + x]) continue
        const i = r * p.width + x
        if (slots[i]) throw new Error(`Stitch ${x} of row ${r} selected for two colors`)
        slots[i] = color
      }
    }
  }
  return slots
}

/**
 * Read the tracks back and check they hold exactly this pattern (what Brother.send serves):
 * a bad floppy image is caught here, before the knitting machine ever loads it.
 */
export function verifyTracks(tracks: Track[], p: Pattern): void {
  const back = joinTracks(tracks)
  const same =
    back.width === p.width &&
    back.height === p.height &&
    back.stitches.every((s, i) => s === (p.stitches[i] ? 1 : 0)) &&
    Array.from(back.memo!).every((m, i) => m === (p.memo?.[i] ?? 0)) &&
    back.doubleLength === !!p.doubleLength
  if (!same) throw new Error('Floppy image check failed: the tracks do not read back as the pattern')
  for (const t of tracks) {
    if (t.freeBytes() < 0) throw new Error('Floppy image check failed: track overflows')
  }
}
