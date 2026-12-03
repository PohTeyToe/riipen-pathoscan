// Opening and reading a photo in the browser, by the field app's own steps: the photo is kept as the app keeps
// a camera's (camera.ts: no more than 1,400 px, one JPEG), the tubes are found and read on that kept file
// (reader.ts), never on the original. So a reading here is the one the app would give for the same photo.

import type { Region } from '../lib/find'
import { loadImage } from '../lib/photo'
import type { Img } from '../lib/synth'
import { encodePhoto } from '../app/camera'
import { findRings, readTubes } from '../app/reader'
import type { Work } from './batch'

/** The page's turn to draw and take a click, between the steps that hold it up for a moment (finding, reading). */
const breathe = () => new Promise((next) => setTimeout(next, 0))

/** A tube's small picture's longer side, in pixels. */
const CROP_PX = 96

/** A small JPEG of the tube in `r`, with some paper round it, as a data URL. */
export function crop(img: Img, r: Region): string {
  const pad = Math.max(r.x1 - r.x0, r.y1 - r.y0) * 0.5 + 4
  const [x0, y0] = [Math.max(0, Math.floor(r.x0 - pad)), Math.max(0, Math.floor(r.y0 - pad))]
  const [x1, y1] = [Math.min(img.width, Math.ceil(r.x1 + pad)), Math.min(img.height, Math.ceil(r.y1 + pad))]
  const [w, h] = [x1 - x0, y1 - y0]
  const part = new ImageData(w, h)
  for (let y = 0; y < h; y++) part.data.set(img.data.subarray(((y0 + y) * img.width + x0) * 4, ((y0 + y) * img.width + x1) * 4), y * w * 4)
  const full = document.createElement('canvas')
  ;[full.width, full.height] = [w, h]
  full.getContext('2d')!.putImageData(part, 0, 0)
  const k = Math.min(1, CROP_PX / Math.max(w, h))
  const small = document.createElement('canvas')
  ;[small.width, small.height] = [Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k))]
  small.getContext('2d')!.drawImage(full, 0, 0, small.width, small.height)
  return small.toDataURL('image/jpeg', 0.85)
}

export const work: Work = {
  async prepare(file, signal) {
    const jpeg = await encodePhoto(file, { signal })
    const img = await loadImage(jpeg, { signal })
    await breathe()
    signal.throwIfAborted()
    return { jpeg, width: img.width, height: img.height, found: findRings(img) }
  },
  async read(jpeg, rings, roles, signal) {
    const img = await loadImage(jpeg, { signal })
    await breathe()
    signal.throwIfAborted()
    const read = readTubes(img, rings, roles)
    await breathe()
    return { read, crops: rings.map((r) => crop(img, r)) }
  },
}
