// A quick sample gallery: 16x16 CC0 pixel-art cats from the Pixel Atlas dataset
// (huggingface.co/datasets/Angais/pixel-art-atlas-1.4m), saved once in gallery.json with the
// images inline (the dataset's own image links are signed and expire), so nothing is fetched.
// A stand-in until the app has a gallery of its own.

export interface GalleryImage {
  id: string
  title: string
  /** The image (a data URL), shown and imported. */
  thumbnail: string
  /** Credit line for the status bar. */
  attribution: string
  /** Pixel art: scale with nearest neighbor, never smooth. */
  pixelated: boolean
}

const COUNT = 50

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

/** COUNT random cats, picked once per page load (the file loads on first open, as its own chunk). */
export function loadGallery(): Promise<GalleryImage[]> {
  cached ??= import('./gallery.json').then(({ default: cats }) =>
    sample(cats, COUNT).map((c) => ({
      id: c.id,
      title: c.title,
      thumbnail: c.image,
      attribution: `"${c.title}" · Pixel Atlas sprite #${c.id} · CC0 (AI-generated with Krea 2)`,
      pixelated: true,
    })),
  )
  return cached
}
