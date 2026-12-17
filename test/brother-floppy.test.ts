// Floppy images: the bytes we build for the knitting machine, checked against a real KH-930,
// against an independent decoder, and end to end through the emulator to a simulated machine.
// If the machine fails to load a pattern, these say the floppy image is not the cause.
// Run: yarn test
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { BufferedLink } from '../src/serial.ts'
import { FloppyEmulator } from '../src/machines/brother/fdd.ts'
import {
  buildTracks,
  decodeRows,
  encodeRows,
  fromSlots,
  joinTracks,
  maxTracks,
  patternBytes,
  readTrack,
  toSlots,
  verifyTracks,
  type Pattern,
} from '../src/machines/brother/pattern.ts'
import { MODELS, Track, sectorsPerTrack, type Model } from '../src/machines/brother/track.ts'
import { Brother, type BrotherEvent } from '../src/machines/brother.ts'
import type { KnitPattern } from '../src/machines/types.ts'
import { KnittingMachineSim, wire } from './km-sim.ts'
import { inspectMemory } from '../src/machines/brother/inspect.ts'
import { MachineLibrary, memoryStorage, patternKey } from '../src/machines/brother/library.ts'
import { findInMemory, hasUnloadedChanges, memoryToSend, syncToDraft, working } from '../src/machines/brother/draft.ts'
import { readYarns, reservedBytes, YARNS_AT } from '../src/machines/brother/yarns.ts'
import {
  addPattern,
  deletePattern,
  numberAfterDelete,
  emptyMemory,
  patternsIn,
  rebuild,
  replacePattern,
  selectPattern,
  selectedNumber,
} from '../src/machines/brother/compose.ts'

const dump = (n: number) => new Uint8Array(readFileSync(new URL(`fixtures/kh930/file-0${n}.dat`, import.meta.url)))
const realTrack = (n: number) => new Track('KH-930', dump(n))

/** Deterministic noise. */
const rng = (seed: number) => () => ((seed = (seed * 1103515245 + 12345) >>> 0) >>> 8) / (1 << 24)

const randomPattern = (w: number, h: number, colors: number, seed: number): KnitPattern => {
  const r = rng(seed)
  return { width: w, height: h, colors, indexes: Uint8Array.from({ length: w * h }, () => Math.floor(r() * colors)) }
}

/**
 * A picture with an up and a left: an "L" whose foot is at the bottom left, a dot top right, and
 * a gradient of slots, so a flip or a swap of colors can't read back the same.
 */
const picture = (w: number, h: number, colors: number): KnitPattern => {
  const indexes = new Uint8Array(w * h)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const L = x < 2 || y >= h - 2
      const dot = x === w - 2 && y === 1
      indexes[y * w + x] = L ? colors - 1 : dot ? 1 : Math.floor((x * colors) / w) % colors
    }
  }
  return { width: w, height: h, indexes, colors }
}

// ---- the real machine ----

/** Our Track reads the KH-930's own memory: pattern table, pointers, a deleted entry. */
function testReadsRealDumps() {
  const summary = (n: number) =>
    realTrack(n)
      .entries()
      .map((e) => `${e.number}:${e.stitches}x${e.rows}@${e.offset}`)
  assert.deepEqual(summary(1), [])
  assert.equal(realTrack(1).availableOffset(), 288)
  assert.deepEqual(summary(2), ['901:10x10@288'])
  assert.deepEqual(summary(3), ['901:10x10@288', '902:12x12@308'])
  assert.deepEqual(summary(4), ['901:10x10@288', '902:12x12@308', '903:16x16@332'])
  // 902 deleted: 903 moved down to where 902 was, the entry marked 0xffe8 (not a pattern)
  assert.deepEqual(summary(5).slice(0, 2), ['901:10x10@288', '903:16x16@308'])
  assert.deepEqual(summary(6).slice(0, 3), ['901:10x10@288', '903:16x16@308', '902:20x20@349'])
  // a fresh track of ours is the KM's empty memory (but for the selector, which we set later)
  const ours = new Track('KH-930').data
  const empty = dump(1)
  const differ = [...ours.keys()].filter((i) => ours[i] !== empty[i])
  assert.deepEqual(differ, [0x7ea], 'empty memory, but for the selector byte')
}

/**
 * The real KM's patterns, added by our writer one after the other into an empty track: the
 * pattern table, the pattern data and the pointers come out byte for byte as the machine wrote
 * them. The rest of memory is the machine's working state (needle rows, row counter, selector).
 */
