// What a grower does on the Photo screen (src/app/Photo.tsx) to get one labelled ring on each tube, for the
// scripts that run the app's photo path in Chromium: they load this into the page and pass it the reader they
// read with. Every tap goes through the app's own reader.fixTap and reader.labelTap, so what a tap does is
// never decided here. Only the grower's eye and finger are here. The eye: which ring sits on which tube
// (seen, below). The finger: a tap lands up to FINGER_PX from where it aims, so a tap only counts if it does
// the same anywhere that close; where none does, the photo fails, saying why.
import type { Region } from '../src/lib/find'
import type { Tube } from '../src/app/reader'

type Reader = typeof import('../src/app/reader')
export type Point = [number, number]

/** A 390 CSS pixel wide phone, the width the Photo screen is used at here. */
export const PHONE_PX = 390

/** How far a fingertip lands from where it aims, in CSS pixels: the slip the Photo screen allows for (reader.SLIP_PX). */
export const FINGER_PX = 2

/** The grower's taps on a photo `width` pixels wide, shown on a phone PHONE_PX CSS pixels wide. */
export function grower(reader: Reader, width: number) {
  const px = width / PHONE_PX
  /** What a tap at p does while fixing: `-k` takes tube k's ring off, `+k` puts it back, `+` adds a ring, else why nothing. */
  const fixes = (tubes: Tube[]) => ([x, y]: Point) => {
    const after = reader.fixTap(tubes, x, y, px)
    if (typeof after === 'string') return after
    const k = tubes.findIndex((t) => !after.includes(t))
    return k < 0 ? '+' : `${tubes[k].ring ? '-' : '+'}${k}`
  }
  /** What a tap at p does while labelling, given the labels so far: the labels after it, or why nothing. */
  const labels = (tubes: Tube[], order: number[]) => ([x, y]: Point) => String(reader.labelTap(tubes, order, x, y, px))
  /** True when a tap anywhere within FINGER_PX of p, at p and 16 points round it at half and at the full distance, does `want`. */
  const steady = (does: (p: Point) => string, want: string, [x, y]: Point) =>
    [0, FINGER_PX / 2, FINGER_PX].every((r) =>
      Array.from({ length: r ? 16 : 1 }, (_, k) => (k * Math.PI) / 8).every((a) => does([x + r * px * Math.cos(a), y + r * px * Math.sin(a)]) === want),
    )
  /** The ring tube k has as the screen draws it, line included: where a grower looks for a spot to tap it. */
  const drawn = (k: Region): Region => {
    const e = reader.ringShape(k, width)
    const [rx, ry] = [e.rx + (reader.RING_STROKE_PX / 2) * px, e.ry + (reader.RING_STROKE_PX / 2) * px]
    return { x0: e.cx - rx, x1: e.cx + rx, y0: e.cy - ry, y1: e.cy + ry, cx: e.cx, cy: e.cy }
  }
  /**
   * The ring the grower sees on each tube, or -1 for none: the ring a tap on the tube's point would take off.
   * Failing that, the ring a finger's tap there surely labels, if no other tube has that ring by the first
   * test: the finder can find only the top of a bright tube's liquid, and the ring drawn there is still that
   * tube's ring.
   */
  const seen = (tubes: Tube[], pts: Point[]) => {
    const on = pts.map((p) => {
      const k = reader.tubeAt(tubes, ...p, px, 'fix')
      return typeof k === 'number' && tubes[k].ring ? k : -1
    })
    const labelled = (p: Point) => String(reader.tubeAt(tubes, ...p, px, 'label'))
    return pts.map((p, j) => {
      if (on[j] >= 0) return on[j]
      const k = reader.tubeAt(tubes, ...p, px, 'label')
      return typeof k === 'number' && !on.includes(k) && steady(labelled, String(k), p) ? k : -1
    })
  }
  /** Tube k's ring as the screen numbers it: its place among the rings, from 1. */
  const ringNo = (tubes: Tube[], k: number) => tubes.slice(0, k).filter((t) => t.ring).length + 1
  return {
    seen,
    ringNo,
    /**
     * Fixing the rings, from the tubes the finder found: a tap on each ring that sits on no tube, or on two,
     * takes it off, aimed at the first of its tubes' points, else its middle, and moved to the nearest point of
     * the ring as drawn, 1 CSS px apart, where a finger surely takes it off. Then a tap on the point of each
     * tube with no ring rings it, if a finger there surely does. Every tap can change what the next one does,
     * so the grower looks again after each.
     */
    fixRings(found: Region[], pts: Point[]): { tubes: Tube[]; removed: number; added: number } | { error: string; removed: number; added: number } {
      let tubes = reader.tubesOf(found)
      let [removed, added] = [0, 0]
      for (let taps = 0; taps <= found.length + 3 * pts.length; taps++) {
        const own = seen(tubes, pts)
        const bad = tubes.flatMap((t, k) => (t.ring && own.filter((o) => o === k).length !== 1 ? [k] : []))
        if (bad.length) {
          // The first of them a finger can take off: taking one off can free a spot on a ring beside it.
          const tap = bad.reduce<Point | null>((tap, k) => {
            if (tap) return tap
            const area = drawn(tubes[k].region)
            const aim: Point = own.includes(k) ? pts[own.indexOf(k)] : [area.cx, area.cy]
            const spots: Point[] = [aim]
            for (let x = area.x0; x <= area.x1; x += px) for (let y = area.y0; y <= area.y1; y += px) spots.push([x, y])
            const far = (p: Point) => Math.hypot(p[0] - aim[0], p[1] - aim[1])
            return spots.sort((a, b) => far(a) - far(b)).find((p) => steady(fixes(tubes), `-${k}`, p)) ?? null
          }, null)
          if (!tap) return { error: `no finger-sized spot takes off ring ${bad.map((k) => ringNo(tubes, k)).join(' or ')}`, removed, added }
          tubes = reader.fixTap(tubes, ...tap, px) as Tube[]
          removed++
          continue
        }
        const missed = own.indexOf(-1)
        if (missed < 0) return { tubes, removed, added }
        const does = fixes(tubes)(pts[missed])
        if (!does.startsWith('+') || !steady(fixes(tubes), does, pts[missed]))
          return { error: `no finger-sized tap on tube ${missed + 1} rings it (a tap there: ${does})`, removed, added }
        tubes = reader.fixTap(tubes, ...pts[missed], px) as Tube[]
        added++
      }
      return { error: 'taps did not give one ring per tube', removed, added }
    },
    /**
     * Labelling: a tap on each tube's point in label order, where the finger goes. The tube indices in label
     * order, once every ring has a label and each tube's label is on that tube's own ring; else why not, as the
     * screen would then show a label on the wrong tube or keep its button off.
     */
    label(tubes: Tube[], pts: Point[]): number[] | string {
      const own = seen(tubes, pts)
      if (own.includes(-1)) return `tube ${own.indexOf(-1) + 1} has no ring`
      let order: number[] = []
      for (const [j, p] of pts.entries()) {
        const next = reader.labelTap(tubes, order, ...p, px)
        if (typeof next === 'string' || !steady(labels(tubes, order), String(next), p)) return `no finger-sized tap on tube ${j + 1} labels it`
        order = next
      }
      return order.length === tubes.filter((t) => t.ring).length && own.every((k, j) => order[j] === k) ? order : 'taps did not give one ring per tube'
    },
  }
}
