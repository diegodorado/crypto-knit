// Error numbers the knitting machine shows in its memo display while using the floppy drive
// (KH-930/940 user guide pp. 164-165, "When using floppy disc drive"), with what each means when
// this app is the drive.
export interface DiscError {
  code: number
  /** What the manual says. */
  manual: string
  /** What to do with this app as the drive. */
  todo: string
}

export const DISC_ERRORS: DiscError[] = [
  {
    code: 0,
    manual: 'The disc was formatted by another model (a KH-940 cannot save to or delete from a KH-930 disc).',
    todo: 'Check the machine model chosen in the app, then try again. If it repeats while pulling, note the \u201cLast from the machine\u201d line in the connect guide (or the yarn brother:pull log) and report it.',
  },
  {
    code: 1,
    manual: 'The drive is off, has no power, or the interface cable is not connected.',
    todo: 'The machine got no answer: check that the app shows Connected, the cable is in all the way (centered on the 8 pins), then turn the machine off and on and try again.',
  },
  {
    code: 2,
    manual: 'The floppy disc drive is not working correctly.',
    todo: 'The answers came back garbled: turn the machine off, unplug and replug the cable, choose the port again, turn the machine on and retry.',
  },
  {
    code: 3,
    manual: 'No disc is inserted in the drive.',
    todo: 'The app answered but had nothing ready: press Send pattern (to load) or Pull from machine (to save), then type the command again.',
  },
  {
    code: 4,
    manual: 'The disc is write-protected.',
    todo: 'The app never write-protects: turn the machine off and on, choose Pull from machine, and save again.',
  },
  {
    code: 5,
    manual: 'The disc has not been formatted.',
    todo: 'Turn the machine off and on and try again; if it repeats while pulling, note the \u201cLast from the machine\u201d line in the connect guide (or the yarn brother:pull log) and report it.',
  },
  {
    code: 6,
    manual: 'There is no pattern data on the track number entered.',
    todo: 'Load a track the app has: 1, or up to the number of tracks the guide lists. Press Send pattern first if you haven’t.',
  },
  {
    code: 7,
    manual: 'The track is damaged or its data was affected by magnetism.',
    todo: 'Press Send pattern again and reload; if it repeats, the cable is likely losing bytes: reseat it.',
  },
  {
    code: 8,
    manual: 'There is no space left on the disc to save the pattern data.',
    todo: 'Turn the machine off and on, choose Pull from machine, and save again (the app offers a blank disc).',
  },
  {
    code: 9,
    manual: 'The disc is defective (cannot be formatted or saved to).',
    todo: 'Formatting isn’t needed with the app. Turn the machine off and on and try again.',
  },
]

/** A flashing E alone (no number): a keypad entry the machine refuses (user guide p. 163). */
export const PLAIN_E =
  'A flashing E without a number is a keypad entry the machine refuses (a pattern number it doesn’t have, a stitch number over 200…): press CE and type the command again.'

/** "Got an error?" as a collapsible list, for the connect guide and the memory view. */
export function discErrorsHtml(): string {
  const esc = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`)
  const rows = DISC_ERRORS.map(
    (e) =>
      `<li><kbd>E</kbd><kbd>${e.code}</kbd><div><p>${esc(e.manual)}</p><p class="todo">${esc(e.todo)}</p></div></li>`,
  ).join('')
  return `<details class="discErrors"><summary>Got an error on the machine?</summary>
    <p class="note">The machine shows an error number in the memo display (user guide pp. 164-165). To stop, turn the machine off.</p>
    <ul>${rows}</ul><p class="note">${esc(PLAIN_E)}</p></details>`
}
