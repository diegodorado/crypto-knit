// Run: yarn test
import assert from 'node:assert/strict'
import { hexToOklab } from '../src/color.ts'
import {
  DEFAULT_CATALOG as C,
  brushRect,
  cellsFromImage,
  reduceColors,
  yarnMatches,
  cropCells,
  decodeState,
  encodeState,
  floodFill,
  indexImage,
  moveSlot,
  pickThread,
  resample,
  sortByHue,
  stamp,
  strokeLine,
  toRgba,
} from '../src/pattern.ts'

const SIZES: [number, number][] = [
  [32, 32],
  [8, 8],
  [60, 24],
  [24, 60],
  [200, 400],
  [33, 17],
]

async function testRoundTrip() {
  for (const [width, height] of SIZES) {
    const cells = Uint8Array.from({ length: width * height }, (_, i) => (i * 7 + (i >> 5)) % 4)
    const threads = ['#38ee88', '#111111', '#123abc', '#ff55ff']
    const aspect = width % 2 ? 1.25 : 1.5
    const hash = await encodeState({ width, height, aspect, cells, threads, colors: 4 })
    assert.match(hash, /^38ee88-111111-123abc-ff55ff\.\d+x\d+@[\d,]+\.[A-Za-z0-9_-]+$/)
    assert.ok(hash.includes(`.${width}x${height}@${String(aspect).replace('.', ',')}.`))
    const back = await decodeState(`#${hash}`)
    assert.equal(back.width, width)
    assert.equal(back.height, height)
    assert.equal(back.aspect, aspect)
    assert.deepEqual(back.threads, threads)
    assert.deepEqual(back.cells, cells)
    assert.equal(back.colors, 4)
  }
  // fewer colors: only those yarns in the link; spare yarns fill the hidden slots
  for (const colors of [2, 3]) {
    const cells = Uint8Array.from({ length: 64 }, (_, i) => i % colors)
    const threads = ['#38ee88', '#111111', '#123abc', '#ff55ff']
    const hash = await encodeState({ width: 8, height: 8, aspect: 1.5, cells, threads, colors })
    assert.ok(
      hash.startsWith(
        `${threads
          .slice(0, colors)
          .map((t) => t.slice(1))
          .join('-')}.8x8`,
      ),
      hash,
    )
    const back = await decodeState(hash)
    assert.equal(back.colors, colors)
    assert.deepEqual(back.threads.slice(0, colors), threads.slice(0, colors))
    assert.equal(back.threads.length, 4)
    assert.equal(new Set(back.threads).size, 4)
    assert.deepEqual(back.cells, cells)
  }
  await assert.rejects(decodeState('#111111.8x8.AAAA'), /yarn/, 'one color is not a pattern')
  await assert.rejects(decodeState('#0123.7.AAAA'), /unsupported size/)
  await assert.rejects(decodeState('#0123.201x10.AAAA'), /unsupported size/)
  await assert.rejects(decodeState('#0123.32x32@9.AAAA'), /stitch ratio/)
  // whole-number ratio, and links from before the ratio get the default
  const two = await encodeState({
    width: 8,
    height: 8,
    aspect: 2,
    cells: new Uint8Array(64),
    threads: C.slice(0, 4),
    colors: 4,
  })
  assert.ok(two.includes('.8x8@2.'))
  assert.equal((await decodeState(two)).aspect, 2)
  assert.equal((await decodeState(two.replace('@2', ''))).aspect, 1.5)
  await assert.rejects(decodeState('#0113.32.AAAA'), /yarn/)
  await assert.rejects(decodeState('#111111-111111-222222-333333.32.AAAA'), /yarn/)
  // links with digit threads point into the default catalog
  const digits = await decodeState('#0123.32.Y2AYeNAwgHYDAA')
  assert.deepEqual(digits.threads, C.slice(0, 4))
  assert.equal(digits.cells[16 * 32 + 16], 2)
}

