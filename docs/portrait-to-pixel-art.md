# Portrait to pixel art: research notes

Notes from December 2026 on turning a face photo into a game-style pixel-art portrait that can
be knitted (2–4 colors, stitches 1.5× taller than wide). Nothing here is built yet, apart from
the first portrait mode described below. Where a fact is marked *unverified*, check it before
relying on it.

## Where we are

Portrait mode (`src/portrait.ts`, `src/portrait-detect.ts`) is a filter, not a re-drawing. Steps:

1. MediaPipe finds the face (BlazeFace) and cuts out the person (selfie segmenter).
2. The frame is set around the face.
3. Contrast is boosted and the image is sharpened at stitch scale.
4. A palette is picked, weighted toward the face.
5. Single stray stitches are cleaned up.

The eyes come out well, but the framing is not right yet. The result is a lower-resolution photo,
not a drawn portrait.

## The target look

The reference was a pair supplied by the author: a real photo, and a pixel-art portrait made
from it (not committed, since it shows a real person). What makes the portrait read as that
person:

- the head shape and hairline (bald top with a highlight, thin hair at the sides)
- the glasses (thick dark frames, white eyes, dark pupils)
- the skin tone, with a darker tone for the stubble along the jaw
- a dark outline, flat color regions, and one or two shading tones per region

The portrait added headphones and a different T-shirt, with garbled printed text. Garbled text is
typical of a large image model, so the reference was most likely made by asking one to turn the
photo into a pixel-art game character. That makes it a re-drawing: the model keeps what makes
the person recognizable and invents the rest.

### Grid experiment on the reference

A small script found the pixel grid and rebuilt the image one stitch per art pixel:

- **Finding the grid:** sum the brightness jumps between neighboring columns (and rows). Then try
  each period from 4 to 24 pixels and each offset, and keep the one where the grid lines carry the
  most edge energy.
  - The art pixels are square, so the column period is reused for rows and only the row offset is
    searched. Searching rows alone picked double the period.
- **Result:** a period of 9.8 pixels on a 640×640 JPEG, so 65×64 cells, almost exactly the
  64×64 default. Each cell takes the median color of its central half.
- **Reduced to 4, 3 and 2 colors** with the app's own `indexImage`, the face still reads, even
  at 2. But the blurred photo background uses up about half the colors. A flat background (from
  the prompt, or by cutting the person out) would free them for skin shading or the eye whites.
- **Stitch shape:** square art pixels knitted 1:1 come out 1.5× too tall. A 64×64 image should
  become about 64×43 rows, or be generated already squashed.

Finding the grid is useful on its own, as a way to import pixel art at any scale (screenshots,
upscaled sprites), whatever we choose for the portrait itself.

## Options for the re-drawing

Constraints from the author: desktop only, at most about 200 MB of download, and training on
their own machines (an M1 Mac or an RTX 3080 with 10 GB of VRAM).

1. **Diffusion in the browser** (a Stable Diffusion Turbo class model plus a pixel-art LoRA, on
   WebGPU). It works in principle: Microsoft showed SD Turbo in ONNX Runtime Web at under a second
   on an RTX 4090. But it is 1–2 GB, over budget. Likeness is also weak: stay close to the photo
   and it looks like a filter, push the style and the person drifts. **Ruled out.**
2. **A small image translation model we train** (a pix2pix / U-Net generator), run with ONNX
   Runtime Web on WebGPU.
   - **Size and speed:** roughly 15–50 MB at half precision, well under a second per portrait.
   - **Likeness:** it reshapes the photo rather than inventing an image, so shape and features
     carry through.
   - **Knitting fit:** it can be trained to output stitches directly (for example 128×85: 128
     wide, rows corrected for the stitch shape, flat background, few colors), with no grid step.
   - **Cost:** a corpus of pairs and a training run. **The recommended path.**
