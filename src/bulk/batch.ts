// The batch: every photo added, kept in IndexedDB as it goes, and the one-at-a-time work of opening photos and
// reading the labelled ones. Opening and reading are passed in (work.ts in the browser, fakes in the tests), so
// the queue's rules are tested without a browser.
//
// Saving has one rule. One tab works on the batch at a time (start.ts holds a lock for the page's life). In that
// tab every change goes through one queue, one at a time, each in one IndexedDB transaction, and the page shows a
// change only once its transaction has committed. A write that fails, or the lock lost, stops the batch for good:
// it takes no more changes and says why, and a reload shows what is stored.

import type { Region } from '../lib/find'
import type { RunRead } from '../lib/readers'
import type { Role } from '../lib/synth'
import { READER_VERSION } from '../app/run'
import { browserOf, byPath, typedKey, type Import, type Item, type Own, type ReadBy, type Typed } from './model'

export interface Work {
  /** Opens a photo as the app keeps it, and finds its tubes. */
  prepare(file: Blob, signal: AbortSignal): Promise<{ jpeg: Blob; width: number; height: number; found: Region[] }>
  /** Reads a kept photo's labelled rings, and makes a small picture of each tube. */
  read(jpeg: Blob, rings: Region[], roles: Role[], signal: AbortSignal): Promise<{ read: RunRead; crops: string[] }>
}

/** A file to add and its path inside what was added. */
export interface Added {
  file: File
  path: string
}

const STORES = ['items', 'photos', 'results'] as const
type Store = (typeof STORES)[number]
/** One write: a value put under a key, a key deleted, or a store emptied. */
export type Op = { put: Store; key: string; value: unknown } | { del: Store; key: string } | { clear: Store }

const done = <T>(req: IDBRequest<T>) => new Promise<T>((ok, fail) => ((req.onsuccess = () => ok(req.result)), (req.onerror = () => fail(req.error))))

/**
 * The page's own database, apart from the field app's: items, the kept photos, and the lab's results, each a
 * store, so one change to several is one transaction. A photo is kept as its bytes and type, as the field app
 * keeps one (WebKit refuses a Blob in a private tab). IndexedDB stays on this computer: browsers don't sync it.
 */
export class Db {
  private constructor(private db: IDBDatabase) {}

  static open(name = 'pathoscan-bulk-reader'): Promise<Db> {
    return new Promise((ok, fail) => {
      const req = indexedDB.open(name, 1)
      req.onupgradeneeded = () => STORES.forEach((s) => req.result.createObjectStore(s))
      req.onsuccess = () => ok(new Db(req.result))
      req.onerror = () => fail(req.error)
      req.onblocked = () => fail(new Error('An older copy of this page in another tab is holding its storage open. Close it, then reload this page.'))
    })
  }

  /** Everything kept: the items, which photos are kept, and the lab's results. */
  async load() {
    const t = this.db.transaction(STORES, 'readonly')
    const [items, photos, imports, typed] = await Promise.all([
      done(t.objectStore('items').getAll() as IDBRequest<Item[]>),
      done(t.objectStore('photos').getAllKeys()),
      done(t.objectStore('results').get('imports') as IDBRequest<Import[] | undefined>),
      done(t.objectStore('results').get('typed') as IDBRequest<Typed | undefined>),
    ])
    return { items, photos: new Set(photos as string[]), imports: imports ?? [], typed: typed ?? {} }
  }

  async photo(id: string) {
    const p = await done(this.db.transaction('photos').objectStore('photos').get(id) as IDBRequest<{ type: string; bytes: ArrayBuffer } | undefined>)
    return p && new Blob([p.bytes], { type: p.type })
  }

  /** The writes, all in one transaction: done once it commits, or failed with the browser's reason. */
  write(ops: Op[]): Promise<void> {
    return new Promise((ok, fail) => {
      const t = this.db.transaction(STORES, 'readwrite')
      // A request's error reaches the transaction before the transaction has its own: keep the first.
      let why: DOMException | null = null
      t.onerror = (e) => (why ??= (e.target as IDBRequest).error)
      t.oncomplete = () => ok()
      t.onabort = () => fail(t.error ?? why ?? new Error('The browser stopped the write.'))
      try {
        for (const op of ops)
          if ('put' in op) t.objectStore(op.put).put(op.value, op.key)
          else if ('del' in op) t.objectStore(op.del).delete(op.key)
          else t.objectStore(op.clear).clear()
      } catch (e) {
        t.abort()
        fail(e)
      }
    })
  }
}

