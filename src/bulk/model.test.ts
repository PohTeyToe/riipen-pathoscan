import { describe, expect, it } from 'vitest'
import type { Region } from '../lib/find'
import { makeRun, photograph } from '../lib/synth'
import { findRings, readTubes, ROLES } from '../app/reader'
import {
  browserOf,
  commonFolder,
  differences,
  fileMatcher,
  gapDegrees,
  judge,
  fillFrom,
  ownResult,
  parseCsv,
  readResults,
  reportCsv,
  rowsOf,
  sameLayout,
  summarise,
  tableCsv,
  tubeLabel,
  type Import,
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
    for (const s of ['+', 'POS', 'pos', 'PC', 'Positive control', ' positive ']) expect(tubeLabel(s), s).toBe('+')
    for (const s of ['-', '−', '–', 'NEG', 'nc', 'Negative', 'negative control']) expect(tubeLabel(s), s).toBe('−')
    for (const [s, l] of [['1', '1'], ['08', '8'], ['S3', '3'], ['Sample 4', '4'], ['tube #5', '5'], ['T6', '6']]) expect(tubeLabel(s), s).toBe(l)
    for (const s of ['9', '0', 'A1', '', 'sample']) expect(tubeLabel(s), s).toBeUndefined()
  })
  it('reads Positive and Negative in their few usual spellings, and leaves anything else unread', () => {
    for (const s of ['Positive', 'pos', '+', 'Yellow', 'Detected']) expect(ownResult(s), s).toBe('pos')
    for (const s of ['Negative', 'NEG', '-', '−', 'pink', 'Not detected']) expect(ownResult(s), s).toBe('neg')
    for (const s of ['', 'maybe', 'inconclusive', '?', '1', '0', 'yes', 'no', 'Held']) expect(ownResult(s), s).toBeUndefined()
  })
})

