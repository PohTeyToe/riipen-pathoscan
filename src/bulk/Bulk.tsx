import { useCallback, useEffect, useState, useSyncExternalStore, type DragEvent } from 'react'
import type { Added, Batch } from './batch'
import { Label, statusLine } from './Label'
import { Pick } from './Pick'
import { commonFolder, PHOTO_EXT, runWord, type Item } from './model'
import { Table } from './Table'

/** A file a browser may open as a photo. Hidden files (.DS_Store, ._IMG_1.jpg) and others are left out. */
export const isPhoto = (f: File) => !f.name.startsWith('.') && (f.type.startsWith('image/') || PHOTO_EXT.test(f.name))

/**
 * The files dropped, folders opened all the way down, each with its path inside what was dropped. A file the
 * browser lists but won't open by its entry (WebKit, for a drop a script made) is taken from the drop's files.
 */
async function dropped(dt: DataTransfer): Promise<File[] | Added[]> {
  // Taken now: the drop's items are gone once the event is over.
  const files = [...dt.files]
  const entries = [...dt.items].map((i) => i.webkitGetAsEntry?.()).filter((e): e is FileSystemEntry => !!e)
  if (!entries.length) return files
  const out: Added[] = []
  const walk = async (e: FileSystemEntry, top: boolean): Promise<void> => {
    if (e.isFile) {
      const file = await new Promise<File>((ok, fail) => (e as FileSystemFileEntry).file(ok, fail)).catch(() => (top ? files.find((f) => f.name === e.name) : undefined))
      if (file) out.push({ file, path: e.fullPath.replace(/^\//, '') })
    } else if (e.isDirectory) {
      const reader = (e as FileSystemDirectoryEntry).createReader()
      for (;;) {
        const some = await new Promise<FileSystemEntry[]>((ok, fail) => reader.readEntries(ok, fail))
        if (!some.length) break
        for (const c of some) await walk(c, false)
      }
    }
  }
  for (const e of entries) await walk(e, true)
  return out
}

const asAdded = (files: File[] | Added[]): Added[] => files.map((f) => (f instanceof File ? { file: f, path: f.webkitRelativePath || f.name } : f))

/** The words for where a photo is, in the queue. */
function where(item: Item, inHand: ReadonlySet<string>) {
  if (item.status === 'waiting') return inHand.has(item.id) ? 'Waiting to open' : item.error ? 'Kept copy lost: add it again' : 'Add it again to open it'
  if (item.status === 'label') return 'To label'
  if (item.status === 'read') return item.read?.status === 'failed' ? runWord(item.read, item.roles!) : 'Read'
  return statusLine(item)
}

/** The page when it won't start, or has stopped: why, and once stopped the one thing to do. */
export function Stopped({ why, reload }: { why: string; reload?: boolean }) {
  return (
    <main className="bulk stopped">
      <h1>
        <span className="brand">PathoScan</span> Bulk reader
      </h1>
      <p className="alert" role="alert">
        {why}
      </p>
      {reload && (
        <button type="button" className="primary" onClick={() => location.reload()}>
          Reload the page
        </button>
      )}
    </main>
  )
}

export function Bulk({ batch }: { batch: Batch }) {
  const state = useSyncExternalStore(batch.subscribe, batch.get)
  const { items, inHand } = state
  const [view, setView] = useState<'label' | 'table'>('label')
  const [current, setCurrent] = useState<string>()
  /** Picks from the list so far: each, of the photo on show or another, takes the keys to its step's heading. */
  const [picks, setPicks] = useState(0)
  const [zoomed, setZoomed] = useState(false)
  const [note, setNote] = useState<string>()
  const [dragging, setDragging] = useState(false)

  const add = useCallback(
    async (files: File[] | Added[]) => {
      const all = asAdded(files)
      const photos = all.filter((a) => isPhoto(a.file))
      void navigator.storage?.persist?.()
      const got = await batch.add(photos)
      if (!got) return
      const { added, again, known } = got
      const skipped = all.length - photos.length
      setNote(
        [
          `Added ${added} photo${added === 1 ? '' : 's'}.`,
          again > 0 && `${again} added again to be opened.`,
          known > 0 && `${known} already here, left as they are.`,
          skipped > 0 && `${skipped} file${skipped === 1 ? " that isn't a photo" : "s that aren't photos"} left out.`,
        ]
          .filter(Boolean)
          .join(' '),
      )
    },
    [batch],
  )

  // A drop anywhere on the page adds photos; the browser never opens the file itself.
  const drag = {
    onDragOver: (e: DragEvent) => (e.preventDefault(), setDragging(true)),
    onDragLeave: (e: DragEvent) => e.currentTarget === e.target && setDragging(false),
    onDrop: (e: DragEvent) => {
      e.preventDefault()
      setDragging(false)
      dropped(e.dataTransfer)
        .then(add)
        .catch(() => setNote("Couldn't open what was dropped. Try Choose photos or Choose a folder."))
    },
  }

  const toLabel = items.filter((i) => i.status === 'label')
  // The photo on show: the one picked, else the first still to label.
  const cur = items.find((i) => i.id === current) ?? toLabel[0]
  /** The next photo to label after `from` in the queue, round to the start; none if it is the only one. */
  const step = (from: Item | undefined, dir: 1 | -1) => {
    const k = from ? items.indexOf(from) : -1
    for (let j = 1; j <= items.length; j++) {
      const it = items[(k + dir * j + items.length * 2) % items.length]
      if (it.status === 'label' && it !== from) return it.id
    }
    return undefined
  }
  const next = () => setCurrent(step(cur, 1))
  const prev = () => setCurrent(step(cur, -1))
  const open = useCallback((id: string) => (setCurrent(id), setView('label')), [])

  // The queue keeps the photo on show in view.
  useEffect(() => {
    if (cur) document.getElementById(`q-${cur.seq}`)?.scrollIntoView({ block: 'nearest' })
  }, [cur])

  if (state.stopped) return <Stopped why={state.stopped} reload />

  const folder = commonFolder(items.map((i) => i.path))
  const count = (...s: Item['status'][]) => items.filter((i) => s.includes(i.status)).length
  const waiting = items.filter((i) => i.status === 'waiting')
  const lost = waiting.filter((i) => !inHand.has(i.id))
  const gone = lost.filter((i) => i.error).length
  const opening = waiting.length - lost.length
  const opened = items.length - waiting.length
  const reading = count('reading')
  const read = count('read')

  const picker = (
    <div className="add">
      <Pick multiple accept="image/*" onFiles={(f) => void add(f)}>
        Choose photos
      </Pick>
      <Pick folder onFiles={(f) => void add(f)}>
        Choose a folder
      </Pick>
    </div>
  )

  return (
    <div className={dragging ? 'bulk dragging' : 'bulk'} {...drag}>
      <header className="top">
        <div className="title">
          <h1>
            <span className="brand">PathoScan</span> Bulk reader
          </h1>
          <p className="private">Your photos stay on this computer. Nothing is uploaded or sent anywhere.</p>
        </div>
        {items.length > 0 && (
          <nav className="tabs" aria-label="Views">
            <button type="button" aria-pressed={view === 'label'} onClick={() => setView('label')}>
              Label photos <span className="tab-count">{toLabel.length} to label</span>
            </button>
            <button type="button" aria-pressed={view === 'table'} onClick={() => setView('table')}>
              Readings <span className="tab-count">{read} read</span>
            </button>
          </nav>
        )}
        {items.length > 0 && (
          <div className="progress" role="status">
            {opening + reading > 0 ? (
              <>
                <progress max={items.length} value={opened} />
                <span>
                  {opening > 0 && `Opening photos: ${opened} of ${items.length} ready. `}
                  {reading > 0 && `Reading ${reading}.`}
                </span>
                {state.running ? (
                  <button type="button" onClick={() => batch.pause()}>
                    Stop
                  </button>
                ) : (
                  <button type="button" onClick={() => batch.go()}>
                    Go on
                  </button>
                )}
                {!state.running && <span className="quiet">Stopped.</span>}
              </>
            ) : (
              <span>
                {items.length} photo{items.length === 1 ? '' : 's'}: {read} read, {toLabel.length} to label.
              </span>
            )}
          </div>
        )}
      </header>

      {note && (
        <p className="added" role="status">
          {note}{' '}
          <button type="button" className="link" onClick={() => setNote(undefined)}>
            OK
          </button>
        </p>
      )}
      {lost.length > 0 && (
        <p className="alert lost">
          {lost.length - gone > 0 && `${lost.length - gone} photo${lost.length - gone === 1 ? ' was' : 's were'} not opened before the page closed. `}
          {gone > 0 && `${gone} photo${gone === 1 ? "'s kept copy is" : "s' kept copies are"} missing from this browser's storage or can't be opened, with ${gone === 1 ? 'its' : 'their'} labels and reading. `}
          Add the same photos or folder again to open {lost.length === 1 ? 'it' : 'them'}; the rest stay as they are.
        </p>
      )}

      {!items.length ? (
        <main className="empty">
          <div className="drop">
            <h2>Drop photos or a folder of photos here</h2>
            <p>
              Each photo is opened the way the PathoScan Field app opens one, and its tubes are found. You check the rings and say which tube is +, which is −, and the order of
              the samples. The reader then reads every tube against that photo's own controls, as the app does.
            </p>
            {picker}
          </div>
        </main>
      ) : view === 'table' ? (
        <main className="readings-view">
          <Table batch={batch} state={state} open={open} />
        </main>
      ) : (
        <main className="work">
          <aside className="queue" aria-label="Photos">
            {picker}
            <ol>
              {items.map((i) => (
                <li key={i.id} id={`q-${i.seq}`}>
                  <button type="button" aria-current={i === cur || undefined} className={i.status} onClick={() => (setCurrent(i.id), setPicks(picks + 1))}>
                    <span className="name" title={i.path}>
                      {i.path.slice(folder.length)}
                    </span>
                    <span className="state">{state.busy === i.id && i.status === 'waiting' ? 'Opening…' : where(i, inHand)}</span>
                  </button>
                </li>
              ))}
            </ol>
            <button type="button" className="link danger" onClick={() => confirm('Remove every photo, reading and result from this page? The photos on your computer are not touched.') && void batch.clear()}>
              Start over
            </button>
          </aside>
          {cur ? (
            <Label key={cur.found ? cur.id : `${cur.id}:opening`} batch={batch} item={cur} where={`Photo ${items.indexOf(cur) + 1} of ${items.length}`} zoomed={zoomed} setZoomed={setZoomed} next={next} prev={prev} picks={picks} />
          ) : (
            <section className="label idle">
              <p className="lead">
                {opening > 0
                  ? 'Opening the next photo…'
                  : read > 0
                    ? 'Every photo is labelled.'
                    : 'Nothing to label.'}
              </p>
              {read > 0 && (
                <button type="button" onClick={() => setView('table')}>
                  See the readings
                </button>
              )}
            </section>
          )}
        </main>
      )}
      {dragging && <div className="dropping">Drop to add these photos</div>}
    </div>
  )
}
