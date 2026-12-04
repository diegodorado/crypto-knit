// Portrait mode, the browser part: find the face and cut the person out of the photo with
// MediaPipe (Apache-2.0). The runtime (~15 MB wasm) and the two small models (~250 KB each) are
// downloaded the first time a portrait is loaded; the library itself is imported on demand too.

import type { FaceDetector, ImageSegmenter } from '@mediapipe/tasks-vision'
import { type Box, type Point, enhance, frameFace } from './portrait.ts'

const VERSION = '1.3.0'
const WASM = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${VERSION}/wasm`
const MODELS = 'https://storage.googleapis.com/mediapipe-models'
const SEGMENTER = `${MODELS}/image_segmenter/selfie_segmenter/float16/latest/selfie_segmenter.tflite`
const FACE_DETECTOR = `${MODELS}/face_detector/blaze_face_short_range/float16/latest/blaze_face_short_range.tflite`

/** Long side of the prepared image: enough detail for any pattern size, still quick to process. */
const WORK_SIZE = 480

let models: Promise<{ segmenter: ImageSegmenter; faces: FaceDetector }> | null = null

const loadModels = () =>
  (models ??= (async () => {
    const vision = await import('@mediapipe/tasks-vision')
    const fileset = await vision.FilesetResolver.forVisionTasks(WASM)
    const [segmenter, faces] = await Promise.all([
      vision.ImageSegmenter.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: SEGMENTER },
        runningMode: 'IMAGE',
        outputConfidenceMasks: true,
        outputCategoryMask: false,
      }),
      vision.FaceDetector.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: FACE_DETECTOR },
        runningMode: 'IMAGE',
      }),
    ])
    return { segmenter, faces }
  })().catch((e) => {
    models = null // let the next try download again
    throw e
  }))

export interface PreparedPortrait {
  /** The person on a white background, cropped to head and shoulders, contrast and sharpening done. */
  image: HTMLCanvasElement
  /** Same size: how much each pixel is the person, in the alpha channel. */
  mask: HTMLCanvasElement
  /** Face box and eye/nose/mouth points, as 0..1 of the prepared image. */
  face: Box
  features: Point[]
}

const canvasOf = (w: number, h: number) => {
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  return c
}

const ctxOf = (c: HTMLCanvasElement) => c.getContext('2d', { willReadFrequently: true })!

/**
 * Find the largest face, cut out the person and frame head and shoulders with the given
 * width / height. Throws when there is no face.
 */
export async function preparePortrait(img: HTMLImageElement, aspect: number): Promise<PreparedPortrait> {
  const { segmenter, faces } = await loadModels()
  const iw = img.naturalWidth
  const ih = img.naturalHeight

  const detections = faces.detect(img).detections
  const largest = detections
    .map((d) => ({ d, box: d.boundingBox! }))
    .sort((p, q) => q.box.width * q.box.height - p.box.width * p.box.height)[0]
  if (!largest) throw new Error('no face found in the photo')
  const fb = largest.box
  const face: Box = { x: fb.originX, y: fb.originY, w: fb.width, h: fb.height }

  // person mask at the photo's size
  const result = segmenter.segment(img)
  const conf = result.confidenceMasks![0]
  const mw = conf.width
  const mh = conf.height
  const values = conf.getAsFloat32Array()
  // whichever way the model labels it, the face is the person
  const at = (x: number, y: number) => values[Math.floor((y / ih) * mh) * mw + Math.floor((x / iw) * mw)]
  const invert = at(face.x + face.w / 2, face.y + face.h / 2) < 0.5
  const maskFull = canvasOf(mw, mh)
  const maskData = new ImageData(mw, mh)
  for (let i = 0; i < values.length; i++) maskData.data[i * 4 + 3] = 255 * (invert ? 1 - values[i] : values[i])
  ctxOf(maskFull).putImageData(maskData, 0, 0)
  result.close()

  // frame in photo coordinates, then render it at WORK_SIZE
  const frame = frameFace(face, aspect, { w: iw, h: ih })
  const [w, h] = aspect >= 1 ? [WORK_SIZE, Math.round(WORK_SIZE / aspect)] : [Math.round(WORK_SIZE * aspect), WORK_SIZE]
  const k = w / frame.w
  const place = (c: CanvasRenderingContext2D, src: CanvasImageSource, sw: number, sh: number) =>
    c.drawImage(src, 0, 0, sw, sh, -frame.x * k, -frame.y * k, iw * k, ih * k)

  const mask = canvasOf(w, h)
  const maskCtx = ctxOf(mask)
  maskCtx.imageSmoothingQuality = 'high'
  place(maskCtx, maskFull, mw, mh)

  // the person over white: photo, keep only the person, then white behind
  const image = canvasOf(w, h)
  const ctx = ctxOf(image)
  ctx.imageSmoothingQuality = 'high'
  place(ctx, img, iw, ih)
  ctx.globalCompositeOperation = 'destination-in'
  ctx.drawImage(mask, 0, 0)
  ctx.globalCompositeOperation = 'destination-over'
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, w, h)
  ctx.globalCompositeOperation = 'source-over'

  // contrast and sharpening at the scale of a stitch of a ~48 stitch wide pattern
  const data = ctx.getImageData(0, 0, w, h)
  const alpha = maskCtx.getImageData(0, 0, w, h).data
  const weight = Float32Array.from({ length: w * h }, (_, i) => alpha[i * 4 + 3] / 255)
  enhance(data.data, w, h, weight, { radius: Math.max(1, Math.round(w / 96)) })
  ctx.putImageData(data, 0, 0)

  const toUnit = (x: number, y: number): Point => ({ x: (x - frame.x) / frame.w, y: (y - frame.y) / frame.h })
  const topLeft = toUnit(face.x, face.y)
  return {
    image,
    mask,
    face: { x: topLeft.x, y: topLeft.y, w: face.w / frame.w, h: face.h / frame.h },
    // keypoints come normalized to the photo
    features: (largest.d.keypoints ?? []).slice(0, 4).map((p) => toUnit(p.x * iw, p.y * ih)),
  }
}
