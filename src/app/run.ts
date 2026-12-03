import { version } from '../../package.json'
import type { Region } from '../lib/find'
import type { Call, RunRead } from '../lib/readers'
import type { Role } from '../lib/synth'
import type { Assay } from './assays/assay'

/** Bump when the reader in src/lib or the MODEL and BAND in data/eval.json change. */
export const READER_VERSION = '2'

/** 'no-advice': a run with no spray rule, every sample called. */
export type Outcome = 'treat' | 'dont-treat' | 'no-advice' | 'failed'
export type Tap = null | 'pos' | 'neg'

/** A guide step's progress. A step with no entry hasn't been started. */
export interface StepProgress {
  done: boolean
  timerStartedAt?: number
  /** Set when this app started the timer: it rings at zero, until the grower stops it. None from the app before alarms. */
  alarm?: 'set' | 'stopped'
}

/**
 * The newest run shape this app reads and writes. A run saved with a higher one came from a newer app, which
 * that app leaves alone. Schema 3 added `take`: an app of schema 2 can't bind its writes to the photo on show,
 * so the bump also fences its tabs off the runs this app has opened. Schema 4 has schema 3's shape: an app of
 * schema 3 recounts a run under its own treatAt on every tap, so it must not write to a run this app has opened.
 * Schema 5 has schema 4's shape, but a run may be of a test with no spray rule, or have fewer than ten tubes, no
 * `rule` and no taps before its read: an app of schema 4 would show it as ten tubes under the Sclerotinia rule,
 * so it must not open one. Schema 6 adds `readBuild`: an app of schema 5 keeps a field it doesn't know through
 * its own retake and read, so the run would name the build before as the one that read the new photo.
 */
export const SCHEMA = 6

export interface Run {
  schema: typeof SCHEMA
  id: string
  assay: string
  field: string
  notes: string
  gps?: { lat: number; lon: number; acc: number }
  createdAt: number
  /** Keyed by step id, so a guide that gains, loses or reorders steps keeps each step's progress on that step. */
  steps: Partial<Record<string, StepProgress>>
  /** Which photo the run is on: 0 before the first, one more each time a photo is taken, replaced or cleared for a retake. */
  take: number
  /** IndexedDB key of the saved JPEG. */
  photoKey?: string
  /** The labelled rings, in the order the grower tapped them: +, −, then samples 1 to 8, or fewer. */
  regions?: Region[]
  /** From the grower's tap order: 'pc', 'nc', then one 'sample' per sample. */
  roles?: Role[]
  /** Straight from readCalibrated. */
  read?: RunRead
  /** The grower's eye calls, one per tube once the run is read. Never overwrite `read`. */
  taps: Tap[]
  readerPositives?: number
  tappedPositives?: number
  /**
   * The rule the run was read under. A tap recounts the run under this rule, never the assay's rule of the day.
   * None on a read run means no spray advice: its test's rule doesn't cover a run of this many samples.
   */
  rule?: { treatAt: number }
  outcome?: Outcome
  /** package.json's version when the run was made: 1.0.0 on every build so far. */
  appVersion: string
  readerVersion: string
  /** The build (__APP_BUILD__, as Runs shows it) that read the photo. None on a run read before schema 6. */
  readBuild?: string
  /**
   * With sync on only, and never sent: the account the run is backed up to and what the server holds of it.
   * Stored in the same write that saves the read while signed in, or with a run pulled from the server. A build
   * with sync off never adds it and keeps it through its own changes, as it keeps any field.
   */
  backup?: Backup
}

/** Whether a run still has anything to send is worked out from the run and this, never stored (sync/state.ts). */
export interface Backup {
  /** The user id of the account this phone is bound to (sync/account.ts). */
  owner: string
  /**
   * Read on another phone and pulled from the server: never sent from here. Read only here while it is the server's
   * copy; once changed here (by a build without sync, say) it is this phone's copy, which no later pull replaces.
   */
  pulled?: true
  /** The server row's version, for compare-and-set. Null until the server confirms a first push. */
  version: number | null
  /** The fingerprint of the document the server confirmed it holds (sync/state.ts). Null until then. */
  doc: string | null
  /** The id of the photo the server confirmed it holds (sync/backend.ts photoId). */
  photo: string | null
}

