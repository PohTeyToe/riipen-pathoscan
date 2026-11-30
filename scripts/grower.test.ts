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
