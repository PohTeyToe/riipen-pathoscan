import { describe, expect, it } from 'vitest'
import type { Region } from '../lib/find'
import type { RunRead, TubeRead } from '../lib/readers'
import { liquidCentre, makeRun, photograph, render, type Img, type Role } from '../lib/synth'
import { sclerotinia } from './assays/sclerotinia'
import { findRings, fixTap, flip, LABELS, labelTap, readTubes, RING_STROKE_PX, ringShape, ROLES, tapInOrder, tubeAt, tubesOf, type Tube } from './reader'
import { newRun, tally, tapsDecided, treatAtFor, type Run, type Tap } from './run'

describe('labelling by taps in order', () => {
  const tapAll = (taps: number[]) => taps.reduce<number[]>((order, i) => tapInOrder(order, i), [])
  it('gives each tapped ring the next label: +, −, then samples 1 to 8', () => {
    expect(LABELS).toEqual(['+', '−', '1', '2', '3', '4', '5', '6', '7', '8'])
    expect(ROLES).toEqual(['pc', 'nc', 'sample', 'sample', 'sample', 'sample', 'sample', 'sample', 'sample', 'sample'])
    // Any layout: the order of the taps is the only thing that names a tube.
    expect(tapAll([7, 2, 9, 0, 1, 3, 4, 5, 6, 8])).toEqual([7, 2, 9, 0, 1, 3, 4, 5, 6, 8])
  })
  it('undoes a label and every label after it when its ring is tapped again', () => {
    expect(tapAll([4, 5, 6, 7])).toEqual([4, 5, 6, 7])
    expect(tapAll([4, 5, 6, 7, 5])).toEqual([4])
    expect(tapAll([4, 5, 6, 7, 7])).toEqual([4, 5, 6])
    expect(tapAll([4, 5, 4])).toEqual([])
    expect(tapAll([4, 5, 6, 5, 6, 5])).toEqual([4, 6, 5])
  })
  it('stops at ten labels, but a labelled ring still undoes', () => {
    const all = tapAll([0, 1, 2, 3, 4, 5, 6, 7, 8, 9])
    expect(tapInOrder(all, 10)).toEqual(all)
    expect(tapInOrder(all, 9)).toHaveLength(9)
  })
})

/** A photo as the app saves it, 1400 px wide, on a 360 px phone: about 3.9 photo pixels to a CSS pixel. */
const W = 1400
const P = W / 360
/** A tube's found box from (x0, y0) to (x1, y1) in CSS pixels, its liquid's centre at (cx, cy), at `p` photo pixels to a CSS pixel. */
const tube = (x0: number, y0: number, x1: number, y1: number, cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, p = P): Region => ({
  x0: x0 * p,
  y0: y0 * p,
  x1: x1 * p,
  y1: y1 * p,
  cx: cx * p,
  cy: cy * p,
})
/** What a tap at (x, y) CSS px means while fixing rings and while labelling, on a `w` px photo (360 CSS px wide unless said): a tube's index, or why none. */
const means = (tubes: Tube[], x: number, y: number, p = P, w = 360 * p) => [tubeAt(tubes, x * p, y * p, w, p, 'fix'), tubeAt(tubes, x * p, y * p, w, p, 'label')]
/** The tubes after a tap while fixing, at (x, y) CSS px. */
const fix = (tubes: Tube[], x: number, y: number, p = P) => fixTap(tubes, x * p, y * p, 360 * p, p) as Tube[]
const rings = (tubes: Tube[]) => tubes.filter((t) => t.ring).length