export function newRun(assay: Assay, input: Pick<Run, 'field' | 'notes' | 'gps'>, now = Date.now(), id: string = crypto.randomUUID()): Run {
  return {
    schema: SCHEMA,
    id,
    assay: assay.id,
    field: input.field.trim(),
    notes: input.notes.trim(),
    ...(input.gps && { gps: input.gps }),
    createdAt: now,
    steps: {},
    take: 0,
    taps: [],
    appVersion: version,
    readerVersion: READER_VERSION,
  }
}

/** The treatAt a run of this many samples is read under: its test's rule, only for the number of samples the rule is for. */
export const treatAtFor = (assay: Assay, samples: number) => (assay.rule?.samples === samples ? assay.rule.treatAt : undefined)

/** The id of the run a page address opens (`#/run/<id>`), if it opens one. App routes by it. */
export const runAt = (hash: string) => {
  const route = /^#\/run\/(.+)$/.exec(hash)
  return route ? decodeURIComponent(route[1]) : undefined
}

/** The index of the step to show: the first one not done, or -1 when the guide is finished. */
export const currentStep = (run: Run, assay: Assay) => assay.steps.findIndex((s) => !run.steps[s.id]?.done)

/** A copy of the run with step `stepId` changed. */
export function withStep(run: Run, stepId: string, patch: Partial<StepProgress>): Run {
  return { ...run, steps: { ...run.steps, [stepId]: { done: false, ...run.steps[stepId], ...patch } } }
}

/** A run as IndexedDB may hold it: the current shape, or one saved by an older app. */
export type StoredRun =
  | Run
  | (Omit<Run, 'schema'> & { schema: 5 })
  | (Omit<Run, 'schema'> & { schema: 4 })
  | (Omit<Run, 'schema'> & { schema: 3 })
  | (Omit<Run, 'schema' | 'take'> & { schema: 2 })
  | (Omit<Run, 'schema' | 'take' | 'steps'> & { schema: 1; steps: StepProgress[] })

/** Schema 1 kept step progress in an array, by position in the guide of the day: these steps, in this order. */
const SCHEMA_1_STEPS: Record<string, string[]> = { sclerotinia: ['preheat', 'label', 'mix', 'crush', 'dip', 'oil', 'shade', 'cool'] }

/**
 * A stored run in the current shape. An older run is on its first take. A schema-1 run's progress moves onto
 * its steps' ids. Picking the samples came in after schema 1: a run already under way had its samples, so that
 * step counts as done.
 */
export function upgrade(run: StoredRun): Run {
  if (run.schema === SCHEMA) return run
  if (run.schema === 5 || run.schema === 4 || run.schema === 3) return { ...run, schema: SCHEMA }
  if (run.schema === 2) return { ...run, schema: SCHEMA, take: 0 }
  const ids = SCHEMA_1_STEPS[run.assay] ?? []
  const steps: Run['steps'] = Object.fromEntries(run.steps.flatMap((s, i) => (ids[i] ? [[ids[i], s]] : [])))
  if (run.steps.some((s) => s.done || s.timerStartedAt !== undefined)) steps.pick = { done: true }
  return { ...run, schema: SCHEMA, take: 0, steps }
}

const OUTCOME_LABEL: Record<Exclude<Outcome, 'failed'>, string> = { treat: 'Treat', 'dont-treat': "Don't treat", 'no-advice': 'No advice' }

