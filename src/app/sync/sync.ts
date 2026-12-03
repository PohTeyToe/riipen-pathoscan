// The sync loop. A run is backed up when it was read while the grower was signed in (its `backup`, stored just
// after the read: store.ts join), and from then on every change to it: the document first, then the photo, as the
// exact bytes the reader read. Storage takes a photo only for a document that names it, so no photo sits on the server without one.
//
// A pass starts only while the session is the phone's account (account.ts), and acts only for it: it takes the
// account once, at its start, and names it in every call to the server, which refuses a call whose session is
// another account's (backend.ts). It pulls first: it lists the account's rows as (id, version, deleted) and fetches
// only the documents whose version differs from the one the run notes, storing each by putPulled's rules. Then it
// pushes each run read here, of this account, whose document or photo the server hasn't confirmed. A push that
// loses its reply comes out right on the next try: the server refuses it, the pull shows the server holding our
// own document, and the run notes it.

import { announce, confirmBackup, getPhoto, getRun, joined, NewerRun, putPulled, storedRuns, watchChanges } from '../store'
import { photoId, type Backend } from './backend'
import { account, LOCK, SESSION_KEY, type Account } from './account'
import { docOf, fingerprint, serverCopy } from './state'

/** The waits between passes while the app is open, the last one repeated. */
export const BACKOFF = [30_000, 60_000, 120_000, 300_000, 900_000]

/** Fetches rows `ids` and stores each as putPulled says. */
async function pull(backend: Backend, account: Account, ids: string[]) {
  for (const row of ids.length ? await backend.getRuns(account, ids) : []) {
    const deleted = row.deletedAt !== null || !row.doc
    await putPulled(row.id, account.id, { version: row.version, doc: row.doc, deleted, fingerprint: deleted ? null : await fingerprint(row.doc!) }, serverCopy)
  }
}

/** Run `id` as stored, if it was read here and is backed up to `account`: the only runs a pass sends. */
async function ours(account: Account, id: string) {
  try {
    const run = await getRun(id)
    return run?.backup && !run.backup.pulled && run.backup.owner === account.id ? { run, backup: run.backup } : undefined
  } catch (e) {
    if (e instanceof NewerRun) return undefined
    throw e
  }
}

/** Sends run `id`'s document if the server lacks it, then its photo if the server lacks that. */
async function push(backend: Backend, account: Account, id: string) {
  for (let refused = false; ; refused = true) {
    // One look at the run: a change made while this is under way has another fingerprint and goes next time.
    const found = await ours(account, id)
    if (!found) return
    const { run, backup } = found
    const doc = await fingerprint(run)
    if (backup.doc !== doc) {
      const sent = await backend.pushRun(account, docOf(run), backup.version)
      if (sent === 'conflict') {
        if (refused) throw new Error(`The server refused run ${id} twice`)
        await pull(backend, account, [id])
        continue
      }
      await confirmBackup(id, { version: sent.version, doc })
    }
    if (!run.photoKey || backup.photo === photoId(run.photoKey)) return
    const jpeg = await getPhoto(run.photoKey)
    if (!jpeg) return // retaken since: the next push names the new photo
    await backend.uploadPhoto(account, id, photoId(run.photoKey), jpeg)
    return void (await confirmBackup(id, { photo: photoId(run.photoKey) }))
  }
}

/**
 * One pass for `account`, the phone's (account.ts). A run that fails is tried again on the next pass and doesn't
 * hold up the others. Fails only if the pull does.
 */
export async function syncOnce(backend: Backend, account: Account) {
  const local = new Map((await storedRuns()).map((r) => [r.id, r]))
  // A run pulled before and changed here is this phone's copy, which no pull replaces: not worth fetching.
  const changedHere = new Set<string>()
  for (const [id, run] of local) if (run.backup?.pulled && !(await serverCopy(run))) changedHere.add(id)
  const rows = await backend.listRuns(account)
  // A row deleted there and gone here is done with; any other whose version this phone hasn't noted comes down.
  const stale = rows.filter((r) => !changedHere.has(r.id) && (r.deletedAt ? local.has(r.id) : local.get(r.id)?.backup?.version !== r.version))
  await pull(backend, account, stale.map((r) => r.id))
  for (const [id, run] of local) {
    // push checks the run afresh (ours). This skip is not that check: it keeps push's getRun, which stores an older
    // run upgraded, off every run that isn't ours, so a pass never rewrites a pulled run (README, schema bumps).
    if (run.backup?.owner !== account.id || run.backup.pulled) continue
    try {
      await push(backend, account, id)
    } catch {
      // No signal, or the server failed: the next pass tries again.
    }
  }
}

/** A pass of the loop: syncOnce for the phone's account, if the session is its, else nothing. Then tells the screens. */
export async function pass(load: () => Promise<Backend>) {
  try {
    // A read just stored in this tab joins its account first, so a pass its change started sends it.
    await joined()
    const phone = await account()
    if (phone) await syncOnce(await load(), phone)
  } catch {
    // No signal, or the server failed: the timer tries again.
  }
  announce()
}

/**
 * Runs passes while the page is open, signed in or not, since another tab may sign in: now, when signal comes back,
 * when the app comes back into view, when another tab signs in or out, a second after any change, and on a timer
 * of BACKOFF's waits, which starts over after a change or when signal comes back. Nothing waits on the phone's
 * clock, so setting it back or on changes nothing. One pass at a time across tabs, under a Web Lock; a pass does
 * nothing unless the session is the phone's account. Each pass ends by telling the screens (announce). Gives what
 * starts a pass at once.
 */
export function startLoop(load: () => Promise<Backend>): () => void {
  let queued = false
  const next = () => {
    if (queued) return
    queued = true
    void navigator.locks.request(LOCK, () => ((queued = false), pass(load)))
  }

  let tick = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  const timed = () => (timer = setTimeout(() => (next(), timed()), BACKOFF[Math.min(tick++, BACKOFF.length - 1)]))
  const restart = () => {
    clearTimeout(timer)
    tick = 0
    timed()
  }
  const now = () => (restart(), next())

  let soon: ReturnType<typeof setTimeout> | undefined
  watchChanges(() => {
    restart()
    clearTimeout(soon)
    soon = setTimeout(next, 1000)
  })
  addEventListener('online', now)
  window.addEventListener('storage', (e) => e.key === SESSION_KEY && now())
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && next())
  now()
  return now
}