describe('what a tap means, at both stages (the cases each review round found)', () => {
  it("1: a tap on the end of a tall oval ring's line means its tube while labelling, as it does while fixing", () => {
    // Liquid 20 x 50 CSS px, its neighbours well apart. The ring drawn round it ends 28.3 px below its middle,
    // its line 1.5 px further.
    const tubes = tubesOf([90, 160, 230, 300].map((x) => tube(x, 75, x + 20, 125)))
    const e = ringShape(tubes[0].region, W)
    for (const y of [100 + 28.55, (e.cy + e.ry) / P + RING_STROKE_PX / 2 - 0.05]) expect(means(tubes, 100, y)).toEqual([0, 0])
  })
  it.each([360, 390, 430])('1: a tap anywhere on a drawn ring takes it off, never adds one, on a %i px phone', (screen) => {
    // A tall oval's end, and a small tube whose ring is drawn at a label's size, well past its box plus 5 px.
    const p = W / screen
    const tubes = tubesOf([tube(30, 75, 50, 125, 40, 100, p), tube(150, 97, 154, 101, 152, 99, p), ...[250, 330].map((x) => tube(x, 75, x + 20, 125, x + 10, 100, p))])
    for (const k of [0, 1]) {
      const e = ringShape(tubes[k].region, W)
      const line = RING_STROKE_PX / 2
      const [cx, cy, rx, ry] = [e.cx / p, e.cy / p, e.rx / p, e.ry / p]
      if (k) expect(rx + line).toBeGreaterThan(2 + 5)
      // On the line's outer edge at the ends of both axes, and between them: that tube, and its ring comes off.
      for (const [x, y] of [
        [cx, cy + ry + line - 0.01],
        [cx + rx + line - 0.01, cy],
        [cx + (rx + line - 0.01) * Math.SQRT1_2, cy - (ry + line - 0.01) * Math.SQRT1_2 * (k ? 1 : 0)],
      ]) {
        expect([screen, k, x, y, ...means(tubes, x, y, p, W)]).toEqual([screen, k, x, y, k, k])
        expect(fixTap(tubes, x * p, y * p, W, p)).toEqual(flip(tubes, k))
      }
      // Just past the line: a new ring.
      expect(fixTap(tubes, cx * p, (cy + ry + line + 0.01) * p, W, p)).toHaveLength(tubes.length + 1)
    }
    // The tap a review found adding an eleventh ring on a 430 px phone, on the line below the oval.
    if (screen === 430) expect(fixTap(tubes, 40 * p, 130.2091 * p, W, p)).toEqual(flip(tubes, 0))
  })
  it('2: a tap on a tube never means the small tube beside it, at either stage', () => {
    const tubes = tubesOf([tube(20, 75, 50, 125, 43, 100), tube(54, 97, 60, 103), ...[130, 210, 290].map((x) => tube(x - 3, 97, x + 3, 103))])
    expect(means(tubes, 49.8, 103)).toEqual([0, 0])
    expect(fix(tubes, 49.8, 103)).toEqual(flip(tubes, 0))
    expect(labelTap(tubes, [], 49.8 * P, 103 * P, W, P)).toEqual([0])
  })
  it('3: a ring taken off a tube in a close pair comes back on the same tube, and no other ring changes', () => {
    // Ten liquids 12 px across on a 1400 px photo, the first two 23 px apart.
    const xs = [100, 123, 250, 380, 510, 640, 770, 900, 1030, 1160]
    const img: Img = { width: 1400, height: 588, data: new Uint8ClampedArray(1400 * 588 * 4) }
    for (let y = 0; y < img.height; y++)
      for (let x = 0; x < img.width; x++)
        img.data.set(xs.some((cx) => Math.hypot(x + 0.5 - cx, y + 0.5 - 294) <= 6) ? [215, 95, 125, 255] : [242, 240, 235, 255], (y * img.width + x) * 4)
    const tubes = tubesOf(findRings(img))
    expect(tubes).toHaveLength(10)
    const px = img.width / 360
    const off = fixTap(tubes, 123, 294, img.width, px) as Tube[]
    expect(off).toEqual(flip(tubes, 1))
    expect(fixTap(off, 123, 294, img.width, px)).toEqual(tubes)
  })
  it("4: a tube's ring put back keeps the tube's own box, so a tap anywhere on it means that tube", () => {
    // Two rows of five; the first tube's ring off, back on with a tap near its top, off with a tap near its bottom.
    const { img } = photograph(makeRun(0), '2x5')
    const px = img.width / 360
    const tubes = tubesOf(findRings(img))
    const r = tubes[0].region
    const taps = [
      [(r.x0 + r.x1) / 2, (r.y0 + r.y1) / 2],
      [(r.x0 + r.x1) / 2, r.y0 + 2 * px],
      [(r.x0 + r.x1) / 2, r.y1 - 2 * px],
    ]
    const after = taps.reduce<Tube[][]>((all, [x, y]) => [...all, fixTap(all[all.length - 1], x, y, img.width, px) as Tube[]], [tubes])
    expect(after.map(rings)).toEqual([10, 9, 10, 9])
    expect(after[2]).toEqual(tubes)
    expect(after[3]).toEqual(flip(tubes, 0))
  })
  it('4: a tap on a tube whose ring was put back means that tube, never the close one beside it', () => {
    const tubes = tubesOf([tube(30, 30, 50, 130), tube(53, 30, 73, 130), ...[150, 230, 310].map((x) => tube(x, 30, x + 20, 130))])
    const back = fix(fix(tubes, 40, 80), 40, 120)
    expect(back).toEqual(tubes)
    expect(means(back, 49, 80)).toEqual([0, 0])
  })
  it.each([1400, 960])('5: a tap halfway between two tubes means neither, on a %i px photo', (w) => {
    const p = w / 360
    const tubes = tubesOf([tube(20, 75, 50, 125, 43, 100, p), tube(54, 97, 60, 103, 57, 100, p), ...[130, 210, 290].map((x) => tube(x - 3, 97, x + 3, 103, x, 100, p))])
    expect(means(tubes, 52, 100, p)).toEqual(['between', 'between'])
    expect(fixTap(tubes, 52 * p, 100 * p, w, p)).toBe('between')
    // Within a slip of halfway, still neither; past it, the nearer tube.
    expect(means(tubes, 52.9, 100, p)).toEqual(['between', 'between'])
    expect(means(tubes, 51.1, 100, p)).toEqual(['between', 'between'])
    expect(means(tubes, 50.9, 100, p)).toEqual([0, 0])
    expect(means(tubes, 53.1, 100, p)).toEqual([1, 1])
  })
  it('6: one big blob near the row changes nothing about a tap beside a tube at the other end', () => {
    // Ten tubes 6 px wide, 20 px apart; a 70 x 70 blob 4 px past the last.
    const row = Array.from({ length: 10 }, (_, i) => tube(20 + 20 * i, 85, 26 + 20 * i, 115))
    for (const found of [row, [...row, tube(210, 65, 280, 135)]]) expect(means(tubesOf(found), 16, 100)).toEqual([0, 0])
  })
  it.each([360, 430])('7: a tap 2 px beside any tube of two rows of five means that tube, on a %i px phone', (screen) => {
    const { img } = photograph(makeRun(0), '2x5')
    const px = img.width / screen
    const tubes = tubesOf(findRings(img))
    expect(tubes).toHaveLength(10)
    tubes.forEach(({ region: r }, k) => {
      for (const [x, y] of [
        [r.x0 - 2 * px, (r.y0 + r.y1) / 2],
        [r.x1 + 2 * px, (r.y0 + r.y1) / 2],
        [(r.x0 + r.x1) / 2, r.y0 - 2 * px],
      ])
        expect([k, tubeAt(tubes, x, y, img.width, px, 'fix'), tubeAt(tubes, x, y, img.width, px, 'label')]).toEqual([k, k, k])
    })
  })
  it('11: while labelling, a tap up to 8 px past a lone tube\'s ring means it; farther, nothing', () => {
    const tubes = tubesOf([tube(20, 85, 32, 115), tube(170, 85, 182, 115), tube(320, 85, 332, 115)])
    const e = ringShape(tubes[1].region, W)
    const edge = (e.cx + e.rx) / P + RING_STROKE_PX / 2
    for (const d of [0.1, 4, 7.9]) expect([d, ...means(tubes, edge + d, 100)]).toEqual([d, 'far', 1])
    for (const d of [8.1, 20]) expect([d, ...means(tubes, edge + d, 100)]).toEqual([d, 'far', 'far'])
  })
})