describe('a results CSV', () => {
  it('splits on the delimiter given, keeps quoted commas, quotes and line breaks, drops a BOM and blank lines, and keeps the line each row starts on', () => {
    expect(parseCsv('\uFEFF\r\na,b,c\r\n"x, y","say ""hi""\nthere",3\r\n\r\nz,"",\r\n', ',')).toEqual({
      rows: [
        { line: 2, cells: ['a', 'b', 'c'] },
        { line: 3, cells: ['x, y', 'say "hi"\nthere', '3'] },
        { line: 6, cells: ['z', '', ''] },
      ],
    })
    expect(parseCsv('a;b\r1;2,5', ';')).toEqual({
      rows: [
        { line: 1, cells: ['a', 'b'] },
        { line: 2, cells: ['1', '2,5'] },
      ],
    })
  })

  it('stops at a quote out of place, with the rows before it and the line it is on', () => {
    expect(parseCsv('a,b\n1,"open\n2,3\n', ',')).toEqual({ rows: [{ line: 1, cells: ['a', 'b'] }], bad: { line: 2, why: 'has a quote that is never closed' } })
    expect(parseCsv('a,b\n1,"x\ny"z\n', ',')).toEqual({ rows: [{ line: 1, cells: ['a', 'b'] }], bad: { line: 3, why: 'has text straight after a closing quote' } })
    expect(parseCsv('a,b\n1,5" tube\n', ',')).toEqual({ rows: [{ line: 1, cells: ['a', 'b'] }], bad: { line: 2, why: 'has a quote inside a field' } })
    expect(parseCsv('a,"b""', ',')).toEqual({ rows: [], bad: { line: 1, why: 'has a quote that is never closed' } })
  })

  it('finds its columns by their headings, in any order, split on commas, semicolons or tabs, a blank line or two before them', () => {
    for (const d of [',', ';', '\t']) {
      const text = ['', '', ['Tube', 'Result', 'File'].join(d), ['3', 'Positive', 'IMG_1.jpg'].join(d)].join('\n')
      expect(readResults(text, 'ours.csv'), JSON.stringify(d)).toEqual({ name: 'ours.csv', rows: [{ line: 4, file: 'IMG_1.jpg', tube: '3', result: 'pos' }], bad: [] })
    }
  })

  it('says which lines it can\'t use and why, with the line numbers the file has, blank lines and all', () => {
    const got = readResults('photo,TUBE,result\nIMG_1.jpg,3,Positive\n\nIMG_1.jpg,POS,neg\nIMG_2.jpg,1,\n"IMG_2.jpg",11,Positive\nIMG_2.jpg,2,maybe\n,2,Positive\n', 'ours.csv')
    expect(got).toEqual({
      name: 'ours.csv',
      rows: [
        { line: 2, file: 'IMG_1.jpg', tube: '3', result: 'pos' },
        { line: 4, file: 'IMG_1.jpg', tube: '+', result: 'neg' },
      ],
      bad: [
        { line: 5, file: 'IMG_2.jpg', tube: '1', result: '', why: 'No result.' },
        { line: 6, file: 'IMG_2.jpg', tube: '11', result: 'Positive', why: `"11" isn't a tube: +, −, or 1 to 8.` },
        { line: 7, file: 'IMG_2.jpg', tube: '2', result: 'maybe', why: `"maybe" isn't Positive or Negative.` },
        { line: 8, file: '', tube: '2', result: 'Positive', why: 'No file name.' },
      ],
    })
  })

  it('refuses the whole file, with the line, when a quote is never closed or sits inside a field, so no later line is lost unsaid', () => {
    // An open quote in a note would swallow every line after it.
    const open = readResults('File,Tube,Result,Notes\na.png,1,Positive,"left open\nb.png,2,Negative,\nc.png,3,Positive,\n', 'ours.csv')
    expect(open).toEqual({ error: expect.stringMatching(/^ours\.csv, line 2, /) })
    expect(readResults('File,Tube,Result\na.png,1,Positive\nb.png,2,Nega"tive\n', 'ours.csv')).toEqual({ error: expect.stringMatching(/^ours\.csv, line 3, /) })
    expect(readResults('File,Tube,Result\n"a.png"x,1,Positive\n', 'ours.csv')).toEqual({ error: expect.stringMatching(/^ours\.csv, line 2, /) })
  })

  it("refuses a table downloaded from this page: its names are guarded against formulas, so a result in it could land on another photo", () => {
    const { roles, rings, read } = readPhoto(0)
    // Both names download as '=x.png.
    const rows = ['=x.png', "'=x.png"].flatMap((p) => rowsOf(item(p, { roles, rings, read }), { '1': 'pos' }))
    expect(readResults(tableCsv(rows), 'table.csv')).toEqual({ error: expect.stringMatching(/^table\.csv is a table downloaded from this page/) })
  })

  it('refuses a file without the three headings, or with two columns that could be one', () => {
    expect(readResults('IMG_1.jpg,1,Positive\nIMG_1.jpg,2,Negative', 'ours.csv')).toEqual({ error: 'The first line of ours.csv must name its columns: File, Tube and Result.' })
    expect(readResults('File,Tube,Call\na,1,Positive', 'ours.csv')).toEqual({ error: 'The first line of ours.csv must name its columns: File, Tube and Result.' })
    expect(readResults('File,Tube,Result,Lab result\na,1,Positive,Negative', 'ours.csv')).toEqual({ error: 'ours.csv has 2 columns that could be the same one: "Result" and "Lab result". Keep one of them.' })
    expect(readResults('\n\n', 'ours.csv')).toEqual({ error: 'ours.csv has nothing in it.' })
  })
})

