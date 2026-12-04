// Run: yarn test
import assert from 'node:assert/strict'
import { rgbToOklab } from '../src/color.ts'
import { despeckle, enhance, frameFace, keepAround, portraitPalette } from '../src/portrait.ts'

function testFrameFace() {
  const f = frameFace({ x: 100, y: 100, w: 40, h: 50 }, 0.8)
  assert.equal(f.h, 140)
  assert.equal(f.w, 112)
  assert.equal(f.x + f.w / 2, 120, 'centered on the face')
  assert.ok(f.y < 100 && f.y + f.h > 150, 'room above and below the face')
  // a narrow pattern: the frame grows so the face takes at most half the width
  const narrow = frameFace({ x: 100, y: 100, w: 40, h: 50 }, 0.5)
  assert.equal(narrow.w, 80)
  assert.equal(narrow.h, 160)
  // a tight photo: the frame shrinks to fit inside, down to the face filling 80% of the width
  const tight = frameFace({ x: 30, y: 40, w: 60, h: 70 }, 0.8, { w: 120, h: 160 })
  assert.ok(tight.x >= 0 && tight.x + tight.w <= 120 + 1e-9, `inside: ${JSON.stringify(tight)}`)
  const tighter = frameFace({ x: 10, y: 40, w: 100, h: 70 }, 0.8, { w: 120, h: 160 })
  assert.ok(Math.abs(100 / tighter.w - 0.8) < 1e-9, 'face no more than 80% of the width')
}

function testDespeckle() {
  // 5x3: a lone 2 in a field of 1 goes; a pair of 3 stays
  const cells = Uint8Array.from([1, 1, 1, 1, 1, 1, 2, 1, 3, 3, 1, 1, 1, 1, 1])
  assert.deepEqual([...despeckle(cells, 5, 3)], [1, 1, 1, 1, 1, 1, 1, 1, 3, 3, 1, 1, 1, 1, 1])
  // unless it's kept
  const keep = keepAround([{ x: 0.3, y: 0.5 }], 5, 3, 0)
  assert.equal(keep[6], 1)
  assert.equal(despeckle(cells, 5, 3, keep)[6], 2)
}

function testPortraitPalette() {
  // background white; person: lots of skin, some dark hair, a few very dark eye pixels
  const n = 200
  const rgba = new Uint8Array(n * 4)
  const weight = new Float32Array(n)
  const put = (i: number, rgb: number[], w: number) => {
    rgba.set([...rgb, 255], i * 4)
    weight[i] = w
  }
  for (let i = 0; i < n; i++) {
    if (i < 40) put(i, [255, 255, 255], 0)
    else if (i < 140) put(i, [224, 172, 140], 2) // skin, in the face
    else if (i < 190) put(i, [120, 70, 40], 1) // hair
    else put(i, [20, 15, 15], 2) // eyes
  }
  const colors = portraitPalette(rgba, weight, rgbToOklab(255, 255, 255))
  assert.equal(colors.length, 4)
  assert.ok(colors[0]!.L > 0.99, 'slot 0 is the background')
  const Ls = colors.slice(1).map((c) => c!.L).sort()
  assert.ok(Ls[0] < 0.25, `the eyes keep a dark color of their own: ${Ls}`)
  assert.ok(Ls[2] > 0.7, `skin: ${Ls}`)
  // 3 colors: background and two; 2 colors: background and the dark one
  const three = portraitPalette(rgba, weight, rgbToOklab(255, 255, 255), 3)
  assert.equal(three.length, 4)
  assert.equal(three[3], null)
  assert.ok(three[1] && three[2])
  const two = portraitPalette(rgba, weight, rgbToOklab(255, 255, 255), 2)
  assert.deepEqual(two.slice(2), [null, null])
  assert.ok(two[1]!.L < 0.5, `the yarn is the dark cluster: ${two[1]!.L}`)
}

function testEnhance() {
  // a soft dark dot on the person gets darker; the background is untouched
  const w = 9, h = 9
  const rgba = new Uint8ClampedArray(w * h * 4).fill(200)
  const weight = new Float32Array(w * h).fill(1)
  rgba.set([120, 120, 120, 255], (4 * w + 4) * 4)
  weight[0] = 0
  enhance(rgba, w, h, weight, { radius: 1 })
  assert.ok(rgba[(4 * w + 4) * 4] < 60, `dot ${rgba[(4 * w + 4) * 4]}`)
  assert.equal(rgba[0], 200)
}

for (const t of [testFrameFace, testDespeckle, testPortraitPalette, testEnhance]) {
  t()
  console.log(`ok ${t.name}`)
}
