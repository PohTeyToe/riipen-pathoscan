import { describe, expect, it } from 'vitest'
import type { Region } from '../lib/find'
import { fixTap, labelTap, RING_STROKE_PX, ringShape, tubeAt, ZOOM } from './reader'

// Every tap over seeded layouts, judged by this file's own geometry, never the reader's: a tube is a ring on
// show, its own pixels its found box or an added ring's disc, and its ring the ellipse the screen draws round
// it (reader.ringShape) with its line. The finder's boxes stay known after their rings come off, and each owns
// the taps inside it: there only its own ring, or a disc centred in it, can be meant. A tap means the same
// while fixing rings and labelling them. Layouts are drawn in CSS pixels and scaled to the photo.

/** The rule's promise of distance, in CSS pixels: a fingertip's slip. */
const SLIP = 2

/** mulberry32: the same layouts on every run. */
function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

type Box = [number, number, number, number]
type Tube = Region

/** Is (x, y) on the tube? */
const isOn = (r: Tube, x: number, y: number) => (r.r === undefined ? r.x0 <= x && x <= r.x1 && r.y0 <= y && y <= r.y1 : (x - r.cx) ** 2 + (y - r.cy) ** 2 <= r.r ** 2)
/** How far (x, y) is from the tube's edge, 0 on it. */
function gap(r: Tube, x: number, y: number) {
  if (r.r !== undefined) return Math.max(0, Math.sqrt((x - r.cx) ** 2 + (y - r.cy) ** 2) - r.r)
  const dx = x < r.x0 ? r.x0 - x : x > r.x1 ? x - r.x1 : 0
  const dy = y < r.y0 ? r.y0 - y : y > r.y1 ? y - r.y1 : 0
  return Math.sqrt(dx * dx + dy * dy)
}
/**
 * How far (x, y) is outside the ellipse of the tube's ring as drawn on a photo `width` px wide, in CSS px: 0
 * inside. Measured to 256 points round it, then to the nearest finer, by golden sections.
 */
function pastRing(region: Tube, x: number, y: number, width: number, px: number) {
  const e = ringShape(region, width)
  const [u, v] = [x - e.cx, y - e.cy]
  if ((u / e.rx) ** 2 + (v / e.ry) ** 2 <= 1) return 0
  // No nearer than the box round the ellipse: far taps stop here.
  const least = Math.max(Math.abs(u) - e.rx, Math.abs(v) - e.ry) / px
  if (least > RING_STROKE_PX / 2 + 1) return least
  const far = (a: number) => Math.hypot(u - e.rx * Math.cos(a), v - e.ry * Math.sin(a))
  const step = Math.PI / 128
  const best = Array.from({ length: 256 }, (_, k) => k * step).reduce((m, a) => (far(a) < far(m) ? a : m), 0)
  let [lo, hi] = [best - step, best + step]
  const g = (Math.sqrt(5) - 1) / 2
  for (let n = 0; n < 40; n++) {
    const [c, d] = [hi - g * (hi - lo), lo + g * (hi - lo)]
    if (far(c) < far(d)) hi = d
    else lo = c
  }
  return far((lo + hi) / 2) / px
}
/** Whether a tap `gap` CSS px outside a ring's ellipse is within its line: `in` or `out` by more than a hundredth of a px, else `edge`. */
const within = (gap: number) => (gap < RING_STROKE_PX / 2 - 0.01 ? 'in' : gap > RING_STROKE_PX / 2 + 0.01 ? 'out' : 'edge')
/** Where a tube's liquid is: its box's middle, or its disc's centre. */
const middle = (r: Tube): [number, number] => (r.r === undefined ? [(r.x0 + r.x1) / 2, (r.y0 + r.y1) / 2] : [r.cx, r.cy])

/**
 * Found tubes for one seed on a screen `S` CSS px wide: one tube, two, a row, a tilted row, or two rows of five;
 * from a fleck to a tall tube, from far apart to touching or overlapping; sometimes with flecks beside tubes, a
 * box inside a tube's box, one overlapping it, or one big blob.
 */