/**
 * What a run came to, in the words the result screen, the runs list and the CSV share. Controls that came out
 * unexpected make the run invalid. A read the reader wants a new photo for failed on the photo, not on the run.
 * A read run with no outcome yet waits on the grower, as the result screen says ("Call the held tubes below."):
 * it gives how many held tubes are still to call. Only a run with no read yet is in progress.
 */
export function outcomeLabel(run: Pick<Run, 'outcome' | 'read' | 'roles' | 'taps'>): string {
  if (run.outcome === 'failed') return run.read && asksRetake(run.read) ? 'Photo not read' : 'Invalid run'
  if (run.outcome) return OUTCOME_LABEL[run.outcome]
  if (!run.read || !run.roles) return 'In progress'
  const n = heldSamples(run.read, run.roles).filter((i) => !run.taps[i]).length
  return `Call ${n} held ${n === 1 ? 'tube' : 'tubes'}`
}

/** Why the reader held tube i, unless a run flag already says so (a failed run holds every sample for its flag). */
export function heldReason(read: RunRead, i: number): string | undefined {
  const t = read.tubes[i]
  return t.call === 'held' && t.reason && !read.flags.includes(t.reason) ? t.reason : undefined
}

/**
 * True when this line from the reader asks for a new photo. A run stored by build 8ea660e says only that it
 * can't find a control, with no "retake"; that is a fault of the photo too.
 */
export const saysRetake = (s: string) => /\bretake\b|\bcan't find\b/i.test(s)

/** True when the reader asks for a new photo: a run flag or a held tube's reason says to retake it. */
export const asksRetake = (read: RunRead) => [...read.flags, ...read.tubes.flatMap((_, i) => heldReason(read, i) ?? [])].some(saysRetake)

/** Samples the reader held: the only tubes a grower's tap fills in. */
export const heldSamples = (read: RunRead, roles: Role[]) => roles.flatMap((r, i) => (r === 'sample' && read.tubes[i].call === 'held' ? [i] : []))

export type Tally = Pick<Run, 'rule' | 'readerPositives' | 'tappedPositives' | 'outcome'>

/**
 * What a read and the grower's taps come to under the rule. The reader decides every tube it called, a tap
 * decides only a held one. While untapped held tubes could still move the run across treatAt, there is no
 * outcome yet. With no treatAt there is no advice, once every held tube is called. A failed run counts
 * nothing: its taps are notes.
 */
export function tally(read: RunRead, roles: Role[], taps: Tap[], treatAt?: number): Tally {
  const rule = treatAt === undefined ? undefined : { treatAt }
  if (read.status === 'failed') return { rule, readerPositives: undefined, tappedPositives: undefined, outcome: 'failed' }
  const held = heldSamples(read, roles)
  const readerPositives = roles.filter((r, i) => r === 'sample' && read.tubes[i].call === 'pos').length
  const tappedPositives = held.filter((i) => taps[i] === 'pos').length
  const open = held.filter((i) => !taps[i]).length
  const known = readerPositives + tappedPositives
  const outcome =
    treatAt === undefined ? (open ? undefined : 'no-advice') : known >= treatAt ? 'treat' : known + open < treatAt ? 'dont-treat' : undefined
  return { rule, readerPositives, tappedPositives, outcome }
}

/**
 * Each tube's call as it counts: the reader's, or the grower's tap on a tube the reader held. A failed run's
 * taps are notes, so its held tubes stay held.
 */
export const finalCalls = (run: Run): Call[] =>
  run.read!.tubes.map((t, i) => (t.call === 'held' && run.taps[i] && run.outcome !== 'failed' ? run.taps[i] : t.call))

/** True when the reader's calls alone left the run either side of treatAt, so the grower's taps decided it. */
export function tapsDecided(run: Run): boolean {
  if (!run.read || !run.roles || !run.rule || (run.outcome !== 'treat' && run.outcome !== 'dont-treat')) return false
  const reader = run.readerPositives ?? 0
  return reader < run.rule.treatAt && reader + heldSamples(run.read, run.roles).length >= run.rule.treatAt
}
