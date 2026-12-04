// Run: yarn test
import assert from 'node:assert/strict'
import { decodeState, encodeState, indexImage, pickThread, resample, threadRgb, toRgba } from '../src/pattern.ts'

const SIZES = [32, 48, 64, 96, 128]

async function testRoundTrip() {
  for (const size of SIZES) {
    const cells = Uint8Array.from({ length: size * size }, (_, i) => (i * 7 + (i >> 5)) % 4)
    const threads = [5, 0, 7, 2]
    const hash = await encodeState({ size, cells, threads })
    assert.match(hash, /^5072\.\d+\.[A-Za-z0-9_-]+$/)
    const back = await decodeState(`#${hash}`, SIZES)
    assert.equal(back.size, size)
    assert.deepEqual(back.threads, threads)
    assert.deepEqual(back.cells, cells)
  }
  await assert.rejects(decodeState('#0123.33.AAAA', SIZES), /unsupported size/)
  await assert.rejects(decodeState('#0113.32.AAAA', SIZES), /thread/)
}

async function testLegacyPng() {
  // saved by the previous version: 32x32, threads 0123, one cell painted with slot 1
  const hash =
    '#0123.iVBORw0KGgoAAAANSUhEUgAAACAAAAAgAQMAAABJtOi3AAAABlBMVEURERFV//8MmRidAAAADUlEQVR4nGNoYBjUAABQIACBBZ3sqwAAAABJRU5ErkJggg=='
  const { size, cells, threads } = await decodeState(hash, SIZES)
  assert.equal(size, 32)
  assert.deepEqual(threads, [0, 1, 2, 3])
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
  const rgba = toRgba(cells, [3, 4, 1, 0])
  for (const px of [100, 101, 102]) rgba[px * 4 + 3] = 0
  const out = indexImage(rgba, size)
  assert.equal(out.threads[0] === 3, false, 'transparent takes slot 0, white moves to a later slot')
  assert.equal(new Set(out.threads).size, 4)
  const slotOf = (thread: number) => out.threads.indexOf(thread)
  assert.ok(slotOf(3) > 0 && slotOf(4) > 0 && slotOf(1) > 0, `threads ${out.threads}`)
  for (let i = 0; i < size * size; i++) {
    const expected = [100, 101, 102].includes(i) ? 0 : slotOf([3, 4, 1][cells[i]])
    assert.equal(out.cells[i], expected, `cell ${i}`)
  }
  // no transparency: the most used color is slot 0
  const opaque = indexImage(toRgba(cells, [3, 4, 1, 0]), size)
  assert.equal(opaque.threads[0], 3)
  assert.deepEqual(threadRgb(opaque.threads[opaque.cells[20]]), threadRgb(3))
}

function testPickThread() {
  assert.deepEqual(pickThread([0, 1, 2, 3], 1, 6), [0, 6, 2, 3], 'free color')
  assert.deepEqual(pickThread([0, 1, 2, 3], 1, 3), [0, 3, 2, 1], 'color in use: swap')
  assert.deepEqual(pickThread([0, 1, 2, 3], 2, 2), [0, 1, 2, 3], 'own color')
}

for (const t of [testRoundTrip, testLegacyPng, testResample, testIndexImage, testPickThread]) {
  await t()
  console.log(`ok ${t.name}`)
}