describe('which photo a file name in a results file means', () => {
  const items = [item('run 1/IMG_1.JPG'), item('run 2/IMG_1.jpg'), item('run 2/IMG_2.jpg'), item('IMG_3.png'), item('trial/run1/a.png')]
  const match = fileMatcher(items)
  const hit = (file: string) => {
    const m = match(file)
    return 'miss' in m ? m.miss : [m.item.path, m.by]
  }

  it('is the photo whose path agrees on every folder both give, case and slashes aside', () => {
    expect(hit('run 1\\img_1.jpg')).toEqual(['run 1/IMG_1.JPG', 'path'])
    expect(hit('./run 2/IMG_1.jpg')).toEqual(['run 2/IMG_1.jpg', 'path'])
    expect(hit('run1/a.png')).toEqual(['trial/run1/a.png', 'path'])
    expect(hit('C:\\lab\\trial\\run1\\a.png')).toEqual(['trial/run1/a.png', 'path'])
    expect(hit('IMG_3.png')).toEqual(['IMG_3.png', 'path'])
  })

  it('is no photo for another folder or another extension, and says what is here', () => {
    expect(hit('run2/a.png')).toBe('No photo here has this path. trial/run1/a.png has its name.')
    expect(hit('other/run1/a.png')).toBe('No photo here has this path. trial/run1/a.png has its name.')
    expect(hit('a.jpg')).toBe('No photo here has this name.')
    expect(hit('IMG_3.jpg')).toBe('No photo here has this name.')
    expect(hit('IMG_9.jpg')).toBe('No photo here has this name.')
    // A photo added without its folder can't be matched by a path.
    expect(hit('run 3/IMG_3.png')).toBe('No photo here has this path. IMG_3.png has its name.')
  })

  it('matches a bare name only to the one photo that has it, "by name" when the photo has folders or no extension was given', () => {
    expect(hit('IMG_2.jpg')).toEqual(['run 2/IMG_2.jpg', 'name'])
    expect(hit('img_3')).toEqual(['IMG_3.png', 'name'])
    expect(hit('IMG_1.jpg')).toBe('2 photos here could be this one: run 1/IMG_1.JPG, run 2/IMG_1.jpg. Give its folder too.')
    expect(hit('IMG_1')).toBe('2 photos here could be this one: run 1/IMG_1.JPG, run 2/IMG_1.jpg. Give its folder or extension too.')
  })

  it('treats a path with no extension as a bare name with none: matched "by name" to the one photo it fits, as Windows hides extensions', () => {
    expect(hit('run 2/img_2')).toEqual(['run 2/IMG_2.jpg', 'name'])
    expect(hit('run 1\\IMG_1')).toEqual(['run 1/IMG_1.JPG', 'name'])
    expect(hit('run1/a')).toEqual(['trial/run1/a.png', 'name'])
    expect(hit('C:\\lab\\trial\\run1\\a')).toEqual(['trial/run1/a.png', 'name'])
    // Still one folder at least, every folder both give, and never two photos.
    expect(hit('run2/a')).toBe('No photo here has this path. trial/run1/a.png has its name.')
    expect(hit('run 3/IMG_3')).toBe('No photo here has this path. IMG_3.png has its name.')
    const two = fileMatcher([item('day 1/IMG_5.jpg'), item('day 1/IMG_5.png')])
    expect(two('day 1/IMG_5')).toEqual({ miss: '2 photos here could be this one: day 1/IMG_5.jpg, day 1/IMG_5.png. Give its folder or extension too.' })
    expect(two('day 1/IMG_5.png')).toMatchObject({ by: 'path' })
  })
})

