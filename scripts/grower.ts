// What a grower does on the Photo screen (src/app/Photo.tsx) to get one labelled ring on each tube, for the
// scripts that run the app's photo path in Chromium: they load this into the page and pass it the reader they
// read with. Every tap goes through the app's own reader.fixTap and reader.labelTap, so what a tap does is
// never decided here. Only the grower's eye and finger are here. The eye: which ring sits on which tube
// (seen, below). The finger: a tap lands up to FINGER_PX from where it aims, so a tap only counts if it does
// the same anywhere that close. Where no tap does, the grower zooms the photo in, as the screen lets them
// (reader.ZOOM), and looks again; where none does even then, the photo fails, saying why.
import type { Region } from '../src/lib/find'

type Reader = typeof import('../src/app/reader')
export type Point = [number, number]

/** A 390 CSS pixel wide phone, the width the Photo screen is used at here. */
export const PHONE_PX = 390

/** How far a fingertip lands from where it aims, in CSS pixels: the slip the Photo screen allows for (reader.SLIP_PX). */
export const FINGER_PX = 2

/**
 * The grower's taps on a photo `width` pixels wide, shown on a phone PHONE_PX CSS pixels wide, at fit or zoomed
 * in. `zoomed` counts the taps made zoomed in.
 */
export function grower(reader: Reader, width: number) {
  /** Photo pixels per CSS pixel: at fit, then zoomed in. */
  const [px, zoomPx] = [width / PHONE_PX, width / (PHONE_PX * reader.ZOOM)]
  let zoomed = 0
  /** The tap `find` gives at fit, else zoomed in, with that view's photo pixels per CSS pixel; null if neither. */
  const atFitOrZoomed = (find: (px: number) => Point | null): [Point, number] | null => {
    const fit = find(px)
    if (fit) return [fit, px]
    const zoom = find(zoomPx)
    return zoom && (zoomed++, [zoom, zoomPx])
  }
  /** What a tap at p does while fixing, at `px`: `-k` takes tube k's ring off, `+` adds a ring, else why nothing. */
  const fixes = (tubes: Region[], found: Region[], [x, y]: Point, px: number) => {
    const after = reader.fixTap(tubes, found, x, y, width, px)
    if (typeof after === 'string') return after
    const k = tubes.findIndex((t) => !after.includes(t))
    return k < 0 ? '+' : `-${k}`
  }
  /**
   * Whether every tap within FINGER_PX of p means what a tap at p means, at either stage (reader.tubeAt), with the
   * photo at `px` photo pixels per CSS pixel. The square round the finger is cut in four, and each part again,
   * until reader.tubeAt gives one answer for all of a part, which it does only where that holds by distances
   * alone. A part still unsure at a 128th of a CSS px fails the tap. So it never passes a tap a slip would
   * change; it may fail one that no slip changes.
   */
  const sure = (tubes: Region[], found: Region[], [x, y]: Point, px: number) => {
    const f = FINGER_PX * px
    const k = reader.tubeAt(tubes, found, x, y, width, px)
    const same = (cx: number, cy: number, s: number): boolean => {
      if (Math.hypot(Math.max(Math.abs(cx - x) - s, 0), Math.max(Math.abs(cy - y) - s, 0)) > f) return true
      const all = reader.tubeAt(tubes, found, cx, cy, width, px, s * Math.SQRT2)
      if (all !== undefined) return all === k
      if (s < px / 128) return false
      const q = s / 2
      return same(cx - q, cy - q, q) && same(cx + q, cy - q, q) && same(cx - q, cy + q, q) && same(cx + q, cy + q, q)
    }
    return same(x, y, f)
  }
  /** The ring tube k has as the screen draws it at `px`, line included: where a grower looks for a spot to tap it. */
  const drawn = (k: Region, px: number): Region => {
    const e = reader.ringShape(k, width)
    const [rx, ry] = [e.rx + (reader.RING_STROKE_PX / 2) * px, e.ry + (reader.RING_STROKE_PX / 2) * px]
    return { x0: e.cx - rx, x1: e.cx + rx, y0: e.cy - ry, y1: e.cy + ry, cx: e.cx, cy: e.cy }
  }
  /**
   * Where a grower taps ring k, aiming at `from`, with the photo at `px`: the nearest spot inside the ring as
   * drawn, 1 CSS px apart, where a tap means tube k and a finger surely does; null if there is none. A tap means
   * the same while fixing and labelling, so this takes a ring off or labels it.
   */
  const aim = (tubes: Region[], found: Region[], k: number, from: Point, px: number) => {
    const area = drawn(tubes[k], px)
    const spots: Point[] = [from]
    for (let x = area.x0; x <= area.x1; x += px) for (let y = area.y0; y <= area.y1; y += px) spots.push([x, y])
    const far = (p: Point) => Math.hypot(p[0] - from[0], p[1] - from[1])
    return spots.sort((a, b) => far(a) - far(b)).find((p) => reader.tubeAt(tubes, found, ...p, width, px) === k && sure(tubes, found, p, px)) ?? null
  }
  /** The ring the grower sees on each tube, or -1 for none: the ring a tap on the tube's point means at fit. */
  const seen = (tubes: Region[], found: Region[], pts: Point[]) =>
    pts.map((p) => {
      const k = reader.tubeAt(tubes, found, ...p, width, px)
      return typeof k === 'number' ? k : -1
    })
  return {
    /** Whether a finger surely does what a tap at p does, at fit. */
    sure: (tubes: Region[], found: Region[], p: Point) => sure(tubes, found, p, px),
    seen,
    /** How many taps so far needed the photo zoomed in. */
    get zoomed() {
      return zoomed
    },
    /**
     * Fixing the rings, from the tubes the finder found: a tap on each ring that sits on no tube, or on two,
     * takes it off, aimed at the first of its tubes' points, else its middle (aim). Then a tap on the point of each
     * tube with no ring rings it, if a finger there surely does. Every tap can change what the next one does,
     * so the grower looks again after each. Each tap is at fit if a finger there surely works, else zoomed in.
     */
    fixRings(found: Region[], pts: Point[]): { tubes: Region[]; removed: number; added: number } | { error: string; removed: number; added: number } {
      let tubes = found
      let [removed, added] = [0, 0]
      for (let taps = 0; taps <= found.length + 3 * pts.length; taps++) {
        const own = seen(tubes, found, pts)
        const bad = tubes.flatMap((_, k) => (own.filter((o) => o === k).length !== 1 ? [k] : []))
        if (bad.length) {
          // The first of them a finger can take off: taking one off can free a spot on a ring beside it.
          const off = (px: number) => bad.reduce<Point | null>((tap, k) => tap ?? aim(tubes, found, k, own.includes(k) ? pts[own.indexOf(k)] : [tubes[k].cx, tubes[k].cy], px), null)
          const tap = atFitOrZoomed(off)
          if (!tap) return { error: `no finger-sized spot takes off ring ${bad.map((k) => k + 1).join(' or ')}`, removed, added }
          tubes = reader.fixTap(tubes, found, ...tap[0], width, tap[1]) as Region[]
          removed++
          continue
        }
        const missed = own.indexOf(-1)
        if (missed < 0) return { tubes, removed, added }
        const p = pts[missed]
        const tap = atFitOrZoomed((px) => (fixes(tubes, found, p, px) === '+' && sure(tubes, found, p, px) ? p : null))
        if (!tap) return { error: `no finger-sized tap on tube ${missed + 1} rings it (a tap there: ${fixes(tubes, found, p, px)})`, removed, added }
        tubes = reader.fixTap(tubes, found, ...p, width, tap[1]) as Region[]
        added++
      }
      return { error: 'taps did not give one ring per tube', removed, added }
    },
    /**
     * Labelling: a tap inside each tube's ring in label order, aimed at the tube's point and moved, as for
     * taking a ring off, to the nearest spot inside the ring where a finger surely labels it, at fit or else
     * zoomed in. The tube indices in label order, once every ring has a label and each tube's label is on that
     * tube's own ring; else why not, as the screen would then show a label on the wrong tube or keep its button off.
     */
    label(tubes: Region[], pts: Point[], found: Region[]): number[] | string {
      const own = seen(tubes, found, pts)
      if (own.includes(-1)) return `tube ${own.indexOf(-1) + 1} has no ring`
      let order: number[] = []
      for (const [j, p] of pts.entries()) {
        const tap = atFitOrZoomed((px) => aim(tubes, found, own[j], p, px))
        if (!tap) return `no finger-sized tap on tube ${j + 1} labels it`
        order = reader.labelTap(tubes, found, order, ...tap[0], width, tap[1]) as number[]
      }
      return order.length === tubes.length && own.every((k, j) => order[j] === k) ? order : 'taps did not give one ring per tube'
    },
  }
}