function layout(seed: number, S: number): Box[] {
  const r = random(seed)
  const between = (a: number, b: number) => a + (b - a) * r()
  const kind = Math.floor(r() * 5)
  const n = [1, 2, Math.floor(between(3, 11)), Math.floor(between(3, 11)), 10][kind]
  const cols = kind === 4 ? 5 : n
  const pitch = (S - 40) / Math.max(cols, 2)
  const w = Math.max(1, pitch * between(0.05, 1.1))
  const h = w * between(1, 3)
  const tilt = kind === 3 ? between(-0.35, 0.35) : 0
  const boxes: Box[] = Array.from({ length: n }, (_, i) => {
    const [c, row] = kind === 4 ? [i % 5, Math.floor(i / 5)] : [i, 0]
    const x = 20 + pitch * (c + 0.5) * Math.cos(tilt)
    const y = 60 + pitch * c * Math.sin(tilt) + row * (h + between(0.1, 2) * w)
    const [hw, hh] = [(w * between(0.8, 1.2)) / 2, (h * between(0.8, 1.2)) / 2]
    return [x - hw, y - hh, x + hw, y + hh]
  })
  const near = () => boxes[Math.floor(r() * n)]
  if (r() < 0.4)
    for (let k = Math.floor(between(1, 5)); k > 0; k--) {
      const [, y0, x1, y1] = near()
      const s = between(0.5, 3)
      const [x, y] = [x1 + between(0, 6) + s, between(y0, y1)]
      boxes.push([x - s, y - s, x + s, y + s])
    }
  if (r() < 0.15) {
    const [x0, y0, x1, y1] = near()
    boxes.push([x0 + (x1 - x0) * 0.3, y0 + (y1 - y0) * 0.3, x0 + (x1 - x0) * 0.6, y0 + (y1 - y0) * 0.6]) // inside
  }
  if (r() < 0.15) {
    const [x0, y0, x1, y1] = near()
    boxes.push([x1 - (x1 - x0) * 0.3, y0, x1 + (x1 - x0) * 0.7, y1]) // overlapping
  }
  if (r() < 0.2) {
    const [, y0, x1] = near()
    const s = between(40, 80)
    boxes.push([x1 + between(2, 10), y0 - s / 4, x1 + s, y0 + (s * 3) / 4]) // one big blob
  }
  return boxes
}

/** The screens and photo widths each layout is tapped at: every screen, the photo 960 or 1400 px wide by turns. */
const views = (seed: number) => [360, 390, 430, 960].map((S, i) => ({ S, px: ((seed + i) % 2 ? 960 : 1400) / S }))
/** Fewer views for the sweeps, which tap every pixel: one phone width by turns, and a 960 px screen for one case in five. */
const someViews = (c: number) => views(c).filter(({ S }, i) => i === c % 3 || (S === 960 && c % 5 === 0))
const asRegion = ([x0, y0, x1, y1]: Box, px: number): Region => ({ x0: x0 * px, y0: y0 * px, x1: x1 * px, y1: y1 * px, cx: ((x0 + x1) / 2) * px, cy: ((y0 + y1) / 2) * px })

/** The tube a fixing tap changes, as the reader does it: its index, `add` for a new ring, or why nothing. */
function fixed(tubes: Tube[], found: Tube[], x: number, y: number, width: number, px: number) {
  const after = fixTap(tubes, found, x, y, width, px)
  if (typeof after === 'string') return after
  const k = tubes.findIndex((t) => !after.includes(t))
  return k < 0 ? 'add' : k
}

/** The finder's boxes a tap at (x, y) is in: the tubes that own it. */
const owners = (found: Tube[], x: number, y: number) => found.filter((f) => isOn(f, x, y))
/** Whether tube t is box `box`'s own: its ring, or a disc centred in it. */
const owned = (box: Tube, t: Tube) => t === box || (t.r !== undefined && isOn(box, t.cx, t.cy))

/** Every broken promise at one tap meaning `k` (`add` for a new ring there), as text. */
function broken(tubes: Tube[], found: Tube[], x: number, y: number, width: number, px: number, k: number | string): string[] {
  const out: string[] = []
  const boxes = owners(found, x, y)
  // In two of the finder's boxes: nothing.
  if (boxes.length > 1) return typeof k === 'number' || k === 'add' ? [`in ${boxes.length} boxes, means ${k}`] : []
  const on = tubes.flatMap((t, j) => (isOn(t, x, y) ? [j] : []))
  if (boxes.length === 1) {
    // In one: only its own tubes. On one of them alone, that one; on none, a new ring.
    const mine = on.filter((j) => owned(boxes[0], tubes[j]))
    if (typeof k === 'number' && !owned(boxes[0], tubes[k])) out.push(`in a box, means ${k}, not the box's own`)
    if (mine.length === 1 && k !== mine[0]) out.push(`on tube ${mine[0]} alone of the box's, means ${k}`)
    if (!mine.length && k !== 'add') out.push(`in a box on none of its tubes, means ${k}`)
    return out
  }
  const d = tubes.map((t) => gap(t, x, y) / px)
  // On two tubes: neither. On one: that tube.
  if (on.length > 1 && typeof k === 'number') out.push(`on tubes ${on}, means ${k}`)
  if (on.length === 1 && k !== on[0]) out.push(`on tube ${on[0]} alone, means ${k}`)
  if (!on.length) {
    // Off every tube: a tube only within its ring, a new ring only within none.
    const ring = tubes.map((t) => within(pastRing(t, x, y, width, px)))
    if (typeof k === 'number' && ring[k] === 'out') out.push(`means ${k} outside its ring`)
    if (k === 'add' && ring.some((r) => r === 'in')) out.push(`adds a ring within ring ${ring.indexOf('in')}`)
    if (k !== 'add' && ring.every((r) => r === 'out')) out.push(`means ${k} within no ring`)
    // Within the ring of the tube clearly nearest, more than a slip nearer than any other: that tube.
    const [a, b] = tubes.map((_, j) => j).sort((p, q) => d[p] - d[q])
    const clear = b === undefined || d[b] - d[a] > SLIP + 0.01
    if (clear && ring[a] === 'in' && k !== a) out.push(`means ${k}, not ${a} from ${d[a]} px`)
  }
  return out
}