describe('fixing rings by taps', () => {
  /** Tubes 18 x 40 CSS px in a row, 34 px apart: a row of ten on a 360 px phone. */
  const row = (xs: number[]) => tubesOf(xs.map((x) => tube(x - 9, 80, x + 9, 120)))

  it('takes off the ring a tap is on or beside, and puts it back with a tap there, changing no other ring', () => {
    const tubes = row([20, 54, 88, 122])
    for (const x of [54, 54 + 9 + 4.7]) {
      const off = fix(tubes, x, 100)
      expect(off).toEqual(flip(tubes, 1))
      expect(off.every((t, k) => k === 1 || t === tubes[k])).toBe(true)
      expect(fix(off, x, 100)).toEqual(tubes)
    }
  })
  it('rings a missed tube touching a ringed one with a tap on its middle, inside its liquid and clear of the neighbour', () => {
    // The missed tube spans 63 to 81, touching the ringed one at 45 to 63.
    const tubes = row([20, 54, 122])
    const out = fix(tubes, 72, 100)
    expect(out.slice(0, 3)).toEqual(tubes)
    expect(out[3].region.r! / P).toBeCloseTo(9) // half the median ring's narrow side
    // A tap 2 px nearer the neighbour: the ring is cut back so it doesn't reach it.
    const near = fix(tubes, 70, 100)[3].region
    expect(near.r! / P).toBeCloseTo(7)
    expect(near.cx - near.r!).toBeGreaterThan(tubes[1].region.x1 - 1e-9)
  })
  it("adds a ring the median ring's narrow side across, and a tap on it takes it off again", () => {
    const tubes = tubesOf([tube(20, 60, 36, 100), tube(80, 50, 100, 110), tube(250, 40, 310, 120)])
    const out = fix(tubes, 180, 80)
    expect(out.slice(0, 3)).toEqual(tubes)
    expect(out[3].region.r! / P).toBeCloseTo(10)
    expect(fix(out, 181, 79)).toEqual(tubes)
  })
  it('4: rings apart two tubes the finder found as one box, as a coloured bridge between them makes', () => {
    // A band of the third tube's colour 10 px tall from its middle to the fourth's.
    const { img, tubes: pts } = photograph(makeRun(0), 'row')
    const [a, b] = [pts[2], pts[3]].map((p) => p.map(Math.round))
    const o = (a[1] * img.width + a[0]) * 4
    for (let x = a[0]; x <= b[0]; x++) for (let y = a[1] - 5; y < a[1] + 5; y++) img.data.set(img.data.slice(o, o + 4), (y * img.width + x) * 4)
    const px = img.width / 360
    let tubes = tubesOf(findRings(img))
    expect(tubes.map((t) => t.keep).filter((k) => !k)).toHaveLength(1)
    const r = tubes.find((t) => !t.keep)!.region
    expect([pts[2], pts[3]].every(([x]) => r.x0 <= x && x <= r.x1)).toBe(true)
    // Off with a tap on its middle, for good; then a tap on each tube rings it.
    const counts = [rings(tubes)]
    for (const [x, y] of [[(r.x0 + r.x1) / 2, (r.y0 + r.y1) / 2], pts[2], pts[3]]) {
      tubes = fixTap(tubes, x, y, img.width, px) as Tube[]
      counts.push(rings(tubes))
    }
    expect(counts).toEqual([9, 8, 9, 10])
    expect([2, 3].map((i) => tubeAt(tubes, ...pts[i], img.width, px, 'label'))).toEqual([8, 9])
  })
  it('takes a box as one tube unless it is twice as wide as the usual box, and any box as one with under three', () => {
    const boxes = (ws: number[]) => tubesOf(ws.map((w, i) => tube(40 * i, 80, 40 * i + w, 120))).map((t) => t.keep)
    expect(boxes([10, 10, 19.9, 10, 4])).toEqual([true, true, true, true, true])
    expect(boxes([10, 10, 20, 10, 4])).toEqual([true, true, false, true, true])
    expect(boxes([10, 30])).toEqual([true, true])
    // Tubes barely filled, wider than tall, and one tube nearly twice as wide and tall as the rest: one tube each.
    expect(tubesOf([6, 6, 11.5, 6, 6].map((w, i) => tube(40 * i, 100, 40 * i + w, 100 + (w * 2) / 3))).map((t) => t.keep)).toEqual([true, true, true, true, true])
  })
  it('does nothing on a tap on two tubes, and says so', () => {
    const tubes = tubesOf([tube(20, 60, 60, 100), tube(50, 80, 90, 120), tube(200, 60, 240, 100)])
    expect(fixTap(tubes, 55 * P, 90 * P, W, P)).toBe('two')
    expect(labelTap(tubes, [], 55 * P, 90 * P, W, P)).toBe('two')
  })
  it('takes off every ring the finder draws on a synthetic photo with a tap on its middle', () => {
    for (const layout of ['row', '2x5', 'tilted', 'small'] as const)
      for (const seed of [0, 1]) {
        const { img } = photograph(makeRun(seed), layout)
        const tubes = tubesOf(findRings(img))
        expect(tubes.length).toBeGreaterThan(0)
        tubes.forEach(({ region: r }, k) => {
          expect([layout, seed, k, fixTap(tubes, (r.x0 + r.x1) / 2, (r.y0 + r.y1) / 2, img.width, img.width / 360)]).toEqual([layout, seed, k, flip(tubes, k)])
        })
      }
  })
})

