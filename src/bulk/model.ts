// The bulk reader's logic without the page: what a photo in the batch holds, the table's rows, the comparison
// with a lab's own results, the CSV in and out, and the "same layout as the last photo" check. The reading itself
// is the field app's (src/app/reader.ts), unchanged, so a call here is the call a grower would see.

import type { Region } from '../lib/find'
import { QC, type Call, type RunRead } from '../lib/readers'
import type { Role } from '../lib/synth'
import { cell } from '../app/csv'
import { LABELS } from '../app/reader'
import { heldReason, outcomeLabel } from '../app/run'

/**
 * Where a photo is in the batch. waiting: added, not yet opened; preparing: being opened and its tubes found;
 * label: ready for a person to check its rings and labels; reading: labelled, being read; read: done; error:
 * it couldn't be opened or read; left-out: a person set it aside (not a photo of tubes, say).
 */
export type Status = 'waiting' | 'preparing' | 'label' | 'reading' | 'read' | 'error' | 'left-out'

export interface Item {
  /** The file's path in what was added, its size and its date: the same photo added twice is the same item. */
  id: string
  /** The path inside the folder that was added, or the file's name. */
  path: string
  name: string
  /** The order photos were added in, then by name: the queue's order. */
  seq: number
  status: Status
  error?: string
  /** The photo as the app keeps it: no more than 1,400 px on its long side (src/app/camera.ts). */
  width?: number
  height?: number
  /** The finder's boxes on the kept photo. */
  found?: Region[]
  /** The labelled rings in label order (+, −, then samples 1 up), and their roles, from the order a person gave. */
  rings?: Region[]
  roles?: Role[]
  /** How the labels were given: tube by tube, or as the last photo's layout, shown and accepted. */
  labelledBy?: 'hand' | 'layout'
  /** When the labels were accepted: the latest is "the last photo" the layout offer compares with. */
  labelledAt?: number
  /** Straight from readTubes. */
  read?: RunRead
  /** A small picture of each tube, in label order, as a data URL. */
  crops?: string[]
}

export type Own = 'pos' | 'neg'

/** One recorded result: from a loaded CSV, or typed on the page (typed ones come later, so they win). */
export interface OwnRow {
  file: string
  tube: string
  result: Own
}

/** How a sample's call compares with the lab's own result. missed: their positive, called Negative. */
export type Verdict = 'missed' | 'differ' | 'agree' | 'held' | 'not-read'

