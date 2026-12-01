import { describe, expect, it } from 'vitest'
import type { Region } from '../src/lib/find'
import * as reader from '../src/app/reader'
import { grower, PHONE_PX, type Point } from './grower'

/** A photo 1400 px wide on the phone: positions below are in CSS pixels. */
const W = 1400
const P = W / PHONE_PX
const at = (x: number, y: number): Point => [x * P, y * P]
/** A found box from (x0, y0) to (x1, y1) CSS px. */
const box = (x0: number, y0: number, x1: number, y1: number): Region => ({ x0: x0 * P, y0: y0 * P, x1: x1 * P, y1: y1 * P, cx: ((x0 + x1) / 2) * P, cy: ((y0 + y1) / 2) * P })
const tube = (x: number, y: number) => box(x - 3, y - 3, x + 3, y + 3)

describe("the grower's taps", () => {
  // Five small tubes in a row; the second, 20 CSS px from the first, has no ring.
  const xs = [40, 60, 140, 240, 340]
  const pts = xs.map((x) => at(x, 100))
  const found = xs.filter((x) => x !== 60).map((x) => tube(x, 100))
  const { fixRings, label } = grower(reader, W)

  it('rings a missed tube beside a ringed one, and labels each tube its own ring', () => {
    const fixed = fixRings(found, pts)
    expect(fixed).toMatchObject({ removed: 0, added: 1 })
    if ('error' in fixed) return
    expect(fixed.tubes.slice(0, 4)).toEqual(found)
    expect(label(fixed.tubes, pts, found)).toEqual([0, 4, 1, 2, 3])
  })
  it('taps off a ring on no tube first', () => {
    const stray = [...found, tube(140, 300)]
    const fixed = fixRings(stray, pts)
    expect(fixed).toMatchObject({ removed: 1, added: 1 })
    if (!('error' in fixed)) expect(label(fixed.tubes, pts, stray)).toEqual([0, 4, 1, 2, 3])
  })
  it('gives no order when a tube is left without a ring', () => {
    expect(label(found, pts, found)).toBe('tube 2 has no ring')
  })
  it("labels at the tube's point, which can sit off the drawn ring's middle", () => {
    // Liquid 30 x 50 CSS px round centres at 40, 80, 160, 240 and 320; the points on the first two are at 50 and 70.
    const rings = [40, 80, 160, 240, 320].map((x) => box(x - 15, 75, x + 15, 125))
    const pts = [50, 70, 160, 240, 320].map((x) => at(x, 100))
    expect(fixRings(rings, pts)).toEqual({ tubes: rings, removed: 0, added: 0 })
    expect(label(rings, pts, rings)).toEqual([0, 1, 2, 3, 4])
  })
  it("takes off a ring on only the top of a tube's liquid when the tube's point is past the drawn ring, and rings the point", () => {
    // The finder found only the top of the second tube's liquid: its point is 7 px below the box, past the ring.
    const rings = [40, 140, 240].map((x) => box(x - 9, 80, x + 9, 110))
    const pts = [at(40, 95), at(140, 117), at(240, 95)]
    const fixed = fixRings(rings, pts)
    expect(fixed).toMatchObject({ removed: 1, added: 1 })
    if ('error' in fixed) return
    expect(fixed.tubes.slice(0, 2)).toEqual([rings[0], rings[2]])
    expect(label(fixed.tubes, pts, rings)).toEqual([0, 2, 1])
  })
})

