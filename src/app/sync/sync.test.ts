import 'fake-indexeddb/auto'
import { clear, createStore, get, keys, set } from 'idb-keyval'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RunRead } from '../../lib/readers'
import { sclerotinia } from '../assays/sclerotinia'
import { ROLES } from '../reader'
import { newRun, SCHEMA, tally, type Run, type StoredRun } from '../run'
import { addRun, getPhoto, getRun, joined, retakePhoto, saveRead, setTap, storedRuns, takePhoto } from '../store'
import { account, bind, MIXED, PHONE_KEY, SESSION_KEY, whose, type Account } from './account'
import { NotKept, NotUploaded, photoId, WrongCode, type Backend, type Row } from './backend'
import { docOf, fingerprint, serverCopy, stateOf } from './state'
import { pass, syncOnce } from './sync'

const A: Account = { id: 'producer-a', email: 'a@example.com' }
const B: Account = { id: 'producer-b', email: 'b@example.com' }
const runsDb = createStore('pathoscan-field', 'runs')
const photosDb = createStore('pathoscan-photos', 'photos')
const accountDb = createStore('pathoscan-account', 'account')

type Op = 'verify' | 'push' | 'upload' | 'list' | 'photo'

/** The user id of the session this phone keeps, as the server takes it from the token sent: null signed out. */
const sessionUser = (): string | null => JSON.parse(storage.get(SESSION_KEY) ?? 'null')?.user?.id ?? null

/**
 * The server in memory, keeping Supabase's rules: a row is its producer's (`owner`), who alone sees and changes
 * it, with a session of their own; an insert names its owner and fails unless the session is that owner's, or if
 * the id exists; a read or an update filters on the owner it names, so under another account's session it finds
 * nothing; an update fails unless the version still matches and the row isn't deleted, and a photo is taken only
 * under its owner's session and if its run's document names it. `lose` makes the next call of that kind do
 * its work and then fail, as a reply lost on the way back; `fail` makes the next calls fail before doing anything;
 * `during` runs inside a push before it is applied; `step` runs at each point another tab may act in between.
 * Code '000000' is wrong.
 */
class Server implements Backend {
  rows = new Map<string, Row & { owner: string; doc: StoredRun | null }>()
  photos = new Map<string, string>()
  lose = new Set<Op>()
  fail = new Map<Op, number | Error>()
  during?: () => Promise<void>
  pushes = 0
  accounts = [A, B]
  /** The account each call of a pass named, in order. */
  named: string[] = []
  /** Runs at each point of a call where another tab may act in between: at its start, and inside sign-in. */
  step = async (_at: Op | 'verify:checked' | 'verify:accepted') => {}

  private check(op: Op) {
    const n = this.fail.get(op)
    if (n instanceof Error) throw n
    if (n) {
      this.fail.set(op, n - 1)
      throw Object.assign(new Error(`${op}: 500`), { status: 500 })
    }
  }
  private reply<T>(op: Op, value: T): T {
    if (!this.lose.delete(op)) return value
    throw new TypeError(`${op}: no reply`)
  }

  /** The producer whose token a call carries: refused, as the server refuses a call with none. */
  private user() {
    const user = sessionUser()
    if (!user) throw Object.assign(new Error('401: no session'), { status: 401 })
    return user
  }
  /** What the row rules let the caller see, of the owner the call names. */
  private mine(account: Account) {
    const user = this.user()
    return [...this.rows.values()].filter((r) => r.owner === user && r.owner === account.id)
  }
  /** The row rules on a write: the owner it names must be the session's. */
  private owns(account: Account) {
    if (this.user() !== account.id) throw Object.assign(new Error('new row violates row-level security policy'), { status: 403, code: '42501' })
  }

  async sendCode() {}
  async verifyCode(email: string, code: string, accept: (account: Account) => Promise<boolean>) {
    await this.step('verify')
    this.check('verify')
    if (code === '000000') throw new WrongCode('Token has expired or is invalid')
    const account = this.accounts.find((a) => a.email === email)!
    await this.step('verify:checked')
    try {
      if (!(await accept(account))) return 'refused' as const
      await this.step('verify:accepted')
    } catch (e) {
      throw new NotKept(String(e))
    }
    keepSession(account)
    return account
  }
  async pushRun(account: Account, doc: StoredRun, baseVersion: number | null) {
    this.named.push(account.id)
    await this.step('push')
    this.check('push')
    await this.during?.()
    this.pushes++
    const copy = json(doc) // as jsonb keeps it
    if (baseVersion === null) {
      this.owns(account)
      if (this.rows.has(doc.id)) return 'conflict' as const
      this.rows.set(doc.id, { id: doc.id, owner: account.id, version: 1, deletedAt: null, doc: copy })
    } else {
      const row = this.mine(account).find((r) => r.id === doc.id)
      if (!row || row.version !== baseVersion || row.deletedAt) return 'conflict' as const
      Object.assign(row, { version: row.version + 1, doc: copy })
    }
    return this.reply('push', { version: this.rows.get(doc.id)!.version })
  }
  async uploadPhoto(account: Account, runId: string, id: string, jpeg: Blob) {
    this.named.push(account.id)
    await this.step('upload')
    this.check('upload')
    this.owns(account)
    const doc = this.mine(account).find((r) => r.id === runId)?.doc
    if (!doc || doc.photoKey !== `${runId}/${id}`) throw Object.assign(new Error('upload: 403, no document names this photo'), { status: 403 })
    const path = `${runId}/${id}`
    if (this.photos.has(path)) return this.reply('upload', 'exists' as const)
    this.photos.set(path, await jpeg.text())
    return this.reply('upload', 'stored' as const)
  }
  async listRuns(account: Account) {
    this.named.push(account.id)
    await this.step('list')
    this.check('list')
    return this.mine(account).map(({ id, version, deletedAt }) => ({ id, version, deletedAt }))
  }
  async getRuns(account: Account, ids: string[]) {
    this.named.push(account.id)
    await this.step('list')
    return this.mine(account).flatMap(({ owner: _, ...row }) => (ids.includes(row.id) ? [structuredClone(row)] : []))
  }
  async getPhoto(account: Account, runId: string, id: string) {
    this.check('photo')
    // Storage hides a photo whose run isn't the session's, as it hides one it doesn't have.
    const text = this.mine(account).some((r) => r.id === runId) ? this.photos.get(`${runId}/${id}`) : undefined
    if (text === undefined) throw new NotUploaded('Object not found')
    return new Blob([text], { type: 'image/jpeg' })
  }
}

let server: Server
// The app's backend, once loaded, is whichever server the test made.
vi.mock('./supabase', () => ({
  supabaseBackend: () => new Proxy({}, { get: (_, k) => (k === 'then' ? undefined : (...args: unknown[]) => (server as unknown as Record<string, (...a: unknown[]) => unknown>)[k as string](...args)) }),
}))

/** The session as Supabase's client keeps it, in this phone's storage. */
const storage = new Map<string, string>()
const keepSession = (account: Account) => storage.set(SESSION_KEY, JSON.stringify({ user: { id: account.id, email: account.email } }))
/** As a sign-in by code ends: the phone bound to the account, then its session kept. */
const signIn = async (account: Account) => {
  expect(await bind(account)).toEqual(account)
  keepSession(account)
}
/** The session ends (on the server, say): the phone stays bound. */
const signOut = () => storage.delete(SESSION_KEY)
/** The phone's account record, in its own database; storage can lose it alone. */
const record = async () => (await get<Account>('phone', accountDb)) ?? null
const loseRecord = () => clear(accountDb)
/** Storage loses localStorage alone: the session and the record's copy. */
const loseLocalStorage = () => storage.clear()

