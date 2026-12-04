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