async function testLegacyPng() {
  // saved by the previous version: 32x32, threads 0123, one cell painted with slot 1
  const hash =
    '#0123.iVBORw0KGgoAAAANSUhEUgAAACAAAAAgAQMAAABJtOi3AAAABlBMVEURERFV//8MmRidAAAADUlEQVR4nGNoYBjUAABQIACBBZ3sqwAAAABJRU5ErkJggg=='
  const { width, height, cells, threads } = await decodeState(hash)
  assert.equal(width, 32)
  assert.equal(height, 32)
  assert.deepEqual(threads, C.slice(0, 4))
  assert.equal(cells.filter((c) => c === 1).length, 1)
  assert.equal(cells.filter((c) => c === 0).length, 32 * 32 - 1)
  // even older one with transparent background: transparent becomes no color
  const transparent =
    '#0123.iVBORw0KGgoAAAANSUhEUgAAACAAAAAgAQMAAABJtOi3AAAABlBMVEUAAAARERGB6nNqAAAAAnRSTlMA/1uRIrUAAAANSURBVHicY2hgGNQAAFAgAIEFneyrAAAAAElFTkSuQmCC'
  const t = await decodeState(transparent)
  assert.ok(t.cells.every((c) => c === 0))
}

function testResample() {
  const cells = Uint8Array.from({ length: 32 * 32 }, (_, i) => ((i % 32) >> 4) + 2 * ((i >> 5) >> 4)) // 4 quadrants
  const big = resample(cells, 32, 32, 64, 64)
  assert.equal(big[0], 0)
  assert.equal(big[63], 1)
  assert.equal(big[64 * 63], 2)
  assert.equal(big[64 * 64 - 1], 3)
  assert.deepEqual(resample(big, 64, 64, 32, 32), cells)
  // non-square: stretch horizontally only
  const wide = resample(cells, 32, 32, 64, 32)
  assert.equal(wide.length, 64 * 32)
  assert.equal(wide[63], 1)
  assert.equal(wide[64 * 31], 2)
  assert.deepEqual(resample(wide, 64, 32, 32, 32), cells)
}

function testIndexImage() {
  const size = 32
  // background white, a red block, a cyan block, a few transparent pixels
  const cells = Uint8Array.from({ length: size * size }, (_, i) => (i % size < 8 ? 1 : i % size < 12 ? 2 : 0))
  const colors = [C[3], C[4], C[1], C[0]]
  const rgba = toRgba(cells, colors)
  for (const px of [100, 101, 102]) rgba[px * 4 + 3] = 0
  const out = indexImage(rgba, size, size)
  assert.notEqual(out.threads[0], C[3], 'transparent takes slot 0, white moves to a later slot')
  assert.equal(new Set(out.threads).size, 4)
  const slotOf = (thread: string) => out.threads.indexOf(thread)
  assert.ok(slotOf(C[3]) > 0 && slotOf(C[4]) > 0 && slotOf(C[1]) > 0, `threads ${out.threads}`)
  for (let i = 0; i < size * size; i++) {
    const expected = [100, 101, 102].includes(i) ? 0 : slotOf(colors[cells[i]])
    assert.equal(out.cells[i], expected, `cell ${i}`)
  }
  // redrawing the same image with the kept colors gives the same cells (resizing relies on it)
  assert.deepEqual(cellsFromImage(rgba, out.imageColors), out.cells)
  assert.equal(out.imageColors[0], null, 'the transparent slot has no image color')
  // a 2x image: every pixel lands on the slot of its source pixel
  const big = new Uint8ClampedArray(64 * 64 * 4)
  for (let i = 0; i < 64 * 64; i++) {
    const src = ((i >> 7) * 32 + ((i % 64) >> 1)) * 4
    big.set(rgba.subarray(src, src + 4), i * 4)
  }
  const bigCells = cellsFromImage(big, out.imageColors)
  for (let i = 0; i < 64 * 64; i++) assert.equal(bigCells[i], out.cells[(i >> 7) * 32 + ((i % 64) >> 1)])
  // no transparency: the most used color is slot 0
  const opaque = indexImage(toRgba(cells, colors), size, size)
  assert.equal(opaque.threads[0], C[3])
  assert.equal(opaque.threads[opaque.cells[20]], C[3])
  // yarns come from the given catalog
  const mine = ['#fefefe', '#ee1111', '#33dddd', '#222222', '#808080']
  const own = indexImage(toRgba(cells, colors), size, size, mine)
  assert.deepEqual(own.threads.slice(0, 3), ['#fefefe', '#ee1111', '#33dddd'])
  // quantized to 2 colors: only slots 0 and 1, still 4 distinct yarns (the rest spares)
  for (const n of [2, 3]) {
    const few = indexImage(toRgba(cells, colors), size, size, C, n)
    assert.equal(few.colors, n)
    assert.ok(
      few.cells.every((c) => c < n),
      `${n} colors`,
    )
    assert.equal(new Set(few.cells).size, n)
    assert.equal(new Set(few.threads).size, 4)
    assert.ok(few.imageColors.slice(n).every((c) => c === null))
  }
  // with transparency, 2 colors: transparent and one image color
  const twoT = indexImage(rgba, size, size, C, 2)
  assert.deepEqual([...new Set(twoT.cells)].sort(), [0, 1])
}