beforeEach(async () => {
  server = new Server()
  storage.clear()
  vi.stubGlobal('__SYNC__', { url: 'http://127.0.0.1:54321', key: 'local' })
  vi.stubGlobal('localStorage', { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => storage.set(k, v), removeItem: (k: string) => storage.delete(k) })
  await Promise.all([clear(runsDb), clear(photosDb), clear(accountDb)])
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

const jpeg = (text: string) => new Blob([text], { type: 'image/jpeg' })
const regions = ROLES.map((_, i) => ({ x0: i, y0: 0, x1: i + 1, y1: 1, cx: i, cy: 0 }))
const twoHeld: RunRead = {
  status: 'ok',
  flags: [],
  tubes: [{ call: 'pos', reason: '' }, { call: 'neg', reason: '' }, ...['pos', 'pos', 'held', 'held', 'neg', 'neg', 'neg', 'neg'].map((call) => ({ call: call as 'pos', reason: '' }))],
}

let n = 0
/** A run taken through to its photo, not yet read: still in the guide, as far as sync knows. */
async function guideRun(): Promise<Run> {
  const run = newRun(sclerotinia, { field: `Field ${++n}`, notes: '' }, 1000 + n)
  await addRun(run)
  await takePhoto({ id: run.id, take: 0 }, jpeg(`photo of ${run.id}`))
  return (await getRun(run.id))!
}
/** A run taken through to its read on this phone, by whoever is signed in at that moment. */
async function readRun(): Promise<Run> {
  const run = await guideRun()
  expect(await read({ id: run.id, take: 1 })).toBe(true)
  return (await getRun(run.id))!
}
/** Saves the read of a run on take `seen`, and waits for it to join the account signed in then, if any. */
async function read(seen: { id: string; take: number }) {
  const saved = await saveRead(seen, regions, ROLES, twoHeld, 3)
  await joined()
  return saved
}

/** As the server keeps a document: JSON, with no undefined fields. */
const json = <T,>(doc: T): T => JSON.parse(JSON.stringify(doc))
const photoSet = async () => new Set((await keys(photosDb)).map(String))
/** The account whose phone this is (account.ts whose), if one. */
const phoneOf = async () => {
  const phone = await whose()
  return phone === MIXED ? undefined : phone?.id
}
const state = async (id: string) => stateOf((await getRun(id))!, await photoSet(), await phoneOf())

/**
 * The two things a test can mean by "backed up". Document confirmed: each run whose document the server confirmed
 * holding is that document there. Fully backed up: each run the app says is backed up has that document there and
 * a photo of the same bytes. Each gives the ids it checked.
 */
async function documentConfirmed() {
  const checked: string[] = []
  for (const id of [...server.rows.keys()]) {
    const run = await getRun(id).catch(() => undefined)
    if (!run?.backup || run.backup.doc !== (await fingerprint(run))) continue
    expect(server.rows.get(id)?.doc).toEqual(json(docOf(run)))
    checked.push(id)
  }
  return checked
}
async function fullyBackedUp(ids: string[]) {
  const photos = await photoSet()
  for (const id of ids) {
    const run = (await getRun(id))!
    expect(await stateOf(run, photos, await phoneOf())).toBe('backed-up')
    expect(server.rows.get(id)?.doc).toEqual(json(docOf(run)))
    expect(server.photos.get(run.photoKey!)).toBe(await (await getPhoto(run.photoKey!))!.text())
  }
}

describe('a run read while signed in', () => {
  /** Holds the account database's next answer until the function it gives is called. */
  function slowAccount() {
    let heard: ((e: Event) => void) | null = null
    let event: Event | undefined
    const real = IDBObjectStore.prototype.get
    const spy = vi.spyOn(IDBObjectStore.prototype, 'get').mockImplementation(function (this: IDBObjectStore, ...args: Parameters<IDBObjectStore['get']>) {
      const request = real.apply(this, args)
      if (this.transaction.db.name !== 'pathoscan-account') return request
      spy.mockRestore()
      Object.defineProperty(request, 'onsuccess', { get: () => (e: Event) => void (event = e), set: (f) => (heard = f), configurable: true })
      return request
    })
    return () => (spy.mockRestore(), heard?.(event!))
  }
  it('is stored at once, as before sync, and joins the account signed in at the read just after, however slow the account is to answer', async () => {
    await signIn(A)
    const run = await guideRun()
    const answer = slowAccount()
    expect(await saveRead({ id: run.id, take: 1 }, regions, ROLES, twoHeld, 3)).toBe(true)
    const saved = (await getRun(run.id))!
    expect(saved.read).toBeTruthy()
    expect(saved.backup).toBeUndefined()
    answer()
    await joined()
    expect((await getRun(run.id))?.backup).toEqual({ owner: A.id, version: null, doc: null, photo: null })
    expect(await state(run.id)).toBe('waiting')
  })

  it('does not join a read retaken before the account answered, nor one whose joining write fails: it stays saved, on this phone only', async () => {
    await signIn(A)
    const run = await guideRun()
    const answer = slowAccount()
    expect(await saveRead({ id: run.id, take: 1 }, regions, ROLES, twoHeld, 3)).toBe(true)
    expect(await retakePhoto((await getRun(run.id))!)).toBe(true)
    answer()
    await joined()
    expect((await getRun(run.id))?.backup).toBeUndefined()
    // The joining write fails: the read stays, on this phone only.
    const again = (await getRun(run.id))!
    await takePhoto(again, jpeg('again'))
    const real = IDBObjectStore.prototype.put
    let writes = 0
    const full = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, ...args: Parameters<IDBObjectStore['put']>) {
      if (this.transaction.db.name === 'pathoscan-field' && ++writes === 2) throw new DOMException('The phone is full', 'QuotaExceededError')
      return real.apply(this, args)
    })
    try {
      expect(await read({ id: run.id, take: again.take + 1 })).toBe(true)
    } finally {
      full.mockRestore()
    }
    expect(writes).toBe(2)
    const kept = (await getRun(run.id))!
    expect(kept.read).toBeTruthy()
    expect(kept.backup).toBeUndefined()
    expect(await state(run.id)).toBe('phone-only')
  })

  it('takes whoever is signed in at the moment of the read, a sign-in in another tab since this one opened included', async () => {
    const run = newRun(sclerotinia, { field: 'Opened signed out', notes: '' })
    await addRun(run)
    await takePhoto({ id: run.id, take: 0 }, jpeg('p'))
    await signIn(A) // another tab: only storage changes
    await read({ id: run.id, take: 1 })
    expect((await getRun(run.id))?.backup?.owner).toBe(A.id)
  })

  it('is not backed up when read signed out, nor once someone signs in later: phase 1 claims no earlier run', async () => {
    const run = await readRun()
    await signIn(A)
    await setTap(run, 4, 'pos')
    await syncOnce(server, A)
    expect(server.rows.size).toBe(0)
    expect((await getRun(run.id))?.backup).toBeUndefined()
    expect(await state(run.id)).toBe('phone-only')
  })

  it('with sync off is stored exactly as the app stores it without sync: no field added', async () => {
    await signIn(A)
    vi.stubGlobal('__SYNC__', null)
    const run = await readRun()
    expect(run).not.toHaveProperty('backup')
    expect(await get(run.id, runsDb)).not.toHaveProperty('backup')
  })
})

