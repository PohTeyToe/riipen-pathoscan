import { describe, expect, it } from 'vitest'
import type { Region } from '../lib/find'
import { fixTap, RING_STROKE_PX, ringShape, tubeAt, tubesOf, type Tube } from './reader'

// Every tap over seeded layouts, at both stages, judged by this file's own geometry, never the reader's: a tube
// is its found box, or an added ring's disc, and its ring is the ellipse the screen draws round it
// (reader.ringShape) with its line. Layouts are drawn in CSS pixels and scaled to the photo.

/** The rule's promises of distance, in CSS pixels: a fingertip's slip, and how far past its ring a tap labels a tube. */
const SLIP = 2
const LABEL_REACH = 8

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

/** Is (x, y) on the tube? */
const isOn = ({ region: r }: Tube, x: number, y: number) => (r.r === undefined ? r.x0 <= x && x <= r.x1 && r.y0 <= y && y <= r.y1 : (x - r.cx) ** 2 + (y - r.cy) ** 2 <= r.r ** 2)
/** How far (x, y) is from the tube's edge, 0 on it. */
function gap({ region: r }: Tube, x: number, y: number) {
  if (r.r !== undefined) return Math.max(0, Math.sqrt((x - r.cx) ** 2 + (y - r.cy) ** 2) - r.r)
  const dx = x < r.x0 ? r.x0 - x : x > r.x1 ? x - r.x1 : 0
  const dy = y < r.y0 ? r.y0 - y : y > r.y1 ? y - r.y1 : 0
  return Math.sqrt(dx * dx + dy * dy)
}
/**
 * How far (x, y) is outside the ellipse of the tube's ring as drawn on a photo `width` px wide, in CSS px: 0
 * inside. Measured to 256 points round it, then to the nearest finer, by golden sections.
 */
