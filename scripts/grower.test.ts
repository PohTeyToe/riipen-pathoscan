import { describe, expect, it } from 'vitest'
import type { Region } from '../src/lib/find'
import * as reader from '../src/app/reader'
import { grower, PHONE_PX, type Point } from './grower'

/** A photo 1400 px wide on the phone: positions below are in CSS pixels. */
const W = 1400
const P = W / PHONE_PX
const at = (x: number, y: number): Point => [x * P, y * P]
const tube = (x: number, y: number): Region => ({ x0: (x - 3) * P, y0: (y - 3) * P, x1: (x + 3) * P, y1: (y + 3) * P, cx: x * P, cy: y * P })

describe("the grower's taps", () => {
  // Five small tubes in a row; the second, 20 CSS px from the first, has no ring.
  const xs = [40, 60, 140, 240, 340]
  const pts = xs.map((x) => at(x, 100))
  const found = xs.filter((x) => x !== 60).map((x) => tube(x, 100))
  const { fixRings, label } = grower(reader, W)

  it("rings a missed tube that sits within its ringed neighbour's reach, and labels each tube its own ring", () => {
    // Labelling's reach takes the missed tube's tap as the neighbour's ring; a tap while fixing rings it.
    expect(reader.ringAt(found, ...pts[1], reader.REACH_PX * P)).toBe(0)
    const fixed = fixRings(found, pts)
    expect(fixed).toMatchObject({ removed: 0, added: 1 })
    expect(fixed.rings!.slice(0, 4)).toEqual(found)
    expect(label(fixed.rings!, pts)).toEqual([0, 4, 1, 2, 3])
  })
  it('taps off a ring on no tube first', () => {
    const fixed = fixRings([...found, tube(140, 300)], pts)
    expect(fixed).toMatchObject({ removed: 1, added: 1 })
    expect(label(fixed.rings!, pts)).toEqual([0, 4, 1, 2, 3])
  })
  it('gives no order when a tube is left without a ring', () => {
    expect(label(found, pts)).toBeNull()
  })
})

describe("the grower's labelling taps land where the finger does", () => {
  it("labels at the tube's point, which can sit off the painted ring's middle", () => {
    // Liquid 30 x 50 CSS px, painted round centres at 40, 80, 160, 240 and 320; the first two liquids' centres
    // are at 50 and 70. The painted middles 40 and 80 are past labelling's halfway mark from those centres.
    const ring = (x: number, cx: number): Region => ({ x0: (x - 15) * P, y0: 75 * P, x1: (x + 15) * P, y1: 125 * P, cx: cx * P, cy: 100 * P })
    const rings = [ring(40, 50), ring(80, 70), ring(160, 160), ring(240, 240), ring(320, 320)]
    const pts = [50, 70, 160, 240, 320].map((x) => at(x, 100))
    const { fixRings, label } = grower(reader, W)
    expect(fixRings(rings, pts)).toEqual({ rings, removed: 0, added: 0 })
    expect(label(rings, pts)).toEqual([0, 1, 2, 3, 4])
  })
  it('misses with the app when the reach is too short for the taps', () => {
    // Small rings, each tapped 5 CSS px from its centre: within the 22 px reach, past a 4 px one.
    const rings = [40, 140, 240, 340].map((x) => tube(x, 100))
    const pts = [40, 140, 240, 340].map((x) => at(x + 5, 100))
    expect(grower(reader, W).label(rings, pts)).toEqual([0, 1, 2, 3])
    const short = { ...reader, REACH_PX: 4 } as unknown as typeof reader
    expect(grower(short, W).label(rings, pts)).toBeNull()
  })
})
