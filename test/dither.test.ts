// Run: yarn test
import assert from 'node:assert/strict'
import { hexToOklab, rgbToOklab } from '../src/color.ts'
import { DITHER_METHODS, type DitherMethod, ditherCells, KERNELS, validDither } from '../src/dither.ts'
import { cellsFromImage, type ImageColors } from '../src/pattern.ts'

const BLACK = hexToOklab('#000000')
const WHITE = hexToOklab('#ffffff')
/** Black on slot 1 and white on slot 0 (the background), the others unused. */
const BW: ImageColors = [WHITE, BLACK, null, null]
const DITHERING = DITHER_METHODS.filter((m) => m !== 'off')

const image = (w: number, h: number, f: (x: number, y: number) => [number, number, number, number?]) => {
  const rgba = new Uint8ClampedArray(w * h * 4)
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const [r, g, b, a = 255] = f(x, y)
      rgba.set([r, g, b, a], (y * w + x) * 4)
    }
  return rgba
}

/** The gray whose OKLab lightness is nearest to L. */
const grayAt = (L: number) => {
  let best = 0
  for (let v = 0; v < 256; v++)
    if (Math.abs(rgbToOklab(v, v, v).L - L) < Math.abs(rgbToOklab(best, best, best).L - L)) best = v
  return best
}

/** A small photo-like image: a diagonal gradient with some color. */
const gradient = (w: number, h: number) =>
  image(w, h, (x, y) => [(x * 255) / Math.max(1, w - 1), (y * 255) / Math.max(1, h - 1), ((x + y) * 97) % 256])

const share = (cells: Uint8Array, slot: number) => cells.filter((c) => c === slot).length / cells.length

function testOnlyPaletteSlots() {
  const colors: ImageColors = [WHITE, hexToOklab('#a03020'), hexToOklab('#205080'), null]
  const rgba = gradient(23, 17)
  for (const method of DITHER_METHODS)
    for (const strength of [0.3, 1]) {
      const cells = ditherCells(rgba, 23, 17, colors, { method, strength })
      assert.equal(cells.length, 23 * 17)
      assert.ok(
        cells.every((c) => c <= 2),
        `${method}: a slot outside the palette`,
      )
    }
}

function testOffAndZeroAreNearest() {
  const colors: ImageColors = [WHITE, BLACK, hexToOklab('#c08040'), hexToOklab('#4060a0')]
  const rgba = gradient(20, 12)
  const plain = cellsFromImage(rgba, colors)
  assert.deepEqual(ditherCells(rgba, 20, 12, colors, { method: 'off', strength: 1 }), plain)
  for (const method of DITHERING)
    assert.deepEqual(ditherCells(rgba, 20, 12, colors, { method, strength: 0 }), plain, method)
}

function testDeterministic() {
  const rgba = gradient(30, 30)
  for (const method of DITHERING) {
    const a = ditherCells(rgba, 30, 30, BW, { method, strength: 0.8 })
    const b = ditherCells(rgba, 30, 30, BW, { method, strength: 0.8 })
    assert.deepEqual(a, b, method)
  }
}

function testCheckerAtMidTone() {
  const v = grayAt((BLACK.L + WHITE.L) / 2)
  const rgba = image(8, 6, () => [v, v, v])
  const cells = ditherCells(rgba, 8, 6, BW, { method: 'checker', strength: 1 })
  for (let y = 0; y < 6; y++)
    for (let x = 1; x < 8; x++) assert.notEqual(cells[y * 8 + x], cells[y * 8 + x - 1], `row ${y} alternates`)
  for (let x = 0; x < 8; x++) assert.notEqual(cells[8 + x], cells[x], `column ${x} alternates`)
  // half the strength: a quarter of the far color
  const half = ditherCells(rgba, 8, 6, BW, { method: 'checker', strength: 0.5 })
  assert.equal(Math.min(share(half, 0), share(half, 1)), 0.25)
}

function testOrderedShares() {
  // a quarter of the way from black to white: a quarter white with 4x4
  const v = grayAt(BLACK.L + (WHITE.L - BLACK.L) * 0.24)
  const rgba = image(16, 16, () => [v, v, v])
  const cells = ditherCells(rgba, 16, 16, BW, { method: 'bayer4', strength: 1 })
  assert.equal(share(cells, 0), 0.25)
  // never three yarns in one flat tone, whatever the palette
  const four: ImageColors = [WHITE, BLACK, hexToOklab('#c04030'), hexToOklab('#3070b0')]
  for (const [r, g, b] of [
    [128, 128, 128],
    [200, 120, 90],
    [60, 90, 140],
  ]) {
    const flat = ditherCells(
      image(8, 8, () => [r, g, b]),
      8,
      8,
      four,
      { method: 'bayer4', strength: 1 },
    )
    assert.ok(new Set(flat).size <= 2, `${[r, g, b]}: ${new Set(flat).size} yarns`)
  }
}

function testDiffusionKeepsTheTone() {
  const v = grayAt((BLACK.L + WHITE.L) / 2)
  const rgba = image(40, 40, () => [v, v, v])
  for (const method of ['floyd', 'atkinson', 'jarvis', 'stucki', 'sierra'] as DitherMethod[]) {
    const s = share(ditherCells(rgba, 40, 40, BW, { method, strength: 1 }), 0)
    assert.ok(s > 0.4 && s < 0.6, `${method}: ${s} white at a mid tone`)
  }
}

function testNoRunawayError() {
  // white with no white yarn: all of it the lightest yarn, no dark streaks from piled-up error
  const colors: ImageColors = [hexToOklab('#808080'), BLACK, null, null]
  const rgba = image(24, 24, () => [255, 255, 255])
  for (const method of ['floyd', 'atkinson'] as DitherMethod[])
    assert.equal(share(ditherCells(rgba, 24, 24, colors, { method, strength: 1 }), 0), 1, method)
}

