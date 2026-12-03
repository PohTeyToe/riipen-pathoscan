import 'fake-indexeddb/auto'
import { describe, expect, it, vi } from 'vitest'
import type { Region } from '../lib/find'
import type { RunRead } from '../lib/readers'
import { ROLES } from '../app/reader'
import { Batch, Db, type Work } from './batch'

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
  const db = new Db(`test-${dbs++}`)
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
    expect(await batch.add([{ file: file('IMG_10.jpg'), path: 'IMG_10.jpg' }, { file: file('IMG_2.jpg'), path: 'IMG_2.jpg' }])).toEqual({ added: 2, again: 0 })
    expect(await batch.add([{ file: file('IMG_2.jpg'), path: 'IMG_2.jpg' }, { file: file('IMG_1.jpg'), path: 'IMG_1.jpg' }])).toEqual({ added: 1, again: 0 })
    await soon(batch, ['IMG_2.jpg:waiting', 'IMG_10.jpg:waiting', 'IMG_1.jpg:waiting'])
  })

  it('opens one photo at a time, then reads a labelled photo before opening the next', async () => {
    const { batch, log, finish } = await fresh()
    await batch.add(['a', 'b', 'c'].map((n) => ({ file: file(n), path: n })))
    await soon(batch, ['a:preparing', 'b:waiting', 'c:waiting'])
    await finish()
    await soon(batch, ['a:label', 'b:preparing', 'c:waiting'])
    const a = batch.item('a|1|1')!
    expect(a).toMatchObject({ width: 100, height: 20, found: FOUND })
    await batch.label(a.id, [FOUND[2], FOUND[0], FOUND[1]], ROLES.slice(0, 3), 'hand')
    expect(batch.lastLabelled()?.id).toBe(a.id)
    await finish() // b opened; a is read next, ahead of c
    await soon(batch, ['a:reading', 'b:label', 'c:waiting'])
    await finish()
    await soon(batch, ['a:read', 'b:label', 'c:preparing'])
    expect(batch.item(a.id)).toMatchObject({ read: READ, crops: ['data:', 'data:', 'data:'], labelledBy: 'hand' })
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
    await soon(batch, ['a:error', 'b:preparing'])
    expect(batch.item('a|1|1')!.error).toMatch(/Couldn't open this photo/)
  })

  it('a photo labelled again while it was being read keeps only the new reading', async () => {
    const { batch, finish } = await fresh()
    await batch.add([{ file: file('a'), path: 'a' }])
    await finish()
    await soon(batch, ['a:label'])
    await batch.label('a|1|1', FOUND, ROLES.slice(0, 3), 'hand')
    await batch.label('a|1|1', [FOUND[1], FOUND[0], FOUND[2]], ROLES.slice(0, 3), 'layout')
    await finish() // the first labels' read ends: dropped
    await soon(batch, ['a:reading'])
    await finish()
    await vi.waitFor(() => expect(batch.item('a|1|1')).toMatchObject({ status: 'read', rings: [FOUND[1], FOUND[0], FOUND[2]], labelledBy: 'layout' }))
  })

  it('after a reload keeps every photo and reading; a photo not yet opened waits for its file to be added again', async () => {
    const { db, batch, finish } = await fresh()
    await batch.add([{ file: file('a'), path: 'a' }, { file: file('b'), path: 'b' }])
    await finish()
    await soon(batch, ['a:label', 'b:preparing'])
    await batch.label('a|1|1', FOUND, ROLES.slice(0, 3), 'hand')
    await finish() // b opened
    await finish() // a read
    await soon(batch, ['a:read', 'b:label'])
    await batch.add([{ file: file('c'), path: 'c' }]) // c being opened when the page closes
    await soon(batch, ['a:read', 'b:label', 'c:preparing'])

    const again = fakeWork()
    const reloaded = new Batch(db, again.work)
    await reloaded.load()
    await soon(reloaded, ['a:read', 'b:label', 'c:waiting'])
    expect(reloaded.item('a|1|1')).toMatchObject({ read: READ, labelledBy: 'hand' })
    expect(await reloaded.photo('b|1|1')).toBeInstanceOf(Blob)
    expect(reloaded.get().inHand.size).toBe(0)
    // The same folder added again: only c is opened.
    expect(await reloaded.add(['a', 'b', 'c'].map((n) => ({ file: file(n), path: n })))).toEqual({ added: 0, again: 1 })
    await again.finish()
    await soon(reloaded, ['a:read', 'b:label', 'c:label'])
    expect(again.log).toEqual(['open c'])
  })

  it("keeps the lab's results: a file's replace those for the same tubes, and one typed replaces any for its tube", async () => {
    const { batch, finish } = await fresh()
    await batch.add([{ file: file('IMG_1.jpg'), path: 'run/IMG_1.jpg' }])
    await finish()
    await soon(batch, ['IMG_1.jpg:label'])
    const it = batch.item('run/IMG_1.jpg|1|1')!
    await batch.addOwn([
      { file: 'IMG_1', tube: '1', result: 'pos' },
      { file: 'IMG_1', tube: '2', result: 'pos' },
    ])
    await batch.addOwn([{ file: 'IMG_1', tube: '2', result: 'neg' }])
    expect(batch.get().own).toEqual([
      { file: 'IMG_1', tube: '1', result: 'pos' },
      { file: 'IMG_1', tube: '2', result: 'neg' },
    ])
    await batch.typeOwn(it, '1', 'neg')
    await batch.typeOwn(it, '2')
    expect(batch.get().own).toEqual([{ file: 'run/IMG_1.jpg', tube: '1', result: 'neg' }])
  })

  it('Start over removes every photo, reading and result', async () => {
    const { db, batch, finish } = await fresh()
    await batch.add([{ file: file('a'), path: 'a' }])
    await finish()
    await soon(batch, ['a:label'])
    await batch.addOwn([{ file: 'a', tube: '1', result: 'pos' }])
    await batch.clear()
    expect(batch.get().items).toEqual([])
    const reloaded = new Batch(db, fakeWork().work)
    await reloaded.load()
    expect(reloaded.get()).toMatchObject({ items: [], own: [] })
    expect(await reloaded.photo('a|1|1')).toBeUndefined()
  })
})