function testYarnMatches() {
  const imageColors = [null, hexToOklab('#ffffff'), hexToOklab('#c08040'), null]
  const m = yarnMatches(imageColors, ['#111111', '#ffffff', '#ff0000', '#00ff00'], 3)
  assert.equal(m.length, 3, 'only the used slots')
  assert.deepEqual(m[0], { slot: 0, exact: null, yarn: '#111111', distance: 0 })
  assert.equal(m[1].exact, '#ffffff')
  assert.ok(m[1].distance < 1e-6)
  assert.equal(m[2].exact, '#c08040')
  assert.ok(m[2].distance > 0.1, 'brown is far from red')
}

function testReduceColors() {
  const threads = ['#ffffff', '#000000', '#eeeeee', '#222222']
  const cells = Uint8Array.from([0, 1, 2, 3])
  assert.deepEqual([...reduceColors(cells, threads, 2)], [0, 1, 0, 1], 'nearest kept yarn')
  assert.deepEqual([...reduceColors(cells, threads, 3)], [0, 1, 2, 1])
  assert.deepEqual([...reduceColors(cells, threads, 4)], [0, 1, 2, 3])
}

function testPickThread() {
  const t = ['#000000', '#111111', '#222222', '#333333']
  assert.deepEqual(pickThread(t, 1, '#666666'), ['#000000', '#666666', '#222222', '#333333'], 'free color')
  assert.deepEqual(pickThread(t, 1, '#333333'), ['#000000', '#333333', '#222222', '#111111'], 'color in use: swap')
  assert.deepEqual(pickThread(t, 2, '#222222'), t, 'own color')
}

const grid = (cells: Uint8Array, w: number) =>
  Array.from({ length: cells.length / w }, (_, y) => [...cells.slice(y * w, (y + 1) * w)].join('')).join('/')

function testDrawingTools() {
  // brush sizes: odd centered, even leaning up-left, clipped at the edges
  assert.deepEqual(brushRect(5, 5, 1, 10, 10), { x: 5, y: 5, w: 1, h: 1 })
  assert.deepEqual(brushRect(5, 5, 3, 10, 10), { x: 4, y: 4, w: 3, h: 3 })
  assert.deepEqual(brushRect(5, 5, 2, 10, 10), { x: 5, y: 5, w: 2, h: 2 })
  assert.deepEqual(brushRect(0, 9, 3, 10, 10), { x: 0, y: 8, w: 2, h: 2 })

  const c = new Uint8Array(5 * 4)
  assert.ok(stamp(c, 5, 4, 2, 1, 3, 1))
  assert.equal(grid(c, 5), '01110/01110/01110/00000')
  assert.ok(!stamp(c, 5, 4, 2, 1, 1, 1), 'nothing changed')

  // a line without gaps, even when the mouse jumped
  const line = new Uint8Array(6 * 3)
  strokeLine(line, 6, 3, 0, 0, 5, 2, 1, 2)
  assert.equal(grid(line, 6), '220000/002200/000022')

  // fill: edge-joined same color only; the diagonal neighbor stays
  const f = Uint8Array.from([0, 0, 1, 0, 0, 1, 1, 0, 1, 0, 0, 0].slice(0, 12))
  // 4x3: 0010 / 0110 / 1000
  assert.ok(floodFill(f, 4, 3, 0, 0, 3))
  assert.equal(grid(f, 4), '3310/3110/1000')
  assert.ok(!floodFill(f, 4, 3, 0, 0, 3), 'same color: nothing to do')
  assert.ok(floodFill(f, 4, 3, 3, 0, 2))
  assert.equal(grid(f, 4), '3312/3112/1222')
}

