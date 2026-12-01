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
    expect(label(fixed.tubes, pts)).toEqual([0, 4, 1, 2, 3])
  })
  it('taps off a ring on no tube first', () => {
    const fixed = fixRings([...found, tube(140, 300)], pts)
    expect(fixed).toMatchObject({ removed: 1, added: 1 })
    if (!('error' in fixed)) expect(label(fixed.tubes, pts)).toEqual([0, 4, 1, 2, 3])
  })
  it('gives no order when a tube is left without a ring', () => {
    expect(label(found, pts)).toBe('tube 2 has no ring')
  })
  it("labels at the tube's point, which can sit off the drawn ring's middle", () => {
    // Liquid 30 x 50 CSS px round centres at 40, 80, 160, 240 and 320; the points on the first two are at 50 and 70.
    const rings = [40, 80, 160, 240, 320].map((x) => box(x - 15, 75, x + 15, 125))
    const pts = [50, 70, 160, 240, 320].map((x) => at(x, 100))
    expect(fixRings(rings, pts)).toEqual({ tubes: rings, removed: 0, added: 0 })
    expect(label(rings, pts)).toEqual([0, 1, 2, 3, 4])
  })
  it("leaves a ring on the top of a tube's liquid, though a tap on the tube's point is past where it takes the ring off", () => {
    // The finder found only the top of the second tube's liquid: its point is 7 px below the box.
    const rings = [40, 140, 240].map((x) => box(x - 9, 80, x + 9, 110))
    const pts = [at(40, 95), at(140, 117), at(240, 95)]
    expect(fixRings(rings, pts)).toEqual({ tubes: rings, removed: 0, added: 0 })
    expect(label(rings, pts)).toEqual([0, 1, 2])
  })
})

describe("the grower's finger: every tap does the same within 2 CSS px of where it lands, or the photo fails", () => {
  const pts = [40, 140, 240].map((x) => at(x, 100))
  it('10: fails a photo whose stray ring comes off only on a strip thinner than a finger', () => {
    // A fleck 1 px wide, half a pixel from a tube: off the fleck, a tap beside it is as near the tube.
    const found = [tube(40, 100), box(43.5, 98, 44.5, 102), tube(140, 100), tube(240, 100)]
    expect(grower(reader, W).fixRings(found, pts)).toEqual({ error: 'no finger-sized spot takes off ring 2', removed: 0, added: 0 })
  })
  it('takes off a fleck 2 px wide a pixel from a tube with a tap beyond it', () => {
    const found = [tube(40, 100), box(44, 97, 46, 102), tube(140, 100), tube(240, 100)]
    const fixed = grower(reader, W).fixRings(found, pts)
    expect(fixed).toMatchObject({ removed: 1, added: 0 })
    if (!('error' in fixed)) expect(fixed.tubes).toEqual([found[0], found[2], found[3]])
  })
  it('12: fails a photo whose missed tube sits where a slip of the finger would take off its neighbour', () => {
    // The missed tube's point is 6 px from the ringed tube beside it: a tap there adds a ring, but 2 px nearer
    // the neighbour it would take the neighbour's ring off.
    const found = [tube(40, 100), tube(140, 100), tube(240, 100)]
    const fixed = grower(reader, W).fixRings(found, [...pts, at(49, 100)])
    expect(fixed).toEqual({ error: 'no finger-sized tap on tube 4 rings it (a tap there: +)', removed: 0, added: 0 })
  })
  it('refuses an aim 2 px from a spot that means neither tube, and passes only aims a dense check of the finger passes', () => {
    // A tube 20 px wide and a fleck 1 px wide 4.65 px from it, and a tube far off. A tap at (101.46, 100.39) means
    // neither, and is 1.999 px from an aim on the tube.
    const tubes = [box(80, 90, 100, 110), box(104.6504, 101.711, 105.6504, 102.711), box(300, 90, 320, 110)]
    const { sure } = grower(reader, W)
    const means = (x: number, y: number, stage: 'fix' | 'label') => reader.tubeAt(tubes, x * P, y * P, W, P, stage)
    expect(means(101.46059, 100.38999, 'fix')).toBe('between')
    expect(sure(tubes, at(99.5, 100), 'fix')).toBe(false)
    expect(sure(tubes, at(106.4504, 102.211), 'fix')).toBe(true)
    // Every point within 2 px, on a grid a twentieth of a px apart and 360 on the rim, means what the aim does.
    const dense = (x: number, y: number, stage: 'fix' | 'label') => {
      const k = means(x, y, stage)
      for (let a = 0; a < 360; a++) if (means(x + 2 * Math.cos((a * Math.PI) / 180), y + 2 * Math.sin((a * Math.PI) / 180), stage) !== k) return false
      for (let i = -40; i <= 40; i++) for (let j = -40; j <= 40; j++) if (i * i + j * j <= 1600 && means(x + i / 20, y + j / 20, stage) !== k) return false
      return true
    }
    // A fleck inside the tube 1 px from an aim, clear of the finger's rim: a tap on it is on two tubes.
    const fleck = [box(80, 90, 100, 110), box(90.8, 99.8, 91.2, 100.2), box(300, 90, 320, 110)]
    expect(reader.tubeAt(fleck, ...at(91, 100), W, P, 'fix')).toBe('two')
    expect(sure(fleck, at(90, 100), 'fix')).toBe(false)
    const passed: string[] = []
    for (const stage of ['fix', 'label'] as const)
      for (let x = 92; x <= 112; x++) for (let y = 94; y <= 110; y++) if (sure(tubes, at(x, y), stage) && !dense(x, y, stage)) passed.push(`${stage} (${x}, ${y})`)
    expect(passed).toEqual([])
  }, 60_000)
  it('refuses an aim 1.999 px from a fleck inside the tube, a spot no grid of samples is sure to land on', () => {
    // Codex's case: the fleck's corner is 1.999 px from the aim, so a slip there lands on two tubes.
    const tubes = [box(80, 90, 110, 110), box(91.996592, 100.098086, 92.996592, 101.098086), box(300, 90, 320, 110)]
    const { sure } = grower(reader, W)
    expect(reader.tubeAt(tubes, ...at(91.996692, 100.098186), W, P, 'fix')).toBe('two')
    for (const stage of ['fix', 'label'] as const) {
      expect(sure(tubes, at(90, 100), stage)).toBe(false)
      // 2.01 px from the fleck, the finger never reaches it, and the aim is sure.
      expect(sure(tubes, at(91.996592 - 2.01, 100.098086), stage)).toBe(true)
    }
  })
})
