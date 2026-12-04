// Run: yarn test
import assert from 'node:assert/strict'
import { DEFAULT_CATALOG as C, decodeState, encodeState, indexImage, pickThread, resample, sortByDeltaE, toRgba } from '../src/pattern.ts'

const SIZES = [32, 48, 64, 96, 128]

async function testRoundTrip() {
  for (const size of SIZES) {
    const cells = Uint8Array.from({ length: size * size }, (_, i) => (i * 7 + (i >> 5)) % 4)
    const threads = ['#38ee88', '#111111', '#123abc', '#ff55ff']
    const hash = await encodeState({ size, cells, threads })
    assert.match(hash, /^38ee88-111111-123abc-ff55ff\.\d+\.[A-Za-z0-9_-]+$/)
    const back = await decodeState(`#${hash}`, SIZES)
    assert.equal(back.size, size)
    assert.deepEqual(back.threads, threads)
    assert.deepEqual(back.cells, cells)
  }
  await assert.rejects(decodeState('#0123.33.AAAA', SIZES), /unsupported size/)
  await assert.rejects(decodeState('#0113.32.AAAA', SIZES), /yarn/)
  await assert.rejects(decodeState('#111111-111111-222222-333333.32.AAAA', SIZES), /yarn/)
  // links with digit threads point into the default catalog
  const digits = await decodeState('#0123.32.Y2AYeNAwgHYDAA', SIZES)
  assert.deepEqual(digits.threads, C.slice(0, 4))
  assert.equal(digits.cells[16 * 32 + 16], 2)
}

async function testLegacyPng() {
  // saved by the previous version: 32x32, threads 0123, one cell painted with slot 1
  const hash =
    '#0123.iVBORw0KGgoAAAANSUhEUgAAACAAAAAgAQMAAABJtOi3AAAABlBMVEURERFV//8MmRidAAAADUlEQVR4nGNoYBjUAABQIACBBZ3sqwAAAABJRU5ErkJggg=='
  const { size, cells, threads } = await decodeState(hash, SIZES)
  assert.equal(size, 32)
  assert.deepEqual(threads, C.slice(0, 4))
  assert.equal(cells.filter((c) => c === 1).length, 1)
  assert.equal(cells.filter((c) => c === 0).length, 32 * 32 - 1)
  // even older one with transparent background: transparent becomes no color
  const transparent =
    '#0123.iVBORw0KGgoAAAANSUhEUgAAACAAAAAgAQMAAABJtOi3AAAABlBMVEUAAAARERGB6nNqAAAAAnRSTlMA/1uRIrUAAAANSURBVHicY2hgGNQAAFAgAIEFneyrAAAAAElFTkSuQmCC'
  const t = await decodeState(transparent, SIZES)
  assert.ok(t.cells.every((c) => c === 0))
}

function testResample() {
  const cells = Uint8Array.from({ length: 32 * 32 }, (_, i) => ((i % 32) >> 4) + 2 * ((i >> 5) >> 4)) // 4 quadrants
  const big = resample(cells, 32, 64)
  assert.equal(big[0], 0)
  assert.equal(big[63], 1)
  assert.equal(big[64 * 63], 2)
  assert.equal(big[64 * 64 - 1], 3)
  assert.deepEqual(resample(big, 64, 32), cells)
}

function testIndexImage() {
  const size = 32
  // background white, a red block, a cyan block, a few transparent pixels
  const cells = Uint8Array.from({ length: size * size }, (_, i) => (i % size < 8 ? 1 : i % size < 12 ? 2 : 0))
  const colors = [C[3], C[4], C[1], C[0]]
  const rgba = toRgba(cells, colors)
  for (const px of [100, 101, 102]) rgba[px * 4 + 3] = 0
  const out = indexImage(rgba, size)
  assert.notEqual(out.threads[0], C[3], 'transparent takes slot 0, white moves to a later slot')
  assert.equal(new Set(out.threads).size, 4)
  const slotOf = (thread: string) => out.threads.indexOf(thread)
  assert.ok(slotOf(C[3]) > 0 && slotOf(C[4]) > 0 && slotOf(C[1]) > 0, `threads ${out.threads}`)
  for (let i = 0; i < size * size; i++) {
    const expected = [100, 101, 102].includes(i) ? 0 : slotOf(colors[cells[i]])
    assert.equal(out.cells[i], expected, `cell ${i}`)
  }
  // no transparency: the most used color is slot 0
  const opaque = indexImage(toRgba(cells, colors), size)
  assert.equal(opaque.threads[0], C[3])
  assert.equal(opaque.threads[opaque.cells[20]], C[3])
  // yarns come from the given catalog
  const mine = ['#fefefe', '#ee1111', '#33dddd', '#222222', '#808080']
  const own = indexImage(toRgba(cells, colors), size, mine)
  assert.deepEqual(own.threads.slice(0, 3), ['#fefefe', '#ee1111', '#33dddd'])
}

function testPickThread() {
  const t = ['#000000', '#111111', '#222222', '#333333']
  assert.deepEqual(pickThread(t, 1, '#666666'), ['#000000', '#666666', '#222222', '#333333'], 'free color')
  assert.deepEqual(pickThread(t, 1, '#333333'), ['#000000', '#333333', '#222222', '#111111'], 'color in use: swap')
  assert.deepEqual(pickThread(t, 2, '#222222'), t, 'own color')
}

function testSortByDeltaE() {
  const sorted = sortByDeltaE(['#0000ff', '#ff0000', '#ee2200', '#ffffff', '#cc0000'], '#ff0000')
  assert.equal(sorted[0], '#ff0000')
  assert.deepEqual(sorted.slice(1, 3).sort(), ['#cc0000', '#ee2200'])
  assert.equal(sorted.at(-1) === '#ff0000', false)
}

for (const t of [testRoundTrip, testLegacyPng, testResample, testIndexImage, testPickThread, testSortByDeltaE]) {
  await t()
  console.log(`ok ${t.name}`)
}