/**
 * Taps on a grid one CSS px apart (from a seeded offset) over the tubes and 30 px round them. Every promise at
 * each tap, and a slip: no two taps within SLIP of each other mean two different tubes unless each is on its
 * own tube.
 */
function sweep(name: string, tubes: Tube[], found: Tube[], width: number, px: number, offset: number, failures: string[]) {
  const all = [...tubes, ...found]
  const [x0, x1] = [Math.min(...all.map((r) => r.x0)) / px - 30 + offset, Math.max(...all.map((r) => r.x1)) / px + 30]
  const [y0, y1] = [Math.min(...all.map((r) => r.y0)) / px - 30 + offset, Math.max(...all.map((r) => r.y1)) / px + 30]
  const [nx, ny] = [Math.ceil(x1 - x0), Math.ceil(y1 - y0)]
  const grid = new Array<number | string>(nx * ny)
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++) {
      const [x, y] = [(x0 + i) * px, (y0 + j) * px]
      // The tube the rule means; fixTap and labelTap act on it (the sequences below tap through them).
      const t = tubeAt(tubes, found, x, y, width, px)
      grid[j * nx + i] = t === 'far' ? 'add' : t
      const why = broken(tubes, found, x, y, width, px, grid[j * nx + i])
      if (why.length) return failures.push(`${name} at (${x0 + i}, ${y0 + j}) CSS px: ${why.join('; ')}`)
    }
  const steps = [
    [1, 0],
    [2, 0],
    [0, 1],
    [0, 2],
    [1, 1],
    [1, -1],
  ]
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++)
      for (const [di, dj] of steps) {
        const [a, b] = [grid[j * nx + i], grid[(j + dj) * nx + i + di]]
        if (i + di >= nx || j + dj < 0 || j + dj >= ny || typeof a !== 'number' || typeof b !== 'number' || a === b) continue
        const [p, q] = [
          [(x0 + i) * px, (y0 + j) * px],
          [(x0 + i + di) * px, (y0 + j + dj) * px],
        ]
        if (!isOn(tubes[a], p[0], p[1]) || !isOn(tubes[b], q[0], q[1])) return failures.push(`${name}: (${x0 + i}, ${y0 + j}) means ${a} and (${x0 + i + di}, ${y0 + j + dj}) means ${b}`)
      }
}

/** Some of the finder's rings taken off, and a ring or two added where a tap adds one. */
function fiddled(found: Tube[], seed: number, width: number, px: number) {
  const r = random(seed)
  let out = found.filter(() => r() >= 0.3)
  for (let tries = 0, added = 0; tries < 40 && added < 2; tries++) {
    const x = Math.min(...found.map((q) => q.x0)) + r() * (Math.max(...found.map((q) => q.x1)) - Math.min(...found.map((q) => q.x0)))
    const y = Math.min(...found.map((q) => q.y0)) - 20 * px + r() * (Math.max(...found.map((q) => q.y1)) - Math.min(...found.map((q) => q.y0)) + 40 * px)
    if (fixed(out, found, x, y, width, px) === 'add') (out = fixTap(out, found, x, y, width, px) as Tube[]), added++
  }
  return out
}

/** Layouts the seeds rarely make, in CSS px. */
const odd: [string, Box[]][] = [
  ['one tube', [[40, 40, 52, 80]]],
  ['one fleck', [[40, 40, 41, 41]]],
  [
    'two touching',
    [
      [40, 40, 52, 80],
      [52, 40, 64, 80],
    ],
  ],
  [
    'two overlapping',
    [
      [40, 40, 60, 90],
      [55, 40, 75, 90],
    ],
  ],
  [
    'two apart',
    [
      [40, 40, 52, 80],
      [120, 40, 132, 80],
    ],
  ],
  [
    'one inside another',
    [
      [40, 40, 70, 100],
      [50, 60, 56, 66],
      [100, 40, 130, 100],
    ],
  ],
]

