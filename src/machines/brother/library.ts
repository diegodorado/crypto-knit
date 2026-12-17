// What the browser remembers about one Brother machine, since the machine itself only keeps stitches:
// - per pattern sent: the yarns, colors and stitch ratio, keyed by a fingerprint of the stitches,
//   so a pattern pulled back from the machine (even renumbered) is shown with its real yarns;
// - the last known memory image: pulled from the machine, or the track it finished loading.
import { readTrack, type Pattern } from './pattern.ts'
import type { Track, Model } from './track.ts'

export interface PatternMeta {
  /** Yarn colors per slot, slot 0 first (2-color: background, contrast). */
  threads: string[]
  colors: number
  /** Stitch height / width, as the app shows it. */
  aspect: number
  /** The whole picture it was cut from: a tall one is split over several tracks. */
  width: number
  height: number
  track: number
  tracks: number
  sentAt: string
}

export interface SentMeta {
  threads: string[]
  colors: number
  aspect: number
  width: number
  height: number
}

export interface SavedMemory {
  data: Uint8Array
  at: string
  /** pulled: saved by the machine (552); loaded: what the machine finished loading from us (551). */
  source: 'pulled' | 'loaded'
}

/** Remembered patterns per machine, newest kept. */
const MAX_META = 300

/** The bits of a localStorage this needs; a Map-backed one stands in where there is none (Node). */
export type KeyValue = Pick<Storage, 'getItem' | 'setItem'>

export function memoryStorage(): KeyValue {
  const m = new Map<string, string>()
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v) }
}

/** FNV-1a over size, stitches and memo: what the machine stores of a pattern, nothing else. */
export function patternKey(p: Pattern): string {
  let h = 0x811c9dc5
  const add = (b: number) => (h = Math.imul(h ^ (b & 0xff), 0x01000193) >>> 0)
  const add16 = (n: number) => {
    add(n >> 8)
    add(n)
  }
  add16(p.width)
  add16(p.height)
  for (let i = 0; i < p.width * p.height; i++) add(p.stitches[i] ? 1 : 0)
  for (let i = 0; i < p.height; i++) add(p.memo?.[i] ?? 0)
  return `${p.width}x${p.height}-${h.toString(16).padStart(8, '0')}`
}

const toBase64 = (b: Uint8Array) => {
  let s = ''
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000))
  return btoa(s)
}
const fromBase64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))

export class MachineLibrary {
  private metaKey: string
  private memoryKey: string
  private draftKey: string

  constructor(
    readonly model: Model,
    private store: KeyValue = globalThis.localStorage ?? memoryStorage(),
  ) {
    this.metaKey = `brother-meta:${model}`
    this.memoryKey = `brother-memory:${model}`
    this.draftKey = `brother-draft:${model}`
  }

  private allMeta(): Record<string, PatternMeta> {
    try {
      const m = JSON.parse(this.store.getItem(this.metaKey) ?? '{}')
      return m && typeof m === 'object' ? m : {}
    } catch {
      return {}
    }
  }

  /** Remember how the tracks just built (one pattern each) were meant to look. */
  rememberSent(tracks: Track[], meta: SentMeta): void {
    tracks.forEach((t, i) => {
      for (const p of readTrack(t)) this.rememberPattern(p, meta, i + 1, tracks.length)
    })
  }

  /** Remember how one pattern was meant to look (track `track` of `tracks` of the picture). */
  rememberPattern(p: Pattern, meta: SentMeta, track = 1, tracks = 1): void {
    const all = this.allMeta()
    all[patternKey(p)] = {
      ...meta,
      threads: meta.threads.slice(0, meta.colors),
      track,
      tracks,
      sentAt: new Date().toISOString(),
    }
    const newest = Object.entries(all)
      .sort((a, b) => b[1].sentAt.localeCompare(a[1].sentAt))
      .slice(0, MAX_META)
    this.store.setItem(this.metaKey, JSON.stringify(Object.fromEntries(newest)))
  }

  metaFor(p: Pattern): PatternMeta | undefined {
    return this.allMeta()[patternKey(p)]
  }

  /** A memory image edited here (patterns added, replaced, deleted) and not loaded yet. */
  saveDraft(data: Uint8Array): void {
    this.store.setItem(this.draftKey, JSON.stringify({ at: new Date().toISOString(), data: toBase64(data) }))
  }

  draft(): { data: Uint8Array; at: string } | null {
    try {
      const m = JSON.parse(this.store.getItem(this.draftKey) ?? 'null')
      return m && typeof m.data === 'string' ? { data: fromBase64(m.data), at: String(m.at) } : null
    } catch {
      return null
    }
  }

  clearDraft(): void {
    this.store.setItem(this.draftKey, 'null')
  }

  saveMemory(data: Uint8Array, source: SavedMemory['source']): SavedMemory {
    const saved = { data: Uint8Array.from(data), at: new Date().toISOString(), source }
    this.store.setItem(this.memoryKey, JSON.stringify({ at: saved.at, source, data: toBase64(saved.data) }))
    return saved
  }

  memory(): SavedMemory | null {
    try {
      const m = JSON.parse(this.store.getItem(this.memoryKey) ?? 'null')
      if (!m || typeof m.data !== 'string') return null
      return { data: fromBase64(m.data), at: String(m.at), source: m.source === 'loaded' ? 'loaded' : 'pulled' }
    } catch {
      return null
    }
  }
}
