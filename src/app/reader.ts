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
 * A tube on the photo, and whether it has a ring. A tube the finder found with a box one tube wide stays for
 * the life of the photo (keep): a tap takes its ring off and puts it back on that box. Any other ring, a box
 * too wide to be one tube or a disc the grower added, is gone once its ring is taken off.
 */
export interface Tube {
  region: Region
  ring: boolean
  keep: boolean
}

/**
 * The tubes the finder found, each with its ring. A box at least twice as wide as the usual box is taken to
 * cover more than one tube: tubes stand side by side in a row, so a box over two of them is at least two
 * tubes wide, while one tube's box is as wide as its tube however full it is. The usual box is the median of
 * the widest boxes, as many as a kit's tubes, so specks the finder also found don't pull it down. With under
 * three boxes there is no usual box, and each box is one tube.
 */
export function tubesOf(found: Region[]): Tube[] {
  const usual = found.length < 3 ? Infinity : median(found.map((r) => r.x1 - r.x0).sort((a, b) => a - b).slice(-LABELS.length))
  return found.map((region) => ({ region, ring: true, keep: region.x1 - region.x0 < 2 * usual }))
}

/**
 * How far a fingertip lands from where it aims, in CSS pixels. A tap off every tube means the nearest only if
 * every other is more than this farther, so two taps this far apart never mean two different tubes.
 */
export const SLIP_PX = 2

/** How far (x, y) is from a tube's own pixels: its found box, or an added ring's disc. 0 on it. */
export const offTube = (r: Region, x: number, y: number) =>
  r.r === undefined ? Math.hypot(Math.max(r.x0 - x, 0, x - r.x1), Math.max(r.y0 - y, 0, y - r.y1)) : Math.max(0, Math.hypot(x - r.cx, y - r.cy) - r.r)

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
 * How far past its ring a tap still means a tube while labelling, in CSS pixels. A labelling tap adds nothing,
 * so it can reach past the ring onto liquid the finder missed below the part it found. 8 px past the ring of
 * an 18 px wide tube, a label's width, is 22 px from its middle, the live app's reach.
 */
export const REACH_PX = 8

/**
 * Whether a tap at (x, y) is within tube region r's ring as the screen draws it (ringShape), its line
 * included, or within `reach` CSS px past it, on a photo `width` pixels wide shown at `px` photo pixels to a
 * CSS pixel.
 */
export function inRing(r: Region, x: number, y: number, width: number, px: number, reach = 0) {
  const e = ringShape(r, width)
  return outside(e.rx, e.ry, x - e.cx, y - e.cy) <= (RING_STROKE_PX / 2 + reach) * px
}

/** Why a tap means no tube, or no ring: on two tubes, near two, near none, or on a tube whose ring was taken off. */
export type Miss = 'two' | 'between' | 'far' | 'off'

/**
 * The tube a tap at (x, y) means while fixing rings or labelling them, or why it means none. On one tube's own
 * pixels, that tube; on two, neither. Off them, a tap within a ring (inRing) means the nearest tube it could
 * act on, if that tube's ring holds the tap and every other it could act on is more than a slip (SLIP_PX)
 * farther; else nothing. While fixing it can act on any tube, and a tap within no ring adds one. While
 * labelling it can act only on a ringed tube, a ring reaches REACH_PX farther, and a tap on a tube with no
 * ring, or within where its ring would reach and nearer it than any ringed tube, labels nothing. So a tap on a
 * drawn ring means a tube it rings or nothing, never a new ring, and a tap means the same tube at both stages
 * wherever fixing gives it one.
 */
export function tubeAt(tubes: Tube[], x: number, y: number, width: number, px: number, stage: 'fix' | 'label'): number | Miss {
  const can = (k: number) => stage === 'fix' || tubes[k].ring
  const d = tubes.map((t) => offTube(t.region, x, y))
  const on = d.flatMap((e, k) => (e === 0 ? [k] : []))
  if (on.length) return on.length > 1 ? 'two' : can(on[0]) ? on[0] : 'off'
  const ringed = tubes.map((t) => inRing(t.region, x, y, width, px, stage === 'fix' ? 0 : REACH_PX))
  const [i, j] = tubes.flatMap((_, k) => (can(k) ? [k] : [])).sort((a, b) => d[a] - d[b])
  if (d.some((e, k) => !can(k) && ringed[k] && (i === undefined || e <= d[i]))) return 'off'
  if (!ringed.some((r, k) => r && can(k))) return 'far'
  return ringed[i] && (j === undefined || d[j] - d[i] > SLIP_PX * px) ? i : 'between'
}

/** Tube k's ring taken off or put back, by a tap or a key while fixing: a kept tube keeps its box, any other ring goes. */
export const flip = (tubes: Tube[], k: number): Tube[] =>
  tubes[k].keep ? tubes.map((t, j) => (j === k ? { ...t, ring: !t.ring } : t)) : tubes.filter((_, j) => j !== k)

/**
 * A tap while fixing rings: the tubes after it, or why nothing changed. A tap on a tube or its ring (tubeAt)
 * takes the ring off or puts it back. A tap off every tube and ring adds a ring for a tube the finder missed:
 * a disc as wide as the median ring's narrow side, so it sits inside the liquid (sized by the long side, as
 * scripts/read-runs.ts does, it reads paper as glare), cut back so it never reaches another tube. So it reads
 * only its own tube, and a tap on it means only it.
 */
export function fixTap(tubes: Tube[], x: number, y: number, width: number, px: number): Tube[] | Miss {
  const k = tubeAt(tubes, x, y, width, px, 'fix')
  if (typeof k === 'number') return flip(tubes, k)
  if (k !== 'far') return k
  const size = median(tubes.filter((t) => t.ring).map(({ region: r }) => r.r ?? Math.min(r.x1 - r.x0, r.y1 - r.y0) / 2)) || 12
  const room = Math.min(...tubes.map((t) => offTube(t.region, x, y)))
  return [...tubes, { region: discRegion(x, y, Math.min(size, room)), ring: true, keep: false }]
}

/** A tap while labelling: the label order after it (tapInOrder on the tube tubeAt gives), or why nothing changed. */
export function labelTap(tubes: Tube[], order: number[], x: number, y: number, width: number, px: number): number[] | Miss {
  const k = tubeAt(tubes, x, y, width, px, 'label')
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