describe('a tap, over seeded layouts and odd ones, at 360 to 960 px on 960 and 1400 px photos', () => {
  it("means only a box's own tube inside it and a new ring on none of them, never two, off every box a tube only within its ring and a new ring only within none, and no other tube a slip away", () => {
    const failures: string[] = []
    const cases: [string, (S: number) => Box[]][] = [...odd.map(([n, b]): [string, (S: number) => Box[]] => [n, () => b]), ...Array.from({ length: 24 }, (_, i): [string, (S: number) => Box[]] => [`seed ${i}`, (S) => layout(i, S)])]
    for (const [c, [name, boxes]] of cases.entries())
      for (const [v, { S, px }] of someViews(c).entries()) {
        const found = boxes(S).map((b) => asRegion(b, px))
        sweep(`${name}, ${S} px, photo ${Math.round(S * px)}`, found, found, S * px, px, ((c + v) * 0.37) % 1, failures)
        if (c % 2) sweep(`${name}, ${S} px, photo ${Math.round(S * px)}, some rings off or added`, fiddled(found, 100 * c + v, S * px, px), found, S * px, px, ((c + v) * 0.61) % 1, failures)
        if (failures.length >= 5) break
      }
    expect(failures.slice(0, 5)).toEqual([])
  }, 300_000)
})

/**
 * A normal photo for one seed: ten tubes in a row or two rows of five, sometimes tilted, as wide as the screen
 * `S` allows; each tube its own width and height, from a third of the spacing wide to over half and from as
 * tall as wide to eight times, the finder's box round each the box round its liquid turned by the tilt; and
 * the paper's flecks the finder may ring, clear of them.
 */
function normal(seed: number, S: number): { tubes: Box[]; flecks: Box[] } {
  const r = random(seed)
  const between = (a: number, b: number) => a + (b - a) * r()
  const two = r() < 0.5
  const cols = two ? 5 : 10
  const pitch = (S - 40) / cols
  const tilt = r() < 0.3 ? between(-0.25, 0.25) : 0
  const [c, s] = [Math.abs(Math.cos(tilt)), Math.abs(Math.sin(tilt))]
  const tall = r() < 0.5 ? Math.floor(r() * 10) : -1
  const sizes = Array.from({ length: 10 }, (_, i) => {
    const w = Math.max(10, pitch * between(0.33, 0.6))
    return [w, w * (i === tall ? between(4, 8) : between(1, 3))]
  })
  const rowH = Math.max(...sizes.map(([w, l]) => w * s + l * c))
  const tubes = sizes.map(([w, l], i): Box => {
    const [col, row] = [i % cols, Math.floor(i / cols)]
    const x = 20 + pitch * (col + 0.5)
    const y = 80 + pitch * col * Math.sin(tilt) + row * (rowH + 20)
    // The box round the liquid turned, kept clear of the next tube's.
    const [hw, hh] = [Math.min(w * c + l * s, pitch * 0.9) / 2, (w * s + l * c) / 2]
    return [x - hw, y - hh, x + hw, y + hh]
  })
  // Two flecks on the paper above the tubes, at least 10 px clear of them.
  const top = Math.min(...tubes.map((t) => t[1]))
  const flecks = [0, 1].map((): Box => {
    const [s, x] = [between(2, 4), between(30, S - 30)]
    const y = top - 10 - s - between(0, 30)
    return [x - s, y - s, x + s, y + s]
  })
  return { tubes, flecks }
}

