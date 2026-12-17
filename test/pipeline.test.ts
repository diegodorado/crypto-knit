// Run: yarn test
import assert from 'node:assert/strict'
import {
  CLEANUP_KNOB,
  DITHER_STRENGTH_KNOB,
  IMAGE_STEPS,
  IMAGE_STEP_INFO,
  PHOTO_DEFAULTS,
  PIXEL_DEFAULTS,
  boxBlur,
  cleanup,
  downsample,
  isOn,
  newStepCache,
  processImage,
  softenMask,
  validOrder,
  withStep,
  workSize,
  coverBox,
  resampleArea,
  WORK_LONG_SIDE,
  NO_VIEW,
  OUTLINE_KNOB,
  outlineStitches,
  viewTransform,
  applyAffine,
  panBy,
} from '../src/pipeline.ts'

/** Every step on, every knob neutral: the image must come out as it went in. */
const NEUTRAL = {
  ...PHOTO_DEFAULTS,
  off: [],
  simplify: 0,
  brightness: 0,
  contrast: 0,
  saturation: 0,
  warmth: 0,
  sharpen: 0,
  outline: 0,
}

const gray = (w: number, h: number, v: number) => {
  const rgba = new Uint8ClampedArray(w * h * 4).fill(v)
  for (let i = 0; i < w * h; i++) rgba[i * 4 + 3] = 255
  return rgba
}

function testNeutral() {
  const rgba = gray(6, 4, 90)
  rgba.set([200, 40, 10, 255], 4 * 5)
  const out = processImage(rgba, 6, 4, 2, NEUTRAL)
  for (let i = 0; i < rgba.length; i++) assert.ok(Math.abs(out[i] - rgba[i]) <= 1, `byte ${i}: ${out[i]} vs ${rgba[i]}`)
}

function testTones() {
  // half dark, half light
  const w = 8,
    h = 2
  const rgba = gray(w, h, 100)
  for (let i = 0; i < w * h; i++) if (i % w >= 4) rgba.fill(160, i * 4, i * 4 + 3)
  const spread = (out: Uint8ClampedArray) => out[4 * 4] - out[0]
  assert.ok(spread(processImage(rgba, w, h, 1, { ...NEUTRAL, contrast: 0.8 })) > 60 * 1.5, 'contrast pulls tones apart')
  assert.ok(spread(processImage(rgba, w, h, 1, { ...NEUTRAL, contrast: -0.8 })) < 60 / 1.5, 'and together')
  assert.ok(processImage(rgba, w, h, 1, { ...NEUTRAL, brightness: 0.5 })[0] > 110, 'brightness lifts midtones')
  assert.ok(processImage(rgba, w, h, 1, { ...NEUTRAL, brightness: -0.5 })[0] < 90)
  // warmth: more red than blue
  const warm = processImage(gray(2, 2, 128), 2, 2, 1, { ...NEUTRAL, warmth: 1 })
  assert.ok(warm[0] > warm[2] + 10, `warm ${warm.slice(0, 3)}`)
  // saturation -1: gray
  const red = gray(2, 2, 0)
  for (let i = 0; i < 4; i++) red.set([200, 50, 50, 255], i * 4)
  const desat = processImage(red, 2, 2, 1, { ...NEUTRAL, saturation: -1 })
  assert.ok(Math.abs(desat[0] - desat[1]) < 4 && Math.abs(desat[1] - desat[2]) < 4, `gray ${desat.slice(0, 3)}`)
}

function testBackgroundAndStop() {
  const w = 4,
    h = 1
  const rgba = gray(w, h, 50)
  const mask = Float32Array.from([1, 1, 0, 0])
  const s = { ...NEUTRAL, softness: 0, brightness: 0.8 }
  const out = processImage(rgba, w, h, 1, s, mask)
  assert.equal(out[2 * 4], 255, 'the background becomes white')
  assert.ok(out[0] > 60 && out[0] < 255, 'the person gets the other steps')
  // stopping after the background step: the person is untouched yet
  assert.equal(processImage(rgba, w, h, 1, s, mask, 'background')[0], 50)
  // without a mask, or with the step off, the background stays
  assert.equal(processImage(rgba, w, h, 1, { ...s, brightness: 0 })[2 * 4], 50)
  assert.equal(processImage(rgba, w, h, 1, withStep({ ...s, brightness: 0 }, 'background', false), mask)[2 * 4], 50)
  // a soft mask ramps; a hard one is a step
  const ramp = softenMask(Float32Array.from([0.3, 0.5, 0.7]), 1)
  assert.ok(ramp[0] > 0 && ramp[0] < 0.5 && Math.abs(ramp[1] - 0.5) < 1e-6 && ramp[2] > 0.5 && ramp[2] < 1)
  assert.deepEqual([...softenMask(Float32Array.from([0.4, 0.6]), 0)], [0, 1])
}

