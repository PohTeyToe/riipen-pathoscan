import { describe, expect, it } from 'vitest'
import { discRegion, type Region } from '../lib/find'
import type { RunRead, TubeRead } from '../lib/readers'
import { liquidCentre, makeRun, photograph, render, tubeX, type Img, type Role } from '../lib/synth'
import { sclerotinia } from './assays/sclerotinia'
import { findRings, fixTap, LABELS, labelTap, readTubes, RING_STROKE_PX, ringShape, ROLES, tapInOrder, tubeAt } from './reader'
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
/** A ring added at (cx, cy) CSS px, r across from its middle, at `p` photo pixels to a CSS pixel. */
const disc = (cx: number, cy: number, r: number, p = P) => discRegion(cx * p, cy * p, r * p)
/** What a tap at (x, y) CSS px means, the same while fixing rings and labelling them, on a `w` px photo (360 CSS px wide unless said), the finder's boxes `found` (`tubes` unless said): a tube's index, or why none. */
const means = (tubes: Region[], x: number, y: number, p = P, w = 360 * p, found = tubes) => tubeAt(tubes, found, x * p, y * p, w, p)
/** The tubes after a tap while fixing, at (x, y) CSS px, the finder's boxes `found`. */
const fix = (tubes: Region[], found: Region[], x: number, y: number, p = P) => fixTap(tubes, found, x * p, y * p, 360 * p, p) as Region[]
/** The label order after a first labelling tap at (x, y) CSS px, the finder's boxes `found`, or why none. */
const label = (tubes: Region[], found: Region[], x: number, y: number, p = P) => labelTap(tubes, found, [], x * p, y * p, 360 * p, p)
/** The tubes with tube k's ring taken off: it is gone. */
const drop = (tubes: Region[], k: number) => tubes.filter((_, j) => j !== k)
/** Whether (x, y) is on a found box. */
const onBox = (r: Region, x: number, y: number) => r.x0 <= x && x <= r.x1 && r.y0 <= y && y <= r.y1