function pastRing({ region }: Tube, x: number, y: number, width: number, px: number) {
  const e = ringShape(region, width)
  const [u, v] = [x - e.cx, y - e.cy]
  if ((u / e.rx) ** 2 + (v / e.ry) ** 2 <= 1) return 0
  // No nearer than the box round the ellipse: far taps stop here.
  const least = Math.max(Math.abs(u) - e.rx, Math.abs(v) - e.ry) / px
  if (least > RING_STROKE_PX / 2 + LABEL_REACH + 1) return least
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
/** Whether a tap `gap` CSS px outside a ring's ellipse is within its line, or `reach` past it: `in` or `out` by more than a hundredth of a px, else `edge`. */
const within = (gap: number, reach = 0) => (gap < RING_STROKE_PX / 2 + reach - 0.01 ? 'in' : gap > RING_STROKE_PX / 2 + reach + 0.01 ? 'out' : 'edge')
/** Where a tube's liquid is: its box's middle, or its disc's centre. */
const middle = ({ region: r }: Tube): [number, number] => (r.r === undefined ? [(r.x0 + r.x1) / 2, (r.y0 + r.y1) / 2] : [r.cx, r.cy])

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
function fixed(tubes: Tube[], x: number, y: number, width: number, px: number) {
  const after = fixTap(tubes, x, y, width, px)
  if (typeof after === 'string') return after
  const k = tubes.findIndex((t) => !after.includes(t))
  return k < 0 ? 'add' : k
}

/** Every broken promise at one tap, as text. */
function broken(tubes: Tube[], x: number, y: number, width: number, px: number, fix: number | string, label: number | string): string[] {
  if (label === 'add') label = 'far'
  const out: string[] = []
  const on = tubes.flatMap((t, k) => (isOn(t, x, y) ? [k] : []))
  const d = tubes.map((t) => gap(t, x, y) / px)
  // On two tubes: neither, at either stage. On one: that tube while fixing; while labelling it, if ringed.
  if (on.length > 1 && (typeof fix === 'number' || typeof label === 'number')) out.push(`on tubes ${on}, fix ${fix}, label ${label}`)
  if (on.length === 1) {
    const [k] = on
    if (fix !== k) out.push(`on tube ${k} alone, fix ${fix}`)
    if (label !== (tubes[k].ring ? k : 'off')) out.push(`on tube ${k} alone, ${tubes[k].ring ? 'ringed' : 'not ringed'}, label ${label}`)
  }
  if (!on.length) {
    // Off every tube: a tube only within its ring (while labelling, or LABEL_REACH past it), a new ring only
    // within none, and the same tube at both stages.
    const gaps = tubes.map((t) => pastRing(t, x, y, width, px))
    const [ring, reach] = [gaps.map((g) => within(g)), gaps.map((g) => within(g, LABEL_REACH))]
    if (typeof fix === 'number' && ring[fix] === 'out') out.push(`fix ${fix} outside its ring`)
    if (typeof label === 'number' && reach[label] === 'out') out.push(`label ${label} past its ring's reach`)
    if (fix === 'add' && ring.some((r) => r === 'in')) out.push(`adds a ring within ring ${ring.indexOf('in')}`)
    if (fix !== 'add' && ring.every((r) => r === 'out')) out.push(`fix ${fix} within no ring`)
    if (label === 'far' && tubes.some((t, k) => t.ring && reach[k] === 'in')) out.push(`label far within a ring's reach`)
    if (typeof fix === 'number' && label !== (tubes[fix].ring ? fix : 'off')) out.push(`fix ${fix} but label ${label}`)
    // Within the ring of the tube clearly nearest, more than a slip nearer than any other: that tube. While
    // labelling, within its reach, of the ringed tubes, with no unringed tube as near.
    const [a, b] = tubes.map((_, k) => k).sort((p, q) => d[p] - d[q])
    if (ring[a] === 'in' && (b === undefined || d[b] - d[a] > SLIP + 0.01) && fix !== a) out.push(`fix ${fix}, not ${a} from ${d[a]} px`)
    const [i, j] = tubes.flatMap((t, k) => (t.ring ? [k] : [])).sort((p, q) => d[p] - d[q])
    if (i !== undefined && reach[i] === 'in' && (j === undefined || d[j] - d[i] > SLIP + 0.01) && tubes.every((t, k) => t.ring || d[k] > d[i] + 0.01) && label !== i)
      out.push(`label ${label}, not ${i} from ${d[i]} px`)
  }
  return out
}

/**
 * Taps on a grid one CSS px apart (from a seeded offset) over the tubes and 30 px round them, at both stages.
 * Every promise at each tap, and a slip: no two taps within SLIP of each other mean two different tubes unless
 * each is on its own tube.
 */
function sweep(name: string, tubes: Tube[], width: number, px: number, offset: number, failures: string[]) {
  const all = tubes.map((t) => t.region)
  const [x0, x1] = [Math.min(...all.map((r) => r.x0)) / px - 30 + offset, Math.max(...all.map((r) => r.x1)) / px + 30]
  const [y0, y1] = [Math.min(...all.map((r) => r.y0)) / px - 30 + offset, Math.max(...all.map((r) => r.y1)) / px + 30]
  const [nx, ny] = [Math.ceil(x1 - x0), Math.ceil(y1 - y0)]
  const grid = { fix: new Array<number | string>(nx * ny), label: new Array<number | string>(nx * ny) }
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++) {
      const [x, y] = [(x0 + i) * px, (y0 + j) * px]
      // The tube the rule means; fixTap and labelTap act on it, (the sequences below tap through them).
      const [f, l] = [tubeAt(tubes, x, y, width, px, 'fix'), tubeAt(tubes, x, y, width, px, 'label')].map((k) => (k === 'far' ? 'add' : k))
      ;[grid.fix[j * nx + i], grid.label[j * nx + i]] = [f, l]
      const why = broken(tubes, x, y, width, px, f, l)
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
  for (const stage of ['fix', 'label'] as const)
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++)
        for (const [di, dj] of steps) {
          const [a, b] = [grid[stage][j * nx + i], grid[stage][(j + dj) * nx + i + di]]
          if (i + di >= nx || j + dj < 0 || j + dj >= ny || typeof a !== 'number' || typeof b !== 'number' || a === b) continue
          const [p, q] = [
            [(x0 + i) * px, (y0 + j) * px],
            [(x0 + i + di) * px, (y0 + j + dj) * px],
          ]
          if (!isOn(tubes[a], p[0], p[1]) || !isOn(tubes[b], q[0], q[1]))
            return failures.push(`${name}, ${stage}: (${x0 + i}, ${y0 + j}) means ${a} and (${x0 + i + di}, ${y0 + j + dj}) means ${b}`)
        }
}