function testSharpenSimplify() {
  // a vertical edge: sharpening overshoots on both sides
  const w = 12,
    h = 6
  const rgba = gray(w, h, 60)
  for (let i = 0; i < w * h; i++) if (i % w >= 6) rgba.fill(180, i * 4, i * 4 + 3)
  const at = (out: Uint8ClampedArray, x: number) => out[(3 * w + x) * 4]
  const sharp = processImage(rgba, w, h, 2, { ...NEUTRAL, sharpen: 1 })
  assert.ok(at(sharp, 5) < 60 && at(sharp, 6) > 180, `overshoot ${at(sharp, 5)} ${at(sharp, 6)}`)
  // simplify keeps the edge, smooths the noise
  const noisy = gray(w, h, 60)
  noisy.set([90, 90, 90, 255], (2 * w + 2) * 4)
  const smooth = processImage(noisy, w, h, 2, { ...NEUTRAL, simplify: 3 })
  assert.ok(smooth[(2 * w + 2) * 4] < 80, `speck smoothed: ${smooth[(2 * w + 2) * 4]}`)
  const edge = processImage(rgba, w, h, 2, { ...NEUTRAL, simplify: 3 })
  assert.ok(at(edge, 4) < 70 && at(edge, 7) > 170, 'edge kept')
}

function testOutlineStitches() {
  // dark on the left, light on the right: the darker side of the edge, one stitch thick
  const w = 8,
    h = 3
  const rgba = gray(w, h, 200)
  for (let i = 0; i < w * h; i++) if (i % w < 4) rgba.fill(50, i * 4, i * 4 + 3)
  const marked = (o: Uint8Array) => [...o].flatMap((v, i) => (v ? [i] : []))
  assert.deepEqual(marked(outlineStitches(rgba, w, h, 0.5)), [3, 11, 19])
  assert.deepEqual(marked(outlineStitches(rgba, w, h, 0)), [], 'off at 0')
  // a soft step counts only at a higher outline
  const soft = gray(w, h, 120)
  for (let i = 0; i < w * h; i++) if (i % w < 4) soft.fill(100, i * 4, i * 4 + 3)
  assert.deepEqual(marked(outlineStitches(soft, w, h, 0.2)), [])
  assert.deepEqual(marked(outlineStitches(soft, w, h, 1)), [3, 11, 19])
  // a thin dark line is marked whole; stitches outside the picture don't count
  const line = gray(w, h, 200)
  for (let y = 0; y < h; y++) line.fill(50, (y * w + 5) * 4, (y * w + 5) * 4 + 3)
  assert.deepEqual(marked(outlineStitches(line, w, h, 0.5)), [5, 13, 21])
  const inside = Uint8Array.from({ length: w * h }, (_, i) => +(i % w < 4))
  assert.deepEqual(marked(outlineStitches(rgba, w, h, 0.5, inside)), [], 'the edge of the picture is no edge')
}

function testDownsample() {
  const rgba = new Uint8ClampedArray(4 * 2 * 4)
  // 4x2 → 2x1: left block 0 and 100, right block all 200
  ;[0, 100, 200, 200, 100, 0, 200, 200].forEach((v, i) => rgba.fill(v, i * 4, i * 4 + 4))
  assert.deepEqual([...downsample(rgba, 4, 2, 2)], [50, 50, 50, 50, 200, 200, 200, 200])
}

function testWorkSizeAndCover() {
  // the picture's own proportions, the long side fixed, whatever the pattern
  assert.deepEqual(workSize(400, 400), [WORK_LONG_SIDE, WORK_LONG_SIDE])
  assert.deepEqual(workSize(1000, 500), [WORK_LONG_SIDE, WORK_LONG_SIDE / 2])
  // the largest centered box of a shape: a tall pattern out of a square picture keeps the middle
  assert.deepEqual(coverBox(300, 300, 2 / 3), { x: 50, y: 0, w: 200, h: 300 })
  assert.deepEqual(coverBox(300, 100, 1), { x: 100, y: 0, w: 100, h: 100 })
}

