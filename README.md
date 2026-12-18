# pixinit

*(pixels i knit)*

Pixel pattern editor with a knitted preview (GLSL shader) that sends patterns to knitting
machines over Web Serial (Chrome only).

Supported machines, picked from the toolbar:

- **Passap E6000**: the pattern is streamed at 1200 baud.
- **Brother KH-930 / 940 / 950i / 965i / 970**: the app emulates the FB-100 floppy drive at
  9600 baud, and the machine loads the pattern with its own "load from disk" command. See
  [src/machines/brother/PROTOCOL.md](src/machines/brother/PROTOCOL.md), and for what the machine's
  manuals say about its memory, the floppy commands and knitting: [docs/brother-manuals.md](docs/brother-manuals.md).

## Development

```bash
yarn
yarn start   # dev server
yarn test    # floppy emulator against a simulated knitting machine
yarn build
```

## TODO

### Import pipeline (photo → stitches)

Every import (file, photo, gallery) opens a dialog with the pipeline in `src/pipeline.ts`. It has
two stages, both always in view, each with its own preview:

1. **Image.** Zoom, pan and rotate come first, always on, for this picture only (dragging and
   scrolling on the preview pan and zoom too). The other steps can be turned off and dragged into
   another order: background (a flat color behind the person, found with MediaPipe in
   `src/portrait-detect.ts`), simplify, brightness, contrast, saturation, warmth, sharpen and
   outline. Each has one knob and an eye that shows the image after it in the stage's preview.
   The steps work on the picture at its own proportions, whatever the pattern's size.
2. **Stitches.** Choose the size in stitches, the stitch ratio (height / width, from the yarn and
   gauge), how many colors, whether the yarns come from the picture or the nearest ones in the
   catalog, and the cleanup. The pattern is the largest centered part of the image with the
   pattern's knitted shape (dimmed outside it in stage 1's preview), averaged down to stitches, so
   it isn't stretched once knit. Its preview shows the final stitches at that ratio, so every
   change in stage 1 shows up there too.

Nothing in the app changes until Done; Cancel takes the whole import back. The last settings are
remembered, one set for photos and one for pixel art.

Turning a photo into a game-style pixel-art portrait, with a small model trained to run in the
browser: [docs/portrait-model.md](docs/portrait-model.md) (what pixinit needs, licensing). The
research, dataset and training live in the separate [pixinit-portraits](https://github.com/diegodorado/pixinit-portraits) repo.

- [ ] Tune the defaults and the knob ranges on real photos.
- [ ] Build a corpus of input/output examples (photos and hand-made pixel art) to tune the
      pipeline against, and maybe to fine-tune a model later.
- [ ] Add skin-tone yarns to the default catalog. Faces currently map to pinks and reds.
- [ ] Knitting limits per machine: colors per row, float length.

### Deploy

- [ ] Move hosting to Netlify and change the deploy (the current host's nginx cache served a stale
      page after uploads; `public/.htaccess` works around it, but the old entries had to be
      cleared by hand). Drop `yarn upload` / the FTP credentials once moved.

### Machines

- [ ] Passap E6000: the message sent to the machine starts with a fixed `4` (`src/machines/passap.ts`).
      It is unknown whether that is the number of colors or a fixed format code. Verify it on
      the hardware with a 2- and 3-color pattern. If it is the color count, send the pattern's
      count instead.
