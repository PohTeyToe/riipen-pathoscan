// The Photo screen's reader steps without the screen, so the tests and scripts/check-app-path.ts run exactly
// what the app runs. Pixels in, rings and a read out; the reader itself is src/lib, unchanged.

import { params } from '../../data/eval.json'
import { median } from '../lib/color'
import { discRegion, findRegions, measure, type Region } from '../lib/find'
import { readCalibrated, type Band, type Model, type RunRead } from '../lib/readers'
import type { Img, Role } from '../lib/synth'

export const MODEL: Model = params.model
export const BAND: Band = params.band

/** The tubes the finder sees, in reading order, so the keyboard steps through them along the rows. */
export const findRings = (img: Img): Region[] => findRegions(img).regions

/** A label's size on a photo `width` pixels wide: about 18 CSS pixels however many pixels the photo has. */
export const labelSize = (width: number) => width / 22

/** The width of a ring's line, in CSS pixels, while the rings are fixed. */
export const RING_STROKE_PX = 3

/**
 * The ring drawn round a tube on a photo `width` pixels wide: an ellipse just outside the liquid's box, never
 * smaller than a label so a ring on a small tube can still be seen. Its line is RING_STROKE_PX wide, centred
 * on the ellipse. A tap within it means its tube or nothing (inRing, tubeAt).
 */
export function ringShape(r: Region, width: number) {
  const f = labelSize(width)
  return {
    cx: (r.x0 + r.x1) / 2,
    cy: (r.y0 + r.y1) / 2,
    rx: Math.max((r.x1 - r.x0) / 2 + f * 0.2, f * 0.4),
    ry: Math.max((r.y1 - r.y0) / 2 + f * 0.2, f * 0.4),
  }
}

/**
 * The tubes on the photo are its rings, one each: the finder's boxes at first, then whatever the taps leave.
 * A ring taken off is gone; Undo on the screen puts it back. The finder's boxes stay known as liquid, on show
 * or not, so a tap on liquid the finder saw means only a ring whose own pixels hold it (tubeAt). Nothing about
 * a box's size or shape decides what a tap does.
 */

/**
 * How far a fingertip lands from where it aims, in CSS pixels. A tap off every tube means the nearest only if
 * every other is at least this much farther, so two taps closer than this never mean two different tubes.
 */
export const SLIP_PX = 2

/** How far (x, y) is outside a tube's own pixels, its found box or an added ring's disc; below 0, how far inside. */
export function edge(r: Region, x: number, y: number) {
  if (r.r !== undefined) return Math.hypot(x - r.cx, y - r.cy) - r.r
  const [dx, dy] = [Math.max(r.x0 - x, x - r.x1), Math.max(r.y0 - y, y - r.y1)]
  return dx > 0 || dy > 0 ? Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) : Math.max(dx, dy)
}

/** How far (x, y) is outside an ellipse with half axes a and b round the origin: 0 inside. */
function outside(a: number, b: number, x: number, y: number) {
  ;[x, y] = [Math.abs(x), Math.abs(y)]
  if ((x / a) ** 2 + (y / b) ** 2 <= 1) return 0
  // The nearest point of the ellipse is (a²x / (t + a²), b²y / (t + b²)) for the one t > 0 that puts it on the ellipse.
  let [lo, hi] = [0, Math.hypot(a * x, b * y)]
  for (let n = 0; n < 50; n++) {
    const t = (lo + hi) / 2
    if (((a * x) / (t + a * a)) ** 2 + ((b * y) / (t + b * b)) ** 2 > 1) lo = t
    else hi = t
  }
  return Math.hypot(x - (a * a * x) / (hi + a * a), y - (b * b * y) / (hi + b * b))
}

/**
 * How far inside tube region r's ring a tap at (x, y) is, as the screen draws the ring (ringShape), its line
 * included, on a photo `width` pixels wide shown at `px` photo pixels to a CSS pixel; below 0, how far
 * outside. Inside the ellipse it may say less than the true depth, never more.
 */
export function inRing(r: Region, x: number, y: number, width: number, px: number) {
  const e = ringShape(r, width)
  const [u, v] = [x - e.cx, y - e.cy]
  const band = (RING_STROKE_PX / 2) * px
  const out = outside(e.rx, e.ry, u, v)
  // An ellipse holds a circle as wide as its narrow side, so a point at a fraction q of the way out from the middle is at least (1 − q) of that from its edge.
  return out > 0 ? band - out : band + (1 - Math.hypot(u / e.rx, v / e.ry)) * Math.min(e.rx, e.ry)
}

/** Why a tap means no tube: on two tubes, near two, near none, or on liquid the finder saw whose ring is off. */
export type Miss = 'two' | 'between' | 'far' | 'gone'

/**
 * The tube a tap at (x, y) means, or why it means none, the same while fixing rings and labelling them. On one
 * tube's own pixels, that tube; on two, neither. Off them, a tap within a drawn ring (inRing) means the tube
 * that is at least a slip (SLIP_PX) nearer than every other; else nothing. But a tap there on one of the
 * finder's boxes `found`, its ring taken off, means nothing (gone): the finder saw a tube there, so a ring
 * that reaches over it may be another tube's. So a tap means only a ring you can see it inside, and never one
 * from a spot where the finder saw a different tube.
 *
 * Given `h`, the same for every tap within h of (x, y), or undefined if that can differ there: each test below
 * is of a distance, which moves at most 1 photo pixel per pixel the tap moves (a difference of two, 2).
 */