export interface State {
  items: Item[]
  /** The lab's results files, as loaded. */
  imports: Import[]
  /** Results picked on the page. */
  typed: Typed
  /** False once Stop is pressed: no photo is opened until Go on. Labelled photos are still read. */
  running: boolean
  /** The photo being opened or read now. */
  busy?: string
  /** Photos added this session whose files are still in hand: only these can be opened. */
  inHand: ReadonlySet<string>
  /** Why the batch has stopped for good, in words: a write failed or the lock was lost. Nothing more is saved. */
  stopped?: string
}

const OPEN_FAILED = "Couldn't open this photo. It may not be a photo this browser can show."
const READ_FAILED = "Couldn't read this photo."
/** Why a photo waits to be added again when its kept copy has gone from the browser's storage, or can't be opened. */
export const GONE = "This photo's kept copy is missing from the browser's storage or can't be opened, and its labels and reading went with it. Add the photo again to open it."

/** The browser's own reason for a failure, as it gave it. */
export const said = (e: unknown) => {
  const [name, message] = e instanceof Error || e instanceof DOMException ? [e.name, e.message.replace(/\.$/, '')] : ['Error', String(e)]
  return `(The browser said: ${message ? `${name}: ${message}` : name}.)`
}

/** Why the page stopped: what happened, the browser's own reason, and the one thing to do. */
export function stopped(lead: string, e: unknown) {
  const room = e instanceof DOMException && e.name === 'QuotaExceededError' ? " This browser has no more room for the page's storage: free some space on this computer's disk first." : ''
  return `${lead}${room} Reload the page to see what is saved. ${said(e)}`
}

/** The page's build: what read a photo is saved with it. */
const BY: ReadBy = { reader: READER_VERSION, build: __APP_BUILD__, browser: browserOf(globalThis.navigator?.userAgent ?? '') }

export class Batch {
  private state: State = { items: [], imports: [], typed: {}, running: true, inHand: new Set() }
  private listeners = new Set<() => void>()
  private files = new Map<string, File>()
  private abort?: AbortController
  private looping = false
  private seq = 0
  private queue: Promise<unknown> = Promise.resolve()

  constructor(
    private db: Db,
    private work: Work,
  ) {}

  get = () => this.state
  subscribe = (f: () => void) => (this.listeners.add(f), () => void this.listeners.delete(f))
  private set(patch: Partial<State>) {
    this.state = { ...this.state, ...patch }
    this.listeners.forEach((f) => f())
  }
  item = (id: string) => this.state.items.find((i) => i.id === id)
  /** The items with these put in, by id, in queue order. */
  private withItems(...changed: Item[]) {
    const ids = new Set(changed.map((i) => i.id))
    return [...this.state.items.filter((i) => !ids.has(i.id)), ...changed].sort((a, b) => a.seq - b.seq)
  }
  private inHand = () => new Set(this.files.keys())

  /**
   * One change, in its turn after every change before it: `plan` sees the state as it is then and gives the
   * writes, and what to show once they have committed (`then`, which reads the state afresh). A plan of
   * undefined changes nothing. Gives what `then` gave, or undefined if the batch has stopped or the write
   * failed, which stops it.
   */
  private change<T>(what: string, plan: () => { ops: Op[]; then: () => T } | undefined): Promise<T | undefined> {
    const run = this.queue.then(async () => {
      const p = this.state.stopped ? undefined : plan()
      if (!p) return undefined
      try {
        if (p.ops.length) await this.db.write(p.ops)
      } catch (e) {
        this.halt(stopped(`Couldn't save ${what}, so the page has stopped: nothing more is saved until it is reloaded.`, e))
        return undefined
      }
      return p.then()
    })
    this.queue = run.catch(() => {})
    return run
  }
  private putItems = (...items: Item[]): Op[] => items.map((i) => ({ put: 'items', key: i.id, value: i }))

  /** What was saved before. A photo whose kept copy is gone waits to be added again, and says why. */
  async load() {
    const { items, photos, imports, typed } = await this.db.load()
    this.seq = Math.max(0, ...items.map((i) => i.seq)) + 1
    this.set({ items: items.sort((a, b) => a.seq - b.seq), imports, typed })
    const gone = items.filter((i) => i.found && !photos.has(i.id))
    if (gone.length) await this.lose(gone.map((i) => i.id))
    void this.loop()
  }

  /** Photos whose kept copy is gone: back to wait for their files, saying why. */
  private lose(ids: string[]) {
    return this.change('that some photos must be added again', () => {
      const lost = ids.flatMap((id) => {
        const i = this.item(id)
        return i ? [{ id: i.id, path: i.path, name: i.name, seq: i.seq, status: 'waiting' as const, error: GONE }] : []
      })
      return { ops: this.putItems(...lost), then: () => this.set({ items: this.withItems(...lost) }) }
    })
  }

