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
 * on the ellipse.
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
 * A tube on the photo, and whether it has a ring. Each tube the finder found stays for the life of the photo
 * with its own box: a tap takes its ring off and puts it back on that box. A ring the grower adds is a disc
 * (its region has r) and is gone once it is taken off.
 */
export interface Tube {
  region: Region
  ring: boolean
}

/** The tubes the finder found, each with its ring. */
export const tubesOf = (found: Region[]): Tube[] => found.map((region) => ({ region, ring: true }))

/** How far a finger off every tube still means the nearest one while labelling, in CSS pixels: by then each tube has its ring. */
export const REACH_PX = 22

/**
 * How far past a tube's liquid its ring is drawn, line included, in CSS pixels: a margin of about 3.3 to 3.9
 * px on a 360 to 430 px phone, and half the 3 px line. While fixing rings a tap this close to a tube means it,
 * so a tap on its ring takes it off. A tap farther out may be on a tube the finder missed beside it.
 */
export const RING_PX = 5

/**
 * How far a fingertip lands from where it aims, in CSS pixels. A tap off every tube means the nearest only if
 * it is more than this nearer than any other, so two taps this far apart never mean two different tubes, and
 * a tap within half of this of halfway between two tubes means neither.
 */
export const SLIP_PX = 2

/** How far (x, y) is from a tube: from its found box, or from an added ring's disc. 0 on it. */
const away = (r: Region, x: number, y: number) =>
  r.r === undefined ? Math.hypot(Math.max(r.x0 - x, 0, x - r.x1), Math.max(r.y0 - y, 0, y - r.y1)) : Math.max(0, Math.hypot(x - r.cx, y - r.cy) - r.r)

/** Why a tap means no tube, or no ring: on two tubes, near two, near none, or on a tube whose ring was taken off. */
export type Miss = 'two' | 'between' | 'far' | 'off'

/**
 * The tube a tap at (x, y) means while fixing rings or labelling them, on a photo shown at `px` photo pixels
 * to a CSS pixel, or why it means none. On one tube, that tube. On two, neither. Off every tube, the nearest
 * tube the tap could act on, if it is within reach (RING_PX while fixing, REACH_PX while labelling) and more
 * than a slip (SLIP_PX) nearer than any other it could act on. While fixing a tap can act on any tube.
 * While labelling it can act only on a ringed one: a tap on a tube with no ring, or nearer one than any
 * ringed tube, labels nothing. So a tap means the same tube at both stages wherever fixing gives it one, and
 * no number about the whole photo, such as the usual gap between tubes, enters.
 */
export function tubeAt(tubes: Tube[], x: number, y: number, px: number, stage: 'fix' | 'label'): number | Miss {
  const d = tubes.map((t) => away(t.region, x, y))
  const can = (k: number) => stage === 'fix' || tubes[k].ring
  const on = d.flatMap((e, k) => (e === 0 ? [k] : []))
  if (on.length) return on.length > 1 ? 'two' : can(on[0]) ? on[0] : 'off'
  const [i, j] = tubes.flatMap((_, k) => (can(k) ? [k] : [])).sort((a, b) => d[a] - d[b])
  const reach = (stage === 'fix' ? RING_PX : REACH_PX) * px
  if (d.some((e, k) => !can(k) && e <= reach && (i === undefined || e <= d[i]))) return 'off'
  if (i === undefined || d[i] > reach) return 'far'
  return j !== undefined && d[j] - d[i] <= SLIP_PX * px ? 'between' : i
}

/** Tube k's ring taken off or put back, by a tap or a key while fixing: a found tube keeps its box, an added ring goes. */
export const flip = (tubes: Tube[], k: number): Tube[] =>
  tubes[k].region.r === undefined ? tubes.map((t, j) => (j === k ? { ...t, ring: !t.ring } : t)) : tubes.filter((_, j) => j !== k)

/**
 * A tap while fixing rings: the tubes after it, or why nothing changed. A tap on a tube or its ring (tubeAt)
 * takes the ring off or puts it back. A tap farther from every tube adds a ring for a tube the
 * finder missed: a disc as wide as the median ring's narrow side, so it sits inside the liquid (sized by the
 * long side, as scripts/read-runs.ts does, it reads paper as glare), cut back so it never reaches another
 * tube. So it reads only its own tube, and a tap on it means only it.
 */
export function fixTap(tubes: Tube[], x: number, y: number, px: number): Tube[] | Miss {
  const k = tubeAt(tubes, x, y, px, 'fix')
  if (typeof k === 'number') return flip(tubes, k)
  if (k !== 'far') return k
  const size = median(tubes.filter((t) => t.ring).map(({ region: r }) => r.r ?? Math.min(r.x1 - r.x0, r.y1 - r.y0) / 2)) || 12
  const room = Math.min(...tubes.map((t) => away(t.region, x, y)))
  return [...tubes, { region: discRegion(x, y, Math.min(size, room)), ring: true }]
}

/** A tap while labelling: the label order after it (tapInOrder on the tube tubeAt gives), or why nothing changed. */
export function labelTap(tubes: Tube[], order: number[], x: number, y: number, px: number): number[] | Miss {
  const k = tubeAt(tubes, x, y, px, 'label')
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