describe('fixing rings on normal photos by finger-sized taps', () => {
  it('takes off any ring, rings a missed tube even touching a ringed one, rings apart two tubes found as one box, takes off every stray, never rings a tube twice, and undoes any of it', () => {
    const failures: string[] = []
    for (let seed = 0; seed < 40 && failures.length < 5; seed++)
      for (const { S, px } of views(seed)) {
        const r = random(1000 + seed)
        const { tubes: truth, flecks } = normal(seed, S)
        const missed = new Set(truth.map((_, i) => i).filter(() => r() < 0.25))
        // Sometimes two tubes side by side found as one box over both, as a coloured bridge between them makes.
        const cols = truth[5][1] === truth[0][1] ? 10 : 5
        const two = r() < 0.3 ? Math.floor(r() * (cols - 1)) : -1
        const both = (a: Box, b: Box): Box => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])]
        const found = [
          ...truth.filter((_, i) => !missed.has(i) && i !== two && i !== two + 1),
          ...(two < 0 ? [] : [both(truth[two], truth[two + 1])]),
          ...flecks,
        ].map((b) => asRegion(b, px))
        let tubes = found
        /** The tubes before each tap, for Undo. */
        const undo: Tube[][] = []
        const name = `seed ${seed}, ${S} px, photo ${Math.round(S * px)}`
        const fail = (why: string) => failures.push(`${name}: ${why}`)
        /** The true tube, or fleck, a ring sits on: the one its liquid's middle is on. */
        const sitsOn = (t: Tube) => [...truth, ...flecks].findIndex(([x0, y0, x1, y1]) => {
          const [x, y] = middle(t)
          return x0 * px <= x && x <= x1 * px && y0 * px <= y && y <= y1 * px
        })
        /** A tap at (x, y) and round it within SLIP, 90 points on the rim and a grid a tenth of SLIP apart: what each does while fixing, as one value if all agree. */
        const finger = (x: number, y: number) => {
          const round = Array.from({ length: 90 }, (_, k) => [SLIP * Math.cos((k * Math.PI) / 45), SLIP * Math.sin((k * Math.PI) / 45)])
          for (let i = -10; i <= 10; i++) for (let j = -10; j <= 10; j++) if (i * i + j * j <= 100) round.push([(i * SLIP) / 10, (j * SLIP) / 10])
          const does = new Set(round.map(([dx, dy]) => String(fixed(tubes, found, x + dx * px, y + dy * px, S * px, px))))
          return does.size === 1 ? [...does][0] : `unsure (${[...does]})`
        }
        /**
         * The spot on ring k's own pixels nearest its middle, half a CSS px apart, where a finger takes it off: the
         * middle, unless another of the finder's boxes is within a slip of it.
         */
        const onRing = (k: number): [number, number] => {
          const t = tubes[k]
          const [mx, my] = middle(t)
          const spots: [number, number][] = []
          for (let x = Math.floor(t.x0 / px); x <= t.x1 / px; x += 0.5) for (let y = Math.floor(t.y0 / px); y <= t.y1 / px; y += 0.5) if (isOn(t, x * px, y * px)) spots.push([x * px, y * px])
          spots.sort((a, b) => Math.hypot(a[0] - mx, a[1] - my) - Math.hypot(b[0] - mx, b[1] - my))
          return finger(mx, my) === String(k) ? [mx, my] : (spots.find(([x, y]) => finger(x, y) === String(k)) ?? [mx, my])
        }
        /** Taps (x, y) expecting `want`; then checks that only the tube meant changed, nothing taken off came back, and no tube has two rings. */
        const tap = (x: number, y: number, want: string, what: string) => {
          const does = finger(x, y)
          if (does !== want) return fail(`${what}: a finger there does ${does}`), false
          const before = tubes
          undo.push(tubes)
          tubes = fixTap(tubes, found, x, y, S * px, px) as Tube[]
          const k = want === 'add' ? -1 : Number(want)
          if (!before.every((t, j) => (j === k) !== tubes.includes(t))) return fail(`${what}: another ring changed`), false
          if (tubes.length !== before.length + (k < 0 ? 1 : -1)) return fail(`${what}: ${tubes.length} rings after ${before.length}`), false
          const on = tubes.map(sitsOn)
          if (on.some((i, j) => i >= 0 && on.indexOf(i) !== j)) return fail(`${what}: a tube has two rings`), false
          // An added ring reaches no other tube.
          const added = tubes.filter((t) => t.r !== undefined)
          if (added.some((a) => tubes.some((t) => t !== a && gap(t, a.cx, a.cy) < a.r! - 1e-6))) return fail(`${what}: an added ring reaches another tube`), false
          return true
        }
        // Random taps: rings off, missed tubes ringed, and Undo.
        for (let step = 0; step < 30; step++) {
          // Tubes with no ring of their own and no box over them: a box over two is taken off first.
          const bare = truth.flatMap(([x0, y0, x1, y1], i) => (tubes.some((t) => sitsOn(t) === i || isOn(t, ((x0 + x1) / 2) * px, ((y0 + y1) / 2) * px)) ? [] : [i]))
          const roll = r()
          let ok = true
          if (roll < 0.15 && undo.length) tubes = undo.pop()!
          else if (roll < 0.55 && tubes.length) {
            const k = Math.floor(r() * tubes.length)
            ok = tap(...onRing(k), String(k), `taking off ring ${k}`)
          } else if (bare.length) {
            const [x0, y0, x1, y1] = truth[bare[Math.floor(r() * bare.length)]]
            ok = tap(((x0 + x1) / 2 + (r() - 0.5) * 2) * px, ((y0 + y1) / 2 + (r() - 0.5) * 2) * px, 'add', `adding a ring at (${(x0 + x1) / 2}, ${(y0 + y1) / 2})`)
          }
          if (!ok) break
        }
        // Then to the end: every stray off, every tube ringed, once.
        for (let k = tubes.length - 1; k >= 0 && failures.length < 5; k--) {
          const i = sitsOn(tubes[k])
          if (i < 0 || i >= truth.length) tap(...onRing(k), String(k), `taking off stray ring ${k}`)
        }
        truth.forEach(([x0, y0, x1, y1], i) => {
          if (failures.length < 5 && !tubes.some((t) => sitsOn(t) === i)) tap(((x0 + x1) / 2) * px, ((y0 + y1) / 2) * px, 'add', `ringing tube ${i}`)
        })
        const on = tubes.map(sitsOn)
        if (failures.length < 5 && [...on].sort((a, b) => a - b).join() !== truth.map((_, i) => i).join()) fail(`ends with rings on ${on}`)
      }
    expect(failures.slice(0, 5)).toEqual([])
  }, 300_000)
})