describe('labelling taps', () => {
  it('labels nothing on a tube whose ring was taken off, or nearer it than any ring', () => {
    const tubes = flip(tubesOf([tube(20, 80, 38, 120), tube(54, 80, 72, 120), tube(120, 80, 138, 120)]), 1)
    expect(labelTap(tubes, [], 63 * P, 100 * P, W, P)).toBe('off')
    expect(labelTap(tubes, [], 48 * P, 100 * P, W, P)).toBe('off')
    expect(labelTap(tubes, [], 43 * P, 100 * P, W, P)).toEqual([0])
  })
  it('labels a tube on a tap nearer it than a fleck taken off a pixel beyond, and nothing on a tap nearer the fleck', () => {
    // A fleck 2 px wide, 1 px from the tube, taken off while fixing: it takes no label, and leaves the tube's.
    const tubes = flip(tubesOf([tube(100, 80, 113, 92), tube(114, 82, 116, 89), tube(200, 80, 213, 92)]), 1)
    for (const [x, y] of [
      [104, 86],
      [101.9, 86],
      [99.5, 86],
      [113.4, 86],
    ])
      expect(labelTap(tubes, [], x * P, y * P, W, P)).toEqual([0])
    expect(labelTap(tubes, [], 113.6 * P, 86 * P, W, P)).toBe('off')
  })
})

