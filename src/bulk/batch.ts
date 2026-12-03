// The batch: every photo added, kept in IndexedDB as it goes, and the one-at-a-time work of opening photos and
// reading the labelled ones. Opening and reading are passed in (work.ts in the browser, fakes in the tests), so
// the queue's rules are tested without a browser.

import { clear, createStore, del, get, set, values, type UseStore } from 'idb-keyval'
import type { Region } from '../lib/find'
import type { RunRead } from '../lib/readers'
import type { Role } from '../lib/synth'
import { byPath, fileMatcher, type Item, type OwnRow } from './model'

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

/**
 * Its own databases, apart from the field app's: items, the kept photos, and the recorded results. A photo is
 * kept as its bytes and type, as the field app keeps one (WebKit refuses a Blob in a private tab). IndexedDB
 * stays on this computer: browsers don't sync it.
 */
export class Db {
  private items: UseStore
  private photos: UseStore
  private results: UseStore
  constructor(prefix = 'pathoscan-bulk') {
    this.items = createStore(prefix, 'items')
    this.photos = createStore(`${prefix}-photos`, 'photos')
    this.results = createStore(`${prefix}-results`, 'results')
  }
  all = () => values<Item>(this.items)
  put = (item: Item) => set(item.id, item, this.items)
  async putPhoto(id: string, jpeg: Blob) {
    await set(id, { type: jpeg.type, bytes: await jpeg.arrayBuffer() }, this.photos)
  }
  async photo(id: string) {
    const p = await get<{ type: string; bytes: ArrayBuffer }>(id, this.photos)
    return p && new Blob([p.bytes], { type: p.type })
  }
  own = async () => (await get<OwnRow[]>('own', this.results)) ?? []
  putOwn = (rows: OwnRow[]) => set('own', rows, this.results)
  async drop(id: string) {
    await Promise.all([del(id, this.items), del(id, this.photos)])
  }
  async clear() {
    await Promise.all([clear(this.items), clear(this.photos), clear(this.results)])
  }
}

export interface State {
  items: Item[]
  own: OwnRow[]
  /** False once Stop is pressed: no photo is opened until Go on. Labelled photos are still read. */
  running: boolean
  /** The photo being opened or read now. */
  busy?: string
  /** Photos added this session whose files are still in hand: only these can be opened. */
  inHand: ReadonlySet<string>
}

const OPEN_FAILED = "Couldn't open this photo. It may not be a photo this browser can show."
const READ_FAILED = "Couldn't read this photo."

export class Batch {
  private state: State = { items: [], own: [], running: true, inHand: new Set() }
  private listeners = new Set<() => void>()
  private files = new Map<string, File>()
  private stop?: AbortController
  private looping = false
  private seq = 0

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
  private sorted = (items: Item[]) => [...items].sort((a, b) => a.seq - b.seq)
  item = (id: string) => this.state.items.find((i) => i.id === id)

  /** What was saved before. A photo that was being opened when the page closed waits to be added again. */
  async load() {
    const [items, own] = await Promise.all([this.db.all(), this.db.own()])
    const fixed = items.map((i): Item => (i.status === 'preparing' ? { ...i, status: 'waiting' } : i))
    this.seq = Math.max(0, ...fixed.map((i) => i.seq)) + 1
    this.set({ items: this.sorted(fixed), own })
    void this.loop()
  }

  private async save(item: Item) {
    this.set({ items: this.sorted([...this.state.items.filter((i) => i.id !== item.id), item]) })
    await this.db.put(item)
  }

  /**
   * Adds photos in name order after those already in. A photo already in is skipped, but if it was waiting
   * for its file (the page closed before it was opened), it gets the file now. Gives how many were new, and
   * how many were waiting for their file.
   */
  async add(files: Added[]): Promise<{ added: number; again: number }> {
    let [added, again] = [0, 0]
    const items = [...this.state.items]
    for (const { file, path } of [...files].sort((a, b) => byPath(a.path, b.path))) {
      const id = `${path}|${file.size}|${file.lastModified}`
      const had = items.find((i) => i.id === id)
      if (had && (had.status !== 'waiting' || this.files.has(id))) continue
      this.files.set(id, file)
      if (had) {
        again++
        continue
      }
      const item: Item = { id, path, name: file.name, seq: this.seq++, status: 'waiting' }
      items.push(item)
      added++
      await this.db.put(item)
    }
    this.set({ items: this.sorted(items), inHand: new Set(this.files.keys()) })
    void this.loop()
    return { added, again }
  }

  /** Accepts a photo's labels: `rings` in label order. It is read next, ahead of photos still to open. */
  async label(id: string, rings: Region[], roles: Role[], by: Item['labelledBy']) {
    const item = this.item(id)
    if (!item?.found) return
    await this.save({ ...item, status: 'reading', rings, roles, labelledBy: by, labelledAt: Date.now(), read: undefined, crops: undefined, error: undefined })
    void this.loop()
  }

