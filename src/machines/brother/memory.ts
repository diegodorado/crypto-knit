// Memory snapshot with byte / BCD-nibble / 16-bit big-endian word access.
// Negative locations are offsets from the end of memory.

export class Memory {
  readonly size: number
  data: Uint8Array

  constructor(size: number) {
    this.size = size
    this.data = new Uint8Array(size)
  }

  protected loc(location: number): number {
    return ((location % this.size) + this.size) % this.size
  }

  getBytes(location: number, n: number): Uint8Array {
    const l = this.loc(location)
    return this.data.slice(l, l + n)
  }

  setBytes(location: number, bytes: ArrayLike<number>): void {
    const l = this.loc(location)
    if (l + bytes.length > this.size) {
      throw new Error(`Cannot store ${bytes.length} bytes at 0x${l.toString(16)}`)
    }
    this.data.set(bytes, l)
  }

  /** BCD digits at location, as a string of `ndigits` digits. */
  getBcd(location: number, ndigits: number): string {
    const hex = Array.from(this.getBytes(location, Math.ceil(ndigits / 2)), (b) =>
      b.toString(16).padStart(2, '0'),
    ).join('')
    const digits = hex.slice(0, ndigits)
    if (!/^\d+$/.test(digits)) {
      throw new Error(`BCD value expected at ${location}, got 0x${digits}`)
    }
    return digits
  }

  /**
   * Store a digit string as nibbles, two per byte, high nibble first.
   * An odd-length string keeps the low nibble of the last byte.
   */
  setNibbles(location: number, digits: string): void {
    const l = this.loc(location)
    const bytes: number[] = []
    for (let i = 0; i < digits.length; i += 2) {
      const pair = digits.slice(i, i + 2)
      const low = pair.length === 2 ? parseInt(pair[1], 16) : this.data[l + bytes.length] & 0x0f
      bytes.push((parseInt(pair[0], 16) << 4) | low)
    }
    this.setBytes(l, bytes)
  }

  getWord(location: number): number {
    const l = this.loc(location)
    return (this.data[l] << 8) | this.data[l + 1]
  }

  setWord(location: number, word: number): void {
    if (!(word >= 0 && word < 0x10000)) throw new Error(`${word} does not fit in two bytes`)
    this.setBytes(location, [word >> 8, word & 0xff])
  }
}
