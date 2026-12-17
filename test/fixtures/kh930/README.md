# Real KH-930 memory dumps

2048-byte memory images saved by a Brother KH-930 to a floppy emulator (PDDemulate), by Steve
Conklin, from the `test-data/base` folder of the knitting_machine project
(github.com/adafruit/knitting_machine, commit df3ae42, GPL-2.0). Each one is the machine's whole
pattern memory after:

| file        | after                                  |
| ----------- | -------------------------------------- |
| file-01.dat | clearing memory and power cycling      |
| file-02.dat | saving a 10×10 pattern as 901          |
| file-03.dat | saving a 12×12 pattern as 902          |
| file-04.dat | saving a 16×16 pattern as 903          |
| file-05.dat | deleting pattern 902                   |
| file-06.dat | saving a 20×20 pattern (it became 902) |

These are the ground truth for the track layout: `test/brother-floppy.test.ts` checks that
`Track` reads them and that `addPattern` writes the same bytes the machine did.