describe('a pass', () => {
  beforeEach(() => signIn(A))

  it('backs up a run read while signed in: the document, then the photo, and says so only then', async () => {
    const run = await readRun()
    await syncOnce(server, A)
    expect(server.rows.get(run.id)).toMatchObject({ version: 1, doc: json(docOf(run)) })
    expect(server.rows.get(run.id)!.doc).not.toHaveProperty('backup')
    expect(server.photos.get(run.photoKey!)).toBe(`photo of ${run.id}`)
    expect((await getRun(run.id))?.backup).toMatchObject({ version: 1, doc: await fingerprint(run), photo: photoId(run.photoKey!) })
    expect(await documentConfirmed()).toEqual([run.id])
    await fullyBackedUp([run.id])
    // Nothing new: nothing sent.
    await syncOnce(server, A)
    expect(server.pushes).toBe(1)
  })

  it('leaves alone a run read signed out and one still in the guide', async () => {
    signOut()
    const before = await readRun()
    await signIn(A)
    await addRun(newRun(sclerotinia, { field: 'In the guide', notes: '' }))
    await syncOnce(server, A)
    expect(server.rows.size).toBe(0)
    expect(await state(before.id)).toBe('phone-only')
  })

  it('sends every later change, a retake and a tap cleared back to null included', async () => {
    const run = await readRun()
    await syncOnce(server, A)
    await setTap(run, 4, 'pos')
    await setTap(run, 4, null)
    // Back to the read's own taps: the document is the one the server has, so nothing goes.
    await syncOnce(server, A)
    expect(server.pushes).toBe(1)
    await setTap(run, 4, 'pos')
    await syncOnce(server, A)
    await setTap(run, 4, null)
    await syncOnce(server, A)
    expect(server.rows.get(run.id)).toMatchObject({ version: 3, doc: { taps: Array(10).fill(null) } })
    expect(await retakePhoto(run)).toBe(true)
    await syncOnce(server, A)
    const retaken = (await getRun(run.id))!
    expect(server.rows.get(run.id)).toMatchObject({ version: 4, doc: json(docOf(retaken)) })
    expect(server.rows.get(run.id)!.doc).not.toHaveProperty('photoKey')
    await takePhoto(retaken, jpeg('second'))
    await syncOnce(server, A)
    const now = (await getRun(run.id))!
    expect(server.photos.get(now.photoKey!)).toBe('second')
    await fullyBackedUp([run.id])
  })

  it('notes the document as it was when the push started: a change made during it goes on the next pass', async () => {
    const run = await readRun()
    server.during = async () => {
      server.during = undefined
      await setTap(run, 4, 'neg')
    }
    await syncOnce(server, A)
    expect(await state(run.id)).toBe('waiting')
    expect(await documentConfirmed()).toEqual([])
    await syncOnce(server, A)
    expect(server.rows.get(run.id)).toMatchObject({ version: 2, doc: json(docOf((await getRun(run.id))!)) })
    await fullyBackedUp([run.id])
  })

  it('sends a change made by a build that knows nothing of sync: it is the document that is compared, not a count', async () => {
    const run = await readRun()
    await syncOnce(server, A)
    // As the build with sync off writes a tap: the whole run with one field changed, the backup kept as any field.
    const stored = (await get<Run>(run.id, runsDb))!
    await set(run.id, { ...stored, taps: stored.taps.map((t, i) => (i === 4 ? 'pos' : t)) }, runsDb)
    expect(await state(run.id)).toBe('waiting')
    await syncOnce(server, A)
    expect(server.rows.get(run.id)?.doc).toMatchObject({ taps: [null, null, null, null, 'pos', null, null, null, null, null] })
    expect(await state(run.id)).toBe('backed-up')
  })

  it('never sends a run of another account, planted here, and counts it as on this phone only', async () => {
    const run = await readRun()
    const planted = await readRun()
    const stored = (await get<Run>(planted.id, runsDb))!
    await set(planted.id, { ...stored, backup: { ...stored.backup!, owner: B.id } }, runsDb)
    await syncOnce(server, A)
    expect([...server.rows.keys()]).toEqual([run.id])
    expect(await state(planted.id)).toBe('phone-only')
    expect((await getRun(planted.id))?.backup?.owner).toBe(B.id)
  })
})

describe('a session that changes during a pass', () => {
  beforeEach(() => signIn(A))
  /** At the `nth` call of kind `op` of a pass, before it reaches the server, the session becomes B's (written by another tab, or anything else). */
  const swapAt = (op: Op, nth = 1) => {
    server.step = async (at) => {
      if (at !== op || --nth) return
      server.step = async () => {}
      keepSession(B)
    }
  }
  const rowsOf = (account: Account) => [...server.rows.values()].filter((r) => r.owner === account.id)

  it('a first push is refused: the run stays waiting, nothing is in either account, and it goes once the session is the phone’s again', async () => {
    const run = await readRun()
    swapAt('push')
    await pass(async () => server)
    expect(server.rows.size).toBe(0)
    expect((await getRun(run.id))?.backup).toMatchObject({ owner: A.id, version: null, doc: null })
    keepSession(A)
    expect(await state(run.id)).toBe('waiting')
    await pass(async () => server)
    expect(rowsOf(A).map((r) => r.id)).toEqual([run.id])
    await fullyBackedUp([run.id])
  })

  it('a later change and a photo are refused: the run stays waiting and the row stays as it was', async () => {
    const run = await readRun()
    await syncOnce(server, A)
    await setTap(run, 4, 'pos')
    swapAt('push')
    await pass(async () => server)
    expect(server.rows.get(run.id)).toMatchObject({ owner: A.id, version: 1, doc: { taps: Array(10).fill(null) } })
    expect(rowsOf(B)).toEqual([])
    keepSession(A)
    expect(await state(run.id)).toBe('waiting')

    await retakePhoto((await getRun(run.id))!)
    await takePhoto((await getRun(run.id))!, jpeg('second'))
    swapAt('upload')
    await pass(async () => server)
    const now = (await getRun(run.id))!
    expect(server.rows.get(run.id)).toMatchObject({ owner: A.id, version: 2, doc: { photoKey: now.photoKey } })
    expect(server.photos.has(now.photoKey!)).toBe(false)
    keepSession(A)
    expect(await state(run.id)).toBe('waiting')
    await pass(async () => server)
    await fullyBackedUp([run.id])
  })

  it('a pull brings nothing of the other account: no row of B’s is stored here, let alone as A’s', async () => {
    const ours = newRun(sclerotinia, { field: 'Ours, from our other phone', notes: '' })
    const theirs = newRun(sclerotinia, { field: 'B’s', notes: '' })
    server.rows.set(ours.id, { id: ours.id, owner: A.id, version: 1, deletedAt: null, doc: json(ours) })
    server.rows.set(theirs.id, { id: theirs.id, owner: B.id, version: 1, deletedAt: null, doc: json(theirs) })
    // Swapped at the list of rows, then (listed under A) at the fetch of their documents.
    for (const nth of [1, 2]) {
      swapAt('list', nth)
      await pass(async () => server)
      expect(await getRun(theirs.id)).toBeUndefined()
      expect((await storedRuns()).filter((r) => r.id !== ours.id)).toEqual([])
      keepSession(A)
    }
    await syncOnce(server, A)
    expect(await getRun(ours.id)).toMatchObject({ backup: { owner: A.id, pulled: true } })
  })

  it('B’s session written before a pass makes its first call: the pass is A’s, so nothing of B’s comes here and nothing goes to B', async () => {
    const run = await readRun()
    const theirs = newRun(sclerotinia, { field: 'B’s', notes: '' })
    server.rows.set(theirs.id, { id: theirs.id, owner: B.id, version: 1, deletedAt: null, doc: json(theirs) })
    // Written between the pass taking its account and its first call; then before a pass started as A's.
    for (const run of [() => pass(async () => (keepSession(B), server)), () => (keepSession(B), syncOnce(server, A))]) {
      await run()
      expect(await storedRuns().then((runs) => runs.filter((r) => r.backup?.pulled))).toEqual([])
      expect(rowsOf(B).map((r) => r.id)).toEqual([theirs.id])
      expect(rowsOf(A)).toEqual([])
      keepSession(A)
    }
    expect(await state(run.id)).toBe('waiting')
    await syncOnce(server, A)
    await fullyBackedUp([run.id])
    // Every call of every pass named the pass's account, whoever's session it carried.
    expect(new Set(server.named)).toEqual(new Set([A.id]))
  })

  it('a photo sent while the session is B’s names A, and is refused: the run waits and goes once the session is A’s', async () => {
    const run = await readRun()
    server.fail.set('upload', 1)
    await syncOnce(server, A)
    keepSession(B)
    server.named = []
    await syncOnce(server, A)
    expect(server.named).toContain(A.id)
    expect(server.named).not.toContain(B.id)
    expect(server.photos.size).toBe(0)
    keepSession(A)
    await syncOnce(server, A)
    await fullyBackedUp([run.id])
  })
})