function testResampleArea() {
  const px = (vals: number[]) => {
    const out = new Uint8ClampedArray(vals.length * 4)
    vals.forEach((v, i) => out.fill(v, i * 4, i * 4 + 4))
    return out
  }
  // 4x2 → 2x1 over the whole image: block averages, like downsample
  const img = px([0, 100, 200, 200, 100, 0, 200, 200])
  assert.deepEqual([...resampleArea(img, 4, 2, { x: 0, y: 0, w: 4, h: 2 }, 2, 1)], [...downsample(img, 4, 2, 2)])
  // a box not on pixel edges: [0.5, 2.5) of 0, 100, 200 → half 0, all 100, half 200 = 100
  const row = px([0, 100, 200])
  assert.deepEqual([...resampleArea(row, 3, 1, { x: 0.5, y: 0, w: 2, h: 1 }, 1, 1)], [100, 100, 100, 100])
  // 3 → 2: each output covers 1.5 pixels
  assert.deepEqual(
    [...resampleArea(row, 3, 1, { x: 0, y: 0, w: 3, h: 1 }, 2, 1)].filter((_, i) => i % 4 === 0),
    [33, 167],
  )
  // upscaling just repeats
  assert.deepEqual(
    [...resampleArea(px([10, 90]), 2, 1, { x: 0, y: 0, w: 2, h: 1 }, 4, 1)].filter((_, i) => i % 4 === 0),
    [10, 10, 90, 90],
  )
}

function testCleanup() {
  // 6x3: a lone 2 goes; a pair of 3 goes at minSize 3 but stays at 2
  const cells = Uint8Array.from([1, 1, 1, 1, 1, 1, 1, 2, 1, 3, 3, 1, 1, 1, 1, 1, 1, 1])
  assert.deepEqual([...cleanup(cells, 6, 3, 1)], [...cells], '1 is off')
  assert.deepEqual([...cleanup(cells, 6, 3, 2)], [1, 1, 1, 1, 1, 1, 1, 1, 1, 3, 3, 1, 1, 1, 1, 1, 1, 1])
  assert.ok(cleanup(cells, 6, 3, 3).every((c) => c === 1))
  // kept stitches stay
  const keep = new Uint8Array(18)
  keep[7] = 1
  assert.equal(cleanup(cells, 6, 3, 3, keep)[7], 2)
  // diagonal neighbors make one patch (8-connected)
  const diag = Uint8Array.from([2, 1, 1, 1, 2, 1, 1, 1, 1])
  assert.deepEqual([...cleanup(diag, 3, 3, 2)], [...diag])
}

function testOnOffAndOrder() {
  const rgba = gray(2, 1, 100)
  // a step that's off does nothing, whatever its knob
  assert.equal(processImage(rgba, 2, 1, 1, withStep({ ...NEUTRAL, brightness: 1 }, 'brightness', false))[0], 100)
  // order matters: brightening then pulling the tones apart is not the same as the reverse
  const two = gray(2, 1, 60)
  two.fill(140, 4, 7)
  const rest = IMAGE_STEPS.filter((x) => x !== 'brightness' && x !== 'contrast')
  const s = { ...NEUTRAL, brightness: 0.7, contrast: 0.9 }
  const brightFirst = processImage(two, 2, 1, 1, { ...s, order: ['brightness', 'contrast', ...rest] })
  const contrastFirst = processImage(two, 2, 1, 1, { ...s, order: ['contrast', 'brightness', ...rest] })
  assert.notDeepEqual([...brightFirst], [...contrastFirst])
  // stopping after a step follows the order: after contrast (first) there's no brightening yet
  const onlyContrast = processImage(two, 2, 1, 1, withStep(s, 'brightness', false))
  assert.deepEqual(
    [...processImage(two, 2, 1, 1, { ...s, order: ['contrast', 'brightness', ...rest] }, null, 'contrast')],
    [...onlyContrast],
  )
  // a broken saved order falls back to the default
  assert.deepEqual(validOrder(['simplify']), IMAGE_STEPS)
  assert.deepEqual(validOrder([...IMAGE_STEPS].reverse()), [...IMAGE_STEPS].reverse())
  // a saved order from when Outline was an image step keeps the rest of its order
  const old = [...IMAGE_STEPS].reverse()
  assert.deepEqual(validOrder([...old.slice(0, 3), 'outline', ...old.slice(3)]), old)
  assert.ok(isOn(withStep(PIXEL_DEFAULTS, 'sharpen', true), 'sharpen'))
  assert.ok(
    IMAGE_STEPS.every((id) => !isOn(PIXEL_DEFAULTS, id)),
    'pixel art starts with every image step off',
  )
}

