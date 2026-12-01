// Helpers for photos: decode to pixels at a bounded size, and draw pixels to a canvas. All but shrink need a browser.

import type { Img } from './synth'

export const MAX_SIDE = 1400
/**
 * The most pixels of the photo read at once: it is read in strips of full width, never all at once. A strip is
 * small enough that reading it leaves the page free to draw and take a tap soon after, even on a slow phone.
 */
const STRIP_PX = 1 << 18
/** The longest side of the canvas each strip is drawn on, a piece at a time: well inside every browser's limit. */
const TILE_SIDE = 4096
/** How long the strips are read for before the page gets a turn to draw and take taps. */
const TURN_MS = 40

/** How long a browser may take to decode a photo, or to encode one, before it is taken to have failed. */
const STUCK_MS = 30_000

/**
 * `p`, or a failure as soon as `signal` aborts or if `p` hasn't settled in STUCK_MS: a browser can leave a decode or
 * an encode unfinished for good, and one no longer wanted mustn't hold up the screen.
 */
export function unlessStuck<T>(p: Promise<T>, signal?: AbortSignal) {
  let timer: ReturnType<typeof setTimeout> | undefined
  let stop = () => {}
  const stuck = new Promise<never>((_, fail) => {
    timer = setTimeout(() => fail(new Error('The browser never finished')), STUCK_MS)
    stop = () => fail(signal!.reason)
    signal?.addEventListener('abort', stop)
    if (signal?.aborted) stop()
  })
  return Promise.race([p, stuck]).finally(() => (clearTimeout(timer), signal?.removeEventListener('abort', stop)))
}

/**
 * The page's turn: its next frame drawn, or 100 ms gone if it draws none (a hidden page draws none, and then the
 * photo goes on being read as often as the browser runs a hidden page's timers), or `signal` aborted; then any
 * tap waiting, such as Back.
 */
function turn(signal?: AbortSignal) {
  return new Promise((next) => {
    const go = () => {
      cancelAnimationFrame(frame)
      clearTimeout(late)
      signal?.removeEventListener('abort', go)
      setTimeout(next)
    }
    const frame = requestAnimationFrame(go)
    const late = setTimeout(go, 100)
    signal?.addEventListener('abort', go)
  })
}

export interface Reading {
  /** Once aborted, the photo is read no further, and loadImage, or encodePhoto, throws at once. */
  signal?: AbortSignal
  /** How much of the photo has been read, from 0 to 1, now and then while it is read. */
  progress?: (done: number) => void
}

/**
 * Decodes a photo, upright as its orientation tag says, and shrinks it to MAX_SIDE on its long side if it is
 * larger. The browser draws the photo at its own size a tile at a time, a plain copy of its pixels, and shrink
 * averages them down. So the pixels the reader sees depend on the photo and the browser's JPEG decoder, not on
 * how the browser resamples, which differs between Chromium and WebKit. Throws if the browser can't draw it.
 * Every TURN_MS it lets the page draw and take taps, so the screen moves and Back works while a large photo is read.
 */
export async function loadImage(src: string | Blob, { signal, progress }: Reading = {}): Promise<Img> {
  const url = typeof src === 'string' ? src : URL.createObjectURL(src)
  try {
    const el = new Image()
    el.decoding = 'async'
    el.src = url
    await unlessStuck(el.decode(), signal)
    const [width, height] = [el.naturalWidth, el.naturalHeight]
    const k = Math.min(1, MAX_SIDE / Math.max(width, height))
    const strip = Math.max(1, Math.min(height, TILE_SIDE, Math.floor(STRIP_PX / width)))
    const tile = Math.min(width, TILE_SIDE)
    const canvas = document.createElement('canvas')
    canvas.width = tile
    canvas.height = strip
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!
    ctx.imageSmoothingEnabled = false // nothing is scaled; this keeps it a copy all the same
    /** The photo's rows from y on, a strip of them. */
    const read = (y: number) => {
      const rows = Math.min(strip, height - y)
      const px = width > tile ? new Uint8ClampedArray(width * rows * 4) : undefined
      for (let x = 0; x < width; x += tile) {
        const cols = Math.min(tile, width - x)
        // A canvas the browser can't back draws nothing and reads as transparent, which must never pass for the
        // photo: first it must hold a pixel.
        ctx.fillRect(0, 0, 1, 1)
        if (ctx.getImageData(0, 0, 1, 1).data[3] !== 255) throw new Error("Couldn't draw the photo")
        ctx.clearRect(0, 0, cols, rows)
        // The whole photo, moved: WebKit takes a source rectangle in the wrong frame on a photo whose tag turns it
        // upside down or a quarter turn left (orientations 3, 4, 7 and 8).
        ctx.drawImage(el, -x, -y)
        const part = ctx.getImageData(0, 0, cols, rows).data
        if (!px) return part // one tile is the whole width
        for (let r = 0; r < rows; r++) px.set(part.subarray(r * cols * 4, (r + 1) * cols * 4), (r * width + x) * 4)
      }
      return px!
    }
    const steps = shrinking(width, height, Math.max(1, Math.round(width * k)), Math.max(1, Math.round(height * k)))
    let s = steps.next()
    for (let since = performance.now(); !s.done; s = steps.next(read(s.value))) {
      if (performance.now() - since > TURN_MS) {
        progress?.(s.value / height)
        await turn(signal)
        since = performance.now()
      }
      signal?.throwIfAborted()
    }
    return s.value
  } finally {
    if (typeof src !== 'string') URL.revokeObjectURL(url)
  }
}