describe('the import report', () => {
  const full = readPhoto(0)
  const items = [
    item('run1/a.png', { roles: full.roles, rings: full.rings, read: full.read }),
    // Read as a run of one sample: only the roles matter here.
    item('run1/b.png', { roles: ROLES.slice(0, 3), read: full.read }),
    item('run1/c.png', { status: 'label' }),
  ]
  const imp = (name: string, rows: [number, string, string, 'pos' | 'neg'][], bad: Import['bad'] = []): Import => ({ name, rows: rows.map(([line, file, tube, result]) => ({ line, file, tube, result })), bad })

  it('gives every line what became of it, and compares only lines for one photo, a tube its run has, with no other line differing', () => {
    const imports = [
      imp(
        'ours.csv',
        [
          [2, 'run1/a.png', '1', 'pos'],
          [3, 'a.png', '2', 'neg'],
          [4, 'run1/a.png', '3', 'pos'],
          [5, 'A.PNG', '3', 'neg'], // the same tube by another name, another result
          [6, 'run1/b.png', '8', 'pos'], // b's run has one sample
          [7, 'run1/b.png', '+', 'pos'],
          [8, 'run2/a.png', '4', 'pos'],
          [9, 'run1/c.png', '1', 'pos'],
          [10, 'a.png', '5', 'neg'],
        ],
        [{ line: 11, file: 'a.png', tube: '6', result: 'maybe', why: `"maybe" isn't Positive or Negative.` }],
      ),
      imp('more.csv', [[2, 'run1/a.png', '1', 'pos']]),
    ]
    const { by, lines } = judge(items, imports, { 'run1/a.png|1|1|5': 'pos' })
    expect(lines.map((l) => [l.from, l.line, l.fate, l.why])).toEqual([
      ['ours.csv', 2, 'compared', ''],
      ['ours.csv', 3, 'by-name', 'Matched to run1/a.png.'],
      ['ours.csv', 4, 'conflict', '2 lines give this tube different results (lines 4, 5). None is used.'],
      ['ours.csv', 5, 'conflict', '2 lines give this tube different results (lines 4, 5). None is used.'],
      ['ours.csv', 6, 'no-tube', "That photo's run has 1 sample."],
      ['ours.csv', 7, 'control', 'Controls are never compared.'],
      ['ours.csv', 8, 'no-photo', 'No photo here has this path. run1/a.png has its name.'],
      ['ours.csv', 9, 'not-read', "That photo isn't read yet."],
      ['ours.csv', 10, 'replaced', 'A result picked on the page replaces it.'],
      ['ours.csv', 11, 'unreadable', `"maybe" isn't Positive or Negative.`],
      ['more.csv', 2, 'compared', ''],
    ])
    expect(by.get(items[0].id)).toEqual({ '1': 'pos', '2': 'neg', '3': 'conflict', '5': 'pos' })
    expect(by.get(items[1].id)).toBeUndefined()
    // A conflicting tube is in the table with neither result, said to differ.
    const rows = rowsOf(items[0], by.get(items[0].id))
    expect(rows[4]).toMatchObject({ label: '3', own: undefined, conflict: true, verdict: undefined })
  })

  it('explains a conflict with a count and the first few lines, however many lines give the tube', () => {
    const many = imp('ours.csv', Array.from({ length: 10_000 }, (_, k) => [k + 2, 'run1/a.png', '1', k % 2 ? 'neg' : 'pos'] as [number, string, string, 'pos' | 'neg']))
    const { lines } = judge(items, [many], {})
    expect(lines[0].why).toBe('10,000 lines give this tube different results (lines 2, 3, 4, …). None is used.')
    expect(Math.max(...lines.map((l) => l.why.length))).toBeLessThan(100)
  })

  it('downloads as a CSV of every line', () => {
    const { lines } = judge(items, [imp('ours.csv', [[2, 'run1/a.png', '+', 'pos']])], {})
    expect(reportCsv(lines)).toBe('\uFEFFResults file,Line,File,Tube,Result,What happened,Why,Photo\r\nours.csv,2,run1/a.png,POS,Positive,"A control, not compared",Controls are never compared.,run1/a.png\r\n')
  })
})

