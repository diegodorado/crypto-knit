// For a Brother, the canvas is always one numbered pattern (901, 902, …) of the machine's memory
// as edited here (the draft): drawing changes that pattern in the draft, a new picture becomes a
// new number, and the machine gets it all on the next load.
import type { Brother } from '../brother.ts'
import { addPattern, emptyMemory, patternsIn, replacePattern, select } from './compose.ts'
import { patternKey } from './library.ts'
import { fromSlots } from './pattern.ts'
import { Track } from './track.ts'
import { writeYarns } from './yarns.ts'
import type { KnitPattern } from '../types.ts'
import { DEFAULT_ASPECT, DEFAULT_THREADS } from '../../pattern.ts'

/** The memory shown and edited here: the draft if any, else the last known memory. */
export interface Working {
  data: Uint8Array
  draft: boolean
  at: string
  source?: 'pulled' | 'loaded'
}

export function working(m: Brother): Working | null {
  const d = m.library.draft()
  if (d) return { data: d.data, draft: true, at: d.at }
  const mem = m.library.memory()
  return mem ? { data: mem.data, draft: false, at: mem.at, source: mem.source } : null
}

/** The draft differs from what the machine is known to have. */
export function hasUnloadedChanges(m: Brother): boolean {
  const d = m.library.draft()
  if (!d) return false
  const mem = m.library.memory()
  return !mem || mem.data.length !== d.data.length || mem.data.some((b, i) => b !== d.data[i])
}

/**
 * Save the draft ready to load: the first pattern selected to knit (selector 2, centered; any
 * other is picked on the machine as usual), and the yarns of all noted, so the machine keeps them.
 */
export function saveDraft(m: Brother, data: Uint8Array): Uint8Array {
  let stamped = data
  try {
    const patterns = patternsIn(m.model, data)
    if (patterns.length) stamped = select(new Track(m.model, data), patterns[0].number).data
    stamped = writeYarns(m.model, stamped, patterns, (p) => m.library.metaFor(p))
  } catch {
    // a memory with problems is saved as it is (it can't be loaded anyway)
  }
  m.library.saveDraft(stamped)
  return stamped
}

const asMachine = (kp: KnitPattern) => fromSlots(kp.width, kp.height, kp.indexes, kp.colors)

/** The number of the pattern in the working memory with exactly the canvas's stitches, if any. */
export function findInMemory(m: Brother, kp: KnitPattern): number | null {
  const w = working(m)
  if (!w) return null
  const key = patternKey(asMachine(kp))
  try {
    return patternsIn(m.model, w.data).find((p) => patternKey(p) === key)?.number ?? null
  } catch {
    return null
  }
}

export interface SyncResult {
  /** The number the canvas is now, or the one it still is if the change didn't fit. */
  number: number | null
  error?: string
}

/**
 * Put the canvas into the draft as pattern `number`, or as a new number if it has none or that
 * one is gone. Its yarns are remembered so the memory shows it as drawn.
 */
export function syncToDraft(m: Brother, kp: KnitPattern, number: number | null): SyncResult {
  const w = working(m)
  const base = w?.data ?? emptyMemory(m.model)
  try {
    const pattern = asMachine(kp)
    const stored = patternsIn(m.model, base)
    const existing = number === null ? undefined : stored.find((p) => p.number === number)
    const meta = {
      threads: (kp.threads ?? DEFAULT_THREADS).slice(0, kp.colors),
      colors: kp.colors,
      aspect: kp.aspect ?? DEFAULT_ASPECT,
      width: kp.width,
      height: kp.height,
    }
    let data: Uint8Array
    if (existing) {
      if (patternKey(existing) === patternKey(pattern)) {
        // same stitches: only new yarns or stitch ratio make a change (they go in the memory too)
        const known = m.library.metaFor(pattern)
        const same = known && known.aspect === meta.aspect && known.threads.join() === meta.threads.join()
        if (same) return { number }
        m.library.rememberPattern(pattern, meta)
        saveDraft(m, base)
        return { number }
      }
      data = replacePattern(m.model, base, number!, pattern).data
    } else {
      const r = addPattern(m.model, base, pattern)
      data = r.track.data
      number = r.number
    }
    m.library.rememberPattern(pattern, meta)
    saveDraft(m, data)
    return { number }
  } catch (e) {
    return { number, error: e instanceof Error ? e.message : String(e) }
  }
}

/**
 * Get the memory ready to load with the canvas in it: the draft (or the known memory) with the
 * canvas synced, the first pattern selected. Returns the image, or an error if the canvas doesn't fit.
 */
export function memoryToSend(
  m: Brother,
  kp: KnitPattern,
  number: number | null,
): { data: Uint8Array; number: number } | { error: string } {
  const r = syncToDraft(m, kp, number)
  if (r.error || r.number === null) return { error: r.error ?? 'Not in memory' }
  const data = saveDraft(m, working(m)!.data)
  return { data, number: r.number }
}

/**
 * Which pattern of the memory draft the canvas is (null: none yet, it's added on the next change),
 * and why its last change couldn't go in, if it couldn't.
 */
export class CanvasLink {
  number: number | null = null
  error: string | null = null

  /** A change to the canvas: into the draft, as its number (or a new one). */
  sync(m: Brother, kp: KnitPattern): void {
    const r = syncToDraft(m, kp, this.number)
    this.number = r.number
    this.error = r.error ?? null
  }

  /** Find the canvas in the memory by its stitches (on load, a machine change, a pull); none without a Brother. */
  bind(m: Brother | null, kp: KnitPattern): void {
    this.set(m ? findInMemory(m, kp) : null)
  }

  /** The canvas is pattern `n` now (or none). */
  set(n: number | null): void {
    this.number = n
    this.error = null
  }
}