function testCropCells() {
  // 4x3, cell value = column + 1 on the middle row, 0 elsewhere... use distinct values per cell
  const cells = Uint8Array.from([1, 2, 3, 1, 2, 3, 1, 2, 3, 1, 2, 3])
  const trimmed = cropCells(cells, 4, 3, { top: 1, left: 1, right: 1, bottom: 0 })
  assert.equal(trimmed.width, 2)
  assert.equal(trimmed.height, 2)
  assert.deepEqual(
    [...trimmed.cells],
    [2, 3, 3, 1].map((_, i) => cells[(1 + (i >> 1)) * 4 + 1 + (i % 2)]),
  )
  // negative adds empty margin
  const padded = cropCells(cells, 4, 3, { top: -1, left: -2, right: 0, bottom: 0 })
  assert.equal(padded.width, 6)
  assert.equal(padded.height, 4)
  assert.ok(
    padded.cells.slice(0, 6).every((c) => c === 0),
    'empty top row',
  )
  assert.deepEqual([...padded.cells.slice(6, 12)], [0, 0, ...cells.slice(0, 4)])
  // and back
  assert.deepEqual(cropCells(padded.cells, 6, 4, { top: 1, left: 2, right: 0, bottom: 0 }).cells, cells)
}

function testMoveSlot() {
  const threads = ['#000000', '#111111', '#222222', '#333333']
  const cells = Uint8Array.from([0, 1, 2, 3, 3, 1])
  // slot 3 to the front: everyone else shifts down one
  const moved = moveSlot({ cells, threads }, 3, 0)
  assert.deepEqual(moved.threads, ['#333333', '#000000', '#111111', '#222222'])
  assert.deepEqual([...moved.cells], [1, 2, 3, 0, 0, 2])
  assert.deepEqual([...moved.newSlotOf], [1, 2, 3, 0])
  // the image is unchanged: each cell keeps its color
  cells.forEach((c, i) => assert.equal(moved.threads[moved.cells[i]], threads[c]))
  // and back
  const back = moveSlot(moved, 0, 3)
  assert.deepEqual(back.threads, threads)
  assert.deepEqual([...back.cells], [...cells])
}

function testSortByHue() {
  const sorted = sortByHue([
    '#2a7f9e',
    '#fafafa',
    '#ff55ff',
    '#ff0000',
    '#111111',
    '#55ffff',
    '#808080',
    '#4ba322',
    '#cc0000',
  ])
  assert.deepEqual(sorted.slice(0, 3), ['#111111', '#808080', '#fafafa'], 'grays first, dark to light')
  assert.deepEqual(sorted.slice(3), ['#cc0000', '#ff0000', '#4ba322', '#55ffff', '#2a7f9e', '#ff55ff'], 'then by hue')
  assert.deepEqual(sortByHue(['#123456', '#123456']), ['#123456'])
}

for (const t of [
  testRoundTrip,
  testLegacyPng,
  testResample,
  testIndexImage,
  testReduceColors,
  testYarnMatches,
  testPickThread,
  testDrawingTools,
  testCropCells,
  testMoveSlot,
  testSortByHue,
]) {
  await t()
  console.log(`ok ${t.name}`)
}
