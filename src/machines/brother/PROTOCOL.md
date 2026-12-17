# Brother KH-9xx FB-100 floppy emulation

## Serial link

- 9600 baud, 8N1, read timeout 0.11 s. Only FTDI ports were used (USB VID 0x0403).
- The host is always the slave: it polls for a command and answers it.
- Reading commands: `readline()` with timeout → in practice "bytes until \n, or until 110 ms of silence".
  KM commands end in `\r`, so a frame is "everything received until the line goes quiet".

## Command framing (`Comm.listen`)

- Frame starts with `\x00` → ignore.
- Frame starts with `ZZ\x08` (the KM switching the drive into FDC mode) → keep only what follows the first `\r`;
  if nothing follows, treat it as a bare `\r`.
- A frame that is just `\r` stays `\r`; any other frame has trailing `\r` stripped.
- For `A`, `B`, `R`, `W` the **last two characters** are the decimal sector number (otherwise send error).

## Responses (ASCII)

| name  | bytes                                                                            |
| ----- | -------------------------------------------------------------------------------- |
| OK    | `"00000000"` (format `00%02X0000`, always sector 0 in practice)                  |
| ERROR | `"30000000"`                                                                     |
| ID    | 12 bytes: track number as BCD in byte 0 (e.g. track 12 → 0x12), then 11 × `\x00` |

## Commands

| cmd       | host behavior                                                                                                                                       |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `\r`      | OK                                                                                                                                                  |
| `A nn`    | OK; read 1 byte; if `\r`, send ID for `track_number(nn)`. (Also used for wrong-model detection, see below.)                                         |
| `S` / `B` | OK; read 12-byte ID; if 12 bytes → OK else ERROR. (`S` on 965i/970 → ERROR + wrong model.)                                                          |
| `R nn`    | If track exists: OK; read 1 byte; if `\r`: select track if needed (see below), then send the 1024-byte sector `nn % sectors_per_track`. Else ERROR. |
| `W nn`    | OK; read 1024 bytes; OK. Sector 0 starts a new buffer; the last sector (`sectors_per_track-1`) completes a track dump (the KM saving to "floppy").  |
| `F`       | ERROR (formatting not supported)                                                                                                                    |
| `D`       | OK (PPD command, 965i)                                                                                                                              |
| other     | ERROR                                                                                                                                               |

After each command its first letter (not `\r`) is appended to a `lastcmds` history, used for sequencing:

- **Select (build) the track on `R`** when `lastcmds` ends with: 930 `S`, 940 `A`, 950i `A`, 965i `A`, 970 `AAA`.
- **"Sending" starts** when `lastcmds` ends with: 930 `S`, 940/950i `A`, 965i/970 `ARR`.
- Progress counts each sector for models 930/940/950i, or for 965i/970 only once `lastcmds` ends with `RR`.
  When the count reaches `num_data_sectors()` the track is fully loaded and `lastcmds` is cleared.

Wrong-model detection on `A nn`: 930 sends no `A` (any `A` = wrong); 970 sends `A 00` = wrong;
965i sends `A 01`/`A 02` = wrong; 940/950i send `A 31`/`A 63` = wrong.

## Models & tracks

| index | model   | track size | sectors/track                                                           |
| ----- | ------- | ---------- | ----------------------------------------------------------------------- |
| 0     | KH-930  | 2 KB       | 2                                                                       |
| 1     | KH-940  | 32 KB      | 32                                                                      |
| 2     | KH-950i | 32 KB      | 32                                                                      |
| 3     | KH-965i | 32 KB      | 32 (only sends the pattern's sectors: `1 + (available_offset-1)//1024`) |
| 4     | KH-970  | 32 KB      | 32 (same as 965i)                                                       |

`track_number(sector) = 1 + sector // sectors_per_track`. Sector size 1024.
KM-side load commands: 930/940 `CE 551 STEP 1 STEP`, 950i `551 M 1 M`, 965i `551 STEP 1 STEP 901 STEP STEP`.

## Track memory layout (negative offsets = from end of track)

- Pattern table at 0, growing forward, 7 bytes/entry:
  `[offset:u16 BE][BCD nibbles: rows(3) stitches(3) flag(1) patnum(3)]`. The last entry is always empty
  (offset 0, only patnum set). Pattern numbers start at 901.
- `-240` u16: end-of-pattern-table pointer (`track_size - table_bytes`).
- `-256` u16: "available offset", where pattern data ends, measured from the end. Initial value 288.
- Pattern data grows **backward**: a pattern of `len` bytes is written at `[-(avail+len), -avail)`;
  the table entry stores the old `avail`.
- `-243` u8: variations bitmask: bit0 REVERSE, 1 MIRROR, 2 UPSIDE DOWN, 3 DOUBLE WIDTH, 4 DOUBLE LENGTH, 5 KHC, 6 KRC, 7 M.
- Selector setup (`set_selector(pos)`, with `pos = stitches//2`):
  `-22` ← nibbles `"2" "901"`; `-6` ← `"000" pos(3) "001" pos(3)` (motif2 copies, motif1 pos, motif1 copies, selector1 pos);
  `-254` ← `"0001"`; `-242` ← `"83"`.
- Free space = `track_size - (table_bytes + 7) - available_offset`.

## Pattern blob for one pattern

- Rows: each row left-padded with zeros to a multiple of 4 bits, rows concatenated
  (first row of the segment first), whole bitstream left-padded to a multiple of 8, packed MSB-first.
  1 = contrast yarn.
- Then memo nibbles (one per row: 0 for 2-color, color number 1..N for multicolor), left-padded to even count,
  packed 2 per byte (high nibble first).
- Max rows per track: `floor((free-1)*2 / (ceil(w/4)+1))`, capped at 998, rounded down to even.
  Taller images are split into tracks; **track 1 is the bottom segment** of the image.
- Multicolor (N > 2): each image row becomes N rows (colors in reverse index order), memo = color+1,
  and DOUBLE LENGTH is set.
