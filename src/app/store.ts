// Runs live in IndexedDB on the phone. Nothing leaves it, unless the app was built with sync on (sync/index.ts)
// and the grower is signed in when a run is read: then sync/sync.ts backs that run up, every later change included.
// Photos get their own database: idb-keyval makes one object store per database.
//
// A run is written whole only when it is created or pulled from the server. Every later change is a
// read-modify-write in one transaction that touches only its own field, so a second, stale tab can't erase
// progress. Every change names the take of the run's photo that its screen was drawn from, and is refused once
// the run is on another take, so a stale tab can't change a newer photo's result or reopen the guide of a run
// retaken since.

import { createStore, del, get, keys, promisifyRequest, set, update, values, type UseStore } from 'idb-keyval'
import type { Region } from '../lib/find'
import type { RunRead } from '../lib/readers'
import type { Role } from '../lib/synth'
import { READER_VERSION, SCHEMA, tally, upgrade, withStep, type Backup, type Run, type StoredRun, type Tap } from './run'
import { account, type Account } from './sync/account'
import { needReload } from './update'

let db: UseStore | undefined
const runs = () => (db ??= createStore('pathoscan-field', 'runs'))
let photoDb: UseStore | undefined
const photos = () => (photoDb ??= createStore('pathoscan-photos', 'photos'))

/**
 * A photo as stored: its bytes and type. WebKit refuses a Blob in IndexedDB in a private tab (and Playwright's
 * WebKit sessions are private), so a Blob made every save fail there. A photo saved before is a Blob.
 */
type StoredPhoto = Blob | { type: string; bytes: ArrayBuffer }

export async function getPhoto(key: string): Promise<Blob | undefined> {
  const p = await get<StoredPhoto>(key, photos())
  return p && (p instanceof Blob ? p : new Blob([p.bytes], { type: p.type }))
}

export const addRun = (run: Run) => set(run.id, run, runs())
/** True for a run saved by a newer app (another tab already updated). This page leaves it alone and offers Reload. */
function newer(run: StoredRun) {
  if (run.schema <= SCHEMA) return false
  needReload()
  return true
}

/** A run saved by a newer version of the app: the reason a read or a change of it fails. */
export class NewerRun extends Error {
  constructor(id: string) {
    super(`Run ${id} is from a newer version of the app`)
  }
}

/**
 * Undefined if there's no such run. Fails with NewerRun if this app is too old to read it. A run an older app
 * saved is stored upgraded before any screen shows it, so a tab of that app still open on it leaves it alone
 * from then on and offers Reload: that app can't bind its writes to the photo on show.
 */
export const getRun = async (id: string): Promise<Run | undefined> => {
  const run = await get<StoredRun>(id, runs())
  if (run && newer(run)) throw new NewerRun(id)
  return run && (run.schema === SCHEMA ? run : rewrite(id, (r) => r))
}

/** Newest first, leaving out any this app is too old to read. */
export async function listRuns(): Promise<Run[]> {
  const all = await values<StoredRun>(runs())
  return all.filter((r) => !newer(r)).map(upgrade).sort((a, b) => b.createdAt - a.createdAt)
}

/** Stores run `id` upgraded and edited, in one transaction, and gives what it stored. Throwing in it writes nothing. */
async function rewrite(id: string, edit: (run: Run) => Run): Promise<Run> {
  let stored!: Run
  await update<StoredRun>(
    id,
    (run) => {
      if (!run) throw new Error(`No run ${id}`)
      if (newer(run)) throw new NewerRun(id)
      return (stored = edit(upgrade(run)))
    },
    runs(),
  )
  return stored
}

/** The run as a screen drew it: which run, and which take of its photo. */
export type Seen = Pick<Run, 'id' | 'take'>

/** A change made on a screen drawn from `seen`. Refused (false, nothing changed) if the run is on another take by now, or if `edit` refuses (null). */
async function change(seen: Seen, edit: (run: Run) => Run | null): Promise<boolean> {
  let done = false
  await rewrite(seen.id, (run) => {
    const next = run.take === seen.take ? edit(run) : null
    done = next !== null
    return next ?? run
  })
  if (done) changed?.()
  return done
}

let changed: (() => void) | undefined
/** Hears of every change stored here: sync sends it a second later. */
export const watchChanges = (f: () => void) => void (changed = f)

/** A read run's guide is over: a stale tab still on a step or on the photo can't reopen or restart one. */
export const setStepDone = (seen: Seen, step: string, done: boolean) => change(seen, (run) => (run.read ? null : withStep(run, step, { done })))