/** Some tubes' rings taken off, and a ring or two added where a tap adds one. */
function fiddled(tubes: Tube[], seed: number, width: number, px: number) {
  const r = random(seed)
  let out = tubes.map((t) => (r() < 0.3 ? { ...t, ring: false } : t))
  const all = tubes.map((t) => t.region)
  for (let tries = 0, added = 0; tries < 40 && added < 2; tries++) {
    const x = Math.min(...all.map((q) => q.x0)) + r() * (Math.max(...all.map((q) => q.x1)) - Math.min(...all.map((q) => q.x0)))
    const y = Math.min(...all.map((q) => q.y0)) - 20 * px + r() * (Math.max(...all.map((q) => q.y1)) - Math.min(...all.map((q) => q.y0)) + 40 * px)
    if (fixed(out, x, y, width, px) === 'add') (out = fixTap(out, x, y, width, px) as Tube[]), added++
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

describe('a tap at either stage, over seeded layouts and odd ones, at 360 to 960 px on 960 and 1400 px photos', () => {
  it('means the tube it is on, never two, a tube only within its ring, a new ring only within none, the same tube at both stages, and no other tube a slip away', () => {
    const failures: string[] = []
    const cases: [string, (S: number) => Box[]][] = [...odd.map(([n, b]): [string, (S: number) => Box[]] => [n, () => b]), ...Array.from({ length: 24 }, (_, i): [string, (S: number) => Box[]] => [`seed ${i}`, (S) => layout(i, S)])]
    for (const [c, [name, boxes]] of cases.entries())
      for (const [v, { S, px }] of someViews(c).entries()) {
        const found = tubesOf(boxes(S).map((b) => asRegion(b, px)))
        sweep(`${name}, ${S} px, photo ${Math.round(S * px)}`, found, S * px, px, ((c + v) * 0.37) % 1, failures)
        if (c % 2) sweep(`${name}, ${S} px, photo ${Math.round(S * px)}, some rings off or added`, fiddled(found, 100 * c + v, S * px, px), S * px, px, ((c + v) * 0.61) % 1, failures)
        if (failures.length >= 5) break
      }
    expect(failures.slice(0, 5)).toEqual([])
  }, 300_000)
})

/**
 * A normal photo for one seed: ten tubes in a row or two rows of five, sometimes tilted, as wide as the screen
 * `S` allows, from half the spacing wide to touching; and the paper's flecks the finder may ring, clear of them.
 */
function normal(seed: number, S: number): { tubes: Box[]; flecks: Box[] } {
  const r = random(seed)
  const between = (a: number, b: number) => a + (b - a) * r()
  const two = r() < 0.5
  const cols = two ? 5 : 10
  const pitch = (S - 40) / cols
  const w = Math.max(15, pitch * between(0.5, 1))
  const h = w * between(1, 2.5)
  const tilt = r() < 0.3 ? between(-0.2, 0.2) : 0
  const tubes = Array.from({ length: 10 }, (_, i): Box => {
    const [c, row] = [i % cols, Math.floor(i / cols)]
    const x = 20 + pitch * (c + 0.5)
    const y = 80 + pitch * c * Math.sin(tilt) + row * (h + 20)
    return [x - w / 2, y - h / 2, x + w / 2, y + h / 2]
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
  it('takes off any ring and puts it back, adds a missed tube even touching a ringed one, rings apart two tubes found as one box, takes off every stray, and never rings a tube twice', () => {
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
        let tubes = tubesOf(found)
        const ownBoxes = tubes.flatMap((t) => (t.keep ? [t.region] : []))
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
          const does = new Set(round.map(([dx, dy]) => String(fixed(tubes, x + dx * px, y + dy * px, S * px, px))))
          return does.size === 1 ? [...does][0] : `unsure (${[...does]})`
        }
        /** Taps (x, y) expecting `want`; then checks that only the tube meant changed and no tube has two rings. */
        const tap = (x: number, y: number, want: string, what: string) => {
          const does = finger(x, y)
          if (does !== want) return fail(`${what}: a finger there does ${does}`), false
          const before = tubes
          tubes = fixTap(tubes, x, y, S * px, px) as Tube[]
          const k = want === 'add' ? -1 : Number(want)
          const kept = before.filter((_, j) => j !== k)
          if (!kept.every((t) => tubes.includes(t))) return fail(`${what}: another ring changed`), false
          // A found tube one tube wide keeps its own box for the life of the photo.
          if (!ownBoxes.every((f) => tubes.some((t) => t.region === f))) return fail(`${what}: a found tube lost its box`), false
          const on = tubes.filter((t) => t.ring).map(sitsOn)
          if (on.some((i, j) => i >= 0 && on.indexOf(i) !== j)) return fail(`${what}: a tube has two rings`), false
          // An added ring reaches no other tube.
          const added = tubes.filter((t) => t.region.r !== undefined)
          if (added.some((a) => tubes.some((t) => t !== a && gap(t, a.region.cx, a.region.cy) < a.region.r! - 1e-6))) return fail(`${what}: an added ring reaches another tube`), false
          return true
        }
        // Random taps: off and back on, and adds of missed tubes.
        for (let step = 0; step < 30; step++) {
          const ringed = tubes.flatMap((t, k) => (t.ring ? [k] : []))
          const off = tubes.flatMap((t, k) => (t.ring ? [] : [k]))
          // Tubes with no ring of their own and no box over them: a box over two is taken off first.
          const bare = truth.flatMap(([x0, y0, x1, y1], i) => (tubes.some((t) => sitsOn(t) === i || isOn(t, ((x0 + x1) / 2) * px, ((y0 + y1) / 2) * px)) ? [] : [i]))
          const pick = <T,>(xs: T[]) => xs[Math.floor(r() * xs.length)]
          const roll = r()
          let ok = true
          if (roll < 0.4 && ringed.length) {
            const k = pick(ringed)
            ok = tap(...middle(tubes[k]), String(k), `taking off ring ${k}`)
          } else if (roll < 0.7 && off.length) {
            const k = pick(off)
            ok = tap(...middle(tubes[k]), String(k), `putting back ring ${k}`)
          } else if (bare.length) {
            const [x0, y0, x1, y1] = truth[pick(bare)]
            ok = tap((((x0 + x1) / 2) + (r() - 0.5) * 2) * px, (((y0 + y1) / 2) + (r() - 0.5) * 2) * px, 'add', `adding a ring at (${(x0 + x1) / 2}, ${(y0 + y1) / 2})`)
          }
          if (!ok) break
        }
        // Then to the end: every stray off, every tube ringed, once.
        for (let k = tubes.length - 1; k >= 0 && failures.length < 5; k--) {
          const i = sitsOn(tubes[k])
          const stray = i < 0 || i >= truth.length
          if (tubes[k].ring === stray) tap(...middle(tubes[k]), String(k), `${stray ? 'taking off' : 'putting back'} ring ${k}`)
        }
        truth.forEach(([x0, y0, x1, y1], i) => {
          if (!tubes.some((t) => t.ring && sitsOn(t) === i)) tap(((x0 + x1) / 2) * px, ((y0 + y1) / 2) * px, 'add', `ringing tube ${i}`)
        })
        const on = tubes.filter((t) => t.ring).map(sitsOn)
        if (failures.length < 5 && [...on].sort((a, b) => a - b).join() !== truth.map((_, i) => i).join()) fail(`ends with rings on ${on}`)
      }
    expect(failures.slice(0, 5)).toEqual([])
  }, 300_000)
})