function testEdgesAndTinyImages() {
  for (const [w, h] of [
    [1, 1],
    [1, 9],
    [9, 1],
    [2, 2],
    [3, 5],
  ])
    for (const method of DITHER_METHODS) {
      const cells = ditherCells(gradient(w, h), w, h, BW, { method, strength: 1 })
      assert.equal(cells.length, w * h)
      assert.ok(
        cells.every((c) => c === 0 || c === 1),
        `${method} ${w}x${h}`,
      )
    }
  // a palette with no colors at all: every stitch slot 0
  assert.ok(
    ditherCells(gradient(4, 4), 4, 4, [null, null, null, null], { method: 'floyd', strength: 1 }).every((c) => !c),
  )
}

function testTransparentAndForeground() {
  const v = grayAt(0.5)
  // a transparent column in the middle: slot 0, and the dither goes on around it
  const rgba = image(9, 9, (x) => (x === 4 ? [0, 0, 0, 0] : [v, v, v]))
  for (const method of DITHERING) {
    const cells = ditherCells(rgba, 9, 9, BW, { method, strength: 1 })
    for (let y = 0; y < 9; y++) assert.equal(cells[y * 9 + 4], 0, `${method}: transparent is slot 0`)
  }
  // the person never gets the background slot, however light
  const colors: ImageColors = [WHITE, BLACK, hexToOklab('#909090'), null]
  const person = Uint8Array.from({ length: 81 }, (_, i) => +(i % 9 < 5))
  const light = image(9, 9, () => [250, 250, 250])
  for (const method of DITHERING) {
    const cells = ditherCells(light, 9, 9, colors, { method, strength: 1 }, { foreground: person })
    cells.forEach((c, i) => person[i] && assert.notEqual(c, 0, `${method}: person on the background slot`))
  }
}

function testOutlineAndPlain() {
  const colors: ImageColors = [WHITE, BLACK, hexToOklab('#a06040'), null]
  const w = 12,
    h = 10
  const rgba = gradient(w, h)
  // a column of outline and a block of features
  const outline = Uint8Array.from({ length: w * h }, (_, i) => +(i % w === 6))
  const plain = Uint8Array.from({ length: w * h }, (_, i) => +(i % w < 3 && Math.floor(i / w) < 3))
  const nearest = cellsFromImage(rgba, colors)
  for (const method of DITHER_METHODS) {
    const cells = ditherCells(rgba, w, h, colors, { method, strength: 1 }, { outline, plain })
    cells.forEach((c, i) => outline[i] && assert.equal(c, 1, `${method}: outline is the darkest yarn`))
    cells.forEach((c, i) => plain[i] && assert.equal(c, nearest[i], `${method}: features undithered`))
  }
  // the person's outline: the darkest yarn that isn't the background, even if the background is darker
  const dark: ImageColors = [BLACK, hexToOklab('#808080'), WHITE, null]
  const person = new Uint8Array(w * h).fill(1)
  const cells = ditherCells(rgba, w, h, dark, { method: 'floyd', strength: 1 }, { foreground: person, outline })
  cells.forEach((c, i) => outline[i] && assert.equal(c, 1))
  // the outline is a wall: what is on one side doesn't change the dither on the other
  const left = (c: Uint8Array) => [...c].filter((_, i) => i % w < 6).join()
  const other = gradient(w, h)
  for (let i = 0; i < w * h; i++) if (i % w > 6) other.set([255, 0, 0, 255], i * 4)
  for (const method of ['floyd', 'jarvis', 'stucki', 'sierra'] as DitherMethod[]) {
    // even rows run left to right, odd ones back: the left side gets error from the right only through the wall
    const a = ditherCells(rgba, w, h, colors, { method, strength: 1 }, { outline })
    const b = ditherCells(other, w, h, colors, { method, strength: 1 }, { outline })
    assert.equal(left(a), left(b), method)
  }
}

function testKernels() {
  // every kernel passes on all of the error (Atkinson 6/8), only forward
  for (const [name, k] of Object.entries(KERNELS)) {
    const sum = k.reduce((s, [, , wt]) => s + wt, 0)
    assert.ok(Math.abs(sum - (name === 'atkinson' ? 0.75 : 1)) < 1e-9, `${name}: ${sum}`)
    assert.ok(
      k.every(([dx, dy]) => dy > 0 || dx > 0),
      `${name} only forward`,
    )
  }
  assert.equal(KERNELS.jarvis.length, 12)
  assert.equal(KERNELS.stucki.length, 12)
  assert.equal(KERNELS.sierra.length, 10)
}

function testMethodsDiffer() {
  const rgba = gradient(32, 32)
  const out = DITHER_METHODS.map((method) => ditherCells(rgba, 32, 32, BW, { method, strength: 1 }).join())
  for (let i = 0; i < out.length; i++)
    for (let j = i + 1; j < out.length; j++)
      assert.notEqual(out[i], out[j], `${DITHER_METHODS[i]} and ${DITHER_METHODS[j]} look the same`)
}

function testValidDither() {
  for (const m of DITHER_METHODS) assert.ok(validDither(m))
  assert.ok(!validDither('burkes'))
  assert.ok(!validDither(undefined))
}

testOnlyPaletteSlots()
testOffAndZeroAreNearest()
testDeterministic()
testCheckerAtMidTone()
testOrderedShares()
testDiffusionKeepsTheTone()
testNoRunawayError()
testEdgesAndTinyImages()
testTransparentAndForeground()
testOutlineAndPlain()
testKernels()
testMethodsDiffer()
testValidDither()
console.log('ok dither')