/** Starts the step's timer, its alarm set, unless it is already running: the first start wins. */
export const startTimer = (seen: Seen, step: string, at: number) =>
  change(seen, (run) => (run.read || run.steps[step]?.timerStartedAt !== undefined ? null : withStep(run, step, { timerStartedAt: at, alarm: 'set' })))

/** The app's tabs hear on this when an alarm of run `id` is stopped. */
const stopped = (id: string) => new BroadcastChannel(`pathoscan-alarm-stopped:${id}`)

/** The step's alarm never rings again, on any screen of the run, in any tab. Whatever the take: a refused stop would ring again. */
export async function stopAlarm(seen: Seen, step: string) {
  await rewrite(seen.id, (run) => withStep(run, step, { alarm: 'stopped' }))
  const tabs = stopped(seen.id)
  tabs.postMessage(null)
  tabs.close()
}

/** Calls `fn` each time another tab stops an alarm of run `id`. Gives the function that stops listening. */
export function onAlarmStopped(id: string, fn: () => void) {
  const tabs = stopped(id)
  tabs.onmessage = fn
  return () => tabs.close()
}

/**
 * Saves a photo under a new key and points the run at it, a new take, replacing (and deleting) the photo before.
 * A run that's already read keeps its photo, and so does one when `wanted` says no at the moment the run would
 * change: the new one is deleted and null comes back. If the run can't be updated, the new photo is deleted too.
 */
export async function takePhoto(seen: Seen, jpeg: Blob, wanted = () => true): Promise<string | null> {
  const key = `${seen.id}/${crypto.randomUUID()}`
  const photo: StoredPhoto = { type: jpeg.type, bytes: await jpeg.arrayBuffer() }
  await set(key, photo, photos())
  let old: string | undefined
  let taken: boolean
  try {
    taken = await change(seen, (run) => {
      if (run.read || !wanted()) return null
      old = run.photoKey
      return { ...run, take: run.take + 1, photoKey: key }
    })
  } catch (e) {
    await del(key, photos())
    throw e
  }
  const drop = taken ? old : key
  if (drop) await del(drop, photos())
  return taken ? key : null
}

/**
 * Stores the confirmed rings, their roles and the read of the run's photo, with an empty call per tube, what
 * the read comes to under treatAt (none: no advice) and the build that read it. Refused (false) if the run is
 * already read.
 */
export const saveRead = (seen: Seen, regions: Region[], roles: Role[], read: RunRead, treatAt: number | undefined) => {
  // With sync on, the account the run is backed up to is asked now, at the read; the read is stored without waiting
  // for the answer, as before sync, and joins that account in a write of its own just after (join).
  const owner = __SYNC__ ? account() : undefined
  const saved = change(seen, (run) => {
    if (run.read || !run.photoKey) return null
    const taps = roles.map(() => null)
    return { ...run, regions, roles, read, taps, readerVersion: READER_VERSION, readBuild: __APP_BUILD__, ...tally(read, roles, taps, treatAt) }
  })
  if (owner) joining = Promise.all([joining, join(seen, saved, owner)]).then(() => {})
  return saved
}

/**
 * Back to the photo step for a new photo, a new take: the photo is deleted, with its rings, its read and the
 * grower's calls on it. The guide's progress, the field and the notes stay.
 */
export async function retakePhoto(seen: Seen): Promise<boolean> {
  let old: string | undefined
  const done = await change(seen, (run) => {
    if (!run.photoKey) return null
    old = run.photoKey
    const { photoKey: _photo, regions: _regions, roles: _roles, read: _read, readerPositives: _rp, tappedPositives: _tp, rule: _rule, outcome: _outcome, readBuild: _build, ...rest } = run
    return { ...rest, take: run.take + 1, taps: [] }
  })
  if (done && old) await del(old, photos())
  return done
}

/** The grower's eye call on tube i of the read, kept apart from the reader's. Recounts the outcome under the rule the run was read under. Refused (false) if the reader didn't hold that tube. */
export const setTap = (seen: Seen, i: number, tap: Tap) =>
  change(seen, (run) => {
    if (!run.read || !run.roles || run.read.tubes[i]?.call !== 'held') return null
    const taps = run.taps.map((t, j) => (j === i ? tap : t))
    return { ...run, taps, ...tally(run.read, run.roles, taps, run.rule?.treatAt) }
  })

/** Ask the browser not to clear our data under storage pressure. Safe to call on every run. */
export async function askPersist(): Promise<void> {
  if (navigator.storage?.persist && !(await navigator.storage.persisted())) await navigator.storage.persist()
}