describe('when the network fails', () => {
  beforeEach(() => signIn(A))

  it('a lost reply to the first push ends with one row, at one version, and the run caught up', async () => {
    const run = await readRun()
    server.lose.add('push')
    await syncOnce(server, A)
    expect(server.rows.get(run.id)?.version).toBe(1)
    expect((await getRun(run.id))?.backup).toMatchObject({ version: null, doc: null })
    expect(await state(run.id)).toBe('waiting')
    await syncOnce(server, A)
    // The pull showed the server holding our own document: nothing was sent twice, only the photo was left to go.
    expect(server.rows.get(run.id)).toMatchObject({ version: 1, doc: json(docOf(run)) })
    expect(server.pushes).toBe(1)
    await fullyBackedUp([run.id])
  })

  it('a lost reply to a later push is caught up the same way', async () => {
    const run = await readRun()
    await syncOnce(server, A)
    await setTap(run, 4, 'pos')
    server.lose.add('push')
    await syncOnce(server, A)
    await syncOnce(server, A)
    expect(server.rows.get(run.id)).toMatchObject({ version: 2, doc: json(docOf((await getRun(run.id))!)) })
    expect(server.pushes).toBe(2)
    await fullyBackedUp([run.id])
  })

  it('a lost reply after the photo was stored counts as done', async () => {
    const run = await readRun()
    server.lose.add('upload')
    await syncOnce(server, A)
    expect(await state(run.id)).toBe('waiting')
    await syncOnce(server, A)
    expect(server.photos.size).toBe(1)
    await fullyBackedUp([run.id])
  })

  it('a cut between the document and the photo: the document is confirmed, the run is not backed up, and the photo goes next', async () => {
    const run = await readRun()
    server.fail.set('upload', 1)
    await syncOnce(server, A)
    expect(await documentConfirmed()).toEqual([run.id])
    expect(server.photos.size).toBe(0)
    expect(await state(run.id)).toBe('waiting')
    await syncOnce(server, A)
    expect(server.rows.get(run.id)?.version).toBe(1)
    await fullyBackedUp([run.id])
  })

  it('tries a failed run again on the next pass, whatever the phone’s clock says: set back a day, it still goes', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-03T12:00:00Z'))
    const run = await readRun()
    server.fail.set('push', 1)
    await syncOnce(server, A)
    expect(server.rows.size).toBe(0)
    vi.setSystemTime(new Date('2026-12-02T12:00:00Z'))
    await syncOnce(server, A)
    await fullyBackedUp([run.id])
  })

  it('one run failing leaves the others to go', async () => {
    await readRun()
    await readRun()
    server.fail.set('push', 1)
    await syncOnce(server, A)
    expect(server.rows.size).toBe(1)
  })

  it('a pass with no signal changes nothing', async () => {
    const run = await readRun()
    server.fail.set('list', 1)
    await expect(syncOnce(server, A)).rejects.toThrow()
    expect(await getRun(run.id)).toEqual(run)
  })
})

describe('what a pull brings', () => {
  beforeEach(() => signIn(A))

  /** A run another phone of this producer read and backed up. */
  const theirs = (): Run => {
    const run = newRun(sclerotinia, { field: 'Their field', notes: '' }, 5000)
    return { ...run, take: 1, photoKey: `${run.id}/p1`, read: twoHeld, regions, roles: ROLES, taps: Array(10).fill(null) }
  }
  const onServer = (run: StoredRun, version = 1) => server.rows.set(run.id, { id: run.id, owner: A.id, version, deletedAt: null, doc: json(run) })

  it("stores another phone's run as it is there, marked pulled, never pushes it, and takes its next version", async () => {
    const run = theirs()
    onServer(run)
    await syncOnce(server, A)
    const stored = (await getRun(run.id))!
    expect(docOf(stored)).toEqual(server.rows.get(run.id)!.doc)
    expect(stored.backup).toEqual({ owner: A.id, pulled: true, version: 1, doc: await fingerprint(run), photo: null })
    // It changes there, and the change comes here; nothing goes back.
    onServer({ ...run, taps: ['pos'] }, 2)
    await syncOnce(server, A)
    expect(await getRun(run.id)).toMatchObject({ taps: ['pos'], backup: { version: 2 } })
    expect(server.pushes).toBe(0)
  })

  it('says a pulled run is backed up here only once its photo is here', async () => {
    const run = theirs()
    onServer(run)
    await syncOnce(server, A)
    expect(await state(run.id)).toBe('no-photo')
    await set(run.photoKey!, { type: 'image/jpeg', bytes: new ArrayBuffer(1) }, photosDb)
    expect(await state(run.id)).toBe('backed-up')
  })

  it('keeps this phone’s copy of its own run, ahead of the server, and sends it with the version it pulled', async () => {
    const run = await readRun()
    await syncOnce(server, A)
    await setTap(run, 4, 'pos')
    // The row moved on meanwhile (another tab's push of the same document, say): the pull notes it, the push follows.
    server.rows.get(run.id)!.version = 7
    await syncOnce(server, A)
    expect(server.rows.get(run.id)).toMatchObject({ version: 8, doc: json(docOf((await getRun(run.id))!)) })
    await fullyBackedUp([run.id])
  })

  it('a conflict pulls the row, then the push goes again on the version pulled', async () => {
    const run = await readRun()
    await syncOnce(server, A)
    await setTap(run, 4, 'pos')
    server.during = async () => {
      server.during = undefined
      server.rows.get(run.id)!.version = 7
    }
    await syncOnce(server, A)
    expect(server.rows.get(run.id)).toMatchObject({ version: 8, doc: json(docOf((await getRun(run.id))!)) })
    expect((await getRun(run.id))?.backup?.version).toBe(8)
  })

  it('drops the local run and its photo when the server row is deleted, and only then', async () => {
    const run = await readRun()
    await syncOnce(server, A)
    server.rows.get(run.id)!.deletedAt = '2026-12-02T00:00:00Z'
    server.rows.get(run.id)!.version++
    await syncOnce(server, A)
    expect(await getRun(run.id)).toBeUndefined()
    expect(await getPhoto(run.photoKey!)).toBeUndefined()
  })

  it('stores a document from a newer app untouched and hidden, and never pushes over it', async () => {
    const run = await readRun()
    await syncOnce(server, A)
    const newer = { ...(server.rows.get(run.id)!.doc as Run), schema: SCHEMA + 1 } as unknown as StoredRun
    Object.assign(server.rows.get(run.id)!, { version: 2, doc: newer })
    await syncOnce(server, A)
    expect(docOf((await get<StoredRun>(run.id, runsDb))!)).toEqual(newer)
    await syncOnce(server, A)
    expect(server.pushes).toBe(1)
    expect(server.rows.get(run.id)?.doc).toEqual(newer)
  })
})

