// Small helpers used across the app, the machine code and the CLI.

/** Text made safe to put inside HTML (element content or a quoted attribute). */
export const escapeHtml = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`)

/** FNV-1a, 32 bits, over `bytes[from..to)`. */
export function fnv1a(bytes: ArrayLike<number>, from = 0, to = bytes.length): number {
  let h = 0x811c9dc5
  for (let i = from; i < to; i++) h = Math.imul(h ^ (bytes[i] & 0xff), 0x01000193) >>> 0
  return h
}

/** Base64, in chunks: spreading a large array into one call would pass the engine's argument limit. */
export function toBase64(bytes: Uint8Array): string {
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}

/** Base64 or its URL form (- and _, padding left out) back to bytes. */
export const fromBase64 = (s: string) =>
  Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))

/** Base64 for a URL: - and _ in place of + and /, no padding. */
export const toBase64Url = (bytes: Uint8Array) =>
  toBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

/** A date for a file name: 2026-12-16T21-10-06. */
export const fileStamp = (iso = new Date().toISOString()) => iso.replace(/[:.]/g, '-').slice(0, 19)

/** A canvas's 2D context, read back often (getImageData). */
export function getContext(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  const context = canvas.getContext('2d', { willReadFrequently: true })
  if (!context) throw new Error("Couldn't get canvas context")
  return context
}

/** The element with this id; a missing one is a bug in the page. */
export function $<T extends HTMLElement = HTMLElement>(id: string): T {
  const element = document.getElementById(id) as T | null
  if (!element) throw new Error(`Missing element with id ${id}`)
  return element
}

export const clamp = (val: number, min: number, max: number) => Math.max(min, Math.min(max, val))