/** A tube's liquid: a rectangle w by l CSS px round (cx, cy), turned by a. */
type Liquid = { cx: number; cy: number; w: number; l: number; a: number }
/** The point on the liquid at fractions (f, g) of the way across and along it. */
function spot(q: Liquid, f: number, g: number): [number, number] {
  const [u, v, c, s] = [(f - 0.5) * q.w, (g - 0.5) * q.l, Math.cos(q.a), Math.sin(q.a)]
  return [q.cx + u * c - v * s, q.cy + u * s + v * c]
}
/** The box round the liquid, or round the part of it from g0 to g1 of the way along. */
function around(q: Liquid, g0 = 0, g1 = 1): Box {
  const corners = [spot(q, 0, g0), spot(q, 1, g0), spot(q, 0, g1), spot(q, 1, g1)]
  return [Math.min(...corners.map((p) => p[0])), Math.min(...corners.map((p) => p[1])), Math.max(...corners.map((p) => p[0])), Math.max(...corners.map((p) => p[1]))]
}

/**
 * A rack for one seed: 4 to 10 tubes in a row, sometimes tilted, each liquid turned with the row; from 4 to 24
 * px wide, one of them 60 to 120 px tall, often with a small one 1 to 5 px from it; others 1 to 20 px apart.
 * And what the finder made of it: a box round each liquid, but some tubes missed, some found only at the top,
 * sometimes two side by side found as one box, and flecks on the paper.
 */
function rack(seed: number): { liquid: Liquid[]; boxes: Box[] } {
  const r = random(seed)
  const between = (a: number, b: number) => a + (b - a) * r()
  const n = Math.floor(between(4, 11))
  const a = r() < 0.4 ? between(-0.25, 0.25) : 0
  const tall = Math.floor(r() * n)
  const small = r() < 0.6 ? tall + (tall + 1 < n ? 1 : -1) : -1
  const liquid: Liquid[] = []
  for (let i = 0, along = 20; i < n; i++) {
    const w = i === small || r() < 0.3 ? between(4, 8) : between(8, 24)
    const l = i === tall ? between(60, 120) : w * between(1, 4)
    if (i) along += liquid[i - 1].w / 2 + (i === small || i - 1 === small ? between(1, 5) : between(1, 20)) + w / 2
    liquid.push({ cx: along * Math.cos(a), cy: 150 + along * Math.sin(a), w, l, a })
  }
  const boxes = liquid.flatMap((q) => (r() < 0.15 ? [] : r() < 0.15 ? [around(q, 0, 0.4)] : [around(q)]))
  if (r() < 0.3 && boxes.length > 1) {
    const i = Math.floor(r() * (boxes.length - 1))
    const [p, q] = [boxes[i], boxes[i + 1]]
    boxes.splice(i, 2, [Math.min(p[0], q[0]), Math.min(p[1], q[1]), Math.max(p[2], q[2]), Math.max(p[3], q[3])])
  }
  for (let k = Math.floor(between(0, 3)); k > 0; k--) {
    const [x, y, s] = [between(0, liquid[n - 1].cx), between(60, 240), between(0.5, 3)]
    boxes.push([x - s, y - s, x + s, y + s])
  }
  return { liquid, boxes }
}

/** How many racks the ownership test taps: OWNERSHIP_SEEDS for a wide run, else 40. */
const RACKS = Number(process.env.OWNERSHIP_SEEDS) || 40