function testWritesLikeTheMachine() {
  for (const n of [2, 3, 4]) {
    const real = realTrack(n)
    const ours = new Track('KH-930')
    for (const p of readTrack(real)) {
      assert.equal(ours.addPattern(encodeRows(p, 0, p.height), p.height, p.width), p.number)
    }
    const region = (t: Track, from: number, to: number) =>
      t.data.slice(from < 0 ? t.size + from : from, to <= 0 ? t.size + to : to)
    // table: 7 bytes per entry plus the empty last entry
    const tableEnd = 7 * (real.entries().length + 1)
    assert.deepEqual(region(ours, 0, tableEnd), region(real, 0, tableEnd), `file-0${n}: pattern table`)
    // pattern data: from the lowest pattern up to the top of pattern memory (-288)
    const low = -real.entries().reduce((m, e) => Math.max(m, e.offset + patternBytes(e.rows, e.stitches)), 0)
    assert.deepEqual(region(ours, low, -288), region(real, low, -288), `file-0${n}: pattern data`)
    // end-of-table pointer
    assert.deepEqual(region(ours, -240, -238), region(real, -240, -238), `file-0${n}: table pointer`)
    // free-memory pointer; the KM kept one spare byte after its 16×16 (373, not 372)
    assert.equal(ours.availableOffset(), real.availableOffset() - (n === 4 ? 1 : 0), `file-0${n}: free pointer`)
  }
}

/** Our decode and encode are exact inverses on the machine's own bytes. */
function testRealDumpsRoundTrip() {
  for (const n of [2, 3, 4, 6]) {
    const t = realTrack(n)
    for (const e of t.entries()) {
      const len = patternBytes(e.rows, e.stitches)
      const bytes = t.getBytes(-(e.offset + len), len)
      const p = decodeRows(bytes, e.rows, e.stitches)
      assert.deepEqual(encodeRows(p, 0, p.height), bytes, `file-0${n} pattern ${e.number}`)
    }
  }
}

// ---- an independent decoder ----

/**
 * Steve Conklin's reader (brother.py getPattern / getPatternMemo in the knitting_machine
 * project), written for the KH-930 from its memory dumps: the pattern starts at the HIGHEST
 * address just below its memo, read one nibble at a time downward, stitches from bit 0 up.
 * Its row 0 is the first row the machine knits.
 */
function conklinRead(t: Track, number: number) {
  const e = t.entries().find((p) => p.number === number)!
  const memoOff = t.size - 1 - e.offset
  const patOff = memoOff - Math.ceil(e.rows / 2)
  const nibble = (off: number, i: number) => {
    const b = t.data[off - (i >> 1)]
    return i % 2 ? b >> 4 : b & 0x0f
  }
  const perRow = Math.ceil(e.stitches / 4)
  const rows: number[][] = []
  for (let r = 0; r < e.rows; r++) {
    const row: number[] = []
    for (let i = r * perRow; row.length < e.stitches; i++) {
      const nib = nibble(patOff, i)
      for (let bit = 0; bit < 4 && row.length < e.stitches; bit++) row.push((nib >> bit) & 1)
    }
    rows.push(row)
  }
  const memo = Array.from({ length: e.rows }, (_, i) => nibble(memoOff, i))
  return { rows, memo }
}

/**
 * Both readers agree, on the KM's dumps and on our tracks: Conklin's row 0 (knitted first) is
 * our bottom row, read right to left (the KM knits bottom up, mirrored as seen from the front,
 * as img2track's guide says). So track 1, which the KM loads first, starts at the picture's bottom.
 */
function testConklinAgrees() {
  const check = (t: Track, label: string) => {
    for (const p of readTrack(t)) {
      const c = conklinRead(t, p.number)
      for (let r = 0; r < p.height; r++) {
        const ours = Array.from(p.stitches.slice((p.height - 1 - r) * p.width, (p.height - r) * p.width)).reverse()
        assert.deepEqual(c.rows[r], ours, `${label} pattern ${p.number} knitted row ${r}`)
      }
      assert.deepEqual(c.memo, Array.from(p.memo!).reverse(), `${label} memo`)
    }
  }
  for (const n of [2, 3, 4, 6]) check(realTrack(n), `file-0${n}`)
  for (const model of MODELS) {
    for (const [w, h, colors] of [
      [13, 7, 2],
      [24, 9, 3],
      [200, 5, 4],
    ]) {
      buildTracks(model, fromSlots(w, h, picture(w, h, colors).indexes, colors)).forEach((t, i) =>
        check(t, `${model} ${w}x${h}x${colors} track ${i + 1}`),
      )
    }
  }
  // the first knitted row is the bottom of the picture: the L's foot, full width
  const pic = picture(10, 6, 2)
  const [t] = buildTracks('KH-930', fromSlots(10, 6, pic.indexes, 2))
  assert.deepEqual(conklinRead(t, 901).rows[0], new Array(10).fill(1))
}

// ---- encode / decode ----

/** Every width 1..200 (all paddings), odd and even heights, memo digits. */
function testEncodeDecodeEveryWidth() {
  const r = rng(7)
  for (let w = 1; w <= 200; w++) {
    for (const h of [1, 2, 3, 7, 8]) {
      const p: Pattern = {
        width: w,
        height: h,
        stitches: Uint8Array.from({ length: w * h }, () => (r() < 0.5 ? 1 : 0)),
        memo: Array.from({ length: h }, () => Math.floor(r() * 10)),
      }
      const bytes = encodeRows(p, 0, h)
      assert.equal(bytes.length, patternBytes(h, w))
      const back = decodeRows(bytes, h, w)
      assert.deepEqual(back.stitches, p.stitches, `${w}x${h}`)
      assert.deepEqual(back.memo, p.memo, `${w}x${h} memo`)
    }
  }
}