/** A synthetic photo turned half a turn, as if taken from the other side of the tray. */
const turn = (img: Img): Img => {
  const px = new Uint32Array(img.data.slice().buffer).reverse()
  return { width: img.width, height: img.height, data: new Uint8ClampedArray(px.buffer) }
}

describe('the photo path on a synthetic run', () => {
  const spec = makeRun(7)
  const img = render(spec, 0.6)
  const px = img.width / 360
  const at = (i: number, flip: boolean) => {
    const { x, y } = liquidCentre(spec, i)
    return (flip ? [img.width - 1 - x * 0.6, img.height - 1 - y * 0.6] : [x * 0.6, y * 0.6]) as [number, number]
  }
  // The grower taps the tubes in label order; makeRun lays them out as +, −, then samples 1 to 8.
  const read = (photo: Img, flip: boolean) => {
    const tubes = tubesOf(findRings(photo))
    const order = spec.tubes.reduce<number[]>((o, _, i) => labelTap(tubes, o, ...at(i, flip), photo.width, px) as number[], [])
    const r = readTubes(photo, order.map((k) => tubes[k].region), ROLES)
    return { tubes, order, calls: r.tubes.map((t) => t.call), status: r.status }
  }

  it('finds ten rings and reads against the controls tapped first', () => {
    const { tubes, calls, status } = read(img, false)
    expect(tubes).toHaveLength(10)
    expect(status).toBe('ok')
    expect(calls.slice(0, 2)).toEqual(['pos', 'neg'])
  })
  it('reads a ring added by a tap on a tube the finder missed the same as the ring the finder drew', () => {
    for (const seed of [4, 7]) {
      const run = makeRun(seed)
      const photo = render(run, 1)
      const p = photo.width / 360
      const tubes = tubesOf(findRings(photo))
      const centre = (i: number) => [liquidCentre(run, i).x, liquidCentre(run, i).y] as [number, number]
      const calls = (ts: Tube[]) => readTubes(photo, run.tubes.map((_, i) => ts[tubeAt(ts, ...centre(i), photo.width, p, 'label') as number].region), ROLES).tubes.map((t) => t.call)
      const found = calls(tubes)
      for (let i = 2; i < 10; i++) {
        const missed = tubes.filter((_, k) => k !== tubeAt(tubes, ...centre(i), photo.width, p, 'label'))
        const added = fixTap(missed, ...centre(i), photo.width, p) as Tube[]
        expect(added[9].region.r).toBeDefined()
        expect([seed, i, calls(added)[i]]).toEqual([seed, i, found[i]])
      }
    }
  })
  it('gives every label the same call on a photo turned 180 degrees, tapped tube by tube', () => {
    const upright = read(img, false)
    const turned = read(turn(img), true)
    expect(turned.tubes).toHaveLength(10)
    expect(turned.calls).toEqual(upright.calls)
    // Reading order runs the other way, so the taps land on the rings in the opposite order.
    expect(upright.order).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9])
    expect(turned.order).toEqual([9, 8, 7, 6, 5, 4, 3, 2, 1, 0])
  })
})