  /**
   * Adds photos in name order after those already in. A photo already in is skipped, but if it was waiting
   * for its file (the page closed before it was opened, or its kept copy is gone), it gets the file now. Gives
   * how many were new, how many were waiting for their file, and how many were here already.
   */
  add(files: Added[]) {
    return this.change('the photos added', () => {
      const [fresh, again, take] = [[] as Item[], [] as Item[], new Map<string, File>()]
      let seq = this.seq
      for (const { file, path } of [...files].sort((a, b) => byPath(a.path, b.path))) {
        const id = `${path}|${file.size}|${file.lastModified}`
        if (take.has(id)) continue
        const had = this.item(id)
        if (had && (had.status !== 'waiting' || this.files.has(id))) continue
        take.set(id, file)
        if (had) again.push(had)
        else fresh.push({ id, path, name: file.name, seq: seq++, status: 'waiting' })
      }
      return {
        ops: this.putItems(...fresh),
        then: () => {
          this.seq = seq
          take.forEach((f, id) => this.files.set(id, f))
          this.set({ items: this.withItems(...fresh), inHand: this.inHand() })
          void this.loop()
          return { added: fresh.length, again: again.length, known: files.length - take.size }
        },
      }
    })
  }

  /** Saves `item` changed by `f`, if it is still here and `f` gives a change. */
  private edit(what: string, id: string, f: (i: Item) => Item | undefined) {
    return this.change(what, () => {
      const now = this.item(id)
      const to = now && f(now)
      return to && { ops: this.putItems(to), then: () => (this.set({ items: this.withItems(to) }), true) }
    })
  }

  /** Accepts a photo's labels: `rings` in label order. It is read next, ahead of photos still to open. */
  async label(id: string, rings: Region[], roles: Role[], by: Item['labelledBy']) {
    await this.edit(`the labels of ${this.item(id)?.path}`, id, (i) =>
      i.status === 'label' ? { ...i, status: 'reading', rings, roles, labelledBy: by, labelledAt: Date.now(), read: undefined, readBy: undefined, crops: undefined, error: undefined } : undefined,
    )
    void this.loop()
  }

  /** Takes a photo back to be labelled again, its reading dropped. */
  relabel = (id: string) =>
    this.edit(`${this.item(id)?.path}, back to label`, id, (i) =>
      i.found && i.status !== 'reading'
        ? { ...i, status: 'label', rings: undefined, roles: undefined, labelledBy: undefined, labelledAt: undefined, read: undefined, readBy: undefined, crops: undefined, error: undefined }
        : undefined,
    )

  leaveOut = (id: string) => this.edit(`${this.item(id)?.path}, left out`, id, (i) => (i.status === 'label' ? { ...i, status: 'left-out' } : undefined))
  putBack = (id: string) => this.edit(`${this.item(id)?.path}, put back`, id, (i) => (i.status === 'left-out' ? { ...i, status: 'label' } : undefined))

  /** The photo labelled last, if any: what "same layout as the last photo" compares with. */
  lastLabelled(): Item | undefined {
    let last: Item | undefined
    for (const i of this.state.items) if (i.rings && i.labelledAt && (!last || i.labelledAt > last.labelledAt!)) last = i
    return last
  }

  /** A photo's kept copy. One that is gone sends its photo back to wait to be added again. */
  async photo(id: string) {
    let jpeg: Blob | undefined
    try {
      jpeg = await this.db.photo(id)
    } catch (e) {
      this.halt(stopped(`Couldn't read the kept copy of ${this.item(id)?.path} from the browser's storage, so the page has stopped.`, e))
      return undefined
    }
    if (!jpeg && this.item(id)?.found) await this.lose([id])
    return jpeg
  }

  /** A kept copy the browser gave back but can't draw is as good as gone: its photo waits to be added again. */
  undrawable = (id: string) => this.lose([id])

  /** A results file loaded: kept beside any loaded before. */
  addImport = (imp: Import) =>
    this.change(`your results from ${imp.name}`, () => {
      const imports = [...this.state.imports, imp]
      return { ops: [{ put: 'results', key: 'imports', value: imports }], then: () => (this.set({ imports }), true) }
    })

  /** A result picked on the page for a photo's tube: a result, 'none' for none whatever a file says, or undefined to go by the files. */
  typeOwn = (item: Item, tube: string, result: Own | 'none' | undefined) =>
    this.change(`your result for tube ${tube} of ${item.path}`, () => {
      const typed = { ...this.state.typed }
      if (result) typed[typedKey(item, tube)] = result
      else delete typed[typedKey(item, tube)]
      return { ops: [{ put: 'results', key: 'typed', value: typed }], then: () => (this.set({ typed }), true) }
    })