describe('who owns a tap, through taps that take rings off, add them, add them back and Undo', () => {
  it("means inside one of the finder's boxes only its ring or a ring centred in it, else nothing or a new ring there; in two boxes nothing; off every box a ring only on it or within its drawn ring", () => {
    const failures: string[] = []
    let taps = 0
    for (let seed = 0; seed < RACKS && failures.length < 5; seed++)
      for (const { S, px } of views(seed)) {
        const r = random(2000 + seed)
        const { liquid, boxes } = rack(seed)
        const width = S * px
        const found = boxes.map((b) => asRegion(b, px))
        let tubes = found
        const undo: Tube[][] = []
        const name = `seed ${seed}, ${S} px, photo ${Math.round(width)}`
        /**
         * Whether a tap at (x, y) may do `does` at `stage`: mean tube k (its index), add a ring (`add`), or nothing
         * (why); if not, why, as a failure. Judged by who owns the tap only, never by what a ring covers.
         */
        const allowed = (stage: string, does: number | string, x: number, y: number) => {
          taps++
          const own = owners(found, x, y)
          const k = typeof does === 'number' ? does : -1
          const why =
            own.length > 1
              ? (k >= 0 || does === 'add') && `in ${own.length} boxes`
              : own.length === 1
                ? k >= 0 && !owned(own[0], tubes[k]) && "in a box that isn't its own"
                : k >= 0 && !isOn(tubes[k], x, y) && within(pastRing(tubes[k], x, y, width, px)) === 'out' && 'off every box, outside its drawn ring'
          if (!why) return true
          failures.push(`${name}: ${stage} ${does} at (${(x / px).toFixed(2)}, ${(y / px).toFixed(2)}), ${why}`)
          return false
        }
        const onLiquid = (): [number, number] => {
          const [x, y] = spot(liquid[Math.floor(r() * liquid.length)], r(), r())
          return [x * px, y * px]
        }
        /** A spot in one of the finder's boxes, or up to 2 px round it. */
        const onBox = (): [number, number] => {
          const b = found[Math.floor(r() * found.length)]
          return [b.x0 - 2 * px + (b.x1 - b.x0 + 4 * px) * r(), b.y0 - 2 * px + (b.y1 - b.y0 + 4 * px) * r()]
        }
        steps: for (let step = 0; step < 20; step++) {
          const roll = r()
          if (roll < 0.15 && undo.length) tubes = undo.pop()!
          else if (roll < 0.3) {
            // A disc dropped on liquid as big as it likes, over whatever is there: the rule must hold whatever
            // the rings are, not only for those fixTap cuts back clear of the others.
            const [x, y] = onLiquid()
            undo.push(tubes)
            tubes = [...tubes, { x0: x, y0: y, x1: x, y1: y, cx: x, cy: y, r: (2 + 13 * r()) * px }]
          } else {
            // A tap inside a ring as drawn, to take it off; in a box whose ring is off, to ring it again; or on
            // any tube's liquid.
            let [x, y] = onLiquid()
            const off = found.filter((f) => !tubes.includes(f))
            if (roll < 0.55 && tubes.length) {
              const e = ringShape(tubes[Math.floor(r() * tubes.length)], width)
              const [t, d] = [r() * 2 * Math.PI, Math.sqrt(r())]
              ;[x, y] = [e.cx + (e.rx + (RING_STROKE_PX / 2) * px) * d * Math.cos(t), e.cy + (e.ry + (RING_STROKE_PX / 2) * px) * d * Math.sin(t)]
            } else if (roll < 0.75 && off.length) [x, y] = middle(off[Math.floor(r() * off.length)])
            const does = fixed(tubes, found, x, y, width, px)
            if (!allowed('fixing', does, x, y)) break steps
            if (typeof does === 'string' && does !== 'add') continue
            undo.push(tubes)
            tubes = fixTap(tubes, found, x, y, width, px) as Tube[]
          }
          for (let probe = 0; probe < 40; probe++) {
            const [x, y] = probe % 2 ? onLiquid() : onBox()
            const out = labelTap(tubes, found, [], x, y, width, px)
            if (!allowed('labelling', typeof out === 'string' ? out : out[0], x, y) || !allowed('fixing', fixed(tubes, found, x, y, width, px), x, y)) break steps
          }
        }
      }
    if (process.env.OWNERSHIP_SEEDS) console.log(`ownership: ${RACKS} racks, ${taps} taps checked`)
    expect(failures.slice(0, 5)).toEqual([])
  }, 600_000)
})