  /** Takes a photo back to be labelled again, its reading dropped. */
  async relabel(id: string) {
    const item = this.item(id)
    if (item?.found)
      await this.save({ ...item, status: 'label', rings: undefined, roles: undefined, labelledBy: undefined, labelledAt: undefined, read: undefined, crops: undefined, error: undefined })
  }

  async leaveOut(id: string) {
    const item = this.item(id)
    if (item?.status === 'label') await this.save({ ...item, status: 'left-out' })
  }

  async putBack(id: string) {
    const item = this.item(id)
    if (item?.status === 'left-out') await this.save({ ...item, status: 'label' })
  }

  /** The photo labelled last, if any: what "same layout as the last photo" compares with. */
  lastLabelled(): Item | undefined {
    let last: Item | undefined
    for (const i of this.state.items) if (i.rings && i.labelledAt && (!last || i.labelledAt > last.labelledAt!)) last = i
    return last
  }

  photo = (id: string) => this.db.photo(id)

  private async setOwn(rows: OwnRow[]) {
    this.set({ own: rows })
    await this.db.putOwn(rows)
  }

  /** Recorded results from a file: each replaces any result held before for the same file and tube. */
  async addOwn(rows: OwnRow[]) {
    const key = (r: OwnRow) => `${r.file}\n${r.tube}`
    const fresh = new Set(rows.map(key))
    await this.setOwn([...this.state.own.filter((r) => !fresh.has(key(r))), ...rows])
  }

  /** One result typed on the page for a photo's tube, or none: it replaces every result held for that tube, typed or loaded. */
  async typeOwn(item: Item, tube: string, result?: OwnRow['result']) {
    const match = fileMatcher(this.state.items)
    const mine = (file: string) => {
      const m = match(file)
      return typeof m !== 'string' && m.id === item.id
    }
    const rows = this.state.own.filter((r) => !(r.tube === tube && mine(r.file)))
    await this.setOwn(result ? [...rows, { file: item.path, tube, result }] : rows)
  }

  /** Every recorded result dropped, loaded or typed. */
  clearOwn = () => this.setOwn([])

  /**
   * Stops opening photos: the one under way is put back to wait. Labelled photos are still read: each takes a
   * moment, and a person asked for it.
   */
  pause() {
    this.set({ running: false })
    if (this.item(this.state.busy ?? '')?.status === 'preparing') this.stop?.abort()
  }

  go() {
    if (!this.state.running) this.set({ running: true })
    void this.loop()
  }

  /** Removes every photo, reading and result. */
  async clear() {
    this.set({ running: false })
    this.stop?.abort()
    while (this.looping) await new Promise((r) => setTimeout(r, 10))
    this.files.clear()
    await this.db.clear()
    this.set({ items: [], own: [], inHand: new Set(), running: true })
  }

  /** One photo at a time: labelled photos are read first, so the table fills as they are labelled; then the next photo is opened. */
  private async loop() {
    if (this.looping) return
    this.looping = true
    try {
      for (;;) {
        const { items, running } = this.state
        const next = items.find((i) => i.status === 'reading') ?? (running ? items.find((i) => i.status === 'waiting' && this.files.has(i.id)) : undefined)
        if (!next) break
        const stop = (this.stop = new AbortController())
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
    await this.save({ ...item, status: 'preparing' })
    try {
      signal.throwIfAborted()
      const { jpeg, width, height, found } = await this.work.prepare(this.files.get(item.id)!, signal)
      await this.db.putPhoto(item.id, jpeg)
      this.files.delete(item.id)
      this.set({ inHand: new Set(this.files.keys()) })
      const now = this.item(item.id)
      if (now) await this.save({ ...now, status: 'label', width, height, found })
    } catch {
      const now = this.item(item.id)
      if (!now) return
      if (signal.aborted) await this.save({ ...now, status: 'waiting' })
      else {
        this.files.delete(item.id)
        this.set({ inHand: new Set(this.files.keys()) })
        await this.save({ ...now, status: 'error', error: OPEN_FAILED })
      }
    }
  }

  private async read(item: Item, signal: AbortSignal) {
    // Labelled again while it was read: only the new labels' reading is kept, and they are read next.
    const current = (now: Item | undefined): now is Item => now?.status === 'reading' && now.rings === item.rings
    try {
      const jpeg = await this.db.photo(item.id)
      if (!jpeg) throw new Error('No kept photo')
      const { read, crops } = await this.work.read(jpeg, item.rings!, item.roles!, signal)
      const now = this.item(item.id)
      if (current(now)) await this.save({ ...now, status: 'read', read, crops })
    } catch {
      const now = this.item(item.id)
      if (!signal.aborted && current(now)) await this.save({ ...now, status: 'error', error: READ_FAILED })
    }
  }
}
