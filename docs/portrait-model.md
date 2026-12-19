# The portrait model

pixinit's portrait mode is to use a small image-to-image model, run in the browser (ONNX Runtime
Web on WebGPU), that turns a face photo into a 128×128 pixel-art portrait for the knitting steps.
The model and its training data are made in a separate repo, [pixinit-portraits](https://github.com/diegodorado/pixinit-portraits),
which holds the research notes (`docs/portrait-to-pixel-art.md`, moved
from here), the dataset factory, the training code and the full licensing write-up
(`docs/LICENSING.md`).

This page is what pixinit needs to know to use the model.

## What pixinit gets

- A model file (ONNX, fp16, roughly 10–30 MB), downloaded from a Hugging Face model repo at a
  pinned version, not committed here.
- Its license and model card, which name the dataset version it was trained on.

The model expects the same input as training: detect the face (YuNet), take a square of 1.9×
the face size around it, cut the person out and put them on flat gray #808080 (training used
BiRefNet; in the browser a small person segmenter such as MediaPipe's selfie segmenter, Apache
2.0, should do), then resize to the model's input. Its output is 128×128 with about 8–16
colors and a flat background; pixinit's existing steps (stitch shape, palette and yarn match,
dither, cleanup) make it knittable.

## Licensing: what pixinit must do

pixinit's code stays MIT. The model is a separate file with its own license, like a font or an
image asset, and that license has terms pixinit has to carry:

1. **Keep the model's license next to the weights,** and link it wherever they are downloaded.
2. **Tell users the model's use restrictions apply,** with one line in the portrait feature,
   linking the license and the photo credits.
   - The model is trained on images drawn by Stable Diffusion, so under SD's CreativeML
     OpenRAIL-M it counts as a "Derivative of the Model", and SD's use restrictions (no harm,
     harassment, deception and so on) pass to everyone who uses it, through the web too.
   - While the teacher uses the PixelArtRedmond 1.5V LoRA, the model is also non-commercial: not
     for selling the portraits. pixinit is free and has no ads, so that's fine here; a fork that
     sells portraits would have to retrain on a different teacher.
3. **Credit the photographers** by linking [CREDITS.md](https://github.com/diegodorado/pixinit-portraits/blob/main/CREDITS.md) (from the same line). The
   training photos are CC BY 2.0, public domain or CC0 (FFHQ) and CC BY 4.0 (FairFace).

Details, layer by layer from the photos to here: [LICENSING.md](https://github.com/diegodorado/pixinit-portraits/blob/main/docs/LICENSING.md). *Not legal
advice.*
