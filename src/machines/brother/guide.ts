// What to do at the knitting machine, per model (from the img2track 2.4 User Guide).
// Keys are what you press on the machine's keypad, in order.
import type { Model } from './track.ts'

export interface ModelGuide {
  /** Where the floppy-drive (FB-100 / PPD) socket is. */
  socket: string
  /** Something to do after turning the machine on, before loading. */
  before?: { text: string; keys?: string[] }
  /** Keys that load track `n` from the "floppy"; null: see `loadText`. */
  load: ((n: number) => string[]) | null
  loadText?: string
  /** Shown with the load keys. */
  loadNote?: string
  /**
   * Saving the machine's memory to the "floppy" (user guide p. 75): keys, then the machine shows
   * the track it will save to, then `confirm`. null: see `saveText`.
   */
  save: { keys: string[]; confirm: string[] } | null
  saveText?: string
  /** Rough load time of a full track. */
  loadTime: string
  /** After the beep: how to get to knitting. */
  select: { text: string; keys?: string[] }
  /** For 3 or 4 colors: DOUBLE LENGTH is set in the track on 930/940, by hand on the others. */
  doubleLength: string
  /** How to knit what was loaded, by its number of colors (the KH-930/940 user guide; others: their book). */
  knit?: (colors: number) => KnitGuide
}

export interface KnitGuide {
  /** What it is knitted as. */
  title: string
  /** Done before typing the load command. */
  before: string[]
  /** After the load, in order. */
  steps: string[]
  notes: string[]
}

/**
 * KH-930/940: what a load sets up (selector 2, the pattern centered, row 1) knitted single bed
 * in fair isle for 2 colors (user guide pp. 80–82, Selector (2)), or double bed for 3 or more,
 * each color knitted on its own rows (DOUBLE LENGTH, set by the load).
 */
const knit930 = (colors: number): KnitGuide =>
  colors <= 2
    ? {
        title: 'Single bed fair isle, 2 colors',
        before: [
          'Cast on with the main yarn in the right-hand yarn tension unit, knit a few rows of stocking stitch, and leave the K-carriage outside the left turn mark.',
        ],
        steps: [
          'Thread the contrast yarn into the left-hand yarn tension unit, including the sub take-up spring.',
          'Set the change knob to KC (II).',
          'Move the K-carriage from left to right across the left turn mark (only this once): the needles are selected and the display flashes 1.',
          'Push the upper MC button.',
          'Thread the contrast yarn into yarn feeder B (no need to open the feeder lever) and, holding its end, move the K-carriage from right to left.',
          'Knit on, right and left. At the end of the pattern the machine sounds "Peel": finish that row (if it was right to left, knit one more) and set the change knob to N-L.',
        ],
        notes: [
          'Take the K-carriage past the center of the bed (the green 1 needle) on every row.',
          'If the knitting is wider than the pattern, bind the motif edges with a finishing yarn (user guide pp. 81–82).',
        ],
      }
    : {
        title: `Double bed, ${colors} colors`,
        before: ['Leave the K-carriage at the right, past the right sensor mark, with the change knob at KC (II).'],
        steps: [
          'Move the carriage from right to left once, with none of the carriage buttons pushed: this selects the first row.',
          'With the carriage at the left, push both PART buttons.',
          'Knit, changing to the yarn whose number the memo display shows: each color knits its own rows.',
        ],
        notes: ['The ribber is set up and cast on as you usually do for double bed jacquard.'],
      }


export const GUIDES: Record<Model, ModelGuide> = {
  'KH-930': {
    socket: 'on the back of the machine, toward the right',
    load: (n) => ['CE', '551', 'STEP', String(n), 'STEP'],
    loadNote: 'Loading replaces the patterns 901 and up in the machine with the ones below.',
    save: { keys: ['CE', '552', 'STEP'], confirm: ['STEP'] },
    loadTime: 'a few seconds',
    select: {
      text: 'The first pattern is set up on selector 2, centered on the needle bed; to knit another, pick its number on the machine as usual. Knit as usual.',
    },
    doubleLength: 'DOUBLE LENGTH is set for you.',
    knit: knit930,
  },
  'KH-940': {
    socket: 'on the back of the machine, toward the right',
    load: (n) => ['CE', '551', 'STEP', String(n), 'STEP'],
    loadNote: 'Loading replaces the patterns 901 and up in the machine with the ones below.',
    save: { keys: ['CE', '552', 'STEP'], confirm: ['STEP'] },
    loadTime: 'about 42 seconds',
    select: {
      text: 'The first pattern is set up on selector 2, centered on the needle bed; to knit another, pick its number on the machine as usual. Knit as usual.',
    },
    doubleLength: 'DOUBLE LENGTH is set for you.',
    knit: knit930,
  },
  'KH-950i': {
    socket: 'under the cover on top of the machine',
    before: { text: 'If the machine is in Mode 999, change to Mode 990:', keys: ['990', 'M'] },
    load: (n) => ['551', 'M', String(n), 'M'],
    save: null,
    saveText: 'Run "save to floppy" (552) as your Instruction Book shows.',
    loadNote: 'Loading replaces the patterns 901 and up in the machine with the ones below.',
    loadTime: 'about 42 seconds',
    select: { text: 'Select pattern 901, then knit as usual:', keys: ['M', '901', 'M'] },
    doubleLength: 'Set switch 4 for DOUBLE LENGTH.',
  },
  'KH-965i': {
    socket: 'under the cover on top of the machine',
    load: (n) => ['551', 'STEP', String(n), 'STEP', '901', 'STEP', 'STEP'],
    save: null,
    saveText: 'Run "save to floppy" as your Instruction Book shows.',
    loadNote:
      'Write down the pattern number that flashes before the last STEP: it is the number the pattern gets. Patterns already in the machine stay; if there is no room, delete one first (Instruction Book p. 27).',
    loadTime: 'a few seconds to a minute, by pattern size',
    select: {
      text: 'Choose selector 1 or 2, enter the pattern number you wrote down and your settings (Instruction Book pp. 15–20).',
    },
    doubleLength: 'Press variation key 4 for DOUBLE LENGTH.',
  },
  'KH-970': {
    socket: 'on the side of the CB-1',
    load: null,
    save: null,
    saveText: 'Run "save to floppy" as your Instruction Book shows.',
    loadText: 'Load page 1, pattern 901, from floppy disc (Instruction Book p. 93).',
    loadNote:
      'Patterns already in the machine stay; if there is no room, delete one first (Instruction Book p. 36).',
    loadTime: 'a few seconds to a minute, by pattern size',
    select: { text: 'The pattern shows on the CB-1. Enter your settings (see the Instruction Book) and knit.' },
    doubleLength: 'Set the DOUBLE LENGTH variation (Instruction Book p. 27).',
  },
}