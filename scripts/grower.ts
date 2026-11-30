// What a grower does on the Photo screen (src/app/Photo.tsx) to get one labelled ring on each tube, for the
// scripts that run the app's photo path in Chromium: they load this into the page and pass it the reader they
// read with. Every tap goes through the app's own functions, so what a tap does is never decided here:
// while fixing rings a tap is reader.tapRings, while labelling it is reader.ringAt within REACH_PX, then
// reader.tapInOrder. Only the grower's eye is here: which ring sits on which tube, judged as the screen paints
// it (the ring a tap on the tube would take off), and the tubes' points, from the caller.
import type { Region } from '../src/lib/find'

type Reader = typeof import('../src/app/reader')
export type Point = [number, number]

/** A 390 CSS pixel wide phone, the width the Photo screen is used at here. */
export const PHONE_PX = 390

/** The grower's taps on a photo `width` pixels wide, shown on a phone PHONE_PX CSS pixels wide. */
export function grower(reader: Reader, width: number) {
  const px = width / PHONE_PX
  /** A tap while fixing rings: it takes off the ring it lands on, else adds one there. */
  const fix = (rings: Region[], [x, y]: Point) => reader.tapRings(rings, x, y, width, px)
  /** The middle of a ring as the screen paints it, where a grower taps to pick that ring. */
  const middle = (r: Region): Point => {
    const e = reader.ringShape(r, width)
    return [e.cx, e.cy]
  }
  /** The ring a fixing tap at p would take off, or -1 if it would add one: the ring the tube at p has. */
  const ringOn = (rings: Region[], p: Point) => {
    const after = fix(rings, p)
    if (after.length > rings.length) return -1
    const i = after.findIndex((r, j) => r !== rings[j])
    return i < 0 ? after.length : i
  }
  return {
    fix,
    ringOn,
    /** A tap on ring i while fixing rings, to take it off. */
    tapOff: (rings: Region[], i: number) => fix(rings, middle(rings[i])),
    /**
     * Fixing the rings: a tap on each ring that sits on no tube, or on two, takes it off; then a tap on each tube
     * with no ring of its own rings it. Every tap moves where the other rings' claims end, so the grower looks
     * again after each one.
     */
    fixRings(found: Region[], pts: Point[]) {
      let rings = found
      let removed = 0
      let added = 0
      for (let taps = 0; taps <= found.length + 3 * pts.length; taps++) {
        const own = pts.map((p) => ringOn(rings, p))
        const bad = rings.findIndex((_, i) => own.filter((k) => k === i).length !== 1)
        if (bad >= 0) {
          const after = fix(rings, middle(rings[bad]))
          if (after.length !== rings.length - 1 || after.includes(rings[bad])) return { error: `a tap on ring ${bad + 1} didn't remove it`, removed, added }
          rings = after
          removed++
          continue
        }
        const missed = own.indexOf(-1)
        if (missed < 0) return { rings, removed, added }
        rings = fix(rings, pts[missed])
        added++
      }
      return { error: 'taps did not give one ring per tube', removed, added }
    },
    /**
     * Labelling: a tap on each tube's ring in label order (a tap on no ring does nothing). The rings in label
     * order, once every ring has a label and each tube's label is on that tube's own ring; else null, as the
     * screen would then show a label on the wrong tube or keep its button off.
     */
    label(rings: Region[], pts: Point[]) {
      const own = pts.map((p) => ringOn(rings, p))
      if (own.includes(-1)) return null
      const order = own.reduce<number[]>((o, k) => {
        const i = reader.ringAt(rings, ...middle(rings[k]), reader.REACH_PX * px)
        return i < 0 ? o : reader.tapInOrder(o, i)
      }, [])
      return order.length === rings.length && own.every((k, j) => order[j] === k) ? order : null
    },
  }
}