/** The app's patterns (2..4 colors, up to 200 × 400) survive tracks and back, on every model. */
function testTracksRoundTrip() {
  const cases: [number, number, number][] = [
    [8, 8, 2],
    [33, 17, 2],
    [200, 400, 2],
    [61, 45, 3],
    [200, 400, 3],
    [37, 129, 4],
    [200, 400, 4],
  ]
  for (const model of MODELS) {
    for (const [w, h, colors] of cases) {
      const kp = randomPattern(w, h, colors, w * h + colors)
      const pattern = fromSlots(w, h, kp.indexes, colors)
      let tracks: Track[]
      try {
        tracks = buildTracks(model, pattern)
      } catch (e) {
        // more tracks than the machine's disc holds: refusing is right, as long as it is that
        assert.match(String(e), /too tall/, `${model}: ${e}`)
        continue
      }
      verifyTracks(tracks, pattern)
      assert.ok(tracks.length <= maxTracks(model), `${model}: ${tracks.length} tracks`)
      const back = joinTracks(tracks)
      assert.deepEqual(toSlots(back, colors), kp.indexes, `${model} ${w}x${h}x${colors}`)
      assert.equal(back.doubleLength, colors > 2)
      for (const [i, t] of tracks.entries()) {
        assert.ok(t.freeBytes() >= 0, 'fits')
        assert.equal(t.entries()[0].number, 901)
        // every sector number of the track fits the two digits of an R command
        assert.ok(
          i * sectorsPerTrack(model) + sectorsPerTrack(model) - 1 <= 99,
          `${model} track ${i + 1}: sector over 99`,
        )
      }
    }
  }
}

/** The disc holds 40 tracks on the KH-930 and 2 on the 32 KB models: taller patterns are refused. */
function testTrackLimits() {
  const tall = (w: number, h: number) => ({ width: w, height: h, stitches: new Uint8Array(w * h) })
  assert.equal(buildTracks('KH-930', tall(200, 40 * 68)).length, 40)
  assert.throws(() => buildTracks('KH-930', tall(200, 40 * 68 + 1)), /max 40/)
  assert.equal(buildTracks('KH-940', tall(200, 2 * 998)).length, 2)
  assert.throws(() => buildTracks('KH-940', tall(200, 2 * 998 + 1)), /max 2/)
}

/** verifyTracks catches a corrupted image. */
function testVerifyCatchesCorruption() {
  const p = fromSlots(20, 10, picture(20, 10, 2).indexes, 2)
  const tracks = buildTracks('KH-940', p)
  verifyTracks(tracks, p)
  const e = tracks[0].entries()[0]
  // flip one stitch bit
  tracks[0].data[tracks[0].size - e.offset - 4] ^= 0x10
  assert.throws(() => verifyTracks(tracks, p), /check failed/)
}

// ---- end to end: emulator ↔ simulated knitting machine ----

/** Load every track through the floppy emulator, as the KM does, and decode what it got. */
async function loadThroughEmulator(model: Model, kp: KnitPattern) {
  const { km, fddLink, close } = wire(model)
  const loaded: number[] = []
  const fdd = new FloppyEmulator(fddLink, model, { trackLoaded: (t) => loaded.push(t) })
  const tracks = buildTracks(model, fromSlots(kp.width, kp.height, kp.indexes, kp.colors))
  fdd.load(tracks)
  const running = fdd.run()
  const received: Track[] = []
  try {
    for (let n = 1; n <= tracks.length; n++) received.push(await km.loadTrack(n))
  } finally {
    fdd.stop()
    close()
    await running
  }
  return { tracks, received, loaded }
}

async function testEndToEnd() {
  const runs: [Model, KnitPattern][] = [
    ['KH-930', picture(24, 70, 2)], // several 2 KB tracks
    ['KH-930', picture(40, 30, 4)], // multicolor, several tracks
    ['KH-940', picture(60, 40, 3)],
    ['KH-950i', picture(200, 12, 2)],
    ['KH-965i', picture(50, 60, 2)],
    ['KH-970', picture(80, 30, 4)],
  ]
  await Promise.all(
    runs.map(async ([model, kp]) => {
      const label = `${model} ${kp.width}x${kp.height}x${kp.colors}`
      const { tracks, received, loaded } = await loadThroughEmulator(model, kp)
      // the KM got exactly the bytes we built (page models: the sectors they read)
      for (const [i, t] of received.entries()) {
        if (model === 'KH-965i' || model === 'KH-970') {
          assert.deepEqual(readTrack(t), readTrack(tracks[i]), `${label} track ${i + 1}`)
        } else {
          assert.deepEqual(t.data, tracks[i].data, `${label} track ${i + 1} bytes`)
        }
      }
      // and it reads back as the picture
      const back = joinTracks(received)
      assert.deepEqual(toSlots(back, kp.colors), kp.indexes, label)
      assert.equal(back.doubleLength, kp.colors > 2, `${label} DOUBLE LENGTH`)
      assert.deepEqual(
        loaded,
        tracks.map((_, i) => i + 1),
        `${label}: every track reported loaded`,
      )
    }),
  )
}