describe("the grower's finger: every tap does the same within 2 CSS px of where it lands, zoomed in if need be, or the photo fails", () => {
  const pts = [40, 140, 240].map((x) => at(x, 100))
  it('10: takes off a stray ring that comes off at fit only on a strip thinner than a finger by zooming in, and fails a photo where even zoomed in no spot is finger-sized', () => {
    // A fleck 1 px wide, half a pixel from a tube: at fit, off the fleck, a tap beside it is as near the tube.
    // Zoomed in, the fleck is 2 px wide and a pixel from the tube.
    const found = [tube(40, 100), box(43.5, 98, 44.5, 102), tube(140, 100), tube(240, 100)]
    const g = grower(reader, W)
    expect(g.fixRings(found, pts)).toEqual({ tubes: [found[0], found[2], found[3]], removed: 1, added: 0 })
    expect(g.zoomed).toBe(1)
    // Half that size, a quarter of a pixel from the tube: zoomed in it is as thin as the fleck above at fit.
    const thinner = [tube(40, 100), box(43.25, 99, 43.75, 101), tube(140, 100), tube(240, 100)]
    const h = grower(reader, W)
    expect(h.fixRings(thinner, pts)).toEqual({ error: 'no finger-sized spot takes off ring 2', removed: 0, added: 0 })
    expect(h.zoomed).toBe(0)
  })
  it('takes off a fleck 2 px wide a pixel from a tube with a tap beyond it, at fit', () => {
    const found = [tube(40, 100), box(44, 97, 46, 102), tube(140, 100), tube(240, 100)]
    const g = grower(reader, W)
    const fixed = g.fixRings(found, pts)
    expect(fixed).toMatchObject({ removed: 1, added: 0 })
    if (!('error' in fixed)) expect(fixed.tubes).toEqual([found[0], found[2], found[3]])
    expect(g.zoomed).toBe(0)
  })
  it('12: rings a missed tube that sits, at fit, where a slip of the finger would take off its neighbour by zooming in, and fails one too close even zoomed in', () => {
    // The missed tube's point is 9 px from the middle of the ringed tube beside it, 0.4 px past its drawn ring:
    // at fit a tap there adds a ring, but 2 px nearer the neighbour it would take the neighbour's ring off.
    // Zoomed in, the drawn ring's line and the finger cover half as much of the photo.
    const found = [tube(40, 100), tube(140, 100), tube(240, 100)]
    const g = grower(reader, W)
    const fixed = g.fixRings(found, [...pts, at(49, 100)])
    expect(fixed).toMatchObject({ removed: 0, added: 1 })
    expect(g.zoomed).toBe(1)
    // At 48.8 px, a slip reaches the neighbour's drawn ring even zoomed in.
    expect(grower(reader, W).fixRings(found, [...pts, at(48.8, 100)])).toEqual({ error: 'no finger-sized tap on tube 4 rings it (a tap there: +)', removed: 0, added: 0 })
  })
  it('refuses an aim 2 px from a spot that means neither tube, and passes only aims a dense check of the finger passes', () => {
    // A tube 20 px wide and a fleck 1 px wide 4.65 px from it, and a tube far off. A tap at (101.46, 100.39) means
    // neither, and is 1.999 px from an aim on the tube.
    const tubes = [box(80, 90, 100, 110), box(104.6504, 101.711, 105.6504, 102.711), box(300, 90, 320, 110)]
    const { sure } = grower(reader, W)
    const means = (x: number, y: number) => reader.tubeAt(tubes, tubes, x * P, y * P, W, P)
    expect(means(101.46059, 100.38999)).toBe('between')
    expect(sure(tubes, tubes, at(99.5, 100))).toBe(false)
    expect(sure(tubes, tubes, at(106.4504, 102.211))).toBe(true)
    // Every point within 2 px, on a grid a twentieth of a px apart and 360 on the rim, means what the aim does.
    const dense = (x: number, y: number) => {
      const k = means(x, y)
      for (let a = 0; a < 360; a++) if (means(x + 2 * Math.cos((a * Math.PI) / 180), y + 2 * Math.sin((a * Math.PI) / 180)) !== k) return false
      for (let i = -40; i <= 40; i++) for (let j = -40; j <= 40; j++) if (i * i + j * j <= 1600 && means(x + i / 20, y + j / 20) !== k) return false
      return true
    }
    // A fleck inside the tube 1 px from an aim, clear of the finger's rim: a tap on it is on two tubes.
    const fleck = [box(80, 90, 100, 110), box(90.8, 99.8, 91.2, 100.2), box(300, 90, 320, 110)]
    expect(reader.tubeAt(fleck, fleck, ...at(91, 100), W, P)).toBe('two')
    expect(sure(fleck, fleck, at(90, 100))).toBe(false)
    const passed: string[] = []
    for (let x = 92; x <= 112; x++) for (let y = 94; y <= 110; y++) if (sure(tubes, tubes, at(x, y)) && !dense(x, y)) passed.push(`(${x}, ${y})`)
    expect(passed).toEqual([])
  }, 60_000)
  it('refuses an aim 1.999 px from a fleck inside the tube, a spot no grid of samples is sure to land on', () => {
    // Codex's case: the fleck's corner is 1.999 px from the aim, so a slip there lands on two tubes.
    const tubes = [box(80, 90, 110, 110), box(91.996592, 100.098086, 92.996592, 101.098086), box(300, 90, 320, 110)]
    const { sure } = grower(reader, W)
    expect(reader.tubeAt(tubes, tubes, ...at(91.996692, 100.098186), W, P)).toBe('two')
    expect(sure(tubes, tubes, at(90, 100))).toBe(false)
    // 2.01 px from the fleck, the finger never reaches it, and the aim is sure.
    expect(sure(tubes, tubes, at(91.996592 - 2.01, 100.098086))).toBe(true)
  })
})
