// Run: yarn test
import assert from 'node:assert/strict'
import { hexToHsv, hexToOklab, hexToOklch, hsvToHex } from '../src/color.ts'

for (const hex of ['#000000', '#ffffff', '#ff0000', '#00ff00', '#0000ff', '#2a7f9e', '#a05a2c', '#808080', '#ff55ff'])
  assert.equal(hsvToHex(hexToHsv(hex)), hex, hex)
assert.deepEqual(hexToHsv('#ff0000'), { h: 0, s: 1, v: 1 })
assert.equal(hsvToHex({ h: 120, s: 1, v: 1 }), '#00ff00')
assert.equal(hsvToHex({ h: 240, s: 0.5, v: 1 }), '#8080ff')
// OKLab reference values (Ottosson)
const close = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-3, `${a} vs ${b}`)
const red = hexToOklab('#ff0000')
close(red.L, 0.628); close(red.a, 0.2249); close(red.b, 0.1258)
close(hexToOklab('#ffffff').L, 1)
close(hexToOklab('#000000').L, 0)
assert.ok(hexToOklch('#808080').C < 1e-4, 'gray has no chroma')
console.log('ok color')