/** The KM saving its memory (W00..W31) is stored as sent. */
async function testSaveFromMachine() {
  const { km, fddLink, close } = wire('KH-940')
  let saved: Uint8Array | null = null
  const fdd = new FloppyEmulator(fddLink, 'KH-940', { trackReceived: (d) => (saved = d) })
  const running = fdd.run()
  const [t] = buildTracks('KH-940', fromSlots(30, 20, picture(30, 20, 2).indexes, 2))
  await km.saveTrack(t)
  fdd.stop()
  close()
  await running
  assert.deepEqual(saved, t.data)
}

/** A save to track 2 (W32..W63) completes too, sectors land by position, any order. */
async function testSaveTrack2AnyOrder() {
  const { km, fddLink, close } = wire('KH-940')
  const got: [number, Uint8Array][] = []
  const fdd = new FloppyEmulator(fddLink, 'KH-940', { trackReceived: (d, n) => got.push([n, d]) })
  const running = fdd.run()
  const [t] = buildTracks('KH-940', fromSlots(30, 20, picture(30, 20, 2).indexes, 2))
  const order = [...Array(32).keys()].map((s) => (s * 7) % 32) // every sector, shuffled
  for (const s of [0, ...order.filter((s) => s !== 0)]) {
    await km.command(`W${32 + s}\r`)
    await km.command(t.sector(s))
  }
  fdd.stop()
  close()
  await running
  assert.equal(got.length, 1)
  assert.equal(got[0][0], 2)
  assert.deepEqual(got[0][1], t.data)
}

/** Pulling: with nothing loaded, a blank disk answers reads with zeros instead of ERROR. */
async function testBlankDisk() {
  const { km, fddLink, close } = wire('KH-940')
  const fdd = new FloppyEmulator(fddLink, 'KH-940')
  fdd.blankDisk = true
  fdd.detectWrongModel = false
  const running = fdd.run()
  await km.command('A31\r') // would be "wrong model" for a 940 while loading
  fddLink.push(Uint8Array.of(13))
  assert.equal((await km.rx.read(12, 2000)).length, 12, 'ID sent')
  await km.command('R05\r')
  fddLink.push(Uint8Array.of(13))
  assert.deepEqual(await km.rx.read(1024, 2000), new Uint8Array(1024))
  fdd.stop()
  close()
  await running
}

// ---- inspecting a pulled memory ----

/** The KM's own memories check out, with the patterns and selection they hold. */
function testInspectRealDumps() {
  for (const n of [1, 2, 3, 4, 5, 6]) {
    const r = inspectMemory('KH-930', dump(n))
    assert.deepEqual(r.problems, [], `file-0${n}`)
    for (const p of r.patterns) assert.deepEqual(p.problems, [], `file-0${n} pattern ${p.number}`)
  }
  const r = inspectMemory('KH-930', dump(6))
  assert.deepEqual(
    r.patterns.map((p) => [p.number, p.width, p.height]),
    [
      [901, 10, 10],
      [903, 16, 16],
      [902, 20, 20],
    ],
  )
  assert.deepEqual(r.selected, { selector: '1', pattern: '902' })
  assert.equal(inspectMemory('KH-930', dump(1)).patterns.length, 0)
}

/** Our multicolor tracks read back as their picture; damage is reported, not thrown. */
function testInspectFindsProblems() {
  const kp = picture(40, 24, 3)
  const [t] = buildTracks('KH-940', fromSlots(40, 24, kp.indexes, 3))
  const ok = inspectMemory('KH-940', t.data)
  assert.deepEqual(ok.problems, [])
  assert.equal(ok.patterns[0].colors, 3)
  assert.deepEqual(ok.patterns[0].slots, kp.indexes)
  assert.ok(ok.variations.includes('DOUBLE LENGTH'))

  const broken = (edit: (d: Uint8Array) => void) => {
    const d = Uint8Array.from(t.data)
    edit(d)
    const r = inspectMemory('KH-940', d)
    return [...r.problems, ...r.patterns.flatMap((p) => p.problems)].join('; ')
  }
  // end-of-table pointer off by one
  assert.match(
    broken((d) => (d[d.length - 239] += 1)),
    /not a whole table/,
  )
  // free pointer below the pattern's end
  assert.match(
    broken((d) => (d[d.length - 255] -= 50)),
    /past the free-memory pointer/,
  )
  // a row's padding bit set (40 stitches: no row padding; set the first bit of the leading pad)
  const e = t.entries()[0]
  const narrow = buildTracks('KH-940', fromSlots(13, 5, picture(13, 5, 2).indexes, 2))[0]
  const n0 = narrow.entries()[0]
  const d = Uint8Array.from(narrow.data)
  d[d.length - (n0.offset + patternBytes(5, 13))] |= 0x80
  assert.match(inspectMemory('KH-940', d).patterns[0].warnings.join(), /padding bits/)
  assert.deepEqual(inspectMemory('KH-940', d).patterns[0].problems, [])
  // not BCD in the table
  assert.match(
    broken((d) => (d[4] = 0xab)),
    /not BCD/,
  )
  assert.ok(e.offset > 0)
  // wrong size
  assert.match(inspectMemory('KH-940', t.data.slice(0, 2048)).problems.join(), /32768/)
}