describe('a run from another phone changed here', () => {
  beforeEach(() => signIn(A))

  /** A run another phone of this producer read and backed up, pulled here with its photo. */
  async function pulled(): Promise<Run> {
    const run = newRun(sclerotinia, { field: 'Their field', notes: '' }, 5000)
    const taps = Array(10).fill(null)
    const theirs = { ...run, take: 1, photoKey: `${run.id}/p1`, read: twoHeld, regions, roles: ROLES, taps, ...tally(twoHeld, ROLES, taps, 3) }
    server.rows.set(run.id, { id: run.id, owner: A.id, version: 1, deletedAt: null, doc: json(theirs) })
    server.photos.set(theirs.photoKey, 'their photo')
    await syncOnce(server, A)
    const { fetchPhoto } = await import('./index')
    expect(await fetchPhoto(run.id, theirs.photoKey)).toBeNull()
    expect(await state(run.id)).toBe('backed-up')
    return (await getRun(run.id))!
  }
  /** As a build with sync off does it: no fence, and the run's `backup` kept as any field. */
  const syncOff = async <T,>(f: () => Promise<T>) => {
    vi.stubGlobal('__SYNC__', null)
    try {
      return await f()
    } finally {
      vi.stubGlobal('__SYNC__', { url: 'http://127.0.0.1:54321', key: 'local' })
    }
  }
  const status = async () => {
    const { backupStatus } = await import('./index')
    const { listRuns } = await import('../store')
    const s = (await backupStatus(await listRuns()))!
    return { lines: s.lines, marks: [...s.marks.values()] }
  }

  it('a tap made by a build with sync off is never called backed up: it is counted, and marked as on this phone only', async () => {
    const run = await pulled()
    expect(await syncOff(() => setTap(run, 4, 'pos'))).toBe(true)
    expect(await state(run.id)).toBe('changed-here')
    expect(await status()).toEqual({ lines: ['1 run from another phone changed here, kept on this phone only'], marks: ['Changed here, on this phone only'] })
    const { fromServer } = await import('./index')
    expect(await fromServer((await getRun(run.id))!)).toBe(false)
    await syncOnce(server, A)
    expect(server.pushes).toBe(0)
  })

  it('no later pull overwrites it, nor a delete there: nothing made here is lost, and nothing of it is sent', async () => {
    const run = await pulled()
    await syncOff(() => setTap(run, 4, 'pos'))
    const changed = await get(run.id, runsDb)
    const row = server.rows.get(run.id)!
    Object.assign(row, { version: 2, doc: { ...row.doc!, notes: 'another phone changed its notes' } })
    await syncOnce(server, A)
    expect(await get(run.id, runsDb)).toEqual(changed)
    Object.assign(row, { version: 3, deletedAt: '2026-12-03T00:00:00Z' })
    await syncOnce(server, A)
    expect(await get(run.id, runsDb)).toEqual(changed)
    expect(await (await getPhoto(run.photoKey!))!.text()).toBe('their photo')
    expect(server.pushes).toBe(0)
  })

  it('a retake by a build with sync off: not called backed up though the server has neither the document nor the photo, and the new photo survives a later pull', async () => {
    const run = await pulled()
    await syncOff(async () => {
      expect(await retakePhoto(run)).toBe(true)
      const retaken = (await getRun(run.id))!
      expect(await takePhoto(retaken, jpeg('replacement, never sent'))).toBeTruthy()
      expect(await read((await getRun(run.id))!)).toBe(true)
    })
    const now = (await getRun(run.id))!
    expect(server.photos.has(now.photoKey!)).toBe(false)
    expect(await state(run.id)).toBe('changed-here')
    server.rows.get(run.id)!.version++
    await syncOnce(server, A)
    expect((await getRun(run.id))!.photoKey).toBe(now.photoKey)
    expect(await (await getPhoto(now.photoKey!))!.text()).toBe('replacement, never sent')
    expect(server.pushes).toBe(0)
  })

  it('changed back to the server’s copy, it is that copy again: backed up, and a later pull brings the next version', async () => {
    const run = await pulled()
    await syncOff(async () => {
      await setTap(run, 4, 'pos')
      await setTap(run, 4, null)
    })
    expect(await state(run.id)).toBe('backed-up')
    const row = server.rows.get(run.id)!
    Object.assign(row, { version: 2, doc: { ...row.doc!, taps: ['pos'] } })
    await syncOnce(server, A)
    expect(await getRun(run.id)).toMatchObject({ taps: ['pos'], backup: { version: 2 } })
  })

  it('changed in the gap between the pull’s look at it and its write, it is left alone', async () => {
    const { putPulled } = await import('../store')
    const run = await pulled()
    const next = { ...docOf(run), notes: 'theirs' }
    const row = { version: 2, doc: next, deleted: false, fingerprint: await fingerprint(next) }
    // The tap lands while the pull works out whether the run here is still the server's copy.
    const digest = crypto.subtle.digest.bind(crypto.subtle)
    vi.spyOn(crypto.subtle, 'digest').mockImplementationOnce(async (algorithm, data) => {
      const hash = await digest(algorithm, data)
      await syncOff(() => setTap(run, 4, 'pos'))
      return hash
    })
    await putPulled(run.id, A.id, row, serverCopy)
    expect(await getRun(run.id)).toMatchObject({ notes: '', taps: [null, null, null, null, 'pos', null, null, null, null, null], backup: { version: 1 } })
    expect(await state(run.id)).toBe('changed-here')
  })
})

describe('the Runs line', () => {
  const status = async () => {
    const { backupStatus } = await import('./index')
    const { listRuns } = await import('../store')
    const s = (await backupStatus(await listRuns()))!
    return { signIn: s.signIn, lines: s.lines, marks: [...s.marks.values()].sort() }
  }

  it('a new phone, nothing on it naming an account: a link, and no word about runs that stay here anyway', async () => {
    await readRun()
    expect(await status()).toEqual({ signIn: 'Sign in to back up new runs', lines: [], marks: [] })
  })

  it('counts every run that is not backed up, whatever kept it here, and says all only when all are', async () => {
    await readRun() // signed out
    await signIn(A)
    expect(await status()).toEqual({ signIn: null, lines: ['1 run kept on this phone only'], marks: ['On this phone only'] })
    await readRun()
    await readRun()
    expect((await status()).lines).toEqual(['2 runs waiting to back up', '1 run kept on this phone only'])
    server.fail.set('upload', 1)
    await syncOnce(server, A)
    // One photo didn't go: that run still waits, though its document is there.
    expect((await status()).lines).toEqual(['1 run waiting to back up', '1 run kept on this phone only'])
    await syncOnce(server, A)
    expect((await status()).lines).toEqual(['1 run kept on this phone only'])
  })

  it('says all runs are backed up when each one read signed in has its document and photo on the server', async () => {
    await signIn(A)
    await readRun()
    await syncOnce(server, A)
    expect(await status()).toEqual({ signIn: null, lines: ['All runs backed up'], marks: [] })
  })

  it('says what a run from another phone lacks: its photo', async () => {
    await signIn(A)
    const run = newRun(sclerotinia, { field: 'Theirs', notes: '' })
    server.rows.set(run.id, { id: run.id, owner: A.id, version: 1, deletedAt: null, doc: json({ ...run, take: 1, photoKey: `${run.id}/p`, read: twoHeld, regions, roles: ROLES }) })
    await syncOnce(server, A)
    expect(await status()).toEqual({ signIn: null, lines: ['1 run from another phone without its photo yet'], marks: ['Photo not here yet'] })
  })

  it('signed in with no runs: what will be backed up', async () => {
    await signIn(A)
    expect((await status()).lines).toEqual(['Runs you read from now on are backed up'])
  })

  it('once the session ended: sign in again as the phone’s account, and what waits', async () => {
    await signIn(A)
    await readRun()
    signOut()
    expect(await status()).toEqual({ signIn: `Sign in again as ${A.email} to back up`, lines: ['1 run waiting to back up'], marks: ['Not backed up yet'] })
  })

  it('once the session ended with nothing read: sign in again, and no promise about runs read meanwhile', async () => {
    await signIn(A)
    signOut()
    expect(await status()).toEqual({ signIn: `Sign in again as ${A.email} to back up`, lines: [], marks: [] })
  })

  it('a session of another account than the phone’s: the phone holds two accounts, backs up nothing, and calls nothing backed up', async () => {
    const { MIXED_PHONE } = await import('./index')
    await signIn(A)
    await readRun()
    await syncOnce(server, A)
    keepSession(B) // as only storage changed from outside can write it
    expect(await status()).toEqual({ signIn: null, lines: [MIXED_PHONE], marks: [] })
  })

  it('the record lost, A’s session kept: the phone is still A’s, with its counts and marks', async () => {
    await signIn(A)
    await readRun()
    await loseRecord()
    storage.delete(PHONE_KEY)
    expect(await status()).toEqual({ signIn: null, lines: ['1 run waiting to back up'], marks: ['Not backed up yet'] })
    // The session ended too: only the run names A, and nothing names its address.
    signOut()
    expect(await status()).toEqual({ signIn: 'Sign in again to back up', lines: ['1 run waiting to back up'], marks: ['Not backed up yet'] })
  })
})