// What sync uses. None of it is reached with sync off.

let joining = Promise.resolve()
/**
 * Once read `seen` is stored, it joins `owner`, the account signed in as the phone's when it was read: backed up to
 * it from then on. Left on this phone only if no one was, if it was retaken or joined another since, or if this
 * write fails; Runs then counts it as on this phone only.
 */
async function join(seen: Seen, saved: Promise<boolean>, owner: Promise<Account | null>) {
  try {
    const [done, account] = await Promise.all([saved, owner])
    if (done && account) await change(seen, (run) => (run.read && !run.backup ? { ...run, backup: { owner: account.id, version: null, doc: null, photo: null } } : null))
  } catch {
    // Left on this phone only, as said.
  }
}
/** Resolves once every read stored so far in this tab has joined its account or been left on this phone. */
export const joined = () => joining

/** The channel that says runs changed under the screens: a pulled run stored, or a pass of sync over. Runs and Guide reload on it. */
export const CHANGES = 'pathoscan-runs'
export function announce() {
  const channel = new BroadcastChannel(CHANGES)
  channel.postMessage(null)
  channel.close()
}

/** Every run as stored, as old or as new as it is. */
export const storedRuns = () => values<StoredRun>(runs())
/** The keys of every photo on this phone. */
export const photoKeys = async () => new Set((await keys(photos())).map(String))

/** What the server holds of a run: its version and document, or that it is deleted there. */
export interface Pulled {
  version: number
  doc: StoredRun | null
  deleted: boolean
  /** The fingerprint of `doc` (sync/state.ts). */
  fingerprint: string | null
}

/**
 * Stores what the server holds of run `id`, of account `owner`, in one transaction, by these rules. A run pulled
 * before and changed here since is this phone's copy: left as it is, whatever the server holds. Deleted there: the
 * local run goes, whatever it holds. A run read here stays as it is, and notes the version and document the server
 * holds, so a change the server lacks goes out on the next push. Otherwise (no copy here, the server's copy pulled
 * before, or a document from a newer app) the server's copy is stored, marked pulled: never sent from here, and
 * from a newer app hidden until Reload (`newer`). Then a local photo the run no longer names is deleted.
 */
export async function putPulled(id: string, owner: string, row: Pulled, serverCopy: (run: StoredRun) => Promise<boolean>): Promise<void> {
  // Whether the copy here is still the server's (sync/state.ts serverCopy) needs a fingerprint, which can't be worked
  // out inside the transaction: the copy is taken now, and replaced only if the run is still exactly it then.
  const before = await get<StoredRun>(id, runs())
  const copy = before && (await serverCopy(before)) ? JSON.stringify(before) : undefined
  let local: StoredRun | undefined
  let kept: StoredRun | undefined
  await runs()('readwrite', (store) => {
    const read = store.get(id)
    return new Promise<void>((done, fail) => {
      read.onerror = () => fail(read.error)
      read.onsuccess = () => {
        local = read.result
        const server = { version: row.version, doc: row.fingerprint }
        if (local?.backup?.pulled && JSON.stringify(local) !== copy) kept = local
        else if (row.deleted || !row.doc) kept = undefined
        else if (local && !local.backup?.pulled && row.doc.schema <= SCHEMA) kept = local.backup ? { ...local, backup: { ...local.backup, ...server } } : local
        else kept = { ...row.doc, backup: { owner, pulled: true, ...server, photo: null } }
        if (!kept) store.delete(id)
        else if (kept !== local) store.put(kept, id)
        done(promisifyRequest(store.transaction))
      }
    })
  })
  if (local?.photoKey && local.photoKey !== kept?.photoKey) await del(local.photoKey, photos())
  announce()
}

/** Notes what the server confirmed it holds of run `id`. Not a change: nothing else in the run moves. */
export const confirmBackup = (id: string, server: Partial<Pick<Backup, 'version' | 'doc' | 'photo'>>) =>
  rewrite(id, (run) => (run.backup ? { ...run, backup: { ...run.backup, ...server } } : run))

/** Keeps a photo downloaded for run `runId`, unless the run names another photo by the time it is stored. */
export async function keepPhoto(runId: string, key: string, jpeg: Blob): Promise<void> {
  await set(key, { type: jpeg.type, bytes: await jpeg.arrayBuffer() } satisfies StoredPhoto, photos())
  if ((await get<StoredRun>(runId, runs()))?.photoKey !== key) await del(key, photos())
}