// ---- the app's own path: Brother.send over a (fake) Web Serial port ----

/** A SerialPort whose other end is a simulated knitting machine. */
function fakePort(model: Model) {
  const kmRx = new BufferedLink(async () => {})
  let toHost!: ReadableStreamDefaultController<Uint8Array>
  const port = {
    readable: new ReadableStream<Uint8Array>({ start: (c) => void (toHost = c) }),
    writable: new WritableStream<Uint8Array>({ write: (b) => kmRx.push(new Uint8Array(b)) }),
    async open() {},
    async close() {},
  }
  const km = new KnittingMachineSim(model, (b) => toHost.enqueue(b), kmRx)
  return { port: port as unknown as SerialPort, km, close: () => kmRx.close() }
}

async function testBrotherOverSerial() {
  const kp = picture(30, 90, 3)
  const brother = new Brother(() => {}, 'KH-930', memoryStorage())
  const events: BrotherEvent['type'][] = []
  brother.listen((e) => events.push(e.type))
  const { port, km, close } = fakePort('KH-930')
  await brother.connect(port)
  await brother.send(kp)
  const received: Track[] = []
  const n = buildTracks('KH-930', fromSlots(kp.width, kp.height, kp.indexes, kp.colors)).length
  for (let t = 1; t <= n; t++) received.push(await km.loadTrack(t))
  await brother.disconnect()
  close()
  assert.deepEqual(toSlots(joinTracks(received), 3), kp.indexes)
  for (const type of ['connected', 'ready', 'command', 'progress', 'loaded', 'disconnected'] as const) {
    assert.ok(events.includes(type), `event ${type}`)
  }
  assert.equal(events.filter((e) => e === 'loaded').length, n)
}

// ---- what the browser remembers ----

/** Yarns sent with a pattern come back with it after a pull, whatever number the machine gave it. */
function testLibraryMeta() {
  const lib = new MachineLibrary('KH-940', memoryStorage())
  const kp = picture(40, 30, 3)
  const tracks = buildTracks('KH-940', fromSlots(40, 30, kp.indexes, 3))
  lib.rememberSent(tracks, {
    threads: ['#111111', '#ff0000', '#00ff00', '#0000ff'],
    colors: 3,
    aspect: 1.25,
    width: 40,
    height: 30,
  })
  const back = inspectMemory('KH-940', tracks[0].data).patterns[0]
  const meta = lib.metaFor(back)!
  assert.deepEqual(meta.threads, ['#111111', '#ff0000', '#00ff00'])
  assert.equal(meta.aspect, 1.25)
  assert.equal(meta.tracks, 1)
  // one stitch different: a different pattern, nothing remembered
  const other = { ...back, stitches: Uint8Array.from(back.stitches) }
  other.stitches[0] ^= 1
  assert.notEqual(patternKey(other), patternKey(back))
  assert.equal(lib.metaFor(other), undefined)
  // the memory image survives a round trip through storage
  lib.saveMemory(tracks[0].data, 'loaded')
  const mem = lib.memory()!
  assert.deepEqual(mem.data, tracks[0].data)
  assert.equal(mem.source, 'loaded')
}

/** The app's path for a pull: Brother over a fake port, the KM saves (552), the memory is kept. */
async function testBrotherPull() {
  const storage = memoryStorage()
  const brother = new Brother(() => {}, 'KH-940', storage)
  const types: string[] = []
  brother.listen((e) => types.push(e.type))
  const { port, km, close } = fakePort('KH-940')
  await brother.connect(port)
  // a pattern sent earlier, then the machine's memory pulled back
  const kp = { ...picture(30, 20, 2), threads: ['#eeeeee', '#aa0000'], aspect: 1.4 }
  await brother.send(kp)
  const [t] = buildTracks('KH-940', fromSlots(30, 20, kp.indexes, 2))
  brother.pull()
  assert.ok(brother.isPulling)
  await km.command('A00\r') // the machine checks the disc; nothing is refused while pulling
  km.send(Uint8Array.of(13))
  await km.rx.read(12, 2000)
  await km.saveTrack(t)
  await brother.disconnect()
  close()
  assert.ok(!brother.isPulling)
  assert.ok(types.includes('pulling') && types.includes('receiving') && types.includes('pulled'), types.join())
  const mem = brother.library.memory()!
  assert.equal(mem.source, 'pulled')
  assert.deepEqual(mem.data, t.data)
  const p = inspectMemory('KH-940', mem.data).patterns[0]
  assert.deepEqual(brother.library.metaFor(p)?.threads, ['#eeeeee', '#aa0000'])
  // and the same storage gives it to a new Brother (a reload of the page)
  assert.deepEqual(new Brother(() => {}, 'KH-940', storage).library.memory()!.data, t.data)
}

/** Rebuilding a real KH-930 memory from its patterns keeps them, their numbers and the machine's state. */
function testComposeRealDumps() {
  for (let n = 1; n <= 6; n++) {
    const d = dump(n)
    const before = inspectMemory('KH-930', d)
    const t = rebuild('KH-930', d, patternsIn('KH-930', d))
    const after = inspectMemory('KH-930', t.data)
    assert.deepEqual(after.problems, [], `file-0${n}`)
    assert.deepEqual(
      after.patterns.map((p) => [p.number, p.width, p.height, Array.from(p.stitches).join('')]),
      before.patterns.map((p) => [p.number, p.width, p.height, Array.from(p.stitches).join('')]),
      `file-0${n}`,
    )
    // the machine's working state isn't carried over (its pointers would aim at the old layout,
    // and a KH-940 clears such a memory): only the fields a load sets may be non-zero
    const fields = new Set([-256, -255, -254, -253, -243, -242, -240, -239, -22, -21, -20, -6, -5, -4, -3, -2, -1])
    for (let i = -288; i < 0; i++) {
      if (t.data[t.size + i] && !fields.has(i)) assert.fail(`file-0${n}: byte ${i} kept from the old state`)
    }
    assert.equal(after.selected?.pattern, before.selected?.pattern)
  }
}

/** Add, replace, delete and select on one memory; numbers stay 901, 902, … with no gaps. */
function testComposeEdits() {
  const pat = (w: number, h: number, _seed: number, colors = 2) =>
    fromSlots(w, h, picture(w, h, colors).indexes, colors)
  let mem = emptyMemory('KH-940')
  const a = pat(24, 10, 1)
  const b = pat(40, 30, 2, 3)
  const c = pat(16, 8, 3)
  let r = addPattern('KH-940', mem, a)
  assert.equal(r.number, 901)
  mem = r.track.data
  r = addPattern('KH-940', mem, b)
  assert.equal(r.number, 902)
  mem = r.track.data
  // the newest is selected, DOUBLE LENGTH set for the multicolor one
  assert.equal(selectedNumber('KH-940', mem), 902)
  assert.ok(inspectMemory('KH-940', mem).variations.includes('DOUBLE LENGTH'))
  r = addPattern('KH-940', mem, c)
  assert.equal(r.number, 903)
  mem = r.track.data
  // 903 selected; deleting 902 moves it to 902, and the selection with it
  mem = deletePattern('KH-940', mem, 902).data
  let i = inspectMemory('KH-940', mem)
  assert.deepEqual(i.problems, [])
  assert.deepEqual(
    i.patterns.map((p) => p.number),
    [901, 902],
  )
  assert.equal(selectedNumber('KH-940', mem), 902)
  assert.deepEqual(Array.from(i.patterns[1].stitches), Array.from(c.stitches))
  assert.equal(numberAfterDelete(903, 902), 902)
  assert.equal(numberAfterDelete(901, 902), 901)
  assert.equal(numberAfterDelete(902, 902), null)
  // the next one goes at the end
  r = addPattern('KH-940', mem, b)
  assert.equal(r.number, 903)
  mem = r.track.data
  mem = replacePattern('KH-940', mem, 901, c).data
  mem = selectPattern('KH-940', mem, 902).data
  i = inspectMemory('KH-940', mem)
  assert.deepEqual(i.problems, [])
  assert.equal(selectedNumber('KH-940', mem), 902)
  assert.ok(!i.variations.includes('DOUBLE LENGTH'))
  const by = new Map(i.patterns.map((p) => [p.number, p]))
  for (const [n, want] of [
    [901, c],
    [902, c],
    [903, b],
  ] as const) {
    const got = by.get(n)!
    assert.deepEqual(
      [got.width, got.height, Array.from(got.stitches)],
      [want.width, want.height, Array.from(want.stitches)],
      `${n}`,
    )
    assert.deepEqual(got.memo, want.memo ?? new Array(want.height).fill(0), `${n} memo`)
  }
  assert.throws(() => deletePattern('KH-940', mem, 950), /No pattern 950/)
  // a pattern that doesn't fit is refused, the memory untouched
  assert.throws(() => addPattern('KH-930', emptyMemory('KH-930'), pat(200, 120, 4)), /Needs \d+ bytes/)
}

