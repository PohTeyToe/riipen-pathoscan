// The bulk reader's logic without the page: what a photo in the batch holds, the table's rows, the comparison
// with a lab's own results, the CSV in and out, and the samples filled in from the last photo. The reading itself
// is the field app's (src/app/reader.ts), unchanged, so a call here is the call a grower would see.

import type { Region } from '../lib/find'
import { QC, type Call, type RunRead } from '../lib/readers'
import type { Role } from '../lib/synth'
import { cell } from '../app/csv'
import { LABELS } from '../app/reader'
import { outcomeLabel } from '../app/run'

/**
 * Where a photo is in the batch. waiting: added, not yet opened (the one being opened is the batch's `busy`);
 * label: ready for a person to check its rings and labels; reading: labelled, being read; read: done; error:
 * it couldn't be opened or read; left-out: a person set it aside (not a photo of tubes, say).
 */
export type Status = 'waiting' | 'label' | 'reading' | 'read' | 'error' | 'left-out'

/** What read a photo: the reader's version, the page's build and the browser, which decodes the JPEG. */
export interface ReadBy {
  reader: string
  build: string
  browser: string
}

export interface Item {
  /** The file's path in what was added, its size and its date: the same photo added twice is the same item. */
  id: string
  /** The path inside the folder that was added, or the file's name. */
  path: string
  name: string
  /** The order photos were added in, then by name: the queue's order. */
  seq: number
  status: Status
  /** Why it couldn't be opened or read; or, waiting, why it must be added again. */
  error?: string
  /** The photo as the app keeps it: no more than 1,400 px on its long side (src/app/camera.ts). */
  width?: number
  height?: number
  /** The finder's boxes on the kept photo. */
  found?: Region[]
  /** The labelled rings in label order (+, −, then samples 1 up), and their roles, from the order a person gave. */
  rings?: Region[]
  roles?: Role[]
  /** How the labels were given: tube by tube, or + and − clicked and the samples filled in from the last photo (as it was, or turned round). */
  labelledBy?: LabelledBy
  /** When the labels were accepted: the latest is "the last photo" samples are filled in from. */
  labelledAt?: number
  /** Straight from readTubes. */
  read?: RunRead
  readBy?: ReadBy
  /** A small picture of each tube, in label order, as a data URL. */
  crops?: string[]
}

export type LabelledBy = 'hand' | 'layout' | 'turned'
export const LABELLED_WORD: Record<LabelledBy, string> = {
  hand: 'Tube by tube',
  layout: 'Samples as on the last photo, + and − clicked',
  turned: 'Samples as on the last photo turned round, + and − clicked',
}

export type Own = 'pos' | 'neg'

/** How a sample's call compares with the lab's own result. missed: their positive, called Negative. */
export type Verdict = 'missed' | 'differ' | 'agree' | 'held' | 'not-read'

export interface Row {
  item: Item
  /** Index in label order. */
  i: number
  label: string
  role: Role
  call: Call
  /**
   * The reader's own words for this tube, unless the run's reason already says them: for a sample, how like a
   * control it is, the number the cut-offs apply to (a held tube's is the field app's held reason).
   */
  why?: string
  /** How far apart the controls' colours are, in degrees of hue. */
  gap?: number
  /** "Valid run", or the app's words for a refused one: "Invalid run" or "Photo not read". */
  run: string
  /** Why the run was refused, or what to check on a valid one. */
  runWhy: string[]
  own?: Own
  /** The lab's results for this tube differ: none is used. */
  conflict?: boolean
  verdict?: Verdict
}

export const CALL_WORD: Record<Call, string> = { pos: 'Positive', neg: 'Negative', held: 'Held' }
export const OWN_WORD: Record<Own, string> = { pos: 'Positive', neg: 'Negative' }
export const VERDICT_WORD: Record<Verdict, string> = {
  missed: 'Their positive, called Negative',
  differ: 'Their negative, called Positive',
  agree: 'Agree',
  held: 'Held',
  'not-read': 'Run not valid',
}
/** The fewest degrees of hue the controls must be apart for the reader to read a run. */
export const MIN_GAP = QC.minControlGap