describe('a tap zoomed in, at the same point of the photo', () => {
  it('means the same tube at fit and zoomed in whenever both take it, adds the same ring wherever both add one, is on two tubes at both or neither, and adds a ring zoomed in wherever it adds one at fit', () => {
    const failures: string[] = []
    /** How often each pair of answers, at fit and zoomed in, came up: every kind the rule allows should. */
    const seen = new Map<string, number>()
    const kind = (a: number | string) => (typeof a === 'number' ? 'tube' : a)
    for (let c = 0; c < 48 && failures.length < 5; c++)
      for (const { S, px } of views(c)) {
        const r = random(3000 + c)
        const width = S * px
        const found = (c % 2 ? rack(c).boxes : layout(c, S)).map((b) => asRegion(b, px))
        const tubes = c % 3 ? fiddled(found, 4000 + c, width, px) : found
        const zoomPx = px / ZOOM
        const all = [...tubes, ...found]
        const [x0, x1] = [Math.min(...all.map((q) => q.x0)) - 30 * px, Math.max(...all.map((q) => q.x1)) + 30 * px]
        const [y0, y1] = [Math.min(...all.map((q) => q.y0)) - 30 * px, Math.max(...all.map((q) => q.y1)) + 30 * px]
        for (let n = 0; n < 400; n++) {
          // Anywhere round the tubes, or near a ring's line, where its width on the photo differs with the zoom.
          let [x, y] = [x0 + r() * (x1 - x0), y0 + r() * (y1 - y0)]
          if (n % 2) {
            const e = ringShape(tubes[Math.floor(r() * tubes.length)], width)
            const [t, d] = [r() * 2 * Math.PI, (r() * 8 - 3) * px]
            ;[x, y] = [e.cx + (e.rx + d) * Math.cos(t), e.cy + (e.ry + d) * Math.sin(t)]
          }
          const [a, b] = [tubeAt(tubes, found, x, y, width, px), tubeAt(tubes, found, x, y, width, zoomPx)]
          seen.set(`${kind(a)} ${kind(b)}`, (seen.get(`${kind(a)} ${kind(b)}`) ?? 0) + 1)
          const at = `case ${c}, ${S} px, at (${(x / px).toFixed(2)}, ${(y / px).toFixed(2)}) CSS px`
          if (typeof a === 'number' && typeof b === 'number' && a !== b) failures.push(`${at}: tube ${a} at fit, ${b} zoomed in`)
          if ((a === 'two') !== (b === 'two')) failures.push(`${at}: ${a} at fit, ${b} zoomed in`)
          if (a === 'far' && b !== 'far') failures.push(`${at}: a new ring at fit, ${b} zoomed in`)
          // What fixing and labelling do, where both views take the tap: the same, an added ring the same size.
          const [fa, fb] = [fixTap(tubes, found, x, y, width, px), fixTap(tubes, found, x, y, width, zoomPx)]
          if (typeof fa !== 'string' && typeof fb !== 'string' && fa.length === fb.length && JSON.stringify(fa) !== JSON.stringify(fb)) failures.push(`${at}: fixing gives other rings zoomed in`)
          const [la, lb] = [labelTap(tubes, found, [], x, y, width, px), labelTap(tubes, found, [], x, y, width, zoomPx)]
          if (typeof la !== 'string' && typeof lb !== 'string' && la.join() !== lb.join()) failures.push(`${at}: labels ${la} at fit, ${lb} zoomed in`)
          if (failures.length >= 5) break
        }
      }
    expect(failures.slice(0, 5)).toEqual([])
    // Not a test of nothing: taps both views take, and each way a tap at fit can be refused or add a ring zoomed in.
    for (const pair of ['tube tube', 'two two', 'far far', 'between tube', 'tube far', 'tube between']) expect(seen.get(pair), pair).toBeGreaterThan(20)
  }, 300_000)

  it('adds a ring the same size on the photo whatever the zoom it was added at', () => {
    // A row of tubes with one missed: a tap on it, at fit and at each zoom, adds the same disc.
    const px = 1400 / 390
    const found = [40, 60, 100, 140].map((x) => asRegion([x - 5, 80, x + 5, 120], px))
    const tubes = found.filter((_, i) => i !== 1)
    const added = [1, ZOOM, 3].map((z) => fixTap(tubes, found, 60 * px, 100 * px, 1400, px / z) as Tube[])
    for (const after of added) expect(after.slice(0, -1)).toEqual(tubes)
    expect(added[0].at(-1)!.r).toBeGreaterThan(0)
    expect(added.map((after) => after.at(-1))).toEqual(added.map(() => added[0].at(-1)))
    // And on bare paper, sized by the median ring and cut back clear of every other.
    const paper = [1, ZOOM, 3].map((z) => (fixTap(tubes, found, 200 * px, 100 * px, 1400, px / z) as Tube[]).at(-1))
    expect(paper).toEqual(paper.map(() => paper[0]))
  })
})