/** A memory with three patterns is loaded over the serial link, then saved back by the machine. */
async function testBrotherLoadMemory() {
  const storage = memoryStorage()
  const brother = new Brother(() => {}, 'KH-940', storage)
  const { port, km, close } = fakePort('KH-940')
  await brother.connect(port)
  let mem = emptyMemory('KH-940')
  for (const [w, h, colors] of [
    [20, 12, 2],
    [36, 16, 3],
    [60, 40, 2],
  ]) {
    mem = addPattern('KH-940', mem, fromSlots(w, h, picture(w, h, colors).indexes, colors)).track.data
  }
  brother.library.saveDraft(mem)
  brother.loadMemory(mem)
  const loaded = await km.loadTrack(1)
  assert.deepEqual(loaded.data, mem)
  // loaded: the machine has it now, so the draft is gone
  await new Promise((r) => setTimeout(r, 50))
  assert.equal(brother.library.draft(), null)
  assert.deepEqual(brother.library.memory()!.data, mem)
  assert.equal(brother.library.memory()!.source, 'loaded')
  // a broken memory is not served
  const broken = mem.slice()
  broken[0] = 0xff
  assert.throws(() => brother.loadMemory(broken), /Memory check failed/)
  // and it comes back from the machine as it went
  brother.pull()
  await km.saveTrack(loaded)
  await brother.disconnect()
  close()
  const back = inspectMemory('KH-940', brother.library.memory()!.data)
  assert.deepEqual(
    back.patterns.map((p) => [p.number, p.width]),
    [
      [901, 20],
      [902, 36],
      [903, 60],
    ],
  )
}

/** The yarns travel in the memory: noted on every draft, read back on a pull by another browser. */
async function testYarnsInMemory() {
  const model = 'KH-940'
  const here = new Brother(() => {}, model, memoryStorage())
  const a = { ...picture(24, 10, 2), threads: ['#ffffff', '#112233'], aspect: 1.5 }
  const b = { ...picture(40, 16, 3), threads: ['#ff0000', '#00ff00', '#0000ff'], aspect: 0.8 }
  syncToDraft(here, a, null)
  syncToDraft(here, b, null)
  const draft = working(here)!.data
  const stored = inspectMemory(model, draft).patterns
  let noted = readYarns(model, draft, stored)
  assert.deepEqual(noted.get(901)?.threads, a.threads)
  assert.deepEqual(noted.get(902)?.threads, b.threads)
  assert.equal(noted.get(902)?.aspect, 0.8)
  // the note doesn't trouble the memory check
  assert.deepEqual(inspectMemory(model, draft).problems, [])

  // new yarns on the same stitches are a change to load, noted too
  syncToDraft(here, { ...a, threads: ['#ffffff', '#445566'] }, 901)
  noted = readYarns(model, working(here)!.data, stored)
  assert.deepEqual(noted.get(901)?.threads, ['#ffffff', '#445566'])

  // loaded here, pulled by a browser that never saw these patterns: the machine's note wins
  const { port, km, close } = fakePort(model)
  await here.connect(port)
  here.loadMemory(working(here)!.data)
  const loaded = await km.loadTrack(1)
  await here.disconnect()
  close()
  const there = new Brother(() => {}, model, memoryStorage())
  const other = fakePort(model)
  await there.connect(other.port)
  there.pull()
  await other.km.saveTrack(loaded)
  await there.disconnect()
  other.close()
  const back = inspectMemory(model, there.library.memory()!.data).patterns
  assert.deepEqual(there.library.metaFor(back[0])?.threads, ['#ffffff', '#445566'])
  assert.deepEqual(there.library.metaFor(back[1])?.threads, b.threads)
  assert.equal(there.library.metaFor(back[1])?.aspect, 0.8)

  // a damaged note is ignored
  const damaged = loaded.data.slice()
  damaged[YARNS_AT + 9] ^= 0xff
  assert.equal(readYarns(model, damaged, back).size, 0)
  // a pattern changed on the machine loses its note, the others keep theirs
  const changed = loaded.data.slice()
  changed[changed.length - back[1].offset - 1] ^= 0x01
  const after = inspectMemory(model, changed).patterns
  noted = readYarns(model, changed, after)
  assert.deepEqual([...noted.keys()], [901])

  // patterns added here never reach the note's place, however many
  let mem = emptyMemory(model)
  for (;;) {
    try {
      mem = addPattern(model, mem, fromSlots(200, 60, picture(200, 60, 2).indexes, 2)).track.data
    } catch {
      break
    }
  }
  const t = new Track(model, mem)
  const n = inspectMemory(model, mem).patterns.length
  assert.ok(n > 5)
  assert.ok(t.size - t.availableOffset() >= reservedBytes(model, n))
}

