// Run: yarn test
import assert from 'node:assert/strict'
import { History } from '../src/history.ts'

function testHistory() {
  const h = new History<string>(3)
  assert.ok(!h.canUndo && !h.canRedo)
  assert.equal(h.undo('a'), undefined)
  // a → b → c
  h.push('a')
  h.push('b')
  assert.equal(h.undo('c'), 'b')
  assert.equal(h.undo('b'), 'a')
  assert.ok(!h.canUndo && h.canRedo)
  assert.equal(h.redo('a'), 'b')
  assert.equal(h.redo('b'), 'c')
  assert.equal(h.redo('c'), undefined)
  // a new change after an undo drops the redo
  assert.equal(h.undo('c'), 'b')
  h.push('b')
  assert.ok(!h.canRedo)
  // only `limit` steps back
  for (const s of ['w', 'x', 'y', 'z']) h.push(s)
  assert.deepEqual([h.undo('now'), h.undo('z'), h.undo('y'), h.undo('x')], ['z', 'y', 'x', undefined])
  // an abandoned change: its state comes back, with nothing to redo
  h.push('before import')
  assert.equal(h.drop(), 'before import')
  assert.ok(!h.canRedo)
  h.clear()
  assert.ok(!h.canUndo && !h.canRedo)
}

testHistory()
console.log('ok testHistory')
