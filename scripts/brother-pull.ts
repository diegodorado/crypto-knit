// Pull the patterns out of a Brother knitting machine: we pose as its floppy drive, the machine
// saves its memory to us ("552"), and we check that memory and draw each pattern as a PNG.
//
//   yarn brother:pull                      listen on the FTDI cable, KH-940
//   yarn brother:pull --model KH-930 --port /dev/cu.usbserial-XXXX --out pulls
//   yarn brother:pull --file pulls/kh-940-....dat     check a memory saved before, no machine
//
// Everything the machine sends is logged (and saved next to the memory), so a save that goes
// differently than expected can be read afterwards.
import { mkdirSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { parseArgs } from 'node:util'
import UPNGModule from '@pdf-lib/upng'
import { SerialPort } from 'serialport'
import { BufferedLink } from '../src/serial.ts'
import { FloppyEmulator } from '../src/machines/brother/fdd.ts'
import { asciiArt, inspectMemory, type Inspection, type StoredPattern } from '../src/machines/brother/inspect.ts'
import { MODELS, type Model } from '../src/machines/brother/track.ts'
import { DEFAULT_THREADS, encodeState, toRgba, validSize } from '../src/pattern.ts'

const UPNG: typeof UPNGModule = (UPNGModule as any).default ?? UPNGModule

const { values: args } = parseArgs({
  options: {
    model: { type: 'string', default: 'KH-940' },
    port: { type: 'string' },
    out: { type: 'string', default: 'pulls' },
    file: { type: 'string' },
    scale: { type: 'string', default: '8' },
    'app-url': { type: 'string', default: 'http://localhost:5173/cryptoknit/' },
    quiet: { type: 'boolean', default: false },

    help: { type: 'boolean', short: 'h', default: false },
  },
})

if (args.help) {
  console.log(`Usage: yarn brother:pull [--model KH-940] [--port PATH] [--out DIR] [--scale 8]
       yarn brother:pull --file MEMORY.dat [--model KH-940]
Models: ${MODELS.join(', ')}`)
  process.exit(0)
}

const model = args.model as Model
if (!MODELS.includes(model)) fail(`Unknown model ${model}; one of ${MODELS.join(', ')}`)
const scale = Math.max(1, Math.min(32, Number(args.scale) || 8))
mkdirSync(args.out!, { recursive: true })
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
const base = join(args.out!, `${model.toLowerCase()}-${stamp}`)

function fail(message: string): never {
  console.error(`\n✗ ${message}`)
  process.exit(1)
}

// ---- report ----

const PALE = '#f2f2f2'
const DARK = '#151515'

function png(cells: Uint8Array, w: number, h: number, threads: string[], s: number): Buffer {
  const big = new Uint8Array(w * s * h * s)
  for (let y = 0; y < h * s; y++) {
    for (let x = 0; x < w * s; x++) big[y * w * s + x] = cells[Math.floor(y / s) * w + Math.floor(x / s)]
  }
  const rgba = toRgba(big, threads)
  return Buffer.from(UPNG.encode([rgba.buffer as ArrayBuffer], w * s, h * s, 0))
}

function writePng(path: string, cells: Uint8Array, w: number, h: number, threads: string[], s: number) {
  writeFileSync(path, png(cells, w, h, threads, s))
}

async function report(memoryPath: string, mem: Inspection) {
  console.log(`\nMemory of the ${mem.model}: ${mem.size} bytes, saved to ${memoryPath}`)
  console.log(`  pattern table: ${mem.tableEntries} entries; free memory: ${mem.freeBytes} bytes`)
  if (mem.selected) console.log(`  selected: selector ${mem.selected.selector}, pattern ${mem.selected.pattern}`)
  if (mem.variations.length) console.log(`  variations on: ${mem.variations.join(', ')}`)
  for (const p of mem.problems) console.log(`  ✗ ${p}`)
  for (const w of mem.warnings) console.log(`  ! ${w}`)
  if (!mem.patterns.length) console.log('\n  No patterns stored (901 and up).')

  for (const p of mem.patterns) await reportPattern(p, mem)

  const bad = mem.problems.length + mem.patterns.reduce((n, p) => n + p.problems.length, 0)
  console.log(bad ? `\n✗ ${bad} problem${bad > 1 ? 's' : ''} found.` : `\n✓ Memory checks out: table, pointers and every pattern are consistent.`)
}

/** The pattern in words and as a grid of characters, for reading without the machine. */
function describe(p: StoredPattern, mem: Inspection, threads: string[], files: string[]): string {
  const rows = p.slots ? p.height / p.colors : p.height
  const lines = [
    `Pattern ${p.number}`,
    `Machine:    ${mem.model} (memory ${mem.size} bytes)`,
    `Width:      ${p.width} stitches (needles)`,
    p.slots
      ? `Height:     ${rows} rows of the picture = ${p.height} knitted rows (${p.colors} passes per row, one per color)`
      : `Height:     ${rows} rows`,
    `Colors:     ${p.slots ? p.colors : 2}${p.slots ? ', double bed (memo cycles ' + p.colors + '..1)' : ', single bed'}`,
    ...(p.slots ? [] : ['            . = background (main yarn), # = contrast yarn']),
    ...(p.slots ? threads.map((t, i) => `            ${i + 1} = color ${i + 1} (memo ${i + 1}), drawn ${t} in the PNGs`) : []),
    `Variations: ${mem.variations.length ? mem.variations.join(', ') : 'none'}`,
    `Selected:   ${mem.selected ? `selector ${mem.selected.selector}, pattern ${mem.selected.pattern}` : 'nothing'}`,
    `Stored:     ${p.bytes} bytes, ${p.offset}..${p.offset + p.bytes} bytes from the end of memory`,
    `Memo:       digits ${[...new Set(p.memo as number[])].sort().join(' ')} (one per knitted row)`,
    `Check:      ${p.problems.length ? p.problems.join('; ') : 'OK (table entry, bounds and memo are consistent)'}${p.warnings.length ? `; note: ${p.warnings.join('; ')}` : ''}`,
    `Files:      ${files.map((f) => basename(f)).join(', ')}`,
    '',
    `Top row first, as in the picture; the machine knits it from the bottom row up.`,
    '',
    asciiArt(p),
    '',
  ]
  return lines.join('\n')
}

async function reportPattern(p: StoredPattern, mem: Inspection) {
  const colorText = p.colors > 2 ? `${p.colors} colors (memo cycles ${p.colors}..1)` : '2 colors'
  console.log(`\nPattern ${p.number}: ${p.width} stitches × ${p.height} rows, ${colorText}, ${p.bytes} bytes at offset ${p.offset}`)
  for (const msg of p.problems) console.log(`  ✗ ${msg}`)
  for (const msg of p.warnings) console.log(`  ! ${msg}`)
  if (!p.stitches.length) return
  const memoDigits = [...new Set(p.memo as number[])].sort()
  console.log(`  memo digits used: ${memoDigits.join(' ')}`)

  const name = `${base}-${p.number}`
  // as knitted, one pixel per stitch (black = contrast yarn), and enlarged
  writePng(`${name}.png`, Uint8Array.from(p.stitches), p.width, p.height, [PALE, DARK], 1)
  writePng(`${name}-x${scale}.png`, Uint8Array.from(p.stitches), p.width, p.height, [PALE, DARK], scale)
  const files = [`${name}.png`, `${name}-x${scale}.png`]
  let cells = Uint8Array.from(p.stitches)
  let height = p.height
  let threads = [PALE, DARK]
  if (p.slots) {
    // multicolor: the picture, one row per pattern row (every row is knitted once per color)
    height = p.height / p.colors
    cells = p.slots
    threads = DEFAULT_THREADS.slice(0, p.colors)
    writePng(`${name}-colors-x${scale}.png`, cells, p.width, height, threads, scale)
    files.push(`${name}-colors-x${scale}.png`)
  }
  writeFileSync(`${name}.txt`, describe(p, mem, threads, files))
  files.push(`${name}.txt`)
  console.log(`  wrote ${files.join(', ')}`)
  if (p.width <= 120 && height <= 80) console.log(asciiArt(p).replace(/^/gm, '    '))
  if (validSize(p.width, height)) {
    const colors = p.slots ? p.colors : 2
    const hash = await encodeState({ width: p.width, height, aspect: 1.5, cells, threads, colors })
    console.log(`  open in the app: ${args['app-url']}#${hash}`)
  }
}

// ---- offline: a memory saved before ----

if (args.file) {
  const data = new Uint8Array(readFileSync(args.file))
  await report(args.file, inspectMemory(model, data))
  process.exit(0)
}

// ---- live: pose as the floppy drive ----

async function findPort(): Promise<string> {
  if (args.port) return args.port
  const ports = await SerialPort.list()
  const ftdi = ports.filter((p) => p.vendorId?.toLowerCase() === '0403')
  if (ftdi.length !== 1) {
    const list = ports.map((p) => `  ${p.path}${p.manufacturer ? ` (${p.manufacturer})` : ''}`).join('\n')
    fail(`${ftdi.length ? 'Several' : 'No'} FTDI cables found; pick one with --port:\n${list}`)
  }
  // on macOS, /dev/cu.* does not wait for a carrier signal the cable never gives
  return ftdi[0].path.replace('/dev/tty.', '/dev/cu.')
}

const path = await findPort()
const port = new SerialPort({ path, baudRate: 9600, dataBits: 8, stopBits: 1, parity: 'none', autoOpen: false })
await new Promise<void>((ok, ko) => port.open((e) => (e ? ko(e) : ok()))).catch((e) => fail(`Cannot open ${path}: ${e.message}`))

const logPath = `${base}.log`
const t0 = Date.now()
const log = (line: string, show = !args.quiet) => {
  const l = `${((Date.now() - t0) / 1000).toFixed(2).padStart(8)}s  ${line}`
  appendFileSync(logPath, l + '\n')
  if (show) console.log(l)
}

const link = new BufferedLink(
  (bytes) =>
    new Promise<void>((ok, ko) => {
      port.write(Buffer.from(bytes), (e) => (e ? ko(e) : port.drain(() => ok())))
    }),
)
port.on('data', (chunk: Buffer) => link.push(new Uint8Array(chunk)))
port.on('close', () => link.close())
port.on('error', (e) => log(`serial error: ${e.message}`, true))

const fdd = new FloppyEmulator(link, model, {
  log: (level, message) => log(`${level}: ${message}`, level !== 'debug' || !args.quiet),
  command: (cmd, sector) => log(`← ${JSON.stringify(cmd)}${sector >= 0 ? ` (sector ${sector})` : ''}`),
  receiving: (track, got, total) => process.stdout.write(`\r  receiving track ${track}: ${got}/${total} sectors `),
  trackReceived: async (data, track) => {
    const memoryPath = `${base}-track${track}.dat`
    writeFileSync(memoryPath, data)
    log(`track ${track} received, ${data.length} bytes`, true)
    await report(memoryPath, inspectMemory(model, data))
    console.log(`\nCommand log: ${logPath}\n(Still listening: save again, or Ctrl-C to quit.)`)
  },
})
// we don't know the save sequence of every model: answer everything, refuse nothing
fdd.detectWrongModel = false
fdd.blankDisk = true

// KH-930/940 user guide p. 75: after 552 STEP the machine checks the disc and shows the track it
// will save to; STEP again starts the save.
const save: Record<Model, string> = {
  'KH-930': 'CE 552 STEP; it shows the track number it will save to; STEP',
  'KH-940': 'CE 552 STEP; it shows the track number it will save to; STEP',
  'KH-950i': '552 M, then the track number (1) and M',
  'KH-965i': 'the "save to floppy" command (Instruction Book, Floppy Disc Drive chapter)',
  'KH-970': 'the "save to floppy" command (Instruction Book, Floppy Disc Drive chapter)',
}
console.log(`Posing as the floppy drive of a ${model} on ${path} (9600 8N1).

  1. With the machine OFF, plug the cable into its floppy-drive socket (if it isn't).
  2. Turn the machine on.
  3. On the machine, save to floppy: ${save[model]}.
     (If the keys differ on yours, use the save command from the Floppy Disc Drive chapter.)

The machine sends its whole memory, ~1 s per KB (about 35 s on a 32 KB machine).
If an E flashes with a number (user guide pp. 164-165): 0 = disc formatted by another
model, 5 = disc not formatted, 6 = nothing on that track, 8 = disc full. The log shows what
the machine asked for just before.
Every command is logged to ${logPath}. Ctrl-C to quit.
`)

process.on('SIGINT', () => {
  console.log('\nBye.')
  fdd.stop()
  link.close()
  port.close(() => process.exit(0))
})

await fdd.run()