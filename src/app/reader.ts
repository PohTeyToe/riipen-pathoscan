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
 * Undo on the screen puts back a ring taken off. The finder's boxes stay known, on show or not, and each owns
 * the taps inside it: only its own ring, or a ring added inside it, can be meant there (tubeAt).
 */

/**
 * How far a fingertip lands from where it aims, in CSS pixels. A tap off every tube means the nearest only if
 * every other is at least this much farther, so two taps closer than this never mean two different tubes.
 */
export const SLIP_PX = 2

/**
 * How much larger the Photo screen shows the photo when zoomed in than at fit. A finger then covers that many
 * times fewer photo pixels, so a tap can pick a tube that a tap at fit can't tell from its neighbour. Every tap
 * passes tubeAt the photo pixels per CSS pixel it was made at, so the rule is the same at either size.
 */
export const ZOOM = 2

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

/** Why a tap means no tube: on two tubes, between two, or on none. */
export type Miss = 'two' | 'between' | 'far'

/**
 * The tube a tap at (x, y) means, or why it means none, the same while fixing rings and labelling them. The
 * owner first: inside a box the finder found, only that box can be meant. So in two of the finder's boxes
 * `found`, nothing. In one, its ring if that is on; if it is off, a disc added inside it (centred in it, so
 * Undo needs nothing more) whose own pixels hold the tap, the nearer by a slip (SLIP_PX) if two do, else none.
 * No other ring reaches into a box. In no box, the rings by their drawn shape (rings).
 *
 * Given `h`, the same for every tap within h of (x, y), or undefined if that can differ there. Each test is of
 * a distance, which moves at most 1 photo pixel per pixel the tap moves (a difference of two, 2), so a test
 * that can go either way within h is followed both ways: one answer down every way, or undefined.
 */
export function tubeAt(tubes: Region[], found: Region[], x: number, y: number, width: number, px: number): number | Miss
export function tubeAt(tubes: Region[], found: Region[], x: number, y: number, width: number, px: number, h: number): number | Miss | undefined
export function tubeAt(tubes: Region[], found: Region[], x: number, y: number, width: number, px: number, h = 0): number | Miss | undefined {
  const slip = SLIP_PX * px
  /** Of the tubes in `ks`, the one at least a slip nearer than every other by `far`, else between. */
  const nearest = (is: Is, ks: number[], far: (k: number) => number) => ks.find((i) => ks.every((j) => j === i || is(far(j) - far(i) - slip, 2))) ?? 'between'
  /** Off every box: on one ring's own pixels, it; else within drawn rings, the nearest by a slip of every tube. */
  const rings = (is: Is): number | Miss => {
    const on = tubes.flatMap((r, k) => (is(-edge(r, x, y)) ? [k] : []))
    if (on.length) return on.length > 1 ? 'two' : on[0]
    const ringed = tubes.flatMap((r, k) => (is(inRing(r, x, y, width, px)) ? [k] : []))
    if (!ringed.length) return 'far'
    const all = tubes.map((_, k) => k)
    const k = nearest(is, all, (k) => edge(tubes[k], x, y))
    return typeof k === 'number' && ringed.includes(k) ? k : 'between'
  }
  const rule = (is: Is): number | Miss => {
    const boxes = found.filter((r) => is(-edge(r, x, y)))
    if (boxes.length > 1) return 'two'
    if (!boxes.length) return rings(is)
    const [box] = boxes
    if (tubes.includes(box)) return tubes.indexOf(box)
    const mine = tubes.flatMap((r, k) => (r.r !== undefined && edge(box, r.cx, r.cy) <= 0 && is(-edge(r, x, y)) ? [k] : []))
    return mine.length ? nearest(is, mine, (k) => Math.hypot(x - tubes[k].cx, y - tubes[k].cy)) : 'far'
  }
  return eachWay(rule, h)
}

/** A test that a distance v is 0 or more, given that it moves `moves` photo pixels per pixel the tap moves. */
type Is = (v: number, moves?: number) => boolean

/**
 * The answer `rule` gives down every way the tests within h of a tap can go, if it is one; else undefined. A
 * test asked twice may go two ways, which can only add answers, never take away the true one. Past 5 tests
 * that can go either way, undefined, so the cost stays bounded.
 */
function eachWay<T>(rule: (is: Is) => T, h: number): T | undefined {
  const answers = new Set<T>()
  const ways: boolean[][] = [[]]
  const split = {}
  for (let way = ways.pop(); way; way = ways.pop()) {
    let n = 0
    const is: Is = (v, moves = 1) => {
      if (h === 0 || Math.abs(v) > moves * h) return v >= 0
      if (n === way.length) throw split
      return way[n++]
    }
    try {
      answers.add(rule(is))
    } catch (e) {
      if (e !== split || way.length >= 5) return undefined
      ways.push([...way, true], [...way, false])
    }
    if (answers.size > 1) return undefined
  }
  return [...answers][0]
}

/**
 * A tap while fixing rings: the tubes after it, or why nothing changed. A tap that means a tube (tubeAt) takes
 * its ring off. A tap on no ring (far: near none, or in a box whose ring is off and not on a disc added in it)
 * adds a ring there: a disc as wide as the median ring's narrow side, so it sits inside the liquid (sized
 * by the long side, as scripts/read-runs.ts does, it reads paper as glare), cut back so it never reaches
 * another ring or another of the finder's boxes. So it reads only its own tube, and a tap on it means only it.
 */
export function fixTap(tubes: Region[], found: Region[], x: number, y: number, width: number, px: number): Region[] | Miss {
  const k = tubeAt(tubes, found, x, y, width, px)
  if (typeof k === 'number') return tubes.filter((_, j) => j !== k)
  if (k !== 'far') return k
  const size = median(tubes.map((r) => r.r ?? Math.min(r.x1 - r.x0, r.y1 - r.y0) / 2)) || 12
  // Every ring and box but the one box the tap is in.
  const room = Math.min(...[...tubes, ...found].map((r) => edge(r, x, y)).filter((e) => e > 0))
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
