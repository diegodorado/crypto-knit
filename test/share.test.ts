// Run: yarn test
import assert from 'node:assert/strict'
import UPNGModule from '@pdf-lib/upng'
import { hexToRgb } from '../src/color.ts'
import { decodeState, encodeState, type PatternState } from '../src/pattern.ts'
import { describe, ID_PATTERN, metaTags, PREVIEW_H, PREVIEW_W, previewPng, shareId } from '../worker/share.ts'

const UPNG: typeof UPNGModule = (UPNGModule as unknown as { default?: typeof UPNGModule }).default ?? UPNGModule

/** A pattern: a diagonal split in two colors, with one stitch of a third in the corner. */
const pattern = (width: number, height: number, aspect = 1.5): PatternState => {
  const cells = Uint8Array.from({ length: width * height }, (_, i) => +(i % width > Math.floor(i / width)))
  cells[0] = 2
  return { width, height, aspect, cells, threads: ['#f2ead8', '#3a2a24', '#c04030', '#3070b0'], colors: 3 }
}

async function testShareId() {
  const text = await encodeState(pattern(40, 30))
  const id = await shareId(text)
  assert.equal(id, await shareId(text), 'the same pattern, the same id')
  assert.match(id, new RegExp(`^${ID_PATTERN}$`))
  assert.equal(id.length, 8)
  assert.equal((await shareId(text, 9)).length, 12)
  assert.notEqual(id, await shareId(await encodeState(pattern(40, 31))), 'another pattern, another id')
  // what is stored opens as the same pattern
  const back = await decodeState(text)
  assert.deepEqual([...back.cells], [...pattern(40, 30).cells])
}

async function testPreview() {
  for (const [w, h, aspect] of [
    [40, 30, 1.5],
    [200, 400, 1],
    [8, 8, 3],
    [200, 8, 0.5],
  ]) {
    const s = pattern(w, h, aspect)
    const bytes = await previewPng(s)
    const img = UPNG.decode(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer)
    assert.equal(img.width, PREVIEW_W)
    assert.equal(img.height, PREVIEW_H)
    const rgba = new Uint8Array(UPNG.toRGBA8(img)[0])
    const at = (x: number, y: number) => [...rgba.subarray((y * PREVIEW_W + x) * 4, (y * PREVIEW_W + x) * 4 + 3)]
    // the corner is background; every color in the image is the background or one of the yarns
    assert.deepEqual(at(0, 0), [...hexToRgb('#ebe7df')])
    const allowed = new Set(['#ebe7df', ...s.threads.slice(0, s.colors)].map((c) => hexToRgb(c).join()))
    for (let i = 0; i < rgba.length; i += 4 * 997)
      assert.ok(allowed.has([...rgba.subarray(i, i + 3)].join()), `${w}x${h}: a color outside the yarns`)
    // all three yarns show, the corner stitch too
    const seen = new Set<string>()
    for (let i = 0; i < rgba.length; i += 4) seen.add(`${rgba[i]},${rgba[i + 1]},${rgba[i + 2]}`)
    assert.equal(seen.size, 4, `${w}x${h}: background and 3 yarns`)
  }
  // the pattern's shape: a square pattern of tall stitches is taller than wide
  const tall = await previewPng(pattern(30, 30, 2))
  const img = UPNG.decode(tall.buffer.slice(tall.byteOffset, tall.byteOffset + tall.byteLength) as ArrayBuffer)
  const rgba = new Uint8Array(UPNG.toRGBA8(img)[0])
  const bg = hexToRgb('#ebe7df').join()
  const isBg = (x: number, y: number) =>
    [...rgba.subarray((y * PREVIEW_W + x) * 4, (y * PREVIEW_W + x) * 4 + 3)].join() === bg
  let wide = 0
  for (let x = 0; x < PREVIEW_W; x++) if (!isBg(x, PREVIEW_H / 2)) wide++
  let high = 0
  for (let y = 0; y < PREVIEW_H; y++) if (!isBg(PREVIEW_W / 2, y)) high++
  assert.ok(high > wide * 1.8 && high < wide * 2.2, `tall stitches: ${wide} wide, ${high} high`)
}

function testMetaTags() {
  const s = pattern(64, 48)
  const tags = metaTags(s, 'https://x.dev/p/abcdefgh', 'https://x.dev/p/abcdefgh.png')
  assert.match(tags, /<meta property="og:image" content="https:\/\/x.dev\/p\/abcdefgh.png" \/>/)
  assert.match(tags, /og:title" content="A knitting pattern, 64 × 48 stitches, 3 colors"/)
  assert.match(tags, /twitter:card" content="summary_large_image"/)
  assert.equal(describe({ ...s, colors: 2 }), '64 × 48 stitches, 2 colors')
  // nothing from the URL can break out of an attribute
  assert.ok(!metaTags(s, 'https://x.dev/p/"><script>', 'x').includes('"><script>'))
}

await testShareId()
await testPreview()
testMetaTags()
console.log('ok share')
