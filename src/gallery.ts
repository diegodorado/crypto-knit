// A quick sample gallery: 16x16 CC0 pixel-art sprites from the Pixel Atlas dataset
// (huggingface.co/datasets/Angais/pixel-art-atlas-1.4m), read through Hugging Face's dataset API,
// no key needed. Its image URLs send CORS headers, so the pixels can be read for import. They are
// signed and expire after a few hours, which is fine: the list is fetched once per page load.

import { CATS } from './gallery-cats.ts'

export interface GalleryImage {
  id: string
  title: string
  /** CORS-enabled image, also what gets imported. */
  thumbnail: string
  /** Credit line for the status bar. */
  attribution: string
  /** Pixel art: scale with nearest neighbor, never smooth. */
  pixelated: boolean
}

const DATASET = 'Angais/pixel-art-atlas-1.4m'
const ROWS = 'https://datasets-server.huggingface.co/rows'
const COUNT = 50

interface Row {
  row: { image: { src: string }; caption: string; row_id: number }
}

/** One sprite by its position in the train split (fast, unlike search and filter). */
async function fetchRow(offset: number): Promise<Row> {
  const params = new URLSearchParams({
    dataset: DATASET,
    config: 'default',
    split: 'train',
    offset: `${offset}`,
    length: '1',
  })
  const res = await fetch(`${ROWS}?${params}`)
  if (!res.ok) throw new Error(`Hugging Face: ${res.status}`)
  return (await res.json()).rows[0]
}

/** n random entries, no repeats. */
const sample = <T>(list: T[], n: number) => {
  const copy = [...list]
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[copy[i], copy[j]] = [copy[j], copy[i]]
  }
  return copy.slice(0, n)
}

let cached: Promise<GalleryImage[]> | null = null

/** COUNT random cats, fetched once per page load; the ones that fail are skipped. */
export function loadGallery(): Promise<GalleryImage[]> {
  cached ??= Promise.allSettled(sample(CATS, COUNT).map(([offset]) => fetchRow(offset)))
    .then((settled) => {
      const rows = settled.flatMap((s) => (s.status === 'fulfilled' ? [s.value] : []))
      if (!rows.length) throw (settled[0] as PromiseRejectedResult).reason
      return rows.map(({ row }) => ({
        id: `${row.row_id}`,
        title: row.caption,
        thumbnail: row.image.src,
        attribution: `"${row.caption}" · Pixel Atlas sprite #${row.row_id} · CC0 (AI-generated with Krea 2)`,
        pixelated: true,
      }))
    })
    .catch((e) => {
      cached = null // let the next open retry
      throw e
    })
  return cached
}