/** The canvas sent alone, over as many tracks as it needs: each track notes its yarns if it has room. */
async function testYarnsSentAlone() {
  const model = 'KH-940'
  const brother = new Brother(() => {}, model, memoryStorage())
  const { port, km, close } = fakePort(model)
  await brother.connect(port)
  // tall enough for 2 tracks: the first full to the brim, the second with room
  const tall = { ...picture(200, 400, 4), threads: ['#101010', '#202020', '#303030', '#404040'], aspect: 1.2 }
  await brother.send(tall)
  const first = await km.loadTrack(1)
  const second = await km.loadTrack(2)
  await brother.disconnect()
  close()
  for (const t of [first, second]) {
    const stored = inspectMemory(model, t.data).patterns
    assert.deepEqual(inspectMemory(model, t.data).problems, [])
    const noted = readYarns(model, t.data, stored).get(901)
    const room = t.size - t.availableOffset() >= reservedBytes(model, 1)
    if (room) assert.deepEqual(noted?.threads, tall.threads)
    else assert.equal(noted, undefined)
  }
  assert.ok(readYarns(model, second.data, inspectMemory(model, second.data).patterns).has(901))
}

/** The canvas as a numbered pattern of the draft: added, changed in place, a new one, found again. */
async function testCanvasDraft() {
  const brother = new Brother(() => {}, 'KH-940', memoryStorage())
  const a = { ...picture(24, 10, 2), threads: ['#ffffff', '#000000'], aspect: 1.5 }
  let r = syncToDraft(brother, a, null)
  assert.deepEqual(r, { number: 901 })
  // drawing on it: the same number, changed in the draft
  const a2 = { ...a, indexes: a.indexes.map((v, i) => (i === 0 ? 1 - v : v)) }
  r = syncToDraft(brother, a2, 901)
  assert.deepEqual(r, { number: 901 })
  // unchanged: nothing written
  const before = brother.library.draft()!.at
  assert.deepEqual(syncToDraft(brother, a2, 901), { number: 901 })
  assert.equal(brother.library.draft()!.at, before)
  // a new picture: the next number
  const b = { ...picture(40, 16, 3), threads: ['#ff0000', '#00ff00', '#0000ff'], aspect: 1 }
  assert.deepEqual(syncToDraft(brother, b, null), { number: 902 })
  let ps = inspectMemory('KH-940', working(brother)!.data).patterns
  assert.deepEqual(
    ps.map((p) => p.number),
    [901, 902],
  )
  assert.deepEqual(brother.library.metaFor(ps[1])?.threads, b.threads)
  assert.equal(findInMemory(brother, a2), 901)
  assert.equal(findInMemory(brother, a), null)
  // a number that's gone: added as a new one
  assert.deepEqual(syncToDraft(brother, a, 950), { number: 903 })
  // too big: the draft keeps what it had
  const huge = { ...picture(200, 400, 4), aspect: 1 }
  const kept = working(brother)!.data
  r = syncToDraft(brother, huge, 901)
  assert.equal(r.number, 901)
  assert.match(r.error!, /999|bytes/)
  assert.deepEqual(working(brother)!.data, kept)
  // ready to send: the first pattern selected to knit, always
  const send = memoryToSend(brother, b, 902)
  assert.ok('data' in send)
  assert.equal(selectedNumber('KH-940', send.data), 901)
  assert.ok(hasUnloadedChanges(brother))
  // loaded and pulled back: no draft, the canvas found by its stitches
  const { port, km, close } = fakePort('KH-940')
  await brother.connect(port)
  brother.loadMemory(send.data)
  const loaded = await km.loadTrack(1)
  await new Promise((res) => setTimeout(res, 50))
  assert.ok(!hasUnloadedChanges(brother))
  syncToDraft(brother, a, 901) // a change not loaded, then a pull drops it
  brother.pull()
  await km.saveTrack(loaded)
  await brother.disconnect()
  close()
  assert.equal(brother.library.draft(), null)
  ps = inspectMemory('KH-940', working(brother)!.data).patterns
  assert.deepEqual(
    ps.map((p) => p.number),
    [901, 902, 903],
  )
  assert.equal(findInMemory(brother, a2), 901)
}

for (const t of [
  testReadsRealDumps,
  testWritesLikeTheMachine,
  testRealDumpsRoundTrip,
  testConklinAgrees,
  testEncodeDecodeEveryWidth,
  testTracksRoundTrip,
  testTrackLimits,
  testVerifyCatchesCorruption,
  testEndToEnd,
  testSaveFromMachine,
  testSaveTrack2AnyOrder,
  testBlankDisk,
  testInspectRealDumps,
  testInspectFindsProblems,
  testBrotherOverSerial,
  testLibraryMeta,
  testBrotherPull,
  testComposeRealDumps,
  testComposeEdits,
  testBrotherLoadMemory,
  testCanvasDraft,
  testYarnsInMemory,
  testYarnsSentAlone,
]) {
  const start = Date.now()
  await t()
  console.log(`ok ${t.name} (${Date.now() - start} ms)`)
}
