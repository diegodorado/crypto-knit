// Undo/redo stacks of whole states. The caller says what a state is and when to checkpoint.

export class History<T> {
  private past: T[] = []
  private future: T[] = []

  constructor(private limit = 100) {}

  get canUndo() {
    return this.past.length > 0
  }

  get canRedo() {
    return this.future.length > 0
  }

  /** Remember `before`, the state just before a change; a new change drops what was undone. */
  push(before: T) {
    this.past.push(before)
    if (this.past.length > this.limit) this.past.shift()
    this.future = []
  }

  /** The state to go back to, given the current one (kept for redo); undefined if none. */
  undo(current: T): T | undefined {
    const prev = this.past.pop()
    if (prev !== undefined) this.future.push(current)
    return prev
  }

  /** The state to go forward to, given the current one (kept for undo); undefined if none. */
  redo(current: T): T | undefined {
    const next = this.future.pop()
    if (next !== undefined) this.past.push(current)
    return next
  }

  /** Take back the last push (a change that was abandoned): its state, which nothing can redo. */
  drop(): T | undefined {
    return this.past.pop()
  }

  clear() {
    this.past = []
    this.future = []
  }
}