describe('signing in', () => {
  const refused = (account: Account) => `This phone is set up for ${account.email}. In this version no other account can sign in on this phone, even one with no runs here.`
  const refusal = refused(A)

  it('binds the phone to the first account signed in on it, and from then on refuses any other, runs or none', async () => {
    const { verifyCode } = await import('./index')
    expect(await record()).toBeNull()
    expect(await verifyCode(A.email, '123456')).toBeNull()
    expect(await record()).toEqual(A)
    expect(await account()).toEqual(A)
    // Signed in as A with no runs at all: B is refused once its code is checked, and its session never kept.
    expect(await verifyCode(B.email, '123456')).toBe(refusal)
    expect(sessionUser()).toBe(A.id)
    signOut()
    expect(await verifyCode(B.email, '123456')).toBe(refusal)
    expect(sessionUser()).toBeNull()
    expect(await verifyCode(A.email, '123456')).toBeNull()
    expect(sessionUser()).toBe(A.id)
    expect(await record()).toEqual(A)
  })

  const lostRuns = 'This phone holds runs that belong to another account. In this version only that account can sign in on this phone.'

  /** What a phone of A's holds when storage loses something alone: the reviewer's states. */
  const STATES = ['backed up', 'waiting', 'pulled', 'changed here', 'no runs', 'read signed out only', 'in the guide only'] as const
  async function phoneOfA(state: (typeof STATES)[number]) {
    if (state === 'backed up') (await readRun(), await syncOnce(server, A))
    if (state === 'waiting') await readRun()
    if (state === 'pulled' || state === 'changed here') {
      const run = newRun(sclerotinia, { field: 'From A’s other phone', notes: '' })
      const taps = Array(10).fill(null)
      const doc = { ...run, take: 1, photoKey: `${run.id}/p`, read: twoHeld, regions, roles: ROLES, taps, ...tally(twoHeld, ROLES, taps, 3) }
      server.rows.set(run.id, { id: run.id, owner: A.id, version: 1, deletedAt: null, doc: json(doc) })
      await syncOnce(server, A)
      if (state === 'changed here') expect(await setTap((await getRun(run.id))!, 4, 'pos')).toBe(true)
    }
    if (state === 'read signed out only') (signOut(), await readRun())
    if (state === 'in the guide only') await guideRun()
  }

  it('whose phone it is, from what is left once storage loses the account record: B is refused and A signs in again, unless nothing left names A', async () => {
    const { verifyCode } = await import('./index')
    for (const state of STATES)
      for (const lost of ['the record', 'the record and A’s session', 'the record and localStorage'] as const) {
        const at = `${state}, ${lost} lost`
        server = new Server()
        storage.clear()
        await Promise.all([clear(runsDb), clear(photosDb), clear(accountDb)])
        expect(await verifyCode(A.email, '123456'), at).toBeNull()
        await phoneOfA(state)
        await loseRecord()
        if (lost !== 'the record') signOut()
        if (lost === 'the record and localStorage') loseLocalStorage()
        const owned = (await storedRuns()).some((r) => r.backup)
        const session = sessionUser()
        // What is left names A: its runs, the record's copy, or its session. Else the phone is a new phone.
        if (owned || lost !== 'the record and localStorage') {
          expect(await verifyCode(B.email, '123456'), at).toBe(lost === 'the record and localStorage' ? lostRuns : refusal)
          expect(sessionUser(), at).toBe(session)
          expect(await record(), at).toBeNull()
          expect(await verifyCode(A.email, '123456'), at).toBeNull()
          expect(await record(), at).toEqual(A)
          expect(sessionUser(), at).toBe(A.id)
        } else {
          expect(await verifyCode(B.email, '123456'), at).toBeNull()
          expect(await record(), at).toEqual(B)
          expect(await verifyCode(A.email, '123456'), at).toBe(refused(B))
        }
        expect([...server.rows.values()].filter((r) => r.owner === B.id), at).toEqual([])
      }
  })

  it('a run saved by a newer app still names its account: with nothing else left, B is refused', async () => {
    const { verifyCode } = await import('./index')
    expect(await verifyCode(A.email, '123456')).toBeNull()
    const run = await readRun()
    await set(run.id, { ...(await get(run.id, runsDb)), schema: SCHEMA + 1 }, runsDb)
    await loseRecord()
    loseLocalStorage()
    expect(await verifyCode(B.email, '123456')).toBe(lostRuns)
  })

  it('a run in the guide when the record and its copy are lost, A still signed in: B is refused, and the run read then is A’s and goes to A', async () => {
    const { verifyCode } = await import('./index')
    expect(await verifyCode(A.email, '123456')).toBeNull()
    const run = await guideRun()
    await loseRecord()
    storage.delete(PHONE_KEY)
    expect(await verifyCode(B.email, '123456')).toBe(refusal)
    expect(await read({ id: run.id, take: 1 })).toBe(true)
    expect((await getRun(run.id))?.backup?.owner).toBe(A.id)
    await pass(async () => server)
    expect([...server.rows.values()].map((r) => [r.id, r.owner])).toEqual([[run.id, A.id]])
    await fullyBackedUp([run.id])
  })

  it('a read made while the record and its copy are lost is A’s, and backs up once A is signed in again', async () => {
    const { verifyCode } = await import('./index')
    expect(await verifyCode(A.email, '123456')).toBeNull()
    await loseRecord()
    storage.delete(PHONE_KEY)
    expect(await account()).toEqual(A)
    const run = await readRun()
    expect(run.backup?.owner).toBe(A.id)
    // The session ends before a pass: the run waits for A.
    signOut()
    await pass(async () => server)
    expect(server.rows.size).toBe(0)
    expect(await verifyCode(A.email, '123456')).toBeNull()
    await pass(async () => server)
    await fullyBackedUp([run.id])
  })

  it('a phone holding two accounts’ runs, as only storage changed from outside makes: no account signs in, nothing is sent, nothing is called backed up', async () => {
    const { verifyCode, MIXED_PHONE, backupStatus } = await import('./index')
    const { listRuns } = await import('../store')
    expect(await verifyCode(A.email, '123456')).toBeNull()
    const run = await readRun()
    const planted = await readRun()
    await set(planted.id, { ...planted, backup: { ...planted.backup!, owner: B.id } }, runsDb)
    expect(await whose()).toBe(MIXED)
    expect(await account()).toBeNull()
    expect(await verifyCode(A.email, '123456')).toBe(MIXED_PHONE)
    expect(await verifyCode(B.email, '123456')).toBe(MIXED_PHONE)
    expect(sessionUser()).toBe(A.id)
    await pass(async () => server)
    expect(server.rows.size).toBe(0)
    const status = (await backupStatus(await listRuns()))!
    expect({ signIn: status.signIn, lines: status.lines, marks: [...status.marks] }).toEqual({ signIn: null, lines: [MIXED_PHONE], marks: [] })
    expect((await getRun(run.id))?.backup).toMatchObject({ owner: A.id, version: null })
  })

  it('the record lost and B signing in during a pass of A’s: B is refused, and none of A’s runs reach B', async () => {
    const { verifyCode } = await import('./index')
    expect(await verifyCode(A.email, '123456')).toBeNull()
    const runs = [await readRun(), await readRun()]
    let refusal: string | null = null
    server.step = async (at) => {
      if (at !== 'push') return
      server.step = async () => {}
      await loseRecord()
      storage.delete(PHONE_KEY)
      refusal = await verifyCode(B.email, '123456')
    }
    await pass(async () => server)
    // A's session, kept, names A.
    expect(refusal).toBe(refused(A))
    expect(sessionUser()).toBe(A.id)
    expect([...server.rows.values()].map((r) => r.owner)).toEqual([A.id, A.id])
    expect(await verifyCode(A.email, '123456')).toBeNull()
    await fullyBackedUp(runs.map((r) => r.id))
  })

  it('an account database that can’t be read counts as signed out: a read is still saved, on this phone only', async () => {
    await signIn(A)
    const real = IDBObjectStore.prototype.get
    const broken = vi.spyOn(IDBObjectStore.prototype, 'get').mockImplementation(function (this: IDBObjectStore, ...args: Parameters<IDBObjectStore['get']>) {
      if (this.transaction.db.name === 'pathoscan-account') throw new DOMException('The database is broken', 'UnknownError')
      return real.apply(this, args)
    })
    const run = await readRun().finally(() => broken.mockRestore())
    expect(run.read).toBeTruthy()
    expect(run.backup).toBeUndefined()
    expect(await state(run.id)).toBe('phone-only')
  })

  it('a read saved between the code check and the session being kept stays on the phone’s account (the account race)', async () => {
    const { verifyCode } = await import('./index')
    await signIn(A)
    const run = newRun(sclerotinia, { field: 'In progress', notes: '' })
    await addRun(run)
    await takePhoto({ id: run.id, take: 0 }, jpeg('p'))
    // Another tab saves its read in the gap between the code check and the session being kept.
    server.step = async (at) => {
      if (at === 'verify:checked') await read({ id: run.id, take: 1 })
    }
    expect(await verifyCode(B.email, '123456')).toBe(refusal)
    expect((await getRun(run.id))?.backup?.owner).toBe(A.id)
    expect(sessionUser()).toBe(A.id)
    await syncOnce(server, A)
    expect([...server.rows.values()].map((r) => [r.id, r.owner])).toEqual([[run.id, A.id]])
    // B can't open it for itself: B never gets a session on this phone.
    await expect(syncOnce(server, B).then(() => [...server.rows.values()].filter((r) => r.owner === B.id))).resolves.toEqual([])
  })

  it('two sign-ins at once on a new phone, with no Web Locks: exactly one binds it, and the session is that one’s', async () => {
    const { verifyCode } = await import('./index')
    vi.stubGlobal('navigator', { ...navigator, locks: undefined })
    const results = await Promise.all([verifyCode(A.email, '123456'), verifyCode(B.email, '123456')])
    expect(results.filter((r) => r === null)).toHaveLength(1)
    const phone = (await record())!
    expect(sessionUser()).toBe(phone.id)
    expect(results).toContain(refused(phone))
  })

  it('a stray session of another account on a bound phone: no owner stamped, no pass, and the photo download says signed out', async () => {
    const { fetchPhoto } = await import('./index')
    await signIn(A)
    const theirs = newRun(sclerotinia, { field: 'Theirs', notes: '' })
    const key = `${theirs.id}/p`
    server.rows.set(theirs.id, { id: theirs.id, owner: A.id, version: 1, deletedAt: null, doc: json({ ...theirs, take: 1, photoKey: key, read: twoHeld, regions, roles: ROLES }) })
    server.photos.set(key, 'bytes')
    await syncOnce(server, A)
    keepSession(B) // as a session written by something other than this app's sign-in
    expect(await account()).toBeNull()
    const run = await readRun()
    expect(run.backup).toBeUndefined()
    expect(await fetchPhoto(theirs.id, key)).toBe('signed-out')
    const list = vi.spyOn(server, 'listRuns')
    await pass(async () => server)
    expect(list).not.toHaveBeenCalled()
    expect([...server.rows.values()].filter((r) => r.owner === B.id)).toEqual([])
  })

  it('if the phone can’t store its account, sign-in fails saying so, no session is kept, and reads stay on this phone only', async () => {
    const { verifyCode, signInTrouble } = await import('./index')
    const add = vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementation(() => {
      throw new DOMException('Quota exceeded', 'QuotaExceededError')
    })
    const failed = await verifyCode(A.email, '123456').catch((e: unknown) => e)
    add.mockRestore()
    expect(failed).toBeInstanceOf(NotKept)
    expect(signInTrouble(failed)).toBe('not-kept')
    expect(sessionUser()).toBeNull()
    expect(await record()).toBeNull()
    const run = await readRun()
    expect(run.backup).toBeUndefined()
    expect(await state(run.id)).toBe('phone-only')
  })

  it('a reload between binding the phone and keeping the session: the account bound is the one, the other refused', async () => {
    const { verifyCode } = await import('./index')
    // B's sign-in bound the phone, then the page closed before the session was kept: nothing after that point runs.
    let closed!: () => void
    server.step = async (at) => {
      if (at !== 'verify:accepted') return
      server.step = async () => {}
      closed()
      await new Promise(() => {})
    }
    void verifyCode(B.email, '123456')
    await new Promise<void>((go) => (closed = go))
    expect(sessionUser()).toBeNull()
    expect(await record()).toEqual(B)
    expect(await verifyCode(A.email, '123456')).toBe(refused(B))
    expect(await verifyCode(B.email, '123456')).toBeNull()
    expect(sessionUser()).toBe(B.id)
  })

  it('a sign-in whose session can’t be kept after the phone was bound leaves it bound to that account, and says it is set up for it', async () => {
    const { verifyCode, signInTrouble } = await import('./index')
    server.step = async (at) => {
      if (at !== 'verify:accepted') return
      server.step = async () => {}
      throw new Error('no signal while keeping the session')
    }
    const failed = await verifyCode(B.email, '123456').catch((e: unknown) => e)
    expect(signInTrouble(failed)).toBe('not-kept')
    expect(sessionUser()).toBeNull()
    expect(await record()).toEqual(B)
    expect(await verifyCode(A.email, '123456')).toBe(refused(B))
    expect(await verifyCode(B.email, '123456')).toBeNull()
  })

  it('a sign-in that fails after another tab’s sign-in of the same account succeeded takes nothing away: once that session ends, B is still refused', async () => {
    const { verifyCode, signInTrouble } = await import('./index')
    // Tab 1 checks A's code and binds the phone, then keeping its session hangs.
    let fail!: () => void
    let hung!: () => void
    server.step = async (at) => {
      if (at !== 'verify:accepted') return
      server.step = async () => {}
      hung()
      await new Promise<void>((_, no) => (fail = () => no(new Error('no signal while keeping the session'))))
    }
    const tab1 = verifyCode(A.email, '123456').catch((e: unknown) => e)
    await new Promise<void>((go) => (hung = go))
    // Tab 2 signs in as A with a new code, and keeps its session.
    expect(await verifyCode(A.email, '123456')).toBeNull()
    expect(sessionUser()).toBe(A.id)
    // Tab 1 fails now.
    fail()
    expect(signInTrouble(await tab1)).toBe('not-kept')
    expect(await record()).toEqual(A)
    // A's session ends on the server; nothing on the phone was read or pulled under A.
    signOut()
    expect(await verifyCode(B.email, '123456')).toBe(refused(A))
    expect(await record()).toEqual(A)
  })


  it('a browser that won’t keep a sign-in is told so before the code is used, and nothing is bound', async () => {
    const { verifyCode, signInTrouble } = await import('./index')
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => { throw new DOMException('Refused', 'SecurityError') }, removeItem: () => {} })
    const verify = vi.spyOn(server, 'verifyCode')
    const failed = await verifyCode(A.email, '123456').catch((e: unknown) => e)
    expect(signInTrouble(failed)).toBe('no-storage')
    expect(verify).not.toHaveBeenCalled()
    expect(await record()).toBeNull()
  })

  it('if localStorage refuses the record’s copy, the record isn’t written either', async () => {
    const { bind: bindNow } = await import('./account')
    let copies = 0
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => {
        if (k === PHONE_KEY && ++copies) throw new DOMException('Full', 'QuotaExceededError')
        storage.set(k, v)
      },
      removeItem: (k: string) => storage.delete(k),
    })
    await expect(bindNow(A)).rejects.toThrow()
    expect(copies).toBe(1)
    expect(await record()).toBeNull()
    expect(await whose()).toBeNull()
  })

  it('a deleted producer added again with the same address is told the phone is set up for the earlier account', async () => {
    const { verifyCode } = await import('./index')
    expect(await verifyCode(A.email, '123456')).toBeNull()
    signOut()
    server.accounts = [{ id: 'producer-a-again', email: A.email }, B]
    expect(await verifyCode(A.email, '123456')).toBe(
      `This phone is set up for an earlier account with the address ${A.email}. In this version no other account can sign in on this phone, even a new one with the same address.`,
    )
  })


  it('tells a wrong code from a sign-in the server or the signal failed: only the server’s word makes a code wrong', async () => {
    const { verifyCode, signInTrouble } = await import('./index')
    const trouble = (code: string) => verifyCode(A.email, code).then(() => null, signInTrouble)
    expect(await trouble('000000')).toBe('wrong-code')
    server.fail.set('verify', Object.assign(new Error('Service Unavailable'), { status: 503 }))
    expect(await trouble('123456')).toBe('server')
    server.fail.set('verify', Object.assign(new TypeError('Failed to fetch'), { status: 0 }))
    expect(await trouble('123456')).toBe('offline')
    server.fail.set('verify', Object.assign(new Error('Too many requests'), { status: 429 }))
    expect(await trouble('123456')).toBe('too-many')
    // None of those bound the phone or kept a session: the same code goes again.
    expect(await record()).toBeNull()
    server.fail.delete('verify')
    expect(await trouble('123456')).toBeNull()
    expect(sessionUser()).toBe(A.id)
  })

  it('with sync off, the account database is never touched and a run is stored with no field of sync’s', async () => {
    vi.stubGlobal('__SYNC__', null)
    keepSession(A)
    const touched: string[] = []
    const spies = (['get', 'put', 'add'] as const).map((m) => {
      const real = IDBObjectStore.prototype[m]
      return vi.spyOn(IDBObjectStore.prototype, m).mockImplementation(function (this: IDBObjectStore, ...args: unknown[]) {
        touched.push(this.transaction.db.name)
        return (real as (...a: unknown[]) => IDBRequest).apply(this, args)
      } as never)
    })
    const run = await readRun()
    await setTap(run, 4, 'pos')
    const { account: off, whose: none } = await import('./account')
    expect(await off()).toBeNull()
    expect(await none()).toBeNull()
    spies.forEach((spy) => spy.mockRestore())
    expect(new Set(touched)).toEqual(new Set(['pathoscan-field', 'pathoscan-photos']))
    expect(await get(run.id, runsDb)).not.toHaveProperty('backup')
  })
})

