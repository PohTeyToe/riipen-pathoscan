import { describe, expect, it } from 'vitest'
import type { Region } from '../lib/find'
import { makeRun, photograph } from '../lib/synth'
import { findRings, readTubes, ROLES } from '../app/reader'
import {
  commonFolder,
  differences,
  loadResults,
  matchFile,
  ownByPhoto,
  ownResult,
  parseCsv,
  rowsOf,
  sameLayout,
  summarise,
  tableCsv,
  tubeLabel,
  type Item,
} from './model'

const disc = (cx: number, cy: number, r = 10): Region => ({ x0: cx - r, y0: cy - r, x1: cx + r, y1: cy + r, cx, cy })
const item = (path: string, extra: Partial<Item> = {}): Item => ({ id: `${path}|1|1`, path, name: path.split('/').pop()!, seq: 0, status: 'read', ...extra })

/** A synthetic run photographed, its tubes found and read in label order, as the page reads a labelled photo. */
function readPhoto(seed: number, roles = ROLES) {
  const shot = photograph(makeRun(seed))
  const found = findRings(shot.img)
  // The ring each tube's centre falls in, in label order: the order a person clicks them in.
  const rings = shot.tubes.map(([x, y]) => found.find((r) => x >= r.x0 && x <= r.x1 && y >= r.y0 && y <= r.y1)!)
  expect(rings.every(Boolean)).toBe(true)
  return { rings, roles, read: readTubes(shot.img, rings, roles) }
}

describe('tube labels and results as a lab may write them', () => {
  it('reads +, −, and samples 1 to 8 in their usual spellings', () => {
    for (const s of ['+', 'POS', 'pos', 'PC', 'Positive control', "'+", ' positive ']) expect(tubeLabel(s), s).toBe('+')
    for (const s of ['-', '−', '–', 'NEG', 'nc', 'Negative', 'negative control', "'-"]) expect(tubeLabel(s), s).toBe('−')
    for (const [s, l] of [['1', '1'], ['08', '8'], ['S3', '3'], ['Sample 4', '4'], ['tube #5', '5'], ['T6', '6']]) expect(tubeLabel(s), s).toBe(l)
    for (const s of ['9', '0', 'A1', '', 'sample']) expect(tubeLabel(s), s).toBeUndefined()
  })
  it('reads Positive and Negative, and leaves anything else unread', () => {
    for (const s of ['Positive', 'pos', '+', 'yes', 'Yellow', 'orange', 'Detected', '1']) expect(ownResult(s), s).toBe('pos')
    for (const s of ['Negative', 'NEG', '-', 'no', 'pink', 'Not detected', 'ND', '0']) expect(ownResult(s), s).toBe('neg')
    for (const s of ['', 'maybe', 'inconclusive', '?']) expect(ownResult(s), s).toBeUndefined()
  })
})

describe('a results CSV', () => {
  it('splits on commas, semicolons or tabs, keeps quoted commas and quotes, and drops a BOM and blank lines', () => {
    expect(parseCsv('\uFEFFa,b,c\r\n"x, y","say ""hi""",3\r\n\r\n')).toEqual([
      ['a', 'b', 'c'],
      ['x, y', 'say "hi"', '3'],
    ])
    expect(parseCsv('a;b;c\n1;2,5;3')).toEqual([
      ['a', 'b', 'c'],
      ['1', '2,5', '3'],
    ])
    expect(parseCsv('a\tb\tc\n1\t2\t3')).toEqual([
      ['a', 'b', 'c'],
      ['1', '2', '3'],
    ])
  })
  it('finds its columns by their headings, in any order, and says which lines it left out and why', () => {
    const got = loadResults('Result,Photo file,Tube\nPositive,IMG_1.jpg,3\nneg,IMG_1.jpg,POS\n,IMG_2.jpg,1\nPositive,IMG_2.jpg,11\nmaybe,IMG_2.jpg,2\nPositive,,2\n')
    expect(got.rows).toEqual([
      { file: 'IMG_1.jpg', tube: '3', result: 'pos' },
      { file: 'IMG_1.jpg', tube: '+', result: 'neg' },
    ])
    expect(got.skipped).toEqual([
      { line: 4, why: 'no result' },
      { line: 5, why: `"11" isn't a tube label (+, −, or 1 to 8)` },
      { line: 6, why: `"maybe" isn't Positive or Negative` },
      { line: 7, why: 'no file name' },
    ])
  })
  it('with no headings, takes the first three columns as file, tube and result', () => {
    expect(loadResults('IMG_1.jpg,1,Positive\nIMG_1.jpg,2,Negative').rows).toEqual([
      { file: 'IMG_1.jpg', tube: '1', result: 'pos' },
      { file: 'IMG_1.jpg', tube: '2', result: 'neg' },
    ])
  })
})

