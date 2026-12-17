// Simulated knitting machine talking to the floppy emulator.
// Run: yarn test
import assert from 'node:assert/strict'
import { BufferedLink } from '../src/serial.ts'
import { FloppyEmulator, type FddEvents } from '../src/machines/brother/fdd.ts'
import { buildTracks, fromSlots } from '../src/machines/brother/pattern.ts'
import { SECTOR_SIZE, sectorsPerTrack, type Model } from '../src/machines/brother/track.ts'

const enc = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0))
const str = (b: Uint8Array) => String.fromCharCode(...b)
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** The KM side: sends bytes to the emulator, collects what the emulator writes back. */
function setup(model: Model) {
  const received: Uint8Array[] = []
  const link = new BufferedLink(async (b) => {
    received.push(b)
  })
  const logs: string[] = []
  // the test adds handlers to these as it goes
  const events: FddEvents = { log: (l, m) => logs.push(`${l}: ${m}`) }
  const fdd = new FloppyEmulator(link, model, events)
  fdd.run()
  /** Send bytes and wait for `n` replies. */
  const km = async (bytes: string | Uint8Array, n = 1) => {
    const start = received.length
    link.push(typeof bytes === 'string' ? enc(bytes) : bytes)
    for (let t = 0; received.length < start + n; t++) {
      if (t > 300) throw new Error(`no reply to ${JSON.stringify(bytes)}; logs:\n${logs.join('\n')}`)
      await sleep(5)
    }
    return received.slice(start, start + n)
  }
  return { fdd, link, km, logs, events }
}

const OK = '00000000'
const ERR = '30000000'

async function readTrack(
  model: Model,
  selectCmds: () => Promise<void>,
  km: ReturnType<typeof setup>['km'],
  track: number,
) {
  await selectCmds()
  const out: number[] = []
  const first = (track - 1) * sectorsPerTrack(model)
  for (let s = first; s < first + sectorsPerTrack(model); s++) {
    assert.equal(str((await km(`R${String(s).padStart(2, '0')}\r`))[0]), OK)
    const [sector] = await km('\r')
    assert.equal(sector.length, SECTOR_SIZE)
    out.push(...sector)
  }
  return Uint8Array.from(out)
}

async function testKH930() {
  const { fdd, km, link } = setup('KH-930')
  const pattern = {
    width: 24,
    height: 1200,
    stitches: Uint8Array.from({ length: 24 * 1200 }, (_, i) => ((i * 7) % 3 === 0 ? 1 : 0)),
  }
  const tracks = buildTracks('KH-930', pattern)
  assert.ok(tracks.length > 1, 'expected multiple 2KB tracks')
  fdd.load(tracks)

  assert.equal(str((await km('ZZ\x08\r'))[0]), OK) // mode switch → treated as \r
  const S = async () => {
    assert.equal(str((await km('S\r'))[0]), OK)
    assert.equal(str((await km(new Uint8Array(12)))[0]), OK)
  }
  for (let n = 1; n <= tracks.length; n++) {
    const data = await readTrack('KH-930', S, km, n)
    assert.deepEqual(data, tracks[n - 1].data, `track ${n} content`)
  }
  // a track that does not exist
  assert.equal(str((await km(`R${String(tracks.length * 2).padStart(2, '0')}\r`))[0]), ERR)
  fdd.stop()
  link.close()
}

async function testKH940() {
  const { fdd, km, link, events } = setup('KH-940')
  const pattern = { width: 60, height: 80, stitches: Uint8Array.from({ length: 60 * 80 }, (_, i) => i % 2) }
  const tracks = buildTracks('KH-940', pattern)
  fdd.load(tracks)
  const A = async () => {
    assert.equal(str((await km('A00\r'))[0]), OK)
    const [id] = await km('\r')
    assert.deepEqual(id, Uint8Array.from([0x01, ...new Array(11).fill(0)]))
  }
  const data = await readTrack('KH-940', A, km, 1)
  assert.deepEqual(data, tracks[0].data)

  // KM saving its memory: W00..W31
  let saved: Uint8Array | null = null
  events.trackReceived = (d: Uint8Array) => {
    saved = d
  }
  for (let s = 0; s < 32; s++) {
    assert.equal(str((await km(`W${String(s).padStart(2, '0')}\r`))[0]), OK)
    assert.equal(str((await km(tracks[0].sector(s)))[0]), OK)
  }
  assert.deepEqual(saved, tracks[0].data)
  fdd.stop()
  link.close()
}

async function testWrongModel() {
  // KH-930 selected but the machine is a 940 (sends A): error, tracks cleared
  const { fdd, km, link, logs } = setup('KH-930')
  fdd.load(buildTracks('KH-930', { width: 8, height: 8, stitches: new Uint8Array(64) }))
  assert.equal(str((await km('A00\r'))[0]), OK)
  await sleep(150)
  assert.ok(
    logs.some((l) => l.includes('Wrong model')),
    logs.join('\n'),
  )
  assert.equal(fdd.tracks.length, 0)
  fdd.stop()
  link.close()
}

function testFromSlots() {
  // 3 x 2 stitches
  const slots = [0, 1, 1, 1, 0, 0]
  const two = fromSlots(3, 2, slots, 2)
  assert.equal(two.height, 2)
  assert.deepEqual([...two.stitches], [0, 1, 1, 1, 0, 0])
  assert.equal(two.memo, undefined)
  assert.ok(!two.doubleLength)
  // 3 colors, even though only 2 are used: 3 passes per row, highest color first
  const three = fromSlots(3, 2, [0, 2, 2, 1, 0, 0], 3)
  assert.equal(three.height, 6)
  assert.deepEqual(Array.from(three.memo!), [3, 2, 1, 3, 2, 1])
  // row [0,2,2] → color 3, 2, 1 passes; row [1,0,0] the same
  assert.deepEqual([...three.stitches], [0, 1, 1, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 1, 1])
  assert.ok(three.doubleLength)
  assert.equal(fromSlots(3, 2, slots, 4).height, 8)
  assert.throws(() => fromSlots(3, 2, slots, 5), /2 to 4/)
}

for (const t of [testKH930, testKH940, testWrongModel, testFromSlots]) {
  await t()
  console.log(`ok ${t.name}`)
}