describe('one account per phone, whatever happens in between', () => {
  /** A seeded random source, so a failing order can be run again. */
  const random = (seed: number) => () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31
  /** Lets the phone's storage and promises run until `done` holds. */
  async function settle(done: () => boolean) {
    for (let i = 0; i < 20_000 && !done(); i++) await new Promise((go) => setImmediate(go))
    expect(done(), 'every tab stopped at a step or finished').toBe(true)
  }

  it('in random orders of two sign-ins, reads, passes, the session ending, the account record or localStorage lost and a session written mid-pass or before a pass’s first call, the runs, the server rows and the bound account are one account’s after every step', async () => {
    const { verifyCode } = await import('./index')
    const seen = new Set<string>()
    for (let seed = 1; seed <= 300; seed++) {
      server = new Server()
      storage.clear()
      await Promise.all([clear(runsDb), clear(photosDb), clear(accountDb)])
      const runs = await Promise.all(
        [1, 2, 3].map(async (i) => {
          const run = newRun(sclerotinia, { field: `Tab ${i}`, notes: '' })
          await addRun(run)
          await takePhoto({ id: run.id, take: 0 }, jpeg(`photo ${i}`))
          return run
        }),
      )
      // Each tab stops at every point another may act: inside sign-in and each call to the server, before its own
      // act, and in a pass between taking its account and its first call.
      const stopped: (() => void)[] = []
      const step = () => new Promise<void>((go) => stopped.push(go))
      server.step = step
      const tabs = [
        () => verifyCode(A.email, '123456'),
        () => verifyCode(B.email, '123456'),
        ...runs.map((run) => async () => (await step(), read({ id: run.id, take: 1 }))),
        ...[1, 2, 3].map(() => async () => (await step(), pass(async () => (await step(), server)))),
        async () => (await step(), signOut()),
        () => verifyCode(B.email, '123456'),
        // Storage loses the account database alone, or localStorage alone; something other than sign-in writes B's session.
        async () => (await step(), (outside = true), await loseRecord()),
        async () => (await step(), (outside = true), loseLocalStorage()),
        async () => (await step(), (outside = true), keepSession(B)),
      ]
      let outside = false
      let finished = 0
      tabs.forEach((tab) => void tab().then(() => finished++, () => finished++))
      const rand = random(seed)
      const order: number[] = []
      for (;;) {
        await settle(() => stopped.length + finished === tabs.length)
        const phone = await record()
        const copy = (JSON.parse(storage.get(PHONE_KEY) ?? 'null') as Account | null)?.id
        const user = sessionUser()
        const stored = await storedRuns()
        const owners = stored.flatMap((r) => (r.backup ? [r.backup.owner] : []))
        const rows = [...server.rows.values()].map((r) => r.owner)
        const state = JSON.stringify({ seed, order, phone: phone?.id, copy, user, owners, rows, outside })
        const whose = new Set([...owners, ...rows, ...(phone ? [phone.id] : []), ...(copy ? [copy] : [])])
        expect(whose.size, state).toBeLessThanOrEqual(1)
        // Until storage is changed from outside, the session is that account's. After, it may be any (B's written
        // from outside), and then the phone names two accounts and nothing acts for either.
        if (!outside && user) expect(user, state).toBe(phone?.id)
        // A run the phone says the server took is in its owner's row: a refused call confirmed nothing.
        for (const r of stored) if (r.backup?.version && !r.backup.pulled) expect(server.rows.get(r.id)?.owner, state).toBe(r.backup.owner)
        if (!stopped.length) break
        const i = Math.floor(rand() * stopped.length)
        order.push(i)
        stopped.splice(i, 1)[0]()
      }
      seen.add(`${(await record())?.id}:${(await storedRuns()).filter((r) => r.backup).length}:${server.rows.size}`)
    }
    // The orders reached more than one outcome: either account first, with runs stamped and backed up or not.
    expect([...seen].some((s) => s.startsWith(`${A.id}:`)) && [...seen].some((s) => s.startsWith(`${B.id}:`))).toBe(true)
    expect([...seen].some((s) => !s.endsWith(':0'))).toBe(true)
  }, 120_000)
})