describe('which photo a recorded file name means', () => {
  const items = [item('run 1/IMG_1.JPG'), item('run 2/IMG_1.jpg'), item('run 2/IMG_2.jpg'), item('IMG_3.png')]
  it('is the photo with that path, else that file name, else that name less its extension, case aside', () => {
    expect(matchFile(items, 'run 1\\img_1.jpg')).toBe(items[0])
    expect(matchFile(items, './run 2/IMG_1.jpg')).toBe(items[1])
    expect(matchFile(items, 'IMG_2.jpg')).toBe(items[2])
    expect(matchFile(items, 'img_3')).toBe(items[3])
    expect(matchFile(items, 'IMG_3.jpg')).toBe(items[3])
  })
  it('is none when two photos share the name, and none when no photo has it', () => {
    expect(matchFile(items, 'IMG_1.jpg')).toBe('two')
    expect(matchFile(items, 'IMG_9.jpg')).toBe('none')
  })
  it('gives each photo its results by tube, the later of two for the same tube, and lists those that match no photo', () => {
    const { by, unmatched } = ownByPhoto(items, [
      { file: 'IMG_2.jpg', tube: '1', result: 'pos' },
      { file: 'run 2/IMG_2.jpg', tube: '1', result: 'neg' },
      { file: 'IMG_1.jpg', tube: '2', result: 'pos' },
      { file: 'IMG_9.jpg', tube: '+', result: 'pos' },
    ])
    expect(by.get(items[2].id)).toEqual({ '1': 'neg' })
    expect(unmatched.map((u) => [u.file, u.why])).toEqual([
      ['IMG_1.jpg', 'two'],
      ['IMG_9.jpg', 'none'],
    ])
  })
})

describe('the table rows of a read photo', () => {
  it('give each tube its label, its place between the controls, the call and why it was held, and the gap between the controls', () => {
    const { roles, rings, read } = readPhoto(0)
    const it = item('a.jpg', { roles, rings, read })
    const rows = rowsOf(it)
    expect(rows.map((r) => r.label)).toEqual(['+', '−', '1', '2', '3', '4', '5', '6', '7', '8'])
    expect(rows.every((r) => r.run === 'Valid run')).toBe(true)
    expect(rows[0].gap).toBeCloseTo(read.scale!.pc - read.scale!.nc)
    expect(rows[0].gap!).toBeGreaterThanOrEqual(20)
    rows.forEach((r, i) => {
      expect(r.call).toBe(read.tubes[i].call)
      if (r.role === 'sample') expect(r.place).toBe(Math.round(read.tubes[i].s! * 100))
      else expect(r.place).toBeUndefined()
    })
    // Seed 0 has one held tube: its reason is there, and only there.
    const held = rows.filter((r) => r.call === 'held')
    expect(held.length).toBeGreaterThan(0)
    expect(held.every((r) => r.why)).toBe(true)
    expect(rows.filter((r) => r.call !== 'held').every((r) => !r.why)).toBe(true)
  })

  it('say "Invalid run" with the reader\'s reason when the controls are the wrong way round, and compare no tube of it', () => {
    const { rings } = readPhoto(0)
    const swapped = [rings[1], rings[0], ...rings.slice(2)]
    const shot = photograph(makeRun(0))
    const read = readTubes(shot.img, swapped, ROLES)
    const rows = rowsOf(item('a.jpg', { rings: swapped, roles: ROLES, read }), { '1': 'pos', '2': 'neg' })
    expect(rows[0].run).toBe('Invalid run')
    expect(rows[0].runWhy.join(' ')).toMatch(/wrong way round/)
    expect(rows.filter((r) => r.verdict).map((r) => r.verdict)).toEqual(['not-read', 'not-read'])
  })

  it('say "Photo not read" when a control is missing, as the field app does', () => {
    const { rings } = readPhoto(0)
    const shot = photograph(makeRun(0))
    const roles = ROLES.map((r) => (r === 'pc' ? 'sample' : r))
    const read = readTubes(shot.img, rings, roles)
    expect(rowsOf(item('a.jpg', { rings, roles, read }))[0].run).toBe('Photo not read')
  })

  it("compare each sample with the lab's result: agree, their positive called Negative, their negative called Positive, held; controls never", () => {
    const { roles, rings, read } = readPhoto(0)
    const calls = read.tubes.map((t) => t.call)
    const own: Record<string, 'pos' | 'neg'> = { '+': 'neg', '−': 'pos' }
    const k = (c: string) => calls.findIndex((x, i) => i >= 2 && x === c)
    const [pos, neg, held] = [k('pos'), k('neg'), k('held')]
    expect(Math.min(pos, neg, held)).toBeGreaterThanOrEqual(2)
    own[String(pos - 1)] = 'neg'
    own[String(neg - 1)] = 'pos'
    own[String(held - 1)] = 'pos'
    const agreeAt = calls.findIndex((x, i) => i >= 2 && i !== pos && i !== neg && x !== 'held')
    own[String(agreeAt - 1)] = calls[agreeAt] as 'pos' | 'neg'
    const rows = rowsOf(item('a.jpg', { roles, rings, read }), own)
    expect(rows[0].verdict).toBeUndefined()
    expect(rows[1].verdict).toBeUndefined()
    expect(rows[pos].verdict).toBe('differ')
    expect(rows[neg].verdict).toBe('missed')
    expect(rows[held].verdict).toBe('held')
    expect(rows[agreeAt].verdict).toBe('agree')

    const sum = summarise([item('a.jpg', { roles, rings, read })], rows)
    expect(sum).toMatchObject({ photos: 1, valid: 1, invalid: 0, notRead: 0, samples: 8, compared: 4 })
    expect(sum.verdicts).toEqual({ missed: 1, differ: 1, agree: 1, held: 1, 'not-read': 0 })
    // Their positives called Negative come first, then the other differences.
    expect(differences([...rows].reverse()).map((r) => r.verdict)).toEqual(['missed', 'differ'])
  })
})