export interface Row {
  item: Item
  /** Index in label order. */
  i: number
  label: string
  role: Role
  /** Where the colour sits between the negative control (0%) and the positive control (100%). */
  place?: number
  call: Call
  /** Why the reader held this tube, unless the run's own reason already says it. */
  why?: string
  /** How far apart the controls' colours are, in degrees of hue. */
  gap?: number
  /** "Valid run", or the app's words for a refused one: "Invalid run" or "Photo not read". */
  run: string
  /** Why the run was refused, or what to check on a valid one. */
  runWhy: string[]
  own?: Own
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

/** A tube's label as the CSV writes it: the app's own CSV says POS and NEG, so a spreadsheet never reads + as a sum. */
export const csvTube = (label: string) => (label === '+' ? 'POS' : label === '−' ? 'NEG' : label)

/** What a read photo came to, in the field app's words: "Valid run", "Invalid run" or "Photo not read". */
export const runWord = (read: RunRead, roles: Role[]) => (read.status === 'failed' ? outcomeLabel({ outcome: 'failed', read, roles, taps: [] }) : 'Valid run')

/** The table's rows for one read photo, one per tube in label order, compared with the lab's results `own` (by label). */
export function rowsOf(item: Item, own: Partial<Record<string, Own>> = {}): Row[] {
  const { read, roles } = item
  if (!read || !roles) return []
  const failed = read.status === 'failed'
  const gap = read.scale && read.scale.pc - read.scale.nc
  const run = runWord(read, roles)
  return roles.map((role, i): Row => {
    const t = read.tubes[i]
    const label = LABELS[i]
    const mine = own[label]
    return {
      item,
      i,
      label,
      role,
      place: role === 'sample' && t.s !== undefined ? Math.round(t.s * 100) : undefined,
      call: t.call,
      why: role === 'sample' ? heldReason(read, i) : undefined,
      gap,
      run,
      runWhy: read.flags,
      own: mine,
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
    compared: rows.filter((r) => r.verdict).length,
    verdicts,
  }
}

/** The rows to look at first: their positives called Negative, then the other differences. */
export const differences = (rows: Row[]) => [...rows.filter((r) => r.verdict === 'missed'), ...rows.filter((r) => r.verdict === 'differ')]

// ---- The lab's own results ----

/** Text from a spreadsheet: a leading apostrophe (a guard against formulas) and spaces off, in capitals. */
const plain = (s: string) => s.trim().replace(/^'/, '').trim().toUpperCase()

/** A tube's label as the page knows it (+, −, 1 to 8) from the ways a spreadsheet may write it, or undefined. */
export function tubeLabel(s: string): string | undefined {
  const t = plain(s).replace(/[\s_.]+/g, ' ')
  if (/^(\+|POS|P|PC|\+C|C\+|POS(ITIVE)?( CONTROL)?|CONTROL \+)$/.test(t)) return '+'
  if (/^([-−–]|NEG|N|NC|-C|C-|NEG(ATIVE)?( CONTROL)?|CONTROL -)$/.test(t)) return '−'
  const n = /^(?:(?:S|SAMPLE|T|TUBE)\s?#?\s?)?0?([1-8])$/.exec(t)
  return n ? n[1] : undefined
}

/** A recorded result from the ways a lab may write it, or undefined. */
export function ownResult(s: string): Own | undefined {
  const t = plain(s)
  if (/^(\+|POS|POSITIVE|P|YES|Y|YELLOW|ORANGE|DETECTED|1|TRUE)$/.test(t)) return 'pos'
  if (/^([-−–]|NEG|NEGATIVE|N|NO|PINK|NOT DETECTED|ND|0|FALSE)$/.test(t)) return 'neg'
  return undefined
}

/** A CSV's rows, split on its delimiter (comma, semicolon or tab, whichever the first line has most of), quotes honoured. */
export function parseCsv(text: string): string[][] {
  text = text.replace(/^\uFEFF/, '')
  const first = text.split(/\r?\n/, 1)[0].replace(/"[^"]*"/g, '')
  const delim = [',', ';', '\t'].reduce((a, b) => (first.split(b).length > first.split(a).length ? b : a))
  const rows: string[][] = []
  let row: string[] = []
  let f = ''
  let quoted = false
  for (let k = 0; k < text.length; k++) {
    const c = text[k]
    if (quoted) {
      if (c === '"' && text[k + 1] === '"') (f += '"'), k++
      else if (c === '"') quoted = false
      else f += c
    } else if (c === '"') quoted = true
    else if (c === delim) row.push(f), (f = '')
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[k + 1] === '\n') k++
      row.push(f), rows.push(row), (row = []), (f = '')
    } else f += c
  }
  if (f || row.length) row.push(f), rows.push(row)
  return rows.filter((r) => r.some((x) => x.trim()))
}

export interface Loaded {
  rows: OwnRow[]
  /** Lines that couldn't be used, with the line number as a spreadsheet shows it, and why. */
  skipped: { line: number; why: string }[]
}

/**
 * Recorded results from a CSV of file name, tube label and result. The columns are found by their headings
 * (file, photo, image or name; tube, label or position; result, call or reading); with no such headings, they
 * are the first three columns in that order.
 */
export function loadResults(text: string): Loaded {
  const table = parseCsv(text)
  const head = (table[0] ?? []).map((h) => h.trim().toLowerCase())
  const find = (re: RegExp) => head.findIndex((h) => re.test(h))
  let cols = [find(/file|photo|image|picture|name/), find(/tube|label|position|well/), find(/result|call|reading|outcome|own|lab|record/)]
  const headed = cols.every((c) => c >= 0)
  if (!headed) cols = [0, 1, 2]
  const out: Loaded = { rows: [], skipped: [] }
  table.slice(headed ? 1 : 0).forEach((r, k) => {
    const line = k + (headed ? 2 : 1)
    const [file, tube, result] = cols.map((c) => (r[c] ?? '').trim())
    const label = tubeLabel(tube)
    const own = ownResult(result)
    if (!file) out.skipped.push({ line, why: 'no file name' })
    else if (!label) out.skipped.push({ line, why: `"${tube}" isn't a tube label (+, −, or 1 to 8)` })
    else if (!own) out.skipped.push({ line, why: result ? `"${result}" isn't Positive or Negative` : 'no result' })
    else out.rows.push({ file, tube: label, result: own })
  })
  return out
}

const norm = (p: string) => p.trim().replaceAll('\\', '/').replace(/^\.?\//, '').toLowerCase()
const base = (p: string) => norm(p).split('/').pop()!
const stem = (p: string) => base(p).replace(/\.[a-z0-9]+$/, '')

/**
 * Which photo a recorded file name means: the one with that path, else the one with that file name, else the
 * one with that name less its extension, case aside. Two photos the same at the first step that finds any is
 * no match: which one is meant can't be known. Made once for a set of photos, as it is asked of every result.
 */
export function fileMatcher(items: Item[]): (file: string) => Item | 'none' | 'two' {
  const keys = [norm, base, stem]
  const maps = keys.map((key) => {
    const m = new Map<string, Item | 'two'>()
    for (const i of items) {
      const k = key(i.path)
      m.set(k, m.has(k) ? 'two' : i)
    }
    return m
  })
  return (file) => {
    for (const [n, key] of keys.entries()) {
      const hit = maps[n].get(key(file))
      if (hit) return hit
    }
    return 'none'
  }
}

export const matchFile = (items: Item[], file: string) => fileMatcher(items)(file)

/** Each photo's recorded results by tube label, and the rows that match no photo, or two. Later rows win. */
export function ownByPhoto(items: Item[], rows: OwnRow[]) {
  const match = fileMatcher(items)
  const by = new Map<string, Partial<Record<string, Own>>>()
  const unmatched: (OwnRow & { why: 'none' | 'two' })[] = []
  for (const r of rows) {
    const m = match(r.file)
    if (typeof m === 'string') unmatched.push({ ...r, why: m })
    else {
      const mine = by.get(m.id) ?? {}
      mine[r.tube] = r.result
      by.set(m.id, mine)
    }
  }
  return { by, unmatched }
}

// ---- The table as a CSV ----

const HEADER = [
  'File',
  'Tube',
  'Place between controls (%)',
  'Reader call',
  'Why held',
  'Gap between controls (degrees)',
  'Run',
  'Run notes',
  'Your result',
  'Comparison',
  'Labels given',
  'Reader version',
  'Build',
]

/** The table as a CSV, one row per tube, photo by photo: a UTF-8 BOM so Excel reads it right, then a header. */
export function tableCsv(rows: Row[], reader: { version: string; build: string }): string {
  const lines = rows.map((r) =>
    [
      r.item.path,
      csvTube(r.label),
      r.place,
      CALL_WORD[r.call],
      r.why,
      r.gap === undefined ? undefined : Math.round(r.gap * 10) / 10,
      r.run,
      r.runWhy.join('; '),
      r.own && OWN_WORD[r.own],
      r.verdict && VERDICT_WORD[r.verdict],
      r.item.labelledBy === 'layout' ? "As the last photo's, checked" : 'Tube by tube',
      reader.version,
      reader.build,
    ].map(cell),
  )
  return '\uFEFF' + [HEADER.map(cell), ...lines].map((l) => l.join(',')).join('\r\n') + '\r\n'
}

// ---- "Same layout as the last photo" ----

export type Layout = { order: number[] } | { why: string }

/**
 * Whether the rings on this photo sit as the last photo's labelled rings did, and if so the label order that
 * layout gives (indices into `rings`, + first). Each tube is placed by the tip of its liquid, which a fuller or
 * emptier tube doesn't move. Both sets are moved to a common centre and size, so a photo taken a little nearer
 * or to one side still matches. Each labelled ring must have one ring here within half the usual space between
 * tubes and nearer by a third of that space than any other, and no ring here may be claimed
 * twice. A rack laid out differently doesn't match, and neither does a different count. It goes by place
 * alone: a rack turned round still matches, with + where + was, whatever tube is there now. So this only
 * offers labels for a person to check, + and − shown large; it never reads a photo on its own. Controls the
 * wrong way round still fail the run in the reader (the positive must be the yellower).
 */
export function sameLayout(last: Region[], rings: Region[]): Layout {
  if (last.length !== rings.length) return { why: `This photo has ${rings.length} rings and the last one had ${last.length}.` }
  const norm = (rs: Region[]) => {
    // Each tube by the middle of its liquid's lowest edge: the tip of the tube, where it sits in the rack. A
    // tube filled less has its liquid's middle lower, but its tip in the same place.
    const at = rs.map((r) => [r.cx, r.y1])
    const [mx, my] = [mean(at.map((p) => p[0])), mean(at.map((p) => p[1]))]
    const size = Math.sqrt(mean(at.map(([x, y]) => (x - mx) ** 2 + (y - my) ** 2)))
    return size > 0 ? at.map(([x, y]) => [(x - mx) / size, (y - my) / size]) : undefined
  }
  const [a, b] = [norm(last), norm(rings)]
  const differ = { why: 'The tubes sit differently from the last photo.' }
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