describe('the table rows of a read photo', () => {
  it('give each tube its label, the call, the reader\'s own words for it, and the gap between the controls', () => {
    const { roles, rings, read } = readPhoto(0)
    const it = item('a.jpg', { roles, rings, read })
    const rows = rowsOf(it)
    expect(rows.map((r) => r.label)).toEqual(['+', '−', '1', '2', '3', '4', '5', '6', '7', '8'])
    expect(rows.every((r) => r.run === 'Valid run')).toBe(true)
    expect(rows[0].gap).toBeCloseTo(read.scale!.pc - read.scale!.nc)
    expect(rows[0].gap!).toBeGreaterThanOrEqual(20)
    rows.forEach((r, i) => {
      expect(r.call).toBe(read.tubes[i].call)
      expect(r.why).toBe(read.tubes[i].reason)
    })
    expect(rows[0].why).toBe('Positive control. Sets the yellow end of the scale.')
  })

  it('show one number per sample, the one the call came from, never on the wrong side of a cut-off from the call', () => {
    for (let seed = 0; seed < 30; seed++) {
      const { roles, rings, read } = readPhoto(seed)
      for (const r of rowsOf(item('a.jpg', { roles, rings, read })).filter((r) => r.role === 'sample')) {
        // No second number beside it: the raw colour position is gone.
        expect(Object.keys(r), `seed ${seed}`).not.toContain('place')
        const why = r.why ?? ''
        const k = Number(/(\d+)%/.exec(why)?.[1])
        if (r.call === 'pos') expect(why, `seed ${seed}`).toMatch(/^\d+% like the positive control\.$/)
        if (r.call === 'neg') expect(why, `seed ${seed}`).toMatch(/^\d+% like the negative control\.$/)
        if (r.call !== 'held') expect(k, `seed ${seed}: ${why}`).toBeGreaterThanOrEqual(80)
        if (why.startsWith('Between the controls')) expect(Math.abs(k - 50), `seed ${seed}: ${why}`).toBeLessThanOrEqual(30)
      }
    }
  }, 60_000) // thirty photos read by the reader: seconds on a slow machine

  it('round the gap between the controls down, so a run refused for a gap under 20° never shows 20', () => {
    expect([gapDegrees(19.96), gapDegrees(19.96, 1), gapDegrees(20), gapDegrees(37.04, 1)]).toEqual([19, 19.9, 20, 37])
    const { roles, rings, read } = readPhoto(0)
    const rows = rowsOf(item('a.jpg', { roles, rings, read })).map((r) => ({ ...r, gap: 19.96 }))
    expect(tableCsv(rows).split('\r\n')[1].split(',')).toContain('19.9')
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
    // Held counts every held sample, with a result of the lab's or not.
    const bare = summarise([item('a.jpg', { roles, rings, read })], rowsOf(item('a.jpg', { roles, rings, read })))
    expect(bare.verdicts.held).toBe(0)
    expect(bare.held).toBe(calls.filter((c, i) => i >= 2 && c === 'held').length)
    expect(bare.held).toBeGreaterThan(0)
    expect(sum.verdicts).toEqual({ missed: 1, differ: 1, agree: 1, held: 1, 'not-read': 0 })
    // Their positives called Negative come first, then the other differences.
    expect(differences([...rows].reverse()).map((r) => r.verdict)).toEqual(['missed', 'differ'])
  })
})

describe('the table as a CSV', () => {
  it('has a BOM, a header, a row per tube with POS and NEG for the controls, and keeps a file name from running as a formula', () => {
    const { roles, rings, read } = readPhoto(0)
    const rows = rowsOf(item('=cmd.jpg', { roles, rings, read, labelledBy: 'layout' }), { '1': 'pos' })
    const csv = tableCsv(rows.map((r) => ({ ...r, item: { ...r.item, readBy: { reader: '2', build: 'abc1234', browser: 'Firefox 140.0' } } })))
    expect(csv.startsWith('\uFEFFFile,Tube,Reader call,Why,Gap between controls (degrees),Run,Run notes,Your result,Comparison,Labels given,Reader version,Build,Browser\r\n')).toBe(true)
    const lines = csv.slice(1).trimEnd().split('\r\n')
    expect(lines).toHaveLength(11)
    expect(lines[1].split(',').slice(0, 2)).toEqual(["'=cmd.jpg", 'POS'])
    expect(lines[2].split(',')[1]).toBe('NEG')
    expect(lines[3]).toContain(",Positive,")
    expect(lines[3]).toContain(',"Samples as on the last photo, + and − clicked",')
    expect(lines[3].endsWith(',2,abc1234,Firefox 140.0')).toBe(true)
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

  it('places each tube by the tip of its liquid, so a tube filled less, its liquid lower, is still in its place', () => {
    const row = Array.from({ length: 10 }, (_, i) => disc(100 + i * 60, 100))
    // Every third tube a third full: its liquid's box starts far lower, and ends where the others do.
    const low = row.map((r, i) => (i % 3 === 0 ? { ...r, y0: r.y1 - 6, cy: r.y1 - 3 } : r))
    const got = sameLayout(row, low)
    expect('order' in got && got.order).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9])
  })
})