describe('the table as a CSV', () => {
  it('has a BOM, a header, a row per tube with POS and NEG for the controls, and keeps a file name from running as a formula', () => {
    const { roles, rings, read } = readPhoto(0)
    const rows = rowsOf(item('=cmd.jpg', { roles, rings, read, labelledBy: 'layout' }), { '1': 'pos' })
    const csv = tableCsv(rows, { version: '2', build: 'abc1234' })
    expect(csv.startsWith('\uFEFFFile,Tube,Place between controls (%),Reader call,Why held,Gap between controls (degrees),Run,Run notes,Your result,Comparison,Labels given,Reader version,Build\r\n')).toBe(true)
    const lines = csv.slice(1).trimEnd().split('\r\n')
    expect(lines).toHaveLength(11)
    expect(lines[1].split(',').slice(0, 2)).toEqual(["'=cmd.jpg", 'POS'])
    expect(lines[2].split(',')[1]).toBe('NEG')
    expect(lines[3]).toContain(",Positive,")
    expect(lines[3]).toContain("As the last photo's, checked")
    expect(lines[3].endsWith(',2,abc1234')).toBe(true)
  })
})

describe('"same layout as the last photo"', () => {
  // Two rows of five, in label order: + − 1 2 3 on top, 4 to 8 below.
  const last = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) => disc(100 + (i % 5) * 60, 100 + Math.floor(i / 5) * 120))
  const shuffle = [3, 7, 0, 9, 5, 1, 8, 2, 6, 4]

  it('gives the last photo\'s label order on a photo of the same layout, nearer, further or to one side, whatever order the finder found the tubes in', () => {
    const moved = last.map((r) => disc(40 + r.cx * 1.3 + 3, 25 + r.cy * 1.3 - 2))
    const found = shuffle.map((k) => moved[k])
    const got = sameLayout(last, found)
    expect('order' in got && got.order.map((j) => found[j])).toEqual(moved)
  })

  it('offers nothing for a different count of rings, or tubes that sit differently', () => {
    expect(sameLayout(last, last.slice(0, 9))).toEqual({ why: 'This photo has 9 rings and the last one had 10.' })
    const one = last.map((r, i) => (i === 4 ? disc(r.cx + 30, r.cy + 60) : r))
    expect(sameLayout(last, one)).toEqual({ why: 'The tubes sit differently from the last photo.' })
    const row = last.map((_, i) => disc(100 + i * 60, 100))
    expect(sameLayout(last, row)).toEqual({ why: 'The tubes sit differently from the last photo.' })
  })

  it('offers nothing where a tube is about as near to two places of the last layout', () => {
    const row = Array.from({ length: 10 }, (_, i) => disc(100 + i * 60, 100))
    // Tubes 5 and 6 each halfway to the next place along.
    const slid = row.map((r, i) => (i === 4 || i === 5 ? disc(r.cx + 30, 100) : r))
    expect(sameLayout(row, slid)).toEqual({ why: 'The tubes sit differently from the last photo.' })
  })

  it('places each tube by the tip of its liquid, so a tube filled less, its liquid lower, is still in its place', () => {
    const row = Array.from({ length: 10 }, (_, i) => disc(100 + i * 60, 100))
    // Every third tube a third full: its liquid's box starts far lower, and ends where the others do.
    const low = row.map((r, i) => (i % 3 === 0 ? { ...r, y0: r.y1 - 6, cy: r.y1 - 3 } : r))
    const got = sameLayout(row, low)
    expect('order' in got && got.order).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9])
  })

  it('labels by place alone: a rack turned round gets + where + was, whatever tube is there now, which is why the labels are only offered, + and − shown large, for a person to check', () => {
    const row = Array.from({ length: 10 }, (_, i) => disc(100 + i * 60, 100))
    // The same places, found right to left: + still goes to the leftmost ring.
    const got = sameLayout(row, [...row].reverse())
    expect('order' in got && got.order).toEqual([9, 8, 7, 6, 5, 4, 3, 2, 1, 0])
  })
})

describe('the folder every photo is in', () => {
  it('is left off the names in the queue, down to the last folder they share', () => {
    expect(commonFolder(['trial/a/IMG_1.jpg', 'trial/a/IMG_2.jpg'])).toBe('trial/a/')
    expect(commonFolder(['trial/a/IMG_1.jpg', 'trial/b/IMG_2.jpg'])).toBe('trial/')
    expect(commonFolder(['trial/a/IMG_1.jpg', 'IMG_2.jpg'])).toBe('')
    expect(commonFolder(['IMG_1.jpg'])).toBe('')
    expect(commonFolder([])).toBe('')
  })
})
