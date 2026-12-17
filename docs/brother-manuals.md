# Brother KH-930/940 and KR-830 manuals: what the app relies on

Notes from December 2026 on the parts of Brother's manuals that crypto-knit's Brother support is
built on. They are written in our own words, with page references so the original can be checked.
The manuals themselves are not in the repo: the PDFs (and a searchable OCR text of each) are kept
locally in `data/`, which git ignores.

| Manual | Local file | Page numbers below |
| --- | --- | --- |
| KH-930/940 user guide | `data/brother_kh930-kh940_user_guide.pdf` | printed page; the PDF page is 6 more |
| KH-940 service manual | `data/brother_kh940service_manual_.pdf` | section number, and PDF page |
| KR-830 ribber manual (Spanish) | `data/manual-brother-ribber-kr830-es.pdf` | printed page; the PDF page is 1 more |

The OCR text is in `data/text/`, with one `## PDF page N` heading per page. Prose reads well;
diagrams, key pictures and tables come out garbled, so check those in the PDF.

## The pattern memory

User guide p. 57 on ("How to program your own patterns").

- Patterns 1–555 are built in (the *Stitch World* book) and are never touched by the floppy.
- The machine's own patterns live in a separate memory (RAM) and are numbered **901–999**, given
  in order as they are entered. The app keeps them numbered 901, 902, … with no gaps.
- Capacity: about 254,600 stitches or 98 patterns, whichever comes first. A pattern is 1 to 200
  stitches wide.
- The RAM keeps its patterns when the power is off (service manual, PDF p. 3).

## The floppy drive (FB-100)

User guide pp. 73–76, and the error messages on p. 164. The app emulates this drive over a serial
cable (`src/machines/brother/`).

- A disc has **2 tracks**, and one track holds the whole RAM: every pattern at once, not one
  pattern. This is why the app builds and sends a whole memory, not a single pattern.
- Commands are typed on the keypad as a number after **CE**:

  | Command | What it does |
  | --- | --- |
  | 550 | format the disc |
  | **551** | load a track into the machine: `CE 551 STEP <track> STEP` |
  | **552** | save the machine's memory to a track: `CE 552 STEP`, the machine shows the track, `STEP` |
  | 553 | delete a track |

- **Loading replaces all of the machine's own patterns** (901 and up); built-in ones stay. The app
  says so next to its Load button.
- A track holds, besides the stitches: the pattern numbers, the selector position, each pattern's
  position and repeats, the variation keys (such as DOUBLE LENGTH), and the memo display.
  The app adds its yarn colors in spare memory (see `src/machines/brother/yarns.ts`).
- A finished load or save ends with a "Pi" beep, and the lamps go back to how they were.
- A pattern too long for the memory can be split over tracks or discs and loaded in turn. The app
  does this when it sends the canvas alone.

### Error messages (user guide p. 164)

An **E** in the memo display and a number:

| No. | Meaning |
| --- | --- |
| 0 | the disc was formatted by a KH-930: a KH-940 can't save to it or delete from it |
| 1 | the drive is off, has no power, or the cable isn't connected |
| 2 | the drive isn't working (if it repeats: the drive is faulty) |
| 3 | no disc in the drive |
| 4 | the disc is write-protected |
| 5 | the disc isn't formatted |
| 6 | nothing saved on the track asked for |

Message 0 is why the model matters: a KH-930 and a KH-940 format discs differently, and the app
asks which one the machine is.

## Knitting what was loaded

User guide pp. 45 and 80–82; the app's steps are in `src/machines/brother/guide.ts`.

- **2 colors:** single bed fair isle with selector 2 (pp. 80–82). The contrast yarn goes in feeder
  B, the change knob at KC (II), and the carriage passes the center on every row. At the end of
  the pattern the machine beeps, and the change knob goes back to N-L.
- **3 or 4 colors:** double bed, each color knitted on its own rows, with the **DOUBLE LENGTH**
  variation on (p. 45). On the KH-930/940 the loaded memory sets it. Both PART buttons are
  pushed, and the memo display shows which yarn to use next.

## Service programs (service manual)

Typed like the floppy commands: `CE`, the number, `STEP`.

| Program | Section (PDF page) | What it does |
| --- | --- | --- |
| 881–884 | 9.5 (p. 20) | test patterns for needle selection: needles to B, selector 1, `STEP CE 88x STEP STEP`, DOUBLE LENGTH on, KC (I) |
| 885 | 6.1 (p. 11) | the left and right position sensors, shown as voltages |
| 886 | 6.2 (p. 14) | which needle the carriage is at |
| 888 | 6.3 (p. 14) | memory test. **It erases every pattern in the machine** |
| 889 | 6.4 (p. 15) | display and key test |

The test patterns are a quick way to check the needle selection without the app or a cable.
Don't run 888 on a machine whose patterns aren't saved somewhere.

## The KR-830 ribber (ribber manual, in Spanish)

The ribber ("suplemento de punto elástico") is the second needle bed that double-bed knitting
needs, so 3 and 4 colors depend on it.

**What this manual doesn't cover:** it is written for pairing the KR-830 with the KH-820 and
KH-830 (its tension tables, p. 9, and the carriage jam steps, p. 43, name those models and the
KH-800 and KH-588). It says nothing about double-bed jacquard or knitting with several colors. So
the app's 3–4 color steps (`knit930` in `src/machines/brother/guide.ts`) come from the KH-930/940
user guide, not from here, and the ribber's settings for color work still need checking against
an English KR-830 or KR-850 manual.

What it does cover:

- **Fitting it** (pp. 3–8): clamp the machine, fit the two brackets into the ends of the main bed
  and screw them on, slide the ribber carriage onto its rail from the left, then join the two
  carriages with the connecting arm. Lowering and removing it: p. 12.
- **Its controls** (pp. 9–11):
  - tension dial 0–8 in thirds, 0 tightest;
  - needle positions A (out of work), B (working), D (returns to B on the next pass) and E (holding);
  - the half-pitch lever: **P** puts the ribber needles opposite the main bed's, **H** between them;
  - the racking indicator, which shifts the ribber sideways for racked patterns;
  - the support levers, which lower the ribber one step (to pick up dropped stitches) or two (to
    knit on the main bed alone without taking it off, p. 44).
- **Stitches** (pp. 15–34), each with the main and ribber carriage settings and a needle layout:
  - 1×1 rib (p. 15), 2×2 rib (p. 19) and full-needle rib for fine yarn (p. 22);
  - circular knitting, a seamless tube (p. 25), and the "U" fabric wider than 200 needles, joined
    on one side only (p. 27);
  - fisherman's rib (p. 28), English rib (tuck on both beds, p. 29) and racked English rib (p. 32).
- **Shaping and fixing** (pp. 35–43): increasing and decreasing at the edges, partial knitting,
  turning rib into plain knitting and back by moving stitches between beds, binding off, picking
  up dropped stitches, and freeing a jammed carriage.
- **Care** (p. 45): brush off the lint, wipe with a lightly oiled cloth, and use silicone spray
  on the carriage back, the bed rails and the needle butts.

The tension tables (p. 9) are mostly unreadable in the OCR: read them in the PDF.
