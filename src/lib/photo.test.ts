import { describe, expect, it } from 'vitest'
import { shrink } from './photo'

/** An RGBA image from one value per pixel, the same in R, G and B, with alpha 255. */
const grey = (values: number[]) => new Uint8ClampedArray(values.flatMap((v) => [v, v, v, 255]))
/** The R channel of each pixel. */
const red = (data: Uint8ClampedArray) => Array.from(data.filter((_, i) => i % 4 === 0))
/** shrink over a whole image given at once. */
const whole = (width: number, height: number, w: number, h: number, data: Uint8ClampedArray) => shrink(width, height, w, h, () => data)

/** Random RGBA pixels from a seed, some see-through and some wholly transparent, as a canvas gives them: no colour where there is no alpha. */
function noise(width: number, height: number, seed: number) {
  let s = seed
  const data = Uint8ClampedArray.from({ length: width * height * 4 }, () => (s = (s * 1103515245 + 12345) >>> 0) >>> 24)
  for (let o = 0; o < data.length; o += 4) if (data[o + 3] < 40) data.fill(0, o, o + 4)
  return data
}

/**
 * The area average done the slow way, as a check: each output pixel's box in photo pixels, each photo pixel
 * weighted by how much of it lies in the box, and its colour by its alpha too, unrounded.
 */
function slow(width: number, height: number, w: number, h: number, data: Uint8ClampedArray) {
  const [rx, ry] = [width / w, height / h]
  const overlap = (a0: number, a1: number, i: number) => Math.max(0, Math.min(a1, i + 1) - Math.max(a0, i))
  const out: number[] = []
  for (let oy = 0; oy < h; oy++)
    for (let ox = 0; ox < w; ox++) {
      const sum = [0, 0, 0, 0]
      for (let y = Math.floor(oy * ry); y < Math.min(height, Math.ceil((oy + 1) * ry)); y++)
        for (let x = Math.floor(ox * rx); x < Math.min(width, Math.ceil((ox + 1) * rx)); x++) {
          const o = (y * width + x) * 4
          const k = overlap(ox * rx, (ox + 1) * rx, x) * overlap(oy * ry, (oy + 1) * ry, y) * data[o + 3]
          for (let c = 0; c < 3; c++) sum[c] += k * data[o + c]
          sum[3] += k
        }
      out.push(...[0, 1, 2].map((c) => (sum[3] ? sum[c] / sum[3] : 0)), sum[3] / (rx * ry))
    }
  return out
}

describe('shrink', () => {
  it('averages each 2 x 2 block when halving', () => {
    // 4 x 2 to 2 x 1: the left block 10, 20, 30, 40; the right block 0, 0, 0, 255.
    const out = whole(4, 2, 2, 1, grey([10, 20, 0, 0, 30, 40, 0, 255]))
    expect(red(out.data)).toEqual([25, 64]) // 100 / 4, and 255 / 4 = 63.75
    expect(out.data[3]).toBe(255)
  })

  it('weights a pixel split between two output pixels by its share, at a ratio of 1.5', () => {
    // 3 to 2: output 0 takes pixel 0 and half of pixel 1, output 1 the other half and pixel 2.
    expect(red(whole(3, 1, 2, 1, grey([0, 90, 180])).data)).toEqual([30, 150]) // (0 + 45) / 1.5, (45 + 180) / 1.5
    // The same down a column.
    expect(red(whole(1, 3, 1, 2, grey([0, 90, 180])).data)).toEqual([30, 150])
  })

  it('weights by area in both directions at once: 5 x 3 to 2 x 2', () => {
    const data = grey([0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110, 120, 130, 140])
    // Output (0, 0) covers x 0 to 2.5 and y 0 to 1.5: rows 0 and half of 1, columns 0, 1 and half of 2.
    // (0 + 10 + 20 / 2) + (50 + 60 + 70 / 2) / 2 = 92.5, over an area of 3.75 = 24.67. The others likewise:
    // 182.5, 342.5 and 432.5 over 3.75.
    expect(red(whole(5, 3, 2, 2, data).data)).toEqual([25, 49, 91, 115])
  })

  it('weights colour by alpha, so a transparent pixel adds none, and gives no colour where there is no alpha', () => {
    expect(Array.from(whole(2, 1, 1, 1, Uint8ClampedArray.of(255, 0, 0, 255, 0, 0, 0, 0)).data)).toEqual([255, 0, 0, 128])
    // Red at full alpha and blue at a third: red 255 x 255 / 340 = 191.25, blue 255 x 85 / 340 = 63.75, alpha 170.
    expect(Array.from(whole(2, 1, 1, 1, Uint8ClampedArray.of(255, 0, 0, 255, 0, 0, 255, 85)).data)).toEqual([191, 0, 64, 170])
    expect(Array.from(whole(2, 1, 1, 1, new Uint8ClampedArray(8)).data)).toEqual([0, 0, 0, 0])
  })

  it('rounds a half up', () => {
    expect(red(whole(2, 1, 1, 1, grey([0, 1])).data)).toEqual([1])
  })

  it('shrinks a 1-pixel-wide photo down its length only', () => {
    // At 5 to 3 each output pixel covers 5/3 of a pixel: (0 + 30 x 2/3) / (5/3) = 12, and so on.
    expect(red(whole(1, 5, 1, 3, grey([0, 30, 60, 90, 120])).data)).toEqual([12, 60, 108])
    const tall = whole(1, 3000, 1, 1400, grey(Array.from({ length: 3000 }, (_, i) => i % 256)))
    expect([tall.width, tall.height]).toEqual([1, 1400])
  })

  it('matches the slow area average to within rounding at odd sizes and ratios, in every channel', () => {
    for (const [width, height, w, h] of [
      [7, 5, 3, 2],
      [13, 11, 5, 4],
      [10, 9, 7, 9],
      [31, 1, 4, 1],
      [17, 23, 1, 1],
    ]) {
      const data = noise(width, height, width * height)
      const got = whole(width, height, w, h, data)
      slow(width, height, w, h, data).forEach((v, i) => expect(Math.abs(got.data[i] - v), `${width} x ${height} to ${w} x ${h}`).toBeLessThanOrEqual(0.5 + 1e-9))
    }
  })

  it('gives the photo back at its own size, byte for byte', () => {
    const data = noise(7, 5, 3)
    expect(whole(7, 5, 7, 5, data).data).toEqual(data)
    expect(whole(1, 1, 1, 1, data.slice(0, 4)).data).toEqual(data.slice(0, 4))
  })

  it('gives the same pixels however the photo is read in strips', () => {
    const [width, height, w, h] = [29, 37, 11, 13]
    const data = noise(width, height, 5)
    const want = whole(width, height, w, h, data)
    for (const rows of [1, 2, 3, 7, 36]) {
      const asked: number[] = []
      const got = shrink(width, height, w, h, (y) => (asked.push(y), data.slice(y * width * 4, Math.min(height, y + rows) * width * 4)))
      expect(got.data).toEqual(want.data)
      expect(asked).toEqual(Array.from({ length: Math.ceil(height / rows) }, (_, i) => i * rows))
    }
  })

  it('refuses to grow a photo', () => {
    expect(() => whole(2, 2, 3, 2, grey([0, 0, 0, 0]))).toThrow(RangeError)
  })
})
