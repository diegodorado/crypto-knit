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

- [Pixa/face-to-pixel-art-sdxl](https://huggingface.co/Pixa/face-to-pixel-art-sdxl): turns a face
  photo into LucasArts adventure-game pixel art, very close to the reference. It is built on SDXL,
  which runs on a 10 GB card at roughly 10–20 s per image, so a few hundred pairs overnight. The
  best first candidate. *Unverified:* its license and its output quality.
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

## Plan, if this is picked up

1. **Teacher test:** run `Pixa/face-to-pixel-art-sdxl` on the reference photo and about 10 FFHQ
   faces on the 3080, then compare with the reference portrait.
2. **Data pipeline** (a Python folder in this repo): face photo → the existing face framing →
   teacher → grid snap → a 128×85 target.
3. **Training:** PyTorch on the 3080 (the M1 is slower). Judge the model on unseen photos, then
   export to ONNX. Host the weights outside git.
4. **Browser integration** behind the portrait button. The model's output then goes through the
   existing palette, yarn match and cleanup steps.

Open questions: commercial or non-commercial use (it decides the photo set), and whether the 3080
is reachable from the development machine or runs scripts by hand.