/**
 * The gap between the controls to `digits` decimals, rounded down: a run refused for a gap under MIN_GAP never
 * shows MIN_GAP or more, and a valid one never shows less.
 */
export const gapDegrees = (gap: number, digits = 0) => Math.floor(gap * 10 ** digits) / 10 ** digits

/** A tube's label as the CSV writes it: the app's own CSV says POS and NEG, so a spreadsheet never reads + as a sum. */
export const csvTube = (label: string) => (label === '+' ? 'POS' : label === '−' ? 'NEG' : label)

/** What a read photo came to, in the field app's words: "Valid run", "Invalid run" or "Photo not read". */
export const runWord = (read: RunRead, roles: Role[]) => (read.status === 'failed' ? outcomeLabel({ outcome: 'failed', read, roles, taps: [] }) : 'Valid run')

/** The table's rows for one read photo, one per tube in label order, compared with the lab's results `own` (by label). */
export function rowsOf(item: Item, own: Partial<Record<string, Own | 'conflict'>> = {}): Row[] {
  const { read, roles } = item
  if (!read || !roles) return []
  const failed = read.status === 'failed'
  const gap = read.scale && read.scale.pc - read.scale.nc
  const run = runWord(read, roles)
  return roles.map((role, i): Row => {
    const t = read.tubes[i]
    const label = LABELS[i]
    const mine = own[label] === 'conflict' ? undefined : own[label]
    return {
      item,
      i,
      label,
      role,
      call: t.call,
      why: t.reason && !read.flags.includes(t.reason) ? t.reason : undefined,
      gap,
      run,
      runWhy: read.flags,
      own: mine,
      conflict: own[label] === 'conflict' || undefined,
      verdict: role === 'sample' && mine ? verdict(failed, t.call, mine) : undefined,
    }
  })
}

function verdict(failed: boolean, call: Call, own: Own): Verdict {
  if (failed) return 'not-read'
  if (call === 'held') return 'held'
  if (call === own) return 'agree'
  return own === 'pos' ? 'missed' : 'differ'
}

export interface Summary {
  photos: number
  valid: number
  invalid: number
  notRead: number
  samples: number
  /** Samples the reader held in valid runs: for a person to read. (Every sample of a run that isn't valid is held too.) */
  held: number
  /** Samples with a recorded result, and how each compares. */
  compared: number
  verdicts: Record<Verdict, number>
}

export function summarise(items: Item[], rows: Row[]): Summary {
  const read = items.filter((i) => i.status === 'read' && i.read)
  const verdicts: Record<Verdict, number> = { missed: 0, differ: 0, agree: 0, held: 0, 'not-read': 0 }
  for (const r of rows) if (r.verdict) verdicts[r.verdict]++
  const runs = read.map((i) => rowsOf(i)[0]?.run)
  return {
    photos: read.length,
    valid: runs.filter((r) => r === 'Valid run').length,
    invalid: runs.filter((r) => r === 'Invalid run').length,
    notRead: runs.filter((r) => r === 'Photo not read').length,
    samples: rows.filter((r) => r.role === 'sample').length,
    held: rows.filter((r) => r.role === 'sample' && r.call === 'held' && r.run === 'Valid run').length,
    compared: rows.filter((r) => r.verdict).length,
    verdicts,
  }
}

/** The rows to look at first: their positives called Negative, then the other differences. */
export const differences = (rows: Row[]) => [...rows.filter((r) => r.verdict === 'missed'), ...rows.filter((r) => r.verdict === 'differ')]

// ---- The lab's own results ----

/** Text from a spreadsheet, spaces off, in capitals. */
const plain = (s: string) => s.trim().toUpperCase()