describe('what a tap means, at both stages (the cases each review round found)', () => {
  it("1: a tap on the end of a tall oval ring's line means its tube", () => {
    // Liquid 20 x 50 CSS px, its neighbours well apart. The ring drawn round it ends 28.3 px below its middle,
    // its line 1.5 px further.
    const tubes = [90, 160, 230, 300].map((x) => tube(x, 75, x + 20, 125))
    const e = ringShape(tubes[0], W)
    for (const y of [100 + 28.55, (e.cy + e.ry) / P + RING_STROKE_PX / 2 - 0.05]) expect(means(tubes, 100, y)).toBe(0)
  })
  it.each([360, 390, 430])('1: a tap anywhere on a drawn ring takes it off, never adds one, on a %i px phone', (screen) => {
    // A tall oval's end, and a small tube whose ring is drawn at a label's size, well past its box plus 5 px.
    const p = W / screen
    const tubes = [tube(30, 75, 50, 125, 40, 100, p), tube(150, 97, 154, 101, 152, 99, p), ...[250, 330].map((x) => tube(x, 75, x + 20, 125, x + 10, 100, p))]
    for (const k of [0, 1]) {
      const e = ringShape(tubes[k], W)
      const line = RING_STROKE_PX / 2
      const [cx, cy, rx, ry] = [e.cx / p, e.cy / p, e.rx / p, e.ry / p]
      if (k) expect(rx + line).toBeGreaterThan(2 + 5)
      // On the line's outer edge at the ends of both axes, and between them: that tube, and its ring comes off.
      for (const [x, y] of [
        [cx, cy + ry + line - 0.01],
        [cx + rx + line - 0.01, cy],
        [cx + (rx + line - 0.01) * Math.SQRT1_2, cy - (ry + line - 0.01) * Math.SQRT1_2 * (k ? 1 : 0)],
      ]) {
        expect([screen, k, x, y, means(tubes, x, y, p, W)]).toEqual([screen, k, x, y, k])
        expect(fixTap(tubes, tubes, x * p, y * p, W, p)).toEqual(drop(tubes, k))
      }
      // Just past the line: a new ring.
      expect(fixTap(tubes, tubes, cx * p, (cy + ry + line + 0.01) * p, W, p)).toHaveLength(tubes.length + 1)
    }
    // The tap a review found adding an eleventh ring on a 430 px phone, on the line below the oval.
    if (screen === 430) expect(fixTap(tubes, tubes, 40 * p, 130.2091 * p, W, p)).toEqual(drop(tubes, 0))
  })
  it('2: a tap on a tube never means the small tube beside it, at either stage', () => {
    const tubes = [tube(20, 75, 50, 125, 43, 100), tube(54, 97, 60, 103), ...[130, 210, 290].map((x) => tube(x - 3, 97, x + 3, 103))]
    expect(means(tubes, 49.8, 103)).toBe(0)
    expect(fix(tubes, tubes, 49.8, 103)).toEqual(drop(tubes, 0))
    expect(label(tubes, tubes, 49.8, 103)).toEqual([0])
  })
  it("3: a ring taken off a tube in a close pair comes back with a tap on its liquid, though the neighbour's drawn ring covers it", () => {
    // Ten liquids 12 px across on a 1400 px photo, the first two 23 px apart.
    const xs = [100, 123, 250, 380, 510, 640, 770, 900, 1030, 1160]
    const img: Img = { width: 1400, height: 588, data: new Uint8ClampedArray(1400 * 588 * 4) }
    for (let y = 0; y < img.height; y++)
      for (let x = 0; x < img.width; x++)
        img.data.set(xs.some((cx) => Math.hypot(x + 0.5 - cx, y + 0.5 - 294) <= 6) ? [215, 95, 125, 255] : [242, 240, 235, 255], (y * img.width + x) * 4)
    const found = findRings(img)
    expect(found).toHaveLength(10)
    const px = img.width / 360
    const off = fixTap(found, found, 123, 294, img.width, px) as Region[]
    expect(off).toEqual(drop(found, 1))
    // The second liquid lies inside the first one's drawn ring, but the finder boxed it: only its own ring can be
    // meant there. With that off, a label tap there is on no ring, and a fixing tap rings it again.
    expect(labelTap(off, found, [], 123, 294, img.width, px)).toBe('far')
    const back = fixTap(off, found, 123, 294, img.width, px) as Region[]
    expect(back.slice(0, 9)).toEqual(off)
    expect(onBox(found[1], back[9].cx, back[9].cy)).toBe(true)
    expect(labelTap(back, found, [], 123, 294, img.width, px)).toEqual([9])
  })
  it('4: a ring taken off leaves its box as liquid; a tap near its top rings the tube there, and a second tap near its bottom is a second ring, too many to go on', () => {
    // Two rows of five. Nothing about the box says whether it was one tube, so a tap there only adds.
    // A second ring on one tube shows in the count, and Undo on the screen takes back either tap.
    const { img } = photograph(makeRun(0), '2x5')
    const px = img.width / 360
    const found = findRings(img)
    const r = found[0]
    const taps = [
      [(r.x0 + r.x1) / 2, (r.y0 + r.y1) / 2],
      [(r.x0 + r.x1) / 2, r.y0 + 2 * px],
      [(r.x0 + r.x1) / 2, r.y1 - 2 * px],
    ]
    const after = taps.reduce<Region[][]>((all, [x, y]) => [...all, fixTap(all[all.length - 1], found, x, y, img.width, px) as Region[]], [found])
    expect(after.map((t) => t.length)).toEqual([10, 9, 10, 11])
    expect(after[3].slice(0, 9)).toEqual(drop(found, 0))
    expect(after[3].slice(9).every((d) => d.r !== undefined && onBox(r, d.cx, d.cy))).toBe(true)
  })
  it('4: a ring added back on a tube by a tap means that tube, never the close one beside it', () => {
    const found = [tube(30, 30, 50, 130), tube(53, 30, 73, 130), ...[150, 230, 310].map((x) => tube(x, 30, x + 20, 130))]
    const back = fix(fix(found, found, 40, 80), found, 40, 80)
    expect(back.slice(0, 4)).toEqual(drop(found, 0))
    expect(means(back, 49, 80, P, W, found)).toBe(4)
    expect(means(back, 40, 120, P, W, found)).toBe('far')
  })
  it.each([1400, 960])('5: a tap halfway between two tubes means neither, on a %i px photo', (w) => {
    const p = w / 360
    const tubes = [tube(20, 75, 50, 125, 43, 100, p), tube(54, 97, 60, 103, 57, 100, p), ...[130, 210, 290].map((x) => tube(x - 3, 97, x + 3, 103, x, 100, p))]
    expect(means(tubes, 52, 100, p)).toBe('between')
    expect(fixTap(tubes, tubes, 52 * p, 100 * p, w, p)).toBe('between')
    // Within a slip of halfway, still neither; past it, the nearer tube.
    expect(means(tubes, 52.9, 100, p)).toBe('between')
    expect(means(tubes, 51.1, 100, p)).toBe('between')
    expect(means(tubes, 50.9, 100, p)).toBe(0)
    expect(means(tubes, 53.1, 100, p)).toBe(1)
  })
  it('6: one big blob near the row changes nothing about a tap beside a tube at the other end', () => {
    // Ten tubes 6 px wide, 20 px apart; a 70 x 70 blob 4 px past the last.
    const row = Array.from({ length: 10 }, (_, i) => tube(20 + 20 * i, 85, 26 + 20 * i, 115))
    for (const found of [row, [...row, tube(210, 65, 280, 135)]]) expect(means(found, 16, 100)).toBe(0)
  })
  it.each([360, 430])('7: a tap 2 px beside any tube of two rows of five means that tube, on a %i px phone', (screen) => {
    const { img } = photograph(makeRun(0), '2x5')
    const px = img.width / screen
    const tubes = findRings(img)
    expect(tubes).toHaveLength(10)
    tubes.forEach((r, k) => {
      for (const [x, y] of [
        [r.x0 - 2 * px, (r.y0 + r.y1) / 2],
        [r.x1 + 2 * px, (r.y0 + r.y1) / 2],
        [(r.x0 + r.x1) / 2, r.y0 - 2 * px],
      ])
        expect([k, tubeAt(tubes, tubes, x, y, img.width, px)]).toEqual([k, k])
    })
  })
  it('means neither of two rings whose discs both hold a tap off every box, at either stage', () => {
    const found = [tube(300, 90, 320, 110)]
    const tubes = [...found, disc(100, 100, 10), disc(112, 100, 10)]
    expect(means(tubes, 106, 100, P, W, found)).toBe('two')
    expect(fixTap(tubes, found, 106 * P, 100 * P, W, P)).toBe('two')
    expect(label(tubes, found, 106, 100)).toBe('two')
  })
  it('in a box whose ring is off, of two rings added in it that both hold a tap, means the one a slip nearer its middle, else neither', () => {
    // Discs 8 px across from (40, 90) and (40, 102), overlapping from 94 to 98.
    const found = [tube(30, 50, 50, 150), tube(300, 90, 320, 110)]
    const tubes = [found[1], disc(40, 90, 8), disc(40, 102, 8)]
    expect([94.5, 96, 97.5].map((y) => means(tubes, 40, y, P, W, found))).toEqual([1, 'between', 2])
  })
  it("11: a tap past a ring's line means nothing while labelling as while fixing: no reach past the drawn ring", () => {
    const tubes = [tube(20, 85, 32, 115), tube(170, 85, 182, 115), tube(320, 85, 332, 115)]
    const e = ringShape(tubes[1], W)
    const edge = (e.cx + e.rx) / P + RING_STROKE_PX / 2
    expect(label(tubes, tubes, edge - 0.1, 100)).toEqual([1])
    for (const d of [0.1, 4, 7.9, 20]) expect([d, label(tubes, tubes, edge + d, 100)]).toEqual([d, 'far'])
  })
})

describe("the finder's boxes stay liquid after their rings come off (Codex round 3)", () => {
  /** Codex's photo: 1400 px wide on a 390 px phone; a tube 20 x 100 CSS px, and three small ones 6 px across. */
  const p = W / 390
  const codex = (bx: number) => [tube(30, 50, 50, 150, 40, 100, p), tube(bx, 97, bx + 6, 103, bx + 3, 100, p), ...[177, 307].map((x) => tube(x, 97, x + 6, 103, x + 3, 100, p))]
  it("labels no other tube from the first tube's liquid after its ring comes off and a ring goes on its top", () => {
    const found = codex(61)
    const off = fix(found, found, 40, 100, p)
    const top = fix(off, found, 40, 60, p)
    expect([found, off, top].map((t) => t.length)).toEqual([4, 3, 4])
    // Inside the first tube's liquid, past the small tube's drawn ring: nothing. Inside the new ring: it.
    expect(label(top, found, 49.5, 100, p)).toBe('far')
    expect(label(top, found, 40, 60, p)).toEqual([3])
  })
  it("takes off and labels nothing on liquid the finder saw, its ring off, inside a neighbour's drawn ring: a fixing tap there rings it", () => {
    // The small tube 3 px from the first: its drawn ring reaches 2.6 px over the first tube's liquid.
    const found = codex(53)
    const off = fix(found, found, 40, 100, p)
    expect(off).toEqual(drop(found, 0))
    expect(means(off, 49, 100, p, W, off)).toBe(0) // with the box forgotten, the neighbour's
    expect(means(off, 49, 100, p, W, found)).toBe('far')
    expect(label(off, found, 49, 100, p)).toBe('far')
    const ringed = fix(off, found, 49, 100, p)
    expect(ringed.slice(0, 3)).toEqual(off)
    expect(onBox(found[0], ringed[3].cx, ringed[3].cy)).toBe(true)
    const again = fix(off, found, 40, 100, p)
    expect(again).toHaveLength(4)
    expect(label(again, found, 40, 100, p)).toEqual([3])
  })
  it('after a box over two tubes comes off and each gets a ring, labels each from inside its ring, and neither from the box between them, where a tap adds a ring', () => {
    // Liquids 20 x 50 px at 20 and 60 found as one box, and a third at 130: a box's size never decides a tap.
    const found = [tube(20, 75, 80, 125), tube(130, 75, 150, 125)]
    let tubes = found
    const counts = [tubes.length]
    for (const [x, y] of [
      [50, 100],
      [30, 100],
      [70, 100],
    ]) {
      tubes = fix(tubes, found, x, y)
      counts.push(tubes.length)
    }
    expect(counts).toEqual([2, 1, 2, 3])
    expect([30, 70, 140].map((x) => means(tubes, x, 100, P, W, found))).toEqual([1, 2, 0])
    // On the box between the added rings, even inside one's drawn line: on no ring, so a fixing tap adds one.
    expect([44, 50, 56].map((x) => means(tubes, x, 100, P, W, found))).toEqual(['far', 'far', 'far'])
    expect(fix(tubes, found, 56, 100)).toHaveLength(4)
  })
  it("never gives one known tube's liquid to another: Codex round 4, at both stages", () => {
    // A tall tube, a small one 3 px to its right, two more far off. Off with the tall one's ring, off with the
    // small one's, and the small one ringed again by a tap: its new ring is cut back clear of the tall one's box.
    const found = [tube(30, 50, 50, 150, 40, 100, p), tube(53, 96, 61, 104, 57, 100, p), ...[177, 307].map((x) => tube(x, 90, x + 20, 110, x + 10, 100, p))]
    const steps = [found]
    for (const [x, y] of [
      [40, 100],
      [57, 100],
      [57, 100],
    ])
      steps.push(fix(steps[steps.length - 1], found, x, y, p))
    expect(steps.map((t) => t.length)).toEqual([4, 3, 2, 3])
    const tubes = steps[3]
    expect(tubes[2].cx - tubes[2].r!).toBeGreaterThanOrEqual(found[0].x1 - 1e-9)
    // On the tall tube's liquid, beside the small tube's new ring: labels nothing, takes nothing off, and while
    // fixing rings the tall tube there. Every tap within a finger of it agrees, so the grower never aims there.
    for (const x of [49, 49.5]) {
      expect([x, label(tubes, found, x, 100, p)]).toEqual([x, 'far'])
      const out = fix(tubes, found, x, 100, p)
      expect(out.slice(0, 3)).toEqual(tubes)
      expect(onBox(found[0], out[3].cx, out[3].cy)).toBe(true)
      expect(tubeAt(tubes, found, x * p, 100 * p, W, p, 0.5 * p)).not.toBe(2)
    }
    expect(label(tubes, found, 57, 100, p)).toEqual([2])
  })
  it('labels a tube the finder never saw, ringed at its top, only from inside a drawn ring', () => {
    // A tall liquid 12 x 120 px the finder missed, a small found tube 3 px to its right, and two more far off.
    const found = [tube(45, 97, 51, 103, 48, 100, p), ...[177, 307].map((x) => tube(x, 97, x + 6, 103, x + 3, 100, p))]
    const tubes = fix(found, found, 36, 50, p)
    expect(tubes).toHaveLength(4)
    expect(label(tubes, found, 36, 50, p)).toEqual([3])
    // Lower on its liquid, 3.4 px past the small tube's drawn ring: nothing.
    expect(label(tubes, found, 36, 100, p)).toBe('far')
    // Inside that drawn ring it is the small tube's: the app has no record of this liquid, and the tap is
    // inside that ring on the screen.
    expect(label(tubes, found, 41, 100, p)).toEqual([0])
  })
})

describe("what every tap near a spot means (tubeAt given a distance, the grower's finger)", () => {
  const near = (tubes: Region[], x: number, y: number, h: number, found = tubes) => tubeAt(tubes, found, x * P, y * P, W, P, h * P)
  it('answers inside a tall oval only as far in as the oval surely reaches', () => {
    // 1 px inside the oval's narrow side, 2.3 px off the box: 3 px out, past the line, a tap adds a ring.
    const tubes = [tube(100, 50, 120, 150), tube(300, 50, 320, 150)]
    const x = (ringShape(tubes[0], W).cx + ringShape(tubes[0], W).rx) / P - 1
    expect(near(tubes, x, 100, 0)).toBe(0)
    expect(near(tubes, x, 100, 0.4)).toBe(0)
    expect(near(tubes, x, 100, 3)).toBeUndefined()
  })
  it('answers nothing for a spot between two tubes if a tap that near is on one of them', () => {
    // 0.4 px from one tube and 0.8 px from the other: neither, but 0.5 px away is on the first.
    const tubes = [tube(100, 50, 110, 150), tube(111.2, 50, 121.2, 150), tube(300, 50, 320, 150)]
    expect(near(tubes, 110.4, 100, 0)).toBe('between')
    expect(near(tubes, 110.4, 100, 0.3)).toBe('between')
    expect(near(tubes, 110.4, 100, 0.5)).toBeUndefined()
  })
  it('answers nothing where more than five close calls meet, rather than follow only some of them', () => {
    // 0.2 px off a tall tube's box, and 0.2 px off each of five small added rings round the tap.
    const k = tube(30, 50, 50, 150)
    const rings = [-60, -30, 0, 30, 60].map((a) => disc(50.2 + 1.2 * Math.cos((a * Math.PI) / 180), 100 + 1.2 * Math.sin((a * Math.PI) / 180), 1))
    expect(near([k, ...rings], 50.2, 100, 0, [k])).toBe('between')
    expect(near([k, ...rings], 50.2, 100, 0.5, [k])).toBeUndefined()
  })
  it("answers nothing near the edge of a box whose ring is off, where a neighbour's drawn ring holds the taps off the box", () => {
    // 0.3 px off the box, inside the small tube's drawn ring: that tube; 0.5 px round it, some taps are on the box.
    const [a, b, c] = [tube(30, 50, 50, 150), tube(53, 97, 59, 103), tube(300, 97, 306, 103)]
    expect(near([b, c], 50.3, 100, 0.2, [a, b, c])).toBe(0)
    expect(near([b, c], 50.3, 100, 0.5, [a, b, c])).toBeUndefined()
    expect(near([b, c], 49.5, 100, 0.3, [a, b, c])).toBe('far')
  })
})

describe('fixing rings by taps', () => {
  /** Tubes 18 x 40 CSS px in a row, 34 px apart: a row of ten on a 360 px phone. */
  const row = (xs: number[]) => xs.map((x) => tube(x - 9, 80, x + 9, 120))

  it('takes off the ring a tap is on or beside, changing no other ring, and a tap on the tube rings it anew', () => {
    const found = row([20, 54, 88, 122])
    for (const x of [54, 54 + 9 + 4.7]) {
      const off = fix(found, found, x, 100)
      expect(off).toEqual(drop(found, 1))
      expect(off.every((t) => found.includes(t))).toBe(true)
    }
    const again = fix(drop(found, 1), found, 54, 100)
    expect(again.slice(0, 3)).toEqual(drop(found, 1))
    expect([again[3].cx / P, again[3].cy / P, again[3].r! / P].map((v) => +v.toFixed(6))).toEqual([54, 100, 9])
  })
  it('rings a missed tube touching a ringed one with a tap on its middle, inside its liquid and clear of the neighbour', () => {
    // The missed tube spans 63 to 81, touching the ringed one at 45 to 63.
    const tubes = row([20, 54, 122])
    const out = fix(tubes, tubes, 72, 100)
    expect(out.slice(0, 3)).toEqual(tubes)
    expect(out[3].r! / P).toBeCloseTo(9) // half the median ring's narrow side
    // A tap 2 px nearer the neighbour: the ring is cut back so it doesn't reach it.
    const near = fix(tubes, tubes, 70, 100)[3]
    expect(near.r! / P).toBeCloseTo(7)
    expect(near.cx - near.r!).toBeGreaterThan(tubes[1].x1 - 1e-9)
  })
  it("adds a ring the median ring's narrow side across, and a tap on it takes it off again", () => {
    const tubes = [tube(20, 60, 36, 100), tube(80, 50, 100, 110), tube(250, 40, 310, 120)]
    const out = fix(tubes, tubes, 180, 80)
    expect(out.slice(0, 3)).toEqual(tubes)
    expect(out[3].r! / P).toBeCloseTo(10)
    expect(fix(out, tubes, 181, 79)).toEqual(tubes)
  })
  it('4: rings apart two tubes the finder found as one box, as a coloured bridge between them makes', () => {
    // A band of the third tube's colour 10 px tall from its middle to the fourth's.
    const { img, tubes: pts } = photograph(makeRun(0), 'row')
    const [a, b] = [pts[2], pts[3]].map((p) => p.map(Math.round))
    const o = (a[1] * img.width + a[0]) * 4
    for (let x = a[0]; x <= b[0]; x++) for (let y = a[1] - 5; y < a[1] + 5; y++) img.data.set(img.data.slice(o, o + 4), (y * img.width + x) * 4)
    const px = img.width / 360
    const found = findRings(img)
    let tubes = found
    const r = tubes.find((t) => [pts[2], pts[3]].every(([x, y]) => onBox(t, x, y)))!
    // Off with a tap on its middle; then a tap on each tube rings it.
    const counts = [tubes.length]
    for (const [x, y] of [[(r.x0 + r.x1) / 2, (r.y0 + r.y1) / 2], pts[2], pts[3]]) {
      tubes = fixTap(tubes, found, x, y, img.width, px) as Region[]
      counts.push(tubes.length)
    }
    expect(counts).toEqual([9, 8, 9, 10])
    expect([2, 3].map((i) => labelTap(tubes, found, [], ...pts[i], img.width, px))).toEqual([[8], [9]])
  })
  it('does nothing on a tap on two tubes, and says so', () => {
    const tubes = [tube(20, 60, 60, 100), tube(50, 80, 90, 120), tube(200, 60, 240, 100)]
    expect(fixTap(tubes, tubes, 55 * P, 90 * P, W, P)).toBe('two')
    expect(label(tubes, tubes, 55, 90)).toBe('two')
  })
  it('takes off every ring the finder draws on a synthetic photo with a tap on its middle', () => {
    for (const layout of ['row', '2x5', 'tilted', 'small'] as const)
      for (const seed of [0, 1]) {
        const { img } = photograph(makeRun(seed), layout)
        const tubes = findRings(img)
        expect(tubes.length).toBeGreaterThan(0)
        tubes.forEach((r, k) => {
          expect([layout, seed, k, fixTap(tubes, tubes, (r.x0 + r.x1) / 2, (r.y0 + r.y1) / 2, img.width, img.width / 360)]).toEqual([layout, seed, k, drop(tubes, k)])
        })
      }
  })
})

describe('labelling taps', () => {
  it('labels nothing on a tube whose ring was taken off, and labels the ring beside it from inside its drawn ring', () => {
    const found = [tube(20, 80, 38, 120), tube(54, 80, 72, 120), tube(120, 80, 138, 120)]
    const tubes = drop(found, 1)
    expect(label(tubes, found, 63, 100)).toBe('far')
    expect(fix(tubes, found, 63, 100)).toHaveLength(3)
    expect(label(tubes, found, 42, 100)).toEqual([0])
  })
  it('labels a tube from beside it, but not from a fleck the finder saw beside it whose ring was taken off', () => {
    const found = [tube(100, 80, 113, 92), tube(114, 82, 116, 89), tube(200, 80, 213, 92)]
    const tubes = drop(found, 1)
    for (const [x, y] of [
      [104, 86],
      [99.5, 86],
      [113.6, 86],
    ])
      expect(label(tubes, found, x, y)).toEqual([0])
    expect(label(tubes, found, 115, 86)).toBe('far')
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
    const tubes = findRings(photo)
    const order = spec.tubes.reduce<number[]>((o, _, i) => labelTap(tubes, tubes, o, ...at(i, flip), photo.width, px) as number[], [])
    const r = readTubes(photo, order.map((k) => tubes[k]), ROLES)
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
      const tubes = findRings(photo)
      const centre = (i: number) => [liquidCentre(run, i).x, liquidCentre(run, i).y] as [number, number]
      const calls = (ts: Region[]) => readTubes(photo, run.tubes.map((_, i) => ts[tubeAt(ts, tubes, ...centre(i), photo.width, p) as number]), ROLES).tubes.map((t) => t.call)
      const found = calls(tubes)
      for (let i = 2; i < 10; i++) {
        const missed = tubes.filter((_, k) => k !== tubeAt(tubes, tubes, ...centre(i), photo.width, p))
        const added = fixTap(missed, tubes, ...centre(i), photo.width, p) as Region[]
        expect(added[9].r).toBeDefined()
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

describe('a ring a tap puts on the empty top of a tube, clear plastic over the paper', () => {
  // Synthetic runs drawn as the scene: a tube from its cap at y = 30 down to its tip at 372, its liquid from 372 - 140 * fill.
  const shots = [
    { seed: 7, light: 'even light', shoot: (run: ReturnType<typeof makeRun>) => render(run, 1) },
    { seed: 12, light: 'even light', shoot: (run: ReturnType<typeof makeRun>) => render(run, 1) },
    { seed: 20, light: 'a warm lamp at the left', shoot: (run: ReturnType<typeof makeRun>) => photograph(run, 'row', { kelvin: 3000, from: 'left' }).img },
  ]
  it.each(shots)('holds that tube, never calls it positive or negative: seed $seed, $light', ({ seed, shoot }) => {
    const run = makeRun(seed)
    const photo = shoot(run)
    const p = photo.width / 360
    const found = findRings(photo)
    const ringOf = (i: number) => tubeAt(found, found, liquidCentre(run, i).x, liquidCentre(run, i).y, photo.width, p) as number
    for (let i = 2; i < 10; i++) {
      const top = 372 - 140 * run.tubes[i].fill
      // A tube the finder missed, tapped high on its empty plastic, halfway down it, or just above the liquid,
      // where the ring reaches a little way into the liquid.
      for (const [y, reason] of [
        [80, 'No liquid colour found.'],
        [(62 + top) / 2, 'No liquid colour found.'],
        [top - 12, 'Mostly glare or reflection.'],
      ] as const) {
        const missed = found.filter((_, k) => k !== ringOf(i))
        const added = fixTap(missed, missed, tubeX(run, i), y, photo.width, p) as Region[]
        const rings = run.tubes.map((_, j) => (j === i ? added[added.length - 1] : found[ringOf(j)]))
        const read = readTubes(photo, rings, ROLES)
        expect(read.status).toBe('ok')
        expect([seed, i, Math.round(y), read.tubes[i]]).toEqual([seed, i, Math.round(y), { call: 'held', reason }])
      }
    }
  })
})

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
