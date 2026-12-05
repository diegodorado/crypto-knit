// Finding the face and the person in a photo with MediaPipe (Apache-2.0), for the import
// pipeline (pipeline.ts). The runtime (~15 MB wasm) and the two small models (~250 KB each) are
// downloaded the first time a portrait is loaded; the library itself is imported on demand too.

import type { FaceDetector, ImageSegmenter } from '@mediapipe/tasks-vision'
import type { Box, Point } from './portrait.ts'

const VERSION = '1.3.0'
const WASM = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${VERSION}/wasm`
const MODELS = 'https://storage.googleapis.com/mediapipe-models'
const SEGMENTER = `${MODELS}/image_segmenter/selfie_segmenter/float16/latest/selfie_segmenter.tflite`
const FACE_DETECTOR = `${MODELS}/face_detector/blaze_face_short_range/float16/latest/blaze_face_short_range.tflite`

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

export interface Detection {
  /** The largest face, in photo pixels; null when there is none. */
  face: Box | null
  /** Eyes, nose and mouth of that face, as 0..1 of the photo. */
  features: Point[]
  /** How much each pixel is the person, in the alpha channel, stretched over the whole photo. */
  mask: HTMLCanvasElement
}

/** Find the largest face and the person in a photo. Runs once per image; the pipeline reuses it. */
export async function detect(img: HTMLImageElement | HTMLCanvasElement): Promise<Detection> {
  const { segmenter, faces } = await loadModels()
  const iw = img instanceof HTMLImageElement ? img.naturalWidth : img.width
  const ih = img instanceof HTMLImageElement ? img.naturalHeight : img.height

  const largest = faces
    .detect(img)
    .detections.map((d) => ({ d, box: d.boundingBox! }))
    .sort((p, q) => q.box.width * q.box.height - p.box.width * p.box.height)[0]
  const face: Box | null = largest
    ? { x: largest.box.originX, y: largest.box.originY, w: largest.box.width, h: largest.box.height }
    : null

  const result = segmenter.segment(img)
  const conf = result.confidenceMasks![0]
  const mw = conf.width
  const mh = conf.height
  const values = conf.getAsFloat32Array()
  // whichever way the model labels it, the face (or the middle of the photo) is the person
  const probe = face ? { x: face.x + face.w / 2, y: face.y + face.h / 2 } : { x: iw / 2, y: ih / 2 }
  const invert = values[Math.floor((probe.y / ih) * mh) * mw + Math.floor((probe.x / iw) * mw)] < 0.5
  const mask = document.createElement('canvas')
  mask.width = mw
  mask.height = mh
  const data = new ImageData(mw, mh)
  for (let i = 0; i < values.length; i++) data.data[i * 4 + 3] = 255 * (invert ? 1 - values[i] : values[i])
  mask.getContext('2d')!.putImageData(data, 0, 0)
  result.close()

  return { face, features: (largest?.d.keypoints ?? []).slice(0, 4).map((p) => ({ x: p.x, y: p.y })), mask }
}