describe('samples filled in from the last photo once + and − are clicked', () => {
  const row = (n: number) => Array.from({ length: n }, (_, i) => disc(100 + i * 60, 100))
  const grid = Array.from({ length: 10 }, (_, i) => disc(100 + (i % 5) * 60, 100 + Math.floor(i / 5) * 120))
  /** Rings in place order and a rack's labels in that order: the rings in label order. */
  const labelled = (rings: Region[], rack: string[]) => LABELS.slice(0, rack.length).map((l) => rings[rack.indexOf(l)])
  const LABELS = ['+', '−', '1', '2', '3', '4', '5', '6', '7', '8']
  /** The last photo labelled in rack order; this photo the same places with the rack turned round, or not; fill from clicks on its + and −. */
  const fill = (places: Region[], rack: string[], turned: boolean) => {
    const now = turned ? [...rack].reverse() : rack
    const got = fillFrom(labelled(places, rack), places, now.indexOf('+'), now.indexOf('−'))
    return 'order' in got ? { by: got.by, labels: got.order.map((k, i) => [now[k], LABELS[i]]) } : got
  }
  const right = (n: number) => LABELS.slice(0, n).map((l) => [l, l])
  const cases: [string, Region[], string[]][] = [
    // The review's rack: + in the middle, at the same place both ways round; only − tells them apart.
    ['+ in the middle of seven', row(7), ['1', '2', '−', '+', '3', '4', '5']],
    ['controls at the ends', row(10), LABELS],
    ['controls side by side in the middle', row(10), ['1', '2', '3', '+', '−', '4', '5', '6', '7', '8']],
    ['two rows of five', grid, LABELS],
    ['a row of nine with + at its centre', row(9), ['−', '1', '2', '3', '+', '4', '5', '6', '7']],
  ]
  for (const [name, places, rack] of cases)
    it(`gives each sample its own number, the rack as it was or turned round: ${name}`, () => {
      expect(fill(places, rack, false)).toEqual({ by: 'layout', labels: right(rack.length) })
      expect(fill(places, rack, true)).toEqual({ by: 'turned', labels: right(rack.length) })
    })

  it('fills in nothing where + and − are where neither way round has them, or the rings differ, or a tube is a close call', () => {
    const last = labelled(row(10), LABELS)
    expect(fillFrom(last, row(10), 3, 4)).toEqual({ why: "+ and − aren't where the last photo had them, as it was or turned round." })
    // The controls swapped: neither way round has + there.
    expect(fillFrom(last, row(10), 1, 0)).toEqual({ why: "+ and − aren't where the last photo had them, as it was or turned round." })
    expect(fillFrom(last, row(9), 0, 1)).toEqual({ why: 'this photo has 9 rings and the last one had 10.' })
    expect(fillFrom(last, grid, 0, 1)).toEqual({ why: 'the tubes sit differently from the last photo.' })
    const slid = row(10).map((r, i) => (i === 4 || i === 5 ? disc(r.cx + 30, 100) : r))
    expect(fillFrom(last, slid, 0, 1)).toEqual({ why: 'the tubes sit differently from the last photo.' })
    // One tube moved off its place.
    const one = row(10).map((r, i) => (i === 4 ? disc(r.cx + 30, r.cy + 60) : r))
    expect(fillFrom(last, one, 0, 1)).toEqual({ why: 'the tubes sit differently from the last photo.' })
  })

  it("a rack turned round, its yellow and pink samples where the controls were, is read the right way round", () => {
    // Seed 0 photographed, then the row turned round: the tubes in reverse order along the same places.
    const shot = photograph(makeRun(0))
    const found = findRings(shot.img)
    const rings = shot.tubes.map(([x, y]) => found.find((r) => x >= r.x0 && x <= r.x1 && y >= r.y0 && y <= r.y1)!)
    const turnedRings = [...rings].reverse() // label order on the turned rack: + at the far end
    const got = fillFrom(rings, rings, rings.indexOf(turnedRings[0]), rings.indexOf(turnedRings[1]))
    expect('order' in got && got.by).toBe('turned')
    expect('order' in got && got.order.map((k) => rings[k])).toEqual(turnedRings)
  })
})

describe('the browser that read a photo', () => {
  it('is named with its version from its user agent', () => {
    const ua = {
      'Chrome 142.0.7444.59': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.7444.59 Safari/537.36',
      'Edge 142.0.3595.53': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36 Edg/142.0.3595.53',
      'Firefox 145.0': 'Mozilla/5.0 (X11; Linux x86_64; rv:145.0) Gecko/20100101 Firefox/145.0',
      'Safari 26.1': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Safari/605.1.15',
    }
    for (const [name, s] of Object.entries(ua)) expect(browserOf(s)).toBe(name)
    expect(browserOf('')).toBe('Unknown')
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