function testCache() {
  // a cached run gives what a fresh one gives, through changes, toggles, reorders and previews
  const w = 24,
    h = 20
  const rgba = gray(w, h, 0)
  for (let i = 0; i < w * h; i++) rgba.set([(i * 37) % 256, (i * 11) % 256, (i * 5) % 200, 255], i * 4)
  const mask = Float32Array.from({ length: w * h }, (_, i) => (i % w) / w)
  const cache = newStepCache()
  let s = { ...PHOTO_DEFAULTS, off: [] as typeof PHOTO_DEFAULTS.off }
  const changes: ((x: typeof s) => typeof s)[] = [
    (x) => x,
    (x) => ({ ...x, contrast: 0.6 }),
    (x) => ({ ...x, simplify: 1 }),
    (x) => withStep(x, 'saturation', false),
    (x) => ({ ...x, order: [...x.order].reverse() }),
    (x) => ({ ...x, softness: 0.8 }),
    (x) => withStep(x, 'background', false),
    (x) => ({ ...x, warmth: -0.5 }),
  ]
  for (const change of changes) {
    s = change(s)
    for (const m of [mask, null])
      for (const stop of [undefined, 'contrast', 'sharpen'] as const) {
        const fresh = processImage(rgba, w, h, 2, s, m, stop)
        const cached = processImage(rgba, w, h, 2, s, m, stop, cache)
        assert.deepEqual([...cached], [...fresh], `${JSON.stringify(s)} stop ${stop}`)
      }
  }
}

function testBoxBlur() {
  // the running-sum blur against the plain average, edges clamped
  const w = 7,
    h = 5,
    r = 2
  const src = Float32Array.from({ length: w * h }, (_, i) => (i * 13) % 17)
  const at = (x: number, y: number) => src[Math.min(h - 1, Math.max(0, y)) * w + Math.min(w - 1, Math.max(0, x))]
  const out = boxBlur(src, w, h, r)
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      // separable: rows first, then columns, each clamped
      let sum = 0
      for (let dy = -r; dy <= r; dy++) {
        let row = 0
        for (let dx = -r; dx <= r; dx++) row += at(x + dx, y + dy)
        sum += row
      }
      assert.ok(Math.abs(out[y * w + x] - sum / 25) < 1e-4, `${x},${y}`)
    }
}

function testView() {
  const rect = { x: 10, y: 20, w: 200, h: 100 }
  const near = (p: { x: number; y: number }, x: number, y: number) =>
    assert.ok(Math.abs(p.x - x) < 1e-9 && Math.abs(p.y - y) < 1e-9, `${p.x},${p.y} vs ${x},${y}`)
  // no view: the rect fills the frame
  const id = viewTransform(NO_VIEW, rect, 400, 200)
  near(applyAffine(id, 10, 20), 0, 0)
  near(applyAffine(id, 210, 120), 400, 200)
  // zoom 2 keeps the center, doubles distances
  const z = viewTransform({ ...NO_VIEW, zoom: 2 }, rect, 400, 200)
  near(applyAffine(z, 110, 70), 200, 100)
  near(applyAffine(z, 210, 70), 600, 100)
  // pan right by a quarter: the point a quarter right of center comes to the middle
  near(applyAffine(viewTransform({ ...NO_VIEW, panX: 0.25 }, rect, 400, 200), 160, 70), 200, 100)
  // rotate 90° clockwise: right of center goes below it
  const r = viewTransform({ ...NO_VIEW, rotate: 90 }, rect, 400, 200)
  near(applyAffine(r, 110, 70), 200, 100)
  near(applyAffine(r, 160, 70), 200, 200)
  // dragging moves the picture with the pointer, rotated or not
  for (const view of [NO_VIEW, { ...NO_VIEW, rotate: 30, zoom: 1.5 }]) {
    const moved = panBy(view, rect, 400, 200, 20, -10)
    const before = applyAffine(viewTransform(view, rect, 400, 200), 100, 60)
    near(applyAffine(viewTransform(moved, rect, 400, 200), 100, 60), before.x + 20, before.y - 10)
  }
}

function testSteps() {
  // every knob names a setting, and every setting has a control
  const keys = new Set([
    ...Object.values(IMAGE_STEP_INFO).map((i) => i.knob.key),
    CLEANUP_KNOB.key,
    DITHER_STRENGTH_KNOB.key,
    OUTLINE_KNOB.key,
    'dither',
    'order',
    'off',
    'yarns',
  ])
  assert.deepEqual([...keys].sort(), Object.keys(PHOTO_DEFAULTS).sort())
}

for (const t of [
  testNeutral,
  testTones,
  testBackgroundAndStop,
  testSharpenSimplify,
  testOutlineStitches,
  testDownsample,
  testWorkSizeAndCover,
  testResampleArea,
  testCleanup,
  testOnOffAndOrder,
  testCache,
  testBoxBlur,
  testView,
  testSteps,
]) {
  t()
  console.log(`ok ${t.name}`)
}