// A run of 2 controls and 8 samples with the given sample calls.
const runRead = (samples: TubeRead['call'][], status: RunRead['status'] = 'ok'): { read: RunRead; roles: Role[] } => ({
  read: { status, flags: [], tubes: [{ call: 'pos', reason: '' }, { call: 'neg', reason: '' }, ...samples.map((call) => ({ call, reason: '' }))] },
  roles: ROLES,
})
const taps = (t: Record<number, Tap>): Tap[] => Array.from({ length: 10 }, (_, i) => t[i] ?? null)

describe('the outcome', () => {
  it('counts the reader positives against each treatAt', () => {
    const { read, roles } = runRead(['pos', 'pos', 'neg', 'neg', 'neg', 'neg', 'neg', 'neg'])
    for (let treatAt = 1; treatAt <= 8; treatAt++)
      expect(tally(read, roles, taps({}), treatAt)).toEqual({ rule: { treatAt }, readerPositives: 2, tappedPositives: 0, outcome: treatAt <= 2 ? 'treat' : 'dont-treat' })
  })

  it('waits for the grower only while held tubes could move the run across treatAt', () => {
    const { read, roles } = runRead(['pos', 'pos', 'held', 'held', 'neg', 'neg', 'neg', 'neg'])
    const at = (treatAt: number, t: Record<number, Tap> = {}) => tally(read, roles, taps(t), treatAt).outcome
    expect(at(2)).toBe('treat') // already 2
    expect(at(5)).toBe('dont-treat') // 4 at most
    expect(at(3)).toBeUndefined()
    expect(at(4)).toBeUndefined()
    expect(at(3, { 4: 'pos' })).toBe('treat')
    expect(at(3, { 4: 'neg' })).toBeUndefined() // tube 5 still open
    expect(at(3, { 4: 'neg', 5: 'neg' })).toBe('dont-treat')
    expect(at(4, { 4: 'pos' })).toBeUndefined()
    expect(at(4, { 4: 'pos', 5: 'pos' })).toBe('treat')
  })

  it('counts a tap only on a tube the reader held', () => {
    const { read, roles } = runRead(['pos', 'neg', 'held', 'neg', 'neg', 'neg', 'neg', 'neg'])
    const t = tally(read, roles, taps({ 3: 'pos', 2: 'pos', 0: 'neg' }), 3)
    expect(t).toMatchObject({ readerPositives: 1, tappedPositives: 0, outcome: 'dont-treat' })
  })

  it('says when the taps decided the side of treatAt, for each treatAt', () => {
    const { read, roles } = runRead(['pos', 'held', 'held', 'neg', 'neg', 'neg', 'neg', 'neg'])
    const decided = (treatAt: number, t: Record<number, Tap>) => {
      const run: Run = { ...newRun(sclerotinia, { field: 'f', notes: '' }), read, roles, taps: taps(t), ...tally(read, roles, taps(t), treatAt) }
      return tapsDecided(run)
    }
    expect(decided(1, { 3: 'pos', 4: 'pos' })).toBe(false) // the reader's one positive was enough
    expect(decided(2, { 3: 'pos' })).toBe(true)
    expect(decided(2, { 3: 'neg', 4: 'neg' })).toBe(true)
    expect(decided(3, { 3: 'pos', 4: 'pos' })).toBe(true)
    expect(decided(3, { 3: 'pos' })).toBe(false) // no outcome yet
    expect(decided(4, {})).toBe(false) // 3 at most: the reader alone already says don't treat
  })

  it("reads a run under its test's rule only with as many samples as the rule is for", () => {
    expect(treatAtFor(sclerotinia, 8)).toBe(2)
    for (const samples of [1, 6, 7]) expect(treatAtFor(sclerotinia, samples)).toBeUndefined()
  })

  it('gives no advice with no rule: the count, and an end once every held tube is called', () => {
    const read: RunRead = { status: 'ok', flags: [], tubes: (['pos', 'neg', 'pos', 'held', 'neg'] as const).map((call) => ({ call, reason: '' })) }
    const roles = ROLES.slice(0, 5)
    expect(tally(read, roles, [null, null, null, null, null])).toEqual({ rule: undefined, readerPositives: 1, tappedPositives: 0, outcome: undefined })
    expect(tally(read, roles, [null, null, null, 'pos', null])).toEqual({ rule: undefined, readerPositives: 1, tappedPositives: 1, outcome: 'no-advice' })
  })

  it('fails a run the reader refused, counts nothing and keeps the taps as notes', () => {
    const { read, roles } = runRead(Array(8).fill('held'), 'failed')
    const t = tally(read, roles, taps({ 2: 'pos', 3: 'pos', 4: 'pos' }), 3)
    expect(t).toEqual({ rule: { treatAt: 3 }, readerPositives: undefined, tappedPositives: undefined, outcome: 'failed' })
    const run: Run = { ...newRun(sclerotinia, { field: 'f', notes: '' }), read, roles, taps: taps({ 2: 'pos' }), ...t }
    expect(tapsDecided(run)).toBe(false)
  })
})