export function tubeAt(tubes: Region[], found: Region[], x: number, y: number, width: number, px: number): number | Miss
export function tubeAt(tubes: Region[], found: Region[], x: number, y: number, width: number, px: number, h: number): number | Miss | undefined
export function tubeAt(tubes: Region[], found: Region[], x: number, y: number, width: number, px: number, h = 0): number | Miss | undefined {
  /** Whether v is 0 or more: true, false, or undefined if within h of the tap it can be either. */
  const is = (v: number, moves = 1) => (h === 0 ? v >= 0 : v > moves * h ? true : v < -moves * h ? false : undefined)
  const all = (xs: (boolean | undefined)[]) => (xs.includes(false) ? false : xs.includes(undefined) ? undefined : true)
  const any = (xs: (boolean | undefined)[]) => (xs.includes(true) ? true : xs.includes(undefined) ? undefined : false)
  const d = tubes.map((r) => edge(r, x, y))
  const on = d.map((e) => is(-e))
  if (on.filter((o) => o).length > 1) return 'two'
  const maybe = on.flatMap((o, k) => (o === false ? [] : [k]))
  if (maybe.length > 1) return undefined
  if (on.includes(true)) return maybe[0]
  // Off every tube: the tube that wins, else near no ring (far) or near more than one (between).
  const ringed = tubes.map((r) => is(inRing(r, x, y, width, px)))
  const wins = tubes.map((_, i) => all([ringed[i], ...d.flatMap((e, j) => (j === i ? [] : [is(e - d[i] - SLIP_PX * px, 2)]))]))
  const near = wins.includes(true) ? wins.indexOf(true) : ringed.every((r) => r === false) ? 'far' : ringed.includes(true) && !wins.includes(undefined) ? 'between' : undefined
  // A winner only off the finder's boxes whose rings are off: on one, gone.
  const liquid = any(found.filter((r) => !tubes.includes(r)).map((r) => is(-edge(r, x, y))))
  const off = typeof near !== 'number' || liquid === false ? near : liquid ? 'gone' : undefined
  // Near enough that some taps within h are on a tube: those mean it, so all do only if the rest do too.
  return maybe.length && off !== maybe[0] ? undefined : off
}

/**
 * A tap while fixing rings: the tubes after it, or why nothing changed. A tap on a tube or its ring (tubeAt)
 * takes the ring off, and the tube is gone. A tap off every tube and ring adds a ring for a tube the finder
 * missed, or one whose ring was taken off: a disc as wide as the median ring's narrow side, so it sits inside
 * the liquid (sized by the long side, as scripts/read-runs.ts does, it reads paper as glare), cut back so it
 * never reaches another tube. So it reads only its own tube, and a tap on it means only it.
 */
export function fixTap(tubes: Region[], found: Region[], x: number, y: number, width: number, px: number): Region[] | Miss {
  const k = tubeAt(tubes, found, x, y, width, px)
  if (typeof k === 'number') return tubes.filter((_, j) => j !== k)
  if (k !== 'far') return k
  const size = median(tubes.map((r) => r.r ?? Math.min(r.x1 - r.x0, r.y1 - r.y0) / 2)) || 12
  const room = Math.min(...tubes.map((r) => edge(r, x, y)))
  return [...tubes, discRegion(x, y, Math.min(size, room))]
}

/** A tap while labelling: the label order after it (tapInOrder on the tube tubeAt gives), or why nothing changed. */
export function labelTap(tubes: Region[], found: Region[], order: number[], x: number, y: number, width: number, px: number): number[] | Miss {
  const k = tubeAt(tubes, found, x, y, width, px)
  return typeof k === 'number' ? tapInOrder(order, k) : k
}

/**
 * The labels on a full kit's paper, in the order the grower taps the tubes: +, −, then samples 1 to 8. A run
 * with fewer samples takes the first labels.
 */
export const LABELS = ['+', '−', '1', '2', '3', '4', '5', '6', '7', '8']
/** Rings stored in label order have these roles: never worked out from where a tube sits in the photo. */
export const ROLES: Role[] = LABELS.map((l) => (l === '+' ? 'pc' : l === '−' ? 'nc' : 'sample'))
/** The fewest tubes a run can be read from: both controls and one sample. */
export const MIN_TUBES = 3

/**
 * A tap while labelling: an unlabelled ring gets the next label; a labelled one loses its label and every
 * label after it, so a wrong tap is undone by tapping it again. `order` holds tube indices in label order.
 */
export const tapInOrder = (order: number[], i: number) =>
  order.includes(i) ? order.slice(0, order.indexOf(i)) : order.length < LABELS.length ? [...order, i] : order

export function readTubes(img: Img, rings: Region[], roles: Role[]): RunRead {
  return readCalibrated(
    rings.map((r) => measure(img, r)),
    roles,
    MODEL,
    BAND,
  )
}