/**
 * A width x height photo shrunk to w x h by area average: each pixel is the mean of the photo pixels it covers,
 * a photo pixel it covers only part of weighted by that part, in the photo's own 8-bit values. Colour is weighted
 * by alpha as well, so a transparent pixel adds nothing to the colour; a pixel with none at all is 0, 0, 0, 0.
 * At the photo's size it gives the photo back. `read(y)` gives the photo's RGBA rows from row y on, as many whole
 * rows as it likes; rows are asked for top to bottom. Every weight is a whole number, so every sum is exact and
 * the result is the same in any browser.
 */
export function shrink(width: number, height: number, w: number, h: number, read: (y: number) => Uint8ClampedArray): Img {
  const steps = shrinking(width, height, w, h)
  let s = steps.next()
  while (!s.done) s = steps.next(read(s.value))
  return s.value
}

/** shrink, a step at a time: it yields the row it needs next and takes those rows, as many whole rows as come. */
function* shrinking(width: number, height: number, w: number, h: number): Generator<number, Img, Uint8ClampedArray> {
  if (w > width || h > height) throw new RangeError(`shrink can't grow ${width} x ${height} to ${w} x ${h}`)
  // Along an axis of n photo pixels shrunk to m, photo pixel i spans [i m, (i + 1) m) and output pixel o spans
  // [o n, (o + 1) n). As m <= n, a photo pixel lies in one output pixel or across the edge of two: part[i] of
  // its m lies in the first. ends[i] is set where pixel i reaches the end of that first one.
  const axis = (n: number, m: number) => {
    const part = new Float64Array(n)
    const ends = new Uint8Array(n)
    for (let i = 0; i < n; i++) {
      const edge = (Math.floor((i * m) / n) + 1) * n
      part[i] = Math.min((i + 1) * m, edge) - i * m
      ends[i] = (i + 1) * m >= edge ? 1 : 0
    }
    return { part, ends }
  }
  const { part: xPart, ends: xEnds } = axis(width, w)
  const { part: yPart, ends: yEnds } = axis(height, h)
  const out = new Uint8ClampedArray(w * h * 4)
  /** One photo row shrunk across, and the sums of the output row the photo rows so far are in. */
  const row = new Float64Array(w * 4)
  const sum = new Float64Array(w * 4)
  let at = 0 // where that output row starts in out
  for (let y = 0; y < height; ) {
    const px = yield y
    for (let p = 0; p < px.length; y++) {
      let [r, g, b, a] = [0, 0, 0, 0]
      for (let x = 0, o = 0; x < width; x++, p += 4) {
        const k = xPart[x]
        const ka = k * px[p + 3]
        r += ka * px[p]
        g += ka * px[p + 1]
        b += ka * px[p + 2]
        a += ka
        if (xEnds[x]) {
          row[o] = r
          row[o + 1] = g
          row[o + 2] = b
          row[o + 3] = a
          o += 4
          const rest = (w - k) * px[p + 3] // the rest of this pixel, in the next output pixel
          r = rest * px[p]
          g = rest * px[p + 1]
          b = rest * px[p + 2]
          a = rest
        }
      }
      const k = yPart[y]
      if (yEnds[y]) {
        const rest = h - k
        for (let i = 0; i < row.length; i += 4) {
          // Colour over alpha, both weighted the same, so for an opaque photo it is the plain mean.
          const alpha = sum[i + 3] + k * row[i + 3]
          for (let c = 0; c < 3; c++) out[at + i + c] = alpha ? Math.round((sum[i + c] + k * row[i + c]) / alpha) : 0
          out[at + i + 3] = Math.round(alpha / (width * height))
          for (let c = 0; c < 4; c++) sum[i + c] = rest * row[i + c]
        }
        at += row.length
      } else for (let i = 0; i < row.length; i++) sum[i] += k * row[i]
    }
  }
  return { width: w, height: h, data: out }
}

export function draw(canvas: HTMLCanvasElement, img: Img) {
  if (canvas.width !== img.width) canvas.width = img.width
  if (canvas.height !== img.height) canvas.height = img.height
  const ctx = canvas.getContext('2d')!
  ctx.putImageData(new ImageData(new Uint8ClampedArray(img.data), img.width, img.height), 0, 0)
}
