# Crypto-Knit

Pixel pattern editor with a knitted preview (GLSL shader) that sends patterns to knitting
machines over Web Serial (Chrome only).

Supported machines, picked from the toolbar:

- **Passap**: the pattern is streamed at 1200 baud.
- **Brother KH-930 / 940 / 950i / 965i / 970**: the app emulates the FB-100 floppy drive at
  9600 baud, and the machine loads the pattern with its own "load from disk" command. See
  [src/machines/brother/PROTOCOL.md](src/machines/brother/PROTOCOL.md).

## Development

```bash
yarn
yarn start   # dev server
yarn test    # floppy emulator against a simulated knitting machine
yarn build
```

## TODO

### Portrait mode (photo → pixel art)

The first version (`src/portrait.ts`, `src/portrait-detect.ts`) runs in the browser:
1. MediaPipe finds the face and cuts out the person.
2. The frame is set around the face.
3. Contrast is boosted and the image is sharpened.
4. Four colors are picked, weighted toward the face.
5. Single stray stitches are cleaned up.

The eyes come out well, but the cropping is not right yet.

- [ ] Discuss the image processing pipeline: which steps to keep, in which order, and which
      to make tunable.
- [ ] Fix the head-and-shoulders crop: how much hair, shoulders and side margin to keep, and
      how tight photos are handled.
- [ ] Build a corpus of input/output examples (photos and hand-made pixel art) to tune the
      pipeline against, and maybe to fine-tune a model later.
- [ ] Line art and engravings: the face detector misses them.
- [ ] Add skin-tone yarns to the default catalog. Faces currently map to pinks and reds.
- [ ] Knitting limits per machine: colors per row, float length.

### Deploy

- [ ] Move hosting to Netlify and change the deploy (the current host's nginx cache served a stale
      page after uploads; `public/.htaccess` works around it, but the old entries had to be
      cleared by hand). Drop `yarn upload` / the FTP credentials once moved.

### Machines

- [ ] Passap: the message sent to the machine starts with a fixed `4` (`src/machines/passap.ts`).
      It is unknown whether that is the number of colors or a fixed format code. Verify it on
      the hardware with a 2- and 3-color pattern. If it is the color count, send the pattern's
      count instead.