3. **An existing pixelization model.** There is published research on photo-to-pixel-art with
   control over the cell size; one HF dataset was made with the `WuZongWei6/Pixelization` code.
   It is not specialized for faces. *Unverified:* its license, and whether it exports to ONNX.

WebGPU is on by default in Chrome and Edge 113+ on desktop. A data point for the size of this kind
of model: a fast style transfer network (a feed-forward image-to-image model) ran at about 3 fps at
720p on an RTX 3070 with ONNX Runtime Web on WebGPU. A single 256×256 portrait is far cheaper.

## Training data

No public dataset pairs real face photos with drawn-looking pixel portraits. The closest ones:

- [ocdbytes/pixl-data](https://huggingface.co/datasets/ocdbytes/pixl-data): photo → pixel art
  pairs, but general photos, and the targets are 32×32 automatic pixelations with 24 colors.
- [nullHawk/anime-pixel-art-2](https://huggingface.co/datasets/nullHawk/anime-pixel-art-2):
  anime faces put through a pixelization model.
- [murali1729S/portrait_2_avatar](https://huggingface.co/datasets/murali1729S/portrait_2_avatar):
  real portraits paired with anime avatars, not pixel art.
- [Lifesim Bachelorette Portrait Style](https://comfy.icu/models/268724/Lifesim-Bachelorette-Portrait-Style):
  a LoRA trained on about 400 game portraits at 128×128, without photos.
- Nothing found for `yangyi-fdu/stardew-pixel-portrait` (the Stardew-style model looked at
  earlier).

So the pairs have to be made: face photos, run through a large "teacher" model with one fixed
style prompt, then snapped to the grid.

### Face photos

- [FFHQ](https://github.com/NVlabs/ffhq-dataset): 70,000 aligned, varied faces (ages, glasses,
  beards). *Unverified:* the collection is licensed non-commercial (CC BY-NC-SA), which is fine for
  an art or research project but not for a product.
- If commercial use matters: synthetic faces, or photos of people who agree.

### Teacher candidates

- **SD1.5 img2img + pixel-art LoRA + IP-Adapter face** (tested in the separate `img2pxl` repo):
  SD1.5 at 512 px, the PixelArtRedmond LoRA, LCM-LoRA for 6 steps, img2img from the photo at
  strength 0.5, and IP-Adapter Plus Face (CLIP-based, no InsightFace) at 0.6 to hold the
  likeness. About 6 s per portrait on the M1; *estimated* under 1 s on the 3080. On 20 celebrity
  photos, 18 came out usable. Weak spots: bright lipstick turns hot pink at 8 colors, and skin
  sometimes comes out lighter. Because it starts from the photo, the drawing stays lined up with
  it, which suits a paired image-to-image student.
- [Pixa/face-to-pixel-art-sdxl](https://huggingface.co/Pixa/face-to-pixel-art-sdxl): a Gradio app
  (code only, no weights, no downloads yet) that turns a face photo into LucasArts adventure-game
  pixel art, close to the reference. SDXL with InstantID, IP-Adapter and a depth ControlNet at
  20 steps: *estimated* 25–40 s per portrait on the 3080 (it has to offload at 10 GB). InstantID's
  face model (InsightFace `antelopev2`) is licensed non-commercial only. It redraws the face
  rather than starting from the photo, so the pairs line up less well.
- **Qwen-Image-Edit:** open weights (community copies say Apache 2.0; check the official repo). On
  10 GB it needs a low-bit quantization plus offloading to system RAM: published GGUF files
  recommend 16 GB or more ([1](https://huggingface.co/badgame/qwen-image-edit-gguf),
  [2](https://huggingface.co/QuantStack/Qwen-Image-Edit-2509-GGUF),
  [3](https://bestllmfor.com/guide/qwen-image-edit-comfyui-local/),
  [4](https://civitai.com/models/2247803/qwen-image-edit-2511)). It would be slow.
- **A cloud image-editing model** (Gemini, OpenAI): most likely what made the reference, and the
  best quality, at a few cents per image. *Unverified:* whether their terms allow using the outputs
  for training.

The style prompt should say to keep the person's own clothes and to add no accessories. A teacher
that invents things at random teaches a small model a blurry average of them.

## Dithering

The app's import already dithers (`src/dither.ts`: ordered and error diffusion in OKLab, with the
outline and the face's features kept undithered). It belongs after the model, not in the
training data:

- **It depends on the yarns.** Dithering spreads two yarns to stand for a tone between them, so it
  can only run once the 2–4 yarns are picked. Dithered targets would bake in one palette.
- **It works at stitch scale.** It has to run on the final grid, after the 1.5× stitch
  correction. Dither patterns made on square pixels and then squashed come out uneven.
- **Small models can't learn it.** A dither is high-frequency texture with no single right answer;
  trained on it, a small image-to-image model averages it into mush. Flat regions are easy.

What the data does need, for dithering to work later, is the **in-between tones**: the student
should output enough colors (about 8–16) with shading ramps for the dither to render. Crushed to 4
colors early, there is nothing left between the yarns.

One check does belong at generation time: judge candidates by how they look **as a 4-color knit**
(through the app's own palette and dither steps), not only as the 128 px sprite. `dither.ts` and
`indexImage` are pure (RGBA in, slots out), so a small Node script can run them from the
dataset tools.

## Plan

### The student's output

128×128 square pixels with about 8–16 colors and a flat background. The app's existing steps then
make it knittable: the stitch-shape squash, palette and yarn match, dither, cleanup. This is easier
to learn than 4-color stitches, and the data stays useful if the knitting steps change.

### The dataset factory

Generating the pairs takes the most work: small batches, checks by eye and by script, retuning,
comparing before and after. So it is a pipeline of cached stages, in the `img2pxl` repo (heavy
Python dependencies; this repo only takes in the exported dataset and the trained model):

```
photos      dedupe, detect the face, record facts about each photo
crops       face crop and face reference image
gen         the teacher, N seeds per photo (the expensive step)
post        grid snap, 128×128, palette
scores      automatic checks, one JSON per pair
reviews     accept, reject, or pick the best of N (SQLite)
export      a frozen train / val / test split with a manifest
```

- **Recipes:** each run is a versioned settings file. Each stage's output is kept under the photo
  and a hash of only the settings that stage uses, so a palette change does not regenerate, and
  every version stays around to compare.
- **A golden set:** about 50 hand-picked, varied photos (glasses, beards, age, skin tones, angles).
  A recipe change runs there first, side by side with the previous recipe. The bulk set runs only
  when a recipe wins.
- **Automatic checks:** a face found in the output; the eyes and mouth where they are in the photo
  (alignment matters for training); likeness by CLIP image similarity; skin tone kept; no
  saturated magenta; how regular the pixel grid is (the grid finder above); background flatness;
  and the 4-color knit preview.
- **Review page:** a local page with the photo and its N candidates, keyboard driven. A second view
  puts two recipes side by side on the golden set.

### Steps

1. **Pick the style:** run the candidate teachers on the golden set (SD1.5 img2img, SDXL with
   LCM-LoRA, Pixa, and a cloud model on about 10 photos for reference), and choose by eye against
   the reference portrait.
2. **Factory skeleton:** recipes, the cached stages, the golden set, and the side-by-side view.
3. **Grid snap and the automatic checks,** with thresholds tuned on about 100 pairs reviewed by
   hand.
4. **Bulk run on the 3080:** 2–5k photos with 4 seeds each, filtered automatically, then the
   borderline ones reviewed.
5. **A first student** (a pix2pix / U-Net generator) trained on the imperfect dataset. Its failures
   show which data problems matter; back to step 3.
6. **Export to ONNX** and wire it in behind the portrait button. Host the weights outside git.

Open questions: commercial or non-commercial use (it decides the photo set: FFHQ and the celebrity
photos tested so far are both non-commercial), and whether the 3080 is reachable from the
development machine or runs scripts by hand.