  /** Every result of the lab's dropped, loaded or picked. */
  clearOwn = () =>
    this.change('the removal of your results', () => ({
      ops: [{ clear: 'results' }],
      then: () => (this.set({ imports: [], typed: {} }), true),
    }))

  /**
   * Stops opening photos: the one under way is put back to wait. Labelled photos are still read: each takes a
   * moment, and a person asked for it.
   */
  pause() {
    this.set({ running: false })
    if (this.item(this.state.busy ?? '')?.status === 'waiting') this.abort?.abort()
  }

  go() {
    if (!this.state.running) this.set({ running: true })
    void this.loop()
  }

  /** Stops the batch for good, saying why: no more changes, and the work in the background ends. */
  halt(why: string) {
    if (this.state.stopped) return
    this.set({ stopped: why })
    this.abort?.abort()
  }

  /** Removes every photo, reading and result. */
  async clear() {
    this.abort?.abort()
    await this.change('the removal of every photo', () => ({
      ops: STORES.map((s) => ({ clear: s })),
      then: () => {
        this.files.clear()
        this.set({ items: [], imports: [], typed: {}, inHand: new Set() })
      },
    }))
  }

  /**
   * One photo at a time: labelled photos are read first, so the table fills as they are labelled; then the next
   * photo is opened. Ends when the batch stops.
   */
  private async loop() {
    if (this.looping) return
    this.looping = true
    try {
      for (;;) {
        const { items, running, stopped } = this.state
        const next = stopped ? undefined : (items.find((i) => i.status === 'reading') ?? (running ? items.find((i) => i.status === 'waiting' && this.files.has(i.id)) : undefined))
        if (!next) break
        const stop = (this.abort = new AbortController())
        this.set({ busy: next.id })
        if (next.status === 'reading') await this.read(next, stop.signal)
        else await this.prepare(next, stop.signal)
        this.set({ busy: undefined })
      }
    } finally {
      this.looping = false
    }
  }

  private async prepare(item: Item, signal: AbortSignal) {
    const waiting = (i: Item) => (i.status === 'waiting' && this.files.has(i.id) ? i : undefined)
    let photo: { width: number; height: number; found: Region[]; value: { type: string; bytes: ArrayBuffer } }
    try {
      const { jpeg, width, height, found } = await this.work.prepare(this.files.get(item.id)!, signal)
      photo = { width, height, found, value: { type: jpeg.type, bytes: await jpeg.arrayBuffer() } }
    } catch {
      // Stopped, it waits as it was. Else it can't be opened, and its file goes.
      if (!signal.aborted)
        await this.change(`that ${item.path} couldn't be opened`, () => {
          const now = this.item(item.id)
          const to = now && waiting(now) && { ...now, status: 'error' as const, error: OPEN_FAILED }
          return to && { ops: this.putItems(to), then: () => (this.files.delete(to.id), this.set({ items: this.withItems(to), inHand: this.inHand() })) }
        })
      return
    }
    if (signal.aborted) return
    // The photo and its item in one transaction: an item never says it's open without its kept copy.
    await this.change(`${item.path}, opened`, () => {
      const now = this.item(item.id)
      const to: Item | undefined = now && waiting(now) && { ...now, status: 'label', error: undefined, width: photo.width, height: photo.height, found: photo.found }
      return (
        to && {
          ops: [{ put: 'photos', key: to.id, value: photo.value }, ...this.putItems(to)],
          then: () => (this.files.delete(to.id), this.set({ items: this.withItems(to), inHand: this.inHand() })),
        }
      )
    })
  }

  private async read(item: Item, signal: AbortSignal) {
    // Labelled again while it was read: only the new labels' reading is kept, and they are read next.
    const current = (now: Item | undefined) => (now?.status === 'reading' && now.rings === item.rings ? now : undefined)
    const jpeg = await this.photo(item.id)
    if (!jpeg) return
    let got: Awaited<ReturnType<Work['read']>>
    try {
      got = await this.work.read(jpeg, item.rings!, item.roles!, signal)
    } catch {
      if (!signal.aborted) await this.edit(`that ${item.path} couldn't be read`, item.id, (i) => current(i) && { ...i, status: 'error', error: READ_FAILED })
      return
    }
    await this.edit(`the reading of ${item.path}`, item.id, (i) => current(i) && { ...i, status: 'read', read: got.read, crops: got.crops, readBy: BY })
  }
}