describe('a photo from another phone', () => {
  const pulled = async () => {
    await signIn(A)
    const run = newRun(sclerotinia, { field: 'Theirs', notes: '' })
    const key = `${run.id}/p`
    server.rows.set(run.id, { id: run.id, owner: A.id, version: 1, deletedAt: null, doc: json({ ...run, take: 1, photoKey: key, read: twoHeld, regions, roles: ROLES }) })
    await syncOnce(server, A)
    return { id: run.id, key }
  }

  it('says which thing happened when it is not here: not uploaded there, or not fetched or kept here', async () => {
    const { fetchPhoto } = await import('./index')
    const { id, key } = await pulled()
    expect(await fetchPhoto(id, key)).toBe('not-uploaded')
    server.photos.set(key, 'bytes')
    server.fail.set('photo', new TypeError('Failed to fetch'))
    expect(await fetchPhoto(id, key)).toBe('offline')
    server.fail.set('photo', Object.assign(new Error('Unauthorized'), { status: 401 }))
    expect(await fetchPhoto(id, key)).toBe('signed-out')
    server.fail.set('photo', Object.assign(new Error('Bad gateway'), { status: 502 }))
    expect(await fetchPhoto(id, key)).toBe('server')
    server.fail.delete('photo')
    // The phone's storage is full.
    const put = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(() => {
      throw new DOMException('Quota exceeded', 'QuotaExceededError')
    })
    expect(await fetchPhoto(id, key)).toBe('full')
    put.mockRestore()
    expect(await getPhoto(key)).toBeUndefined()
    expect(await fetchPhoto(id, key)).toBeNull()
    expect(await (await getPhoto(key))!.text()).toBe('bytes')
    signOut()
    expect(await fetchPhoto(id, key)).toBe('signed-out')
  })
})
