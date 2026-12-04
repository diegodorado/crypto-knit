// Run: yarn test
import assert from 'node:assert/strict'
import { hexToHsv, hsvToHex } from '../src/color.ts'

for (const hex of ['#000000', '#ffffff', '#ff0000', '#00ff00', '#0000ff', '#2a7f9e', '#a05a2c', '#808080', '#ff55ff'])
  assert.equal(hsvToHex(hexToHsv(hex)), hex, hex)
assert.deepEqual(hexToHsv('#ff0000'), { h: 0, s: 1, v: 1 })
assert.equal(hsvToHex({ h: 120, s: 1, v: 1 }), '#00ff00')
assert.equal(hsvToHex({ h: 240, s: 0.5, v: 1 }), '#8080ff')
console.log('ok color')