/** A tube's label as the page knows it (+, −, 1 to 8) from the ways a spreadsheet may write it, or undefined. */
export function tubeLabel(s: string): string | undefined {
  const t = plain(s).replace(/[\s_.]+/g, ' ')
  if (/^(\+|POS|P|PC|\+C|C\+|POS(ITIVE)?( CONTROL)?|CONTROL \+)$/.test(t)) return '+'
  if (/^([-−–]|NEG|N|NC|-C|C-|NEG(ATIVE)?( CONTROL)?|CONTROL -)$/.test(t)) return '−'
  const n = /^(?:(?:S|SAMPLE|T|TUBE)\s?#?\s?)?0?([1-8])$/.exec(t)
  return n ? n[1] : undefined
}

/** A recorded result: Positive or Negative, POS or NEG, + or −, Detected or Not detected, Yellow or Pink. Anything else is undefined. */
export function ownResult(s: string): Own | undefined {
  const t = plain(s)
  if (/^(\+|POS|POSITIVE|DETECTED|YELLOW)$/.test(t)) return 'pos'
  if (/^([-−–]|NEG|NEGATIVE|NOT DETECTED|PINK)$/.test(t)) return 'neg'
  return undefined
}

/** A CSV row, with the line of the file it starts on. */
export interface CsvRow {
  line: number
  cells: string[]
}

/**
 * A CSV's rows split on `delim`, a BOM dropped, blank rows left out, each row with the line it starts on. Strict
 * about quotes: a field in quotes must close them before the next delimiter or line, and a quote anywhere else
 * is out of place. Either stops the reading there: `rows` are those before it, and `bad` says where and why.
 */
export function parseCsv(text: string, delim: string): { rows: CsvRow[]; bad?: { line: number; why: string } } {
  text = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  const rows: CsvRow[] = []
  let [cells, f, line, at] = [[] as string[], '', 1, 1]
  for (let k = 0; k <= text.length; k++) {
    if (text[k] === '"') {
      if (f) return { rows, bad: { line, why: 'has a quote inside a field' } }
      const opened = line
      for (k++; text[k] !== '"' || text[k + 1] === '"'; k++) {
        if (k >= text.length) return { rows, bad: { line: opened, why: 'has a quote that is never closed' } }
        if (text[k] === '"') k++
        else if (text[k] === '\n') line++
        f += text[k]
      }
      if (k + 1 < text.length && text[k + 1] !== delim && text[k + 1] !== '\n') return { rows, bad: { line, why: 'has text straight after a closing quote' } }
    } else if (text[k] === delim) cells.push(f), (f = '')
    else if (text[k] === '\n' || k === text.length) {
      cells.push(f)
      if (cells.some((x) => x.trim())) rows.push({ line: at, cells })
      ;[cells, f, at] = [[], '', ++line]
    } else f += text[k]
  }
  return { rows }
}

/** The headings a results file's columns go by, case aside. */
export const HEADINGS = { file: ['File', 'File name', 'Photo'], tube: ['Tube'], result: ['Result', 'Lab result', 'Your result'] } as const
/** The column only this page's own download has: such a file is refused. */
const OWN_EXPORT = 'READER CALL'

/** One line of a results file that gives a result: the line it is on, the file name as written, the tube's label (+, −, 1 to 8). */
export interface ResultRow {
  line: number
  file: string
  tube: string
  result: Own
}

/** A results file as loaded: every line that gives a result, and every other line with text on it, with why it can't be used. */
export interface Import {
  name: string
  rows: ResultRow[]
  bad: { line: number; file: string; tube: string; result: string; why: string }[]
}

/**
 * The lab's own results file: a first line of headings naming the three columns (HEADINGS: File, Tube and
 * Result), split on commas, semicolons or tabs, whichever finds them. Each later line is one tube's result. A
 * file is refused whole, nothing of it used, if its headings name two columns that could be the same one, if
 * it lacks one of the three, if it is a table downloaded from this page, or if a quote is out of place.
 */
export function readResults(text: string, name: string): Import | { error: string } {
  let bad: { line: number; why: string } | undefined
  for (const delim of [',', ';', '\t']) {
    const got = parseCsv(text, delim)
    bad ??= got.bad
    const [head, ...body] = got.rows
    if (!head) continue
    const heads = head.cells.map((h) => plain(h).replace(/\s+/g, ' '))
    const at = Object.fromEntries(
      Object.entries(HEADINGS).map(([k, names]) => [k, heads.flatMap((h, i) => (names.some((n) => n.toUpperCase() === h) ? [i] : []))]),
    ) as Record<keyof typeof HEADINGS, number[]>
    if (!at.file.length || !at.tube.length) continue
    if (heads.includes(OWN_EXPORT))
      return { error: `${name} is a table downloaded from this page (it has a "Reader call" column). Load your lab's own results file: the page compares the reader with your results, never with itself.` }
    if (!at.result.length) continue
    const two = Object.values(at).find((c) => c.length > 1)
    if (two) return { error: `${name} has ${two.length} columns that could be the same one: ${two.map((i) => `"${head.cells[i].trim()}"`).join(' and ')}. Keep one of them.` }
    if (got.bad) return { error: unreadable(name, got.bad) }
    const out: Import = { name, rows: [], bad: [] }
    for (const { line, cells } of body) {
      const [file, tube, result] = [at.file[0], at.tube[0], at.result[0]].map((c) => (cells[c] ?? '').trim())
      const [label, own] = [tubeLabel(tube), ownResult(result)]
      const why = !file
        ? 'No file name.'
        : !label
          ? tube
            ? `"${tube}" isn't a tube: +, −, or 1 to 8.`
            : 'No tube.'
          : !own
            ? result
              ? `"${result}" isn't Positive or Negative.`
              : 'No result.'
            : undefined
      if (why || !label || !own) out.bad.push({ line, file, tube, result, why: why! })
      else out.rows.push({ line, file, tube: label, result: own })
    }
    return out
  }
  if (bad) return { error: unreadable(name, bad) }
  if (!text.trim()) return { error: `${name} has nothing in it.` }
  return { error: `The first line of ${name} must name its columns: ${HEADINGS.file[0]}, ${HEADINGS.tube[0]} and ${HEADINGS.result[0]}.` }
}

const unreadable = (name: string, bad: { line: number; why: string }) =>
  `${name}, line ${bad.line}, ${bad.why}. A field with a quote or a comma in it must be in quotes, its own quotes doubled (""). Fix that line and load the file again; nothing from it was used.`

/** File name endings a browser may open as a photo. */
export const PHOTO_EXT = /\.(jpe?g|png|webp|gif|bmp|tiff?|heic|heif|avif)$/i

/** Which photo a file name in a results file means: one photo and how it was matched, or why none. */
export type Match = { item: Item; by: 'path' | 'name' } | { miss: string }

/**
 * Which photo a file name in a results file means, case aside (as Windows and macOS see file names). A name
 * with a photo's extension must have that extension; one without matches a photo's name less its extension.
 * A path (a name with folders) means the one photo with that name whose path agrees with it on every folder
 * both give, at least one of them; a bare name, the one photo with that name. A line that gave no extension, or
 * a bare name for a photo in a folder, is matched "by name" (without its folder or extension), and the import
 * report says so. Two photos that fit, or none, and the line matches no photo. Made once for a set of photos,
 * as it is asked of every line.
 */
export function fileMatcher(items: Item[]): (file: string) => Match {
  const parts = (p: string) =>
    p
      .trim()
      .replaceAll('\\', '/')
      .toLowerCase()
      .split('/')
      .filter((x) => x && x !== '.')
  const [names, stems] = [new Map<string, { item: Item; p: string[] }[]>(), new Map<string, { item: Item; p: string[] }[]>()]
  for (const item of items) {
    const p = parts(item.path)
    const name = p[p.length - 1] ?? ''
    for (const [map, k] of [[names, name], [stems, name.replace(PHOTO_EXT, '')]] as const) map.set(k, [...(map.get(k) ?? []), { item, p }])
  }
  return (file) => {
    const f = parts(file)
    const name = f[f.length - 1] ?? ''
    const ext = PHOTO_EXT.test(name)
    const hits = (ext ? names : stems).get(name) ?? []
    const list = (ps: { item: Item }[]) => `${ps.slice(0, 3).map((h) => h.item.path).join(', ')}${ps.length > 3 ? ', …' : ''}`
    // The name is matched; a path's folders must then agree with the photo's on every folder both give.
    const dirs = f.slice(0, -1)
    const on = hits.filter(({ p }) => {
      const k = Math.min(p.length - 1, dirs.length)
      return p.slice(-1 - k, -1).every((x, i) => x === dirs[dirs.length - k + i]) && (k >= 1 || !dirs.length)
    })
    if (on.length === 1) return { item: on[0].item, by: ext && (dirs.length || on[0].p.length === 1) ? 'path' : 'name' }
    if (on.length > 1) return { miss: `${on.length} photos here could be this one: ${list(on)}. Give ${!ext ? 'its folder or extension' : dirs.length ? 'more of its folders' : 'its folder'} too.` }
    if (dirs.length && hits.length) return { miss: `No photo here has this path. ${list(hits)} ${hits.length === 1 ? 'has' : 'have'} its name.` }
    return { miss: 'No photo here has this name.' }
  }
}

/** Results picked on the page, by photo and tube (typedKey): a result, or 'none' for "no result", whatever a file says. */
export type Typed = Record<string, Own | 'none'>
export const typedKey = (item: Item, label: string) => `${item.id}|${label}`

/** What became of a line of a results file. */
export type Fate = 'compared' | 'by-name' | 'control' | 'not-read' | 'no-tube' | 'conflict' | 'replaced' | 'no-photo' | 'unreadable'

export const FATE_WORD: Record<Fate, string> = {
  compared: 'Compared',
  'by-name': 'Compared, matched without its folder or extension',
  control: 'A control, not compared',
  'not-read': 'Photo not read',
  'no-tube': 'No such tube in that run',
  conflict: 'Conflict, not used',
  replaced: 'Replaced on the page',
  'no-photo': 'Matches no photo',
  unreadable: "Line can't be read",
}

/** A line of a results file and what became of it. */
export interface Line {
  /** The results file's name, and the line as the file numbers it. */
  from: string
  line: number
  file: string
  tube: string
  result: string
  fate: Fate
  why: string
  /** The photo it was matched to. */
  photo?: string
}

export interface Judged {
  /** Each photo's results by tube label, or 'conflict' where the lab's lines for a tube differ. */
  by: Map<string, Partial<Record<string, Own | 'conflict'>>>
  /** Every line of every results file loaded, file by file in line order, each with what became of it. */
  lines: Line[]
  /** The tubes (typedKey) a results file gives a result for. */
  filed: Set<string>
}

/**
 * The lab's results against the photos here: a line is compared only if it names one photo, a tube that photo's
 * run has, and no other line gives that tube a different result. Lines that differ for a tube (through
 * different spellings of the photo's name too) are both left out. A result picked on the page replaces every
 * line for its tube. Every line ends up in `lines` with what became of it: nothing is dropped unsaid.
 */
export function judge(items: Item[], imports: Import[], typed: Typed): Judged {
  const match = fileMatcher(items)
  const lines: Line[] = []
  const tubes = new Map<string, { item: Item; tube: string; hits: { line: Line; result: Own; byName: boolean }[] }>()
  for (const imp of imports) {
    const mine: Line[] = imp.bad.map((b) => ({ from: imp.name, ...b, fate: 'unreadable' as const }))
    for (const r of imp.rows) {
      const m = match(r.file)
      const line: Line = { from: imp.name, line: r.line, file: r.file, tube: r.tube, result: OWN_WORD[r.result], fate: 'no-photo', why: 'miss' in m ? m.miss : '' }
      mine.push(line)
      if ('miss' in m) continue
      line.photo = m.item.path
      const k = typedKey(m.item, r.tube)
      const t = tubes.get(k) ?? { item: m.item, tube: r.tube, hits: [] }
      t.hits.push({ line, result: r.result, byName: m.by === 'name' })
      tubes.set(k, t)
    }
    lines.push(...mine.sort((a, b) => a.line - b.line))
  }
  const by: Judged['by'] = new Map()
  const put = (id: string, tube: string, v: Own | 'conflict' | undefined) => {
    const mine = by.get(id) ?? {}
    if (v) mine[tube] = v
    else delete mine[tube]
    by.set(id, mine)
  }
  for (const [k, { item, tube, hits }] of tubes) {
    const n = item.status === 'read' && item.read ? (item.roles?.length ?? 0) : 0
    const differ = new Set(hits.map((h) => h.result)).size > 1
    const [fate, why]: [Fate, string] =
      k in typed
        ? ['replaced', 'A result picked on the page replaces it.']
        : differ
          ? ['conflict', `${hits.length.toLocaleString('en')} lines give this tube different results (lines ${hits.slice(0, 3).map((h) => `${h.line.line}${h.line.from === hits[0].line.from ? '' : ` of ${h.line.from}`}`).join(', ')}${hits.length > 3 ? ', …' : ''}). None is used.`]
          : !n
            ? ['not-read', item.status === 'left-out' ? 'That photo was left out.' : item.status === 'error' ? "That photo couldn't be opened." : "That photo isn't read yet."]
            : !LABELS.slice(0, n).includes(tube)
              ? ['no-tube', `That photo's run has ${n - 2} sample${n === 3 ? '' : 's'}.`]
              : tube === '+' || tube === '−'
                ? ['control', 'Controls are never compared.']
                : ['compared', '']
    for (const h of hits) {
      h.line.fate = fate === 'compared' && h.byName ? 'by-name' : fate
      h.line.why = fate === 'compared' && h.byName ? `Matched to ${item.path}.` : why
    }
    if (fate === 'compared') put(item.id, tube, hits[0].result)
    if (fate === 'conflict') put(item.id, tube, 'conflict')
  }
  for (const [k, v] of Object.entries(typed)) {
    const cut = k.lastIndexOf('|')
    put(k.slice(0, cut), k.slice(cut + 1), v === 'none' ? undefined : v)
  }
  return { by, lines, filed: new Set(tubes.keys()) }
}

/** The import report as a CSV: every line of every results file loaded, with what became of it and why. */
export function reportCsv(lines: Line[]): string {
  const head = ['Results file', 'Line', 'File', 'Tube', 'Result', 'What happened', 'Why', 'Photo']
  const body = lines.map((l) => [l.from, l.line, l.file, csvTube(l.tube), l.result, FATE_WORD[l.fate], l.why, l.photo].map(cell))
  return '\uFEFF' + [head.map(cell), ...body].map((l) => l.join(',')).join('\r\n') + '\r\n'
}

// ---- The table as a CSV ----

const HEADER = [
  'File',
  'Tube',
  'Reader call',
  'Why',
  'Gap between controls (degrees)',
  'Run',
  'Run notes',
  'Your result',
  'Comparison',
  'Labels given',
  'Reader version',
  'Build',
  'Browser',
]

/**
 * The table as a CSV, one row per tube, photo by photo: a UTF-8 BOM so Excel reads it right, then a header.
 * Each row names the reader version, build and browser that read its photo.
 */
export function tableCsv(rows: Row[]): string {
  const lines = rows.map((r) =>
    [
      r.item.path,
      csvTube(r.label),
      CALL_WORD[r.call],
      r.why,
      r.gap === undefined ? undefined : gapDegrees(r.gap, 1),
      r.run,
      r.runWhy.join('; '),
      r.own && OWN_WORD[r.own],
      r.conflict ? 'Your results differ' : r.verdict && VERDICT_WORD[r.verdict],
      LABELLED_WORD[r.item.labelledBy ?? 'hand'],
      r.item.readBy?.reader,
      r.item.readBy?.build,
      r.item.readBy?.browser,
    ].map(cell),
  )
  return '\uFEFF' + [HEADER.map(cell), ...lines].map((l) => l.join(',')).join('\r\n') + '\r\n'
}

// ---- Samples filled in from the last photo ----

export type Layout = { order: number[] } | { why: string }

/**
 * Whether the rings on this photo sit as the last photo's labelled rings did, and if so the label order that
 * layout gives (indices into `rings`, + first). Each tube is placed by the tip of its liquid, which a fuller or
 * emptier tube doesn't move. Both sets are moved to a common centre and size, so a photo taken a little nearer
 * or to one side still matches. Each labelled ring must have one ring here within half the usual space between
 * tubes and nearer by a third of that space than any other (no close calls), and no ring here may be claimed
 * twice. `turned`: the last layout turned round (half a turn about its middle), as a rack turned round on the
 * bench would be.
 */
export function sameLayout(last: Region[], rings: Region[], turned = false): Layout {
  if (last.length !== rings.length) return { why: `this photo has ${rings.length} rings and the last one had ${last.length}.` }
  const norm = (rs: Region[], k: number) => {
    // Each tube by the middle of its liquid's lowest edge: the tip of the tube, where it sits in the rack. A
    // tube filled less has its liquid's middle lower, but its tip in the same place.
    const at = rs.map((r) => [r.cx, r.y1])
    const [mx, my] = [mean(at.map((p) => p[0])), mean(at.map((p) => p[1]))]
    const size = Math.sqrt(mean(at.map(([x, y]) => (x - mx) ** 2 + (y - my) ** 2)))
    return size > 0 ? at.map(([x, y]) => [(k * (x - mx)) / size, (k * (y - my)) / size]) : undefined
  }
  const [a, b] = [norm(last, turned ? -1 : 1), norm(rings, 1)]
  const differ = { why: 'the tubes sit differently from the last photo.' }
  if (!a || !b) return differ
  const d = (p: number[], q: number[]) => Math.hypot(p[0] - q[0], p[1] - q[1])
  const space = median(a.map((p, i) => Math.min(...a.filter((_, j) => j !== i).map((q) => d(p, q)))))
  const order: number[] = []
  for (const p of a) {
    const near = b.map((q, j) => [d(p, q), j]).sort((x, y) => x[0] - y[0])
    const [best, next] = [near[0], near[1]]
    if (best[0] > space / 2 || (next && next[0] - best[0] < space / 3) || order.includes(best[1])) return differ
    order.push(best[1])
  }
  return { order }
}

/**
 * The samples' labels from the last photo, once a person has clicked + (ring `pc`) and − (ring `nc`) here: the
 * label order of the last photo as it was, or turned round, that puts + and − on exactly those rings. Only one
 * may: none, or two that differ, and the samples are labelled by hand. Place alone can't see samples that
 * changed places while the controls stayed put.
 */
export function fillFrom(last: Region[], rings: Region[], pc: number, nc: number): { order: number[]; by: 'layout' | 'turned' } | { why: string } {
  const ways = [false, true].map((turned) => ({ got: sameLayout(last, rings, turned), by: turned ? ('turned' as const) : ('layout' as const) }))
  const fit = ways.flatMap(({ got, by }) => ('order' in got && got.order[0] === pc && got.order[1] === nc ? [{ order: got.order, by }] : []))
  if (fit.length === 1) return fit[0]
  // Half a turn leaves only the middle in place, so two ways can't both put + and − on the same two tubes; were
  // a layout ever to, the samples could go either way, and are left to the person.
  if (fit.length) return { why: 'the last photo fits here both ways round, so its samples could go either way.' }
  const placed = ways.find((w) => 'order' in w.got)
  return placed ? { why: "+ and − aren't where the last photo had them, as it was or turned round." } : (ways[0].got as { why: string })
}

/** The browser and its version from its user agent, as the export names it: browsers decode a JPEG a little differently. */
export function browserOf(ua: string) {
  for (const [re, name] of [
    [/Edg\/([\d.]+)/, 'Edge'],
    [/OPR\/([\d.]+)/, 'Opera'],
    [/Firefox\/([\d.]+)/, 'Firefox'],
    [/HeadlessChrome\/([\d.]+)/, 'Headless Chrome'],
    [/Chrome\/([\d.]+)/, 'Chrome'],
    [/Version\/([\d.]+).*Safari\//, 'Safari'],
  ] as const) {
    const m = re.exec(ua)
    if (m) return `${name} ${m[1]}`
  }
  return ua || 'Unknown'
}

const mean = (xs: number[]) => xs.reduce((s, x) => s + x, 0) / xs.length
const median = (xs: number[]) => {
  const s = [...xs].sort((x, y) => x - y)
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2
}

/** The folder every path is in, with its slash, or '': what the queue leaves off each name. */
export function commonFolder(paths: string[]) {
  if (!paths.length) return ''
  let dir = paths[0].slice(0, paths[0].lastIndexOf('/') + 1)
  for (const p of paths) while (dir && !p.startsWith(dir)) dir = dir.slice(0, dir.slice(0, -1).lastIndexOf('/') + 1)
  return dir
}

/** Natural order for paths: IMG_2 before IMG_10. */
export const byPath = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })
