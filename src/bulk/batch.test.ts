import 'fake-indexeddb/auto'
import { describe, expect, it, vi } from 'vitest'
import type { Region } from '../lib/find'
import type { RunRead } from '../lib/readers'
import { ROLES } from '../app/reader'
import { READER_VERSION } from '../app/run'
import { Batch, Db, GONE, type Work } from './batch'
import { start, NO_LOCKS, OTHER_TAB } from './start'

const disc = (cx: number): Region => ({ x0: cx - 5, y0: 0, x1: cx + 5, y1: 10, cx, cy: 5 })
const FOUND = [10, 30, 50].map(disc)
const READ: RunRead = { status: 'ok', flags: [], tubes: ROLES.slice(0, 3).map(() => ({ call: 'neg' as const, reason: '' })) }

let dbs = 0
const file = (name: string, size = 1) => new File(['x'.repeat(size)], name, { type: 'image/jpeg', lastModified: 1 })

/** Work that records what it did, and finishes each step only when the test lets it. */
function fakeWork() {
  const log: string[] = []
  const waiting: (() => void)[] = []
  let failNext = false
  const step = async (what: string, signal: AbortSignal) => {
    log.push(what)
    await new Promise<void>((done, fail) => {
      waiting.push(done)
      signal.addEventListener('abort', () => (waiting.splice(waiting.indexOf(done), 1), fail(signal.reason)))
    })
    if (failNext) throw ((failNext = false), new Error('bad'))
  }
  const work: Work = {
    async prepare(f, signal) {
      await step(`open ${(f as File).name}`, signal)
      return { jpeg: new Blob(['jpeg'], { type: 'image/jpeg' }), width: 100, height: 20, found: FOUND }
    },
    async read(_, rings, __, signal) {
      await step(`read ${rings.length}`, signal)
      return { read: READ, crops: rings.map(() => 'data:') }
    },
  }
  /** Lets the step under way finish, once it has started. */
  const finish = async () => {
    await vi.waitFor(() => expect(waiting.length).toBeGreaterThan(0))
    waiting.shift()!()
  }
  return { work, log, finish, fail: () => (failNext = true) }
}

async function fresh() {
  const db = await Db.open(`test-${dbs++}`)
  const w = fakeWork()
  const batch = new Batch(db, w.work)
  await batch.load()
  return { db, batch, ...w }
}
const statuses = (b: Batch) => b.get().items.map((i) => `${i.name}:${i.status}`)
/** The photos come to these statuses, soon. */
const soon = (b: Batch, want: string[]) => vi.waitFor(() => expect(statuses(b)).toEqual(want))

describe('the batch', () => {
  it('adds photos in name order, numbers in names counted as numbers, and leaves out a photo added twice', async () => {
    const { batch } = await fresh()
    batch.pause()
    expect(await batch.add([{ file: file('IMG_10.jpg'), path: 'IMG_10.jpg' }, { file: file('IMG_2.jpg'), path: 'IMG_2.jpg' }])).toEqual({ added: 2, again: 0, known: 0 })
    expect(await batch.add([{ file: file('IMG_2.jpg'), path: 'IMG_2.jpg' }, { file: file('IMG_1.jpg'), path: 'IMG_1.jpg' }])).toEqual({ added: 1, again: 0, known: 1 })
    await soon(batch, ['IMG_2.jpg:waiting', 'IMG_10.jpg:waiting', 'IMG_1.jpg:waiting'])
  })

  it('opens one photo at a time, then reads a labelled photo before opening the next', async () => {
    const { batch, log, finish } = await fresh()
    await batch.add(['a', 'b', 'c'].map((n) => ({ file: file(n), path: n })))
    await vi.waitFor(() => expect(log).toEqual(['open a']))
    await soon(batch, ['a:waiting', 'b:waiting', 'c:waiting'])
    expect(batch.get().busy).toBe('a|1|1')
    await finish()
    await soon(batch, ['a:label', 'b:waiting', 'c:waiting'])
    const a = batch.item('a|1|1')!
    expect(a).toMatchObject({ width: 100, height: 20, found: FOUND })
    await batch.label(a.id, [FOUND[2], FOUND[0], FOUND[1]], ROLES.slice(0, 3), 'hand')
    expect(batch.lastLabelled()?.id).toBe(a.id)
    await finish() // b opened; a is read next, ahead of c
    await soon(batch, ['a:reading', 'b:label', 'c:waiting'])
    await finish()
    await soon(batch, ['a:read', 'b:label', 'c:waiting'])
    expect(batch.item(a.id)).toMatchObject({ read: READ, crops: ['data:', 'data:', 'data:'], labelledBy: 'hand', readBy: { reader: READER_VERSION, build: __APP_BUILD__ } })
    expect(log).toEqual(['open a', 'open b', 'read 3', 'open c'])
  })

  it('Stop puts the photo being opened back to wait, and Go on opens it again', async () => {
    const { batch, log, finish } = await fresh()
    await batch.add([{ file: file('a'), path: 'a' }])
    await vi.waitFor(() => expect(log).toEqual(['open a']))
    batch.pause()
    await soon(batch, ['a:waiting'])
    expect(batch.get().running).toBe(false)
    batch.go()
    await finish()
    await soon(batch, ['a:label'])
    expect(log).toEqual(['open a', 'open a'])
  })

  it("says a photo that can't be opened couldn't be, and goes on to the next", async () => {
    const { batch, finish, fail } = await fresh()
    await batch.add([{ file: file('a'), path: 'a' }, { file: file('b'), path: 'b' }])
    fail()
    await finish()
    await soon(batch, ['a:error', 'b:waiting'])
    expect(batch.item('a|1|1')!.error).toMatch(/Couldn't open this photo/)
  })

  it("a photo being read can't be labelled again or sent back to label until its reading is in", async () => {
    const { batch, finish } = await fresh()
    await batch.add([{ file: file('a'), path: 'a' }])
    await finish()
    await soon(batch, ['a:label'])
    await batch.label('a|1|1', FOUND, ROLES.slice(0, 3), 'hand')
    await batch.label('a|1|1', [FOUND[1], FOUND[0], FOUND[2]], ROLES.slice(0, 3), 'layout')
    await batch.relabel('a|1|1')
    await finish()
    await vi.waitFor(() => expect(batch.item('a|1|1')).toMatchObject({ status: 'read', rings: FOUND, labelledBy: 'hand' }))
  })

  it('after a reload keeps every photo and reading; a photo not yet opened waits for its file to be added again', async () => {
    const { db, batch, finish } = await fresh()
    await batch.add([{ file: file('a'), path: 'a' }, { file: file('b'), path: 'b' }])
    await finish()
    await soon(batch, ['a:label', 'b:waiting'])
    await batch.label('a|1|1', FOUND, ROLES.slice(0, 3), 'hand')
    await finish() // b opened
    await finish() // a read
    await soon(batch, ['a:read', 'b:label'])
    await batch.add([{ file: file('c'), path: 'c' }]) // c being opened when the page closes
    await vi.waitFor(() => expect(batch.get().busy).toBe('c|1|1'))

    const again = fakeWork()
    const reloaded = new Batch(db, again.work)
    await reloaded.load()
    await soon(reloaded, ['a:read', 'b:label', 'c:waiting'])
    expect(reloaded.item('a|1|1')).toMatchObject({ read: READ, labelledBy: 'hand' })
    expect(await reloaded.photo('b|1|1')).toBeInstanceOf(Blob)
    expect(reloaded.get().inHand.size).toBe(0)
    // The same folder added again: only c is opened.
    expect(await reloaded.add(['a', 'b', 'c'].map((n) => ({ file: file(n), path: n })))).toEqual({ added: 0, again: 1, known: 2 })
    await again.finish()
    await soon(reloaded, ['a:read', 'b:label', 'c:label'])
    expect(again.log).toEqual(['open c'])
  })

  it("keeps the lab's results files and the results picked on the page, through a reload", async () => {
    const { db, batch } = await fresh()
    const imp = { name: 'ours.csv', rows: [{ line: 2, file: 'IMG_1.jpg', tube: '1', result: 'pos' as const }], bad: [] }
    await batch.addImport(imp)
    await batch.addImport({ ...imp, name: 'more.csv' })
    const it = { id: 'IMG_1.jpg|1|1', path: 'IMG_1.jpg', name: 'IMG_1.jpg', seq: 0, status: 'read' as const }
    await batch.typeOwn(it, '2', 'neg')
    await batch.typeOwn(it, '1', 'none')
    await batch.typeOwn(it, '2', undefined)
    const reloaded = new Batch(db, fakeWork().work)
    await reloaded.load()
    expect(reloaded.get()).toMatchObject({ imports: [imp, { ...imp, name: 'more.csv' }], typed: { 'IMG_1.jpg|1|1|1': 'none' } })
  })

  it('Start over removes every photo, reading and result', async () => {
    const { db, batch, finish } = await fresh()
    await batch.add([{ file: file('a'), path: 'a' }])
    await finish()
    await soon(batch, ['a:label'])
    await batch.addImport({ name: 'a.csv', rows: [{ line: 2, file: 'a', tube: '1', result: 'pos' }], bad: [] })
    await batch.clear()
    expect(batch.get().items).toEqual([])
    const reloaded = new Batch(db, fakeWork().work)
    await reloaded.load()
    expect(reloaded.get()).toMatchObject({ items: [], imports: [], typed: {} })
    expect(await reloaded.photo('a|1|1')).toBeUndefined()
  })

  it('two additions made at once both stay, each photo once', async () => {
    const { batch } = await fresh()
    batch.pause()
    const [one, two] = await Promise.all([batch.add([{ file: file('a'), path: 'a' }]), batch.add([{ file: file('b'), path: 'b' }, { file: file('a'), path: 'a' }])])
    expect([one, two]).toEqual([
      { added: 1, again: 0, known: 0 },
      { added: 1, again: 0, known: 1 },
    ])
    expect(statuses(batch)).toEqual(['a:waiting', 'b:waiting'])
  })
})

describe('saving, when the browser refuses a write', () => {
  const full = () => Promise.reject(new DOMException('The quota has been exceeded.', 'QuotaExceededError'))

  it("shows nothing as saved that wasn't, says what and why, and a reload shows the same", async () => {
    const { db, batch } = await fresh()
    const write = db.write
    db.write = full
    expect(await batch.addImport({ name: 'ours.csv', rows: [{ line: 2, file: 'a', tube: '1', result: 'pos' }], bad: [] })).toBeUndefined()
    expect(batch.get().imports).toEqual([])
    expect(batch.get().stopped).toBe(
      "Couldn't save your results from ours.csv, so the page has stopped: nothing more is saved until it is reloaded. This browser has no more room for the page's storage: free some space on this computer's disk first. Reload the page to see what is saved. (The browser said: QuotaExceededError: The quota has been exceeded.)",
    )
    db.write = write
    expect(await batch.add([{ file: file('a'), path: 'a' }])).toBeUndefined()
    expect(batch.get().items).toEqual([])
    const reloaded = new Batch(db, fakeWork().work)
    await reloaded.load()
    expect(reloaded.get()).toMatchObject({ items: [], imports: [] })
  })

  it("stops opening photos when one opened can't be saved; after a reload it waits for its file, and opens when added again", async () => {
    const { db, batch, log, finish } = await fresh()
    await batch.add([{ file: file('a'), path: 'a' }, { file: file('b'), path: 'b' }])
    const write = db.write
    db.write = full
    await finish()
    await vi.waitFor(() => expect(batch.get().stopped).toMatch(/^Couldn't save a, opened/))
    expect(statuses(batch)).toEqual(['a:waiting', 'b:waiting'])
    await vi.waitFor(() => expect(batch.get().busy).toBeUndefined())
    expect(log).toEqual(['open a'])
    db.write = write
    const again = fakeWork()
    const reloaded = new Batch(db, again.work)
    await reloaded.load()
    expect(reloaded.get().inHand.size).toBe(0)
    expect(await reloaded.add([{ file: file('a'), path: 'a' }])).toEqual({ added: 0, again: 1, known: 0 })
    await again.finish()
    await soon(reloaded, ['a:label', 'b:waiting'])
  })

  it("a reading that can't be saved stops the batch; after a reload the photo is read again", async () => {
    const { db, batch, finish } = await fresh()
    await batch.add([{ file: file('a'), path: 'a' }])
    await finish()
    await soon(batch, ['a:label'])
    await batch.label('a|1|1', FOUND, ROLES.slice(0, 3), 'hand')
    const write = db.write
    db.write = full
    await finish()
    await vi.waitFor(() => expect(batch.get().stopped).toMatch(/^Couldn't save the reading of a/))
    expect(statuses(batch)).toEqual(['a:reading'])
    db.write = write
    const again = fakeWork()
    const reloaded = new Batch(db, again.work)
    await reloaded.load()
    await again.finish()
    await soon(reloaded, ['a:read'])
  })

  it('stops taking changes after a failed write, even once the browser would take them again, and a reload shows what is stored', async () => {
    const { db, batch } = await fresh()
    const it = { id: 'IMG_1.jpg|1|1', path: 'IMG_1.jpg', name: 'IMG_1.jpg', seq: 0, status: 'read' as const }
    await batch.typeOwn(it, '1', 'pos')
    const write = db.write
    db.write = full
    expect(await batch.typeOwn(it, '1', 'neg')).toBeUndefined()
    expect(batch.get().stopped).toMatch(/your result for tube 1 of IMG_1\.jpg/)
    db.write = write
    expect(await batch.typeOwn(it, '2', 'neg')).toBeUndefined()
    expect(batch.get().typed).toEqual({ 'IMG_1.jpg|1|1|1': 'pos' })
    const reloaded = new Batch(db, fakeWork().work)
    await reloaded.load()
    expect(reloaded.get().typed).toEqual({ 'IMG_1.jpg|1|1|1': 'pos' })
  })

  it("keeps the browser's own reason when a request fails after it was made", async () => {
    const db = await Db.open(`test-${dbs++}`)
    await db.write([{ put: 'items', key: 'a', value: 1 }])
    // A put turned into an add of a key already there: the browser refuses it later, as a ConstraintError.
    const put = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (this: IDBObjectStore, value: unknown, key?: IDBValidKey) {
      return this.add(value, key)
    }
    try {
      await expect(db.write([{ put: 'items', key: 'a', value: 2 }])).rejects.toMatchObject({ name: 'ConstraintError' })
    } finally {
      IDBObjectStore.prototype.put = put
    }
  })

  it('a photo whose kept copy is gone waits to be added again, says so, and opens when it is', async () => {
    const { db, batch, finish } = await fresh()
    await batch.add([{ file: file('a'), path: 'a' }])
    await finish()
    await soon(batch, ['a:label'])
    await db.write([{ clear: 'photos' }])
    const again = fakeWork()
    const reloaded = new Batch(db, again.work)
    await reloaded.load()
    await soon(reloaded, ['a:waiting'])
    expect(reloaded.item('a|1|1')).toEqual({ id: 'a|1|1', path: 'a', name: 'a', seq: 1, status: 'waiting', error: GONE })
    expect(await reloaded.add([{ file: file('a'), path: 'a' }])).toEqual({ added: 0, again: 1, known: 0 })
    await again.finish()
    await soon(reloaded, ['a:label'])
    expect(reloaded.item('a|1|1')!.error).toBeUndefined()
  })
})

describe('starting the page', () => {
  /** Web Locks as a browser has them, for the names given: a lock held by another tab is never granted. */
  const locks = (held: string[] = []) =>
    ({ request: (name: string, _: unknown, f: (l: unknown) => unknown) => Promise.resolve(f(held.includes(name) ? null : { name })) }) as unknown as LockManager

  it('starts in one tab, holding the lock', async () => {
    const got = await start(fakeWork().work, locks(), () => Db.open(`test-${dbs++}`))
    expect(got).toBeInstanceOf(Batch)
  })
  it('refuses a second tab, and a browser without Web Locks, and says why', async () => {
    expect(await start(fakeWork().work, locks(['pathoscan-bulk']))).toEqual({ refused: OTHER_TAB })
    expect(await start(fakeWork().work, {} as LockManager)).toEqual({ refused: NO_LOCKS })
  })
  it('stops the page when another tab takes the lock away', async () => {
    let steal: (e: unknown) => void = () => {}
    const stealable = { request: (_: string, __: unknown, f: (l: unknown) => unknown) => (f({ name: 'x' }), new Promise((_, fail) => (steal = fail))) } as unknown as LockManager
    const got = await start(fakeWork().work, stealable, () => Db.open(`test-${dbs++}`))
    if (!(got instanceof Batch)) throw new Error('not started')
    steal(new DOMException('The lock was stolen.', 'AbortError'))
    await vi.waitFor(() => expect(got.get().stopped).toMatch(/AbortError: The lock was stolen/))
    expect(await got.addImport({ name: 'a.csv', rows: [], bad: [] })).toBeUndefined()
  })
  it("says so when storage can't be opened", async () => {
    const got = await start(fakeWork().work, locks(), () => Promise.reject(new DOMException('The user denied permission to access the database.', 'InvalidStateError')))
    expect(got).toEqual({ refused: expect.stringMatching(/^The page couldn't open its storage.*InvalidStateError: The user denied permission/) })
  })
})
