// Run: yarn test
import assert from 'node:assert/strict'
import UPNGModule from '@pdf-lib/upng'
import { hexToRgb } from '../src/color.ts'
import { decodeState, encodeState, type PatternState } from '../src/pattern.ts'
import { previewLayout } from '../src/share-preview.ts'
import {
  describe,
  ID_PATTERN,
  jpegSize,
  MAX_PREVIEW_BYTES,
  metaTags,
  PREVIEW_H,
  PREVIEW_W,
  previewPng,
  previewProblem,
  shareId,
} from '../worker/share.ts'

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

/** A minimal JPEG header: SOI, an APP0 segment, then a baseline (or progressive) frame header. */
const jpeg = (width: number, height: number, frame = 0xc0, extra = 0) => {
  const app0 = [0xff, 0xe0, 0x00, 0x10, ...'JFIF'.split('').map((c) => c.charCodeAt(0)), 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]
  const sof = [
    0xff,
    frame,
    0x00,
    0x11,
    8,
    height >> 8,
    height & 255,
    width >> 8,
    width & 255,
    3,
    1,
    0x22,
    0,
    2,
    0x11,
    1,
    3,
    0x11,
    1,
  ]
  return Uint8Array.from([0xff, 0xd8, ...app0, ...sof, ...new Array(extra).fill(0)])
}

function testPreviewUploads() {
  assert.deepEqual(jpegSize(jpeg(1200, 630)), { width: 1200, height: 630 })
  assert.deepEqual(jpegSize(jpeg(300, 5000, 0xc2)), { width: 300, height: 5000 }, 'progressive')
  // a Huffman table segment (0xc4) sits in the frame markers' range but is not one
  const withTable = jpeg(1200, 630)
  const dht = [0xff, 0xc4, 0x00, 0x04, 0, 0]
  const withDht = Uint8Array.from([...withTable.subarray(0, 20), ...dht, ...withTable.subarray(20)])
  assert.deepEqual(jpegSize(withDht), { width: 1200, height: 630 })
  assert.equal(jpegSize(new TextEncoder().encode('<svg></svg>')), null)
  assert.equal(jpegSize(Uint8Array.from([0xff, 0xd8])), null, 'cut short')
  assert.equal(previewProblem(jpeg(PREVIEW_W, PREVIEW_H)), null)
  assert.equal(previewProblem(jpeg(PREVIEW_W, PREVIEW_H + 1)), `not ${PREVIEW_W} x ${PREVIEW_H}`)
  assert.equal(previewProblem(Uint8Array.from([0x89, 0x50, 0x4e, 0x47])), 'not a JPEG')
  assert.equal(previewProblem(jpeg(PREVIEW_W, PREVIEW_H, 0xc0, MAX_PREVIEW_BYTES)), 'too big')
}

function testLayout() {
  // inside the image with its margin, centered, stitches whole pixels wide and as tall as the ratio
  for (const [w, h, aspect] of [
    [64, 64, 1.5],
    [200, 400, 1],
    [8, 8, 3],
    [200, 8, 0.5],
  ]) {
    const l = previewLayout(w, h, aspect)
    assert.ok(l.x0 >= 0 && l.y0 >= 0 && l.x0 + l.pw <= PREVIEW_W && l.y0 + l.ph <= PREVIEW_H, `${w}x${h} fits`)
    assert.ok(Math.abs(PREVIEW_W - l.pw - 2 * l.x0) <= 1 && Math.abs(PREVIEW_H - l.ph - 2 * l.y0) <= 1, 'centered')
    assert.ok(Math.abs(l.sy / l.sx - aspect) < 1e-9)
    if (l.sx >= 2) assert.equal(l.sx, Math.floor(l.sx))
  }
}

await testShareId()
await testPreview()
testMetaTags()
testPreviewUploads()
testLayout()
console.log('ok share')
