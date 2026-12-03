import { useEffect, useRef, useState, type MouseEvent } from 'react'
import type { Region } from '../lib/find'
import { fixTap, LABELS, labelTap, MIN_TUBES, ROLES, tapInOrder, ZOOM, type Miss } from '../app/reader'
import { Shot, type Ring } from '../app/Shot'
import type { Batch } from './batch'
import { CALL_WORD, fillFrom, runWord, type Item } from './model'

/** What the page says after a click that changed nothing, and what to do instead. */
export const missNote = (miss: Miss, stage: 'rings' | 'label', zoomed: boolean) => {
  const click = zoomed ? 'Click' : 'Zoom in (Z) and click'
  return {
    two: stage === 'rings' ? `That spot is on two tubes. ${click} where only one is.` : `That spot is on two tubes. ${click} where only one is, or go back to the rings.`,
    between: `That click was between two rings. ${click} the middle of one.`,
    far: 'That spot is on no ring. Click the middle of a ring, or go back to the rings (Esc) to add one there.',
  }[miss]
}

/** What to do in the rings step: what a click does, and what to press once the rings are right. */
export const ringsNote = (n: number) =>
  n > LABELS.length
    ? `Too many rings: a run has at most ${LABELS.length} tubes. Click each ring that isn't on a tube to remove it.`
    : n < MIN_TUBES
      ? 'Too few rings: a run needs both controls and at least one sample. Click each tube that has no ring to add one.'
      : 'When every tube has one ring, press Rings are right (Enter), then click + and −.'

interface Props {
  batch: Batch
  item: Item
  /** "Photo 13 of 300". */
  where: string
  zoomed: boolean
  setZoomed: (z: boolean) => void
  /** Go to the next photo to label, or the one before. */
  next: () => void
  prev: () => void
  /** Picks from the list so far: one more is a pick, of this photo or another. */
  picks: number
}

/**
 * One photo: check the rings, then label the tubes in the order on the paper (+, −, then the samples), as the
 * field app's Photo screen does, with the same rules for a click (reader.ts). Roles come only from that order.
 * Labelling always starts with clicks on + and −. Then, where exactly one way round of the last labelled photo
 * (as it was, or turned round) has + and − on those two tubes, its sample numbers are filled in (fillFrom), and
 * the photo is read as any labelled in full. Else the samples are clicked by hand.
 */
export function Label({ batch, item, where, zoomed, setZoomed, next, prev, picks }: Props) {
  // The photo, decoded before it is shown: nothing here can be done to a photo not yet on the screen.
  const [url, setUrl] = useState<string>()
  useEffect(() => {
    let live = true
    let made: string | undefined
    void batch.photo(item.id).then(async (b) => {
      if (!live || !b) return
      made = URL.createObjectURL(b)
      const img = new Image()
      img.src = made
      // A kept copy the browser can't draw is never shown or labelled: its photo waits to be added again.
      const drawn = await img.decode().then(
        () => true,
        () => false,
      )
      if (!live) return
      if (drawn) setUrl(made)
      else void batch.undrawable(item.id)
    })
    return () => {
      live = false
      if (made) URL.revokeObjectURL(made)
    }
  }, [batch, item.id])

  const editing = item.status === 'label'
  const [tubes, setTubes] = useState<Region[]>(item.found ?? [])
  const [undo, setUndo] = useState<Region[][]>([])
  const [stage, setStage] = useState<'rings' | 'label'>('rings')
  const [order, setOrder] = useState<number[]>([])
  const [miss, setMiss] = useState<Miss>()
  const [lastTap, setLastTap] = useState<[number, number]>()
  /** The samples filled in from the last photo, and from which; or why they weren't. */
  const [fill, setFill] = useState<{ by: 'layout' | 'turned'; from: string } | { why: string }>()
  /** No filling in on this photo: the person cleared it to label by hand. */
  const [byHand, setByHand] = useState(false)
  /** A click that changed nothing while samples are filled in. */
  const [locked, setLocked] = useState(false)
  // The keys go to the step's heading whenever the photo or its step changes, or the photo is picked from the
  // list: from there Enter means the step's main button. Nothing else moves them.
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => heading.current?.focus({ preventScroll: true }), [stage, item.id, picks])

  const n = tubes.length
  const readable = n >= MIN_TUBES && n <= LABELS.length
  const samples = n - 2
  const filled = stage === 'label' && fill && 'by' in fill ? fill : undefined

  /** What Undo would do in the rings step: put back a ring taken off, or take off one added. */
  const undoes = !undo.length ? undefined : undo[undo.length - 1].length > n ? 'Put the ring back' : 'Take off the ring added'
  const change = (to: Region[]) => {
    setUndo([...undo, tubes])
    setTubes(to)
  }
  const toLabels = () => {
    if (!readable || !url) return
    setMiss(undefined)
    setStage('label')
    labelled([])
  }
  const toRings = () => {
    setStage('rings')
    labelled([])
    setMiss(undefined)
  }
  /** The labels now `to`. Once − is clicked, the samples are filled in from the last photo where it fits one way round. */
  const labelled = (to: number[]) => {
    setOrder(to)
    setFill(undefined)
    setLocked(false)
    if (to.length !== 2 || order.length !== 1 || byHand) return
    const last = batch.lastLabelled()
    if (!last?.rings || last.id === item.id) return
    const got = fillFrom(last.rings, tubes, to[0], to[1])
    if ('why' in got) return setFill({ why: got.why })
    setOrder(got.order)
    setFill({ by: got.by, from: last.name })
  }
  const accept = () => {
    if (stage !== 'label' || order.length !== n) return
    void batch.label(
      item.id,
      order.map((k) => tubes[k]),
      ROLES.slice(0, n),
      filled?.by ?? 'hand',
    )
    next()
  }
  const back = () => {
    setMiss(undefined)
    if (stage === 'rings' && undo.length) setTubes(undo[undo.length - 1]), setUndo(undo.slice(0, -1))
    if (stage === 'label' && filled) setLocked(true)
    else if (stage === 'label') labelled(order.slice(0, -1))
  }
  const tap = (x: number, y: number, px: number) => {
    const w = item.width!
    setLastTap([x, y])
    if (filled) return setLocked(true)
    const out = stage === 'rings' ? fixTap(tubes, item.found!, x, y, w, px) : labelTap(tubes, item.found!, order, x, y, w, px)
    setMiss(typeof out === 'string' ? out : undefined)
    if (typeof out === 'string') return
    if (stage === 'rings') change(out as Region[])
    else labelled(out as number[])
  }
  const pick = (k: number) => {
    setMiss(undefined)
    if (filled) setLocked(true)
    else if (stage === 'rings') change(tubes.filter((_, j) => j !== k))
    else labelled(tapInOrder(order, k))
  }
  const clearLabels = () => (setByHand(false), setMiss(undefined), labelled([]))
  /** The filled-in samples off, + and − kept, and the rest by hand. */
  const handLabels = () => (setByHand(true), setOrder(order.slice(0, 2)), setFill(undefined), setLocked(false))

  // Keys, unless typing in a box or on a button a key would press anyway.
  const keys = useRef<(e: KeyboardEvent) => void>(undefined)
  keys.current = (e) => {
    const t = e.target as HTMLElement
    if (t.closest?.('input, select, textarea') || e.altKey) return
    const k = e.key.toLowerCase()
    if ((e.ctrlKey || e.metaKey) && k === 'z' && editing) return e.preventDefault(), back()
    if (e.ctrlKey || e.metaKey) return
    if ((k === 'enter' || k === ' ') && t.closest?.('button, a, [role=group]')) return
    const act: Record<string, (() => void) | undefined> = {
      enter: editing ? (stage === 'rings' ? toLabels : accept) : undefined,
      backspace: editing ? back : undefined,
      escape: editing && stage === 'label' ? toRings : undefined,
      c: editing && stage === 'label' && !filled ? clearLabels : undefined,
      z: () => setZoomed(!zoomed),
      s: next,
      arrowright: next,
      arrowleft: prev,
    }
    const f = act[k]
    if (f) e.preventDefault(), f()
  }
  useEffect(() => {
    const on = (e: KeyboardEvent) => keys.current?.(e)
    addEventListener('keydown', on)
    return () => removeEventListener('keydown', on)
  }, [])

  // A click on a button leaves the keys with the page, so Enter goes on meaning the step's main button.
  const still = { onMouseDown: (e: MouseEvent) => e.preventDefault() }
  const nextLabel = LABELS[order.length]

  const rings: Ring[] = editing
    ? tubes.map((region, i) => {
        const label = stage === 'label' ? (LABELS[order.indexOf(i)] ?? '') : ''
        return {
          region,
          label,
          tone: label ? 'picked' : undefined,
          action:
            stage === 'rings'
              ? `Ring ${i + 1}, press to remove`
              : filled
                ? `Ring ${i + 1}, labelled ${label}`
                : label
                  ? `Ring ${i + 1}, labelled ${label}: press to undo`
                  : nextLabel
                    ? `Ring ${i + 1}: press to label ${nextLabel}`
                    : `Ring ${i + 1}`,
        }
      })
    : (item.rings ?? []).map((region, i) => {
        const call = item.read?.tubes[i].call
        return { region, label: LABELS[i], tone: call === 'held' ? 'held' : 'picked' }
      })

  const heading2 = !editing
    ? statusLine(item)
    : stage === 'label'
      ? `${order.length} of ${n} labelled`
      : n > LABELS.length
        ? `${n} rings: ${n - LABELS.length} too many`
        : n === LABELS.length
          ? `${n} tubes`
          : `${n} of ${LABELS.length} tubes`

  return (
    <section className="label" aria-label="Photo">
      <div className="stage">
        {url && item.width ? (
          <Shot
            src={url}
            rings={rings}
            onTap={editing ? tap : undefined}
            onRing={editing ? pick : undefined}
            hint={editing && stage === 'rings' ? 'Adding a ring needs a click on the photo.' : undefined}
            zoom={zoomed ? ZOOM : 1}
            at={lastTap}
          />
        ) : (
          <p className="wait">{item.error ?? 'Opening…'}</p>
        )}
      </div>
      <div className="panel">
        <p className="where">{where}</p>
        <p className="file" title={item.path}>
          {item.path}
        </p>
        <h2 ref={heading} tabIndex={-1}>
          {heading2}
        </h2>
        {editing && stage === 'rings' && (
          <p className="note">
            <strong>A click on a ring takes it off; a click on a tube with no ring adds one.</strong> {ringsNote(n)}
          </p>
        )}
        {editing && stage === 'rings' && undoes === 'Put the ring back' && (
          <p className="note" role="status">
            A ring was taken off. Undo (Backspace) puts it back.
          </p>
        )}
        {editing && stage === 'label' && !filled && (
          <p className="note">
            Click the tubes in the order on the paper: +, −, then {samples === 1 ? '1' : `1 to ${samples}`}. Click a labelled tube to take its label off, and every label after it.
          </p>
        )}
        {editing && stage === 'label' && fill && 'why' in fill && <p className="note quiet">Samples not filled in: {fill.why}</p>}
        {filled && (
          <div className="filled" role="status">
            <p>
              Samples {samples === 1 ? '1' : `1 to ${samples}`} filled in as on {filled.from}
              {filled.by === 'turned' ? ', turned round' : ''}. Check them.
            </p>
            <p className="quiet">If samples changed places while + and − stayed put, the page can't know: label such a photo by hand.</p>
            <button type="button" onClick={handLabels} {...still}>
              Clear and label by hand
            </button>
          </div>
        )}
        {editing && n < LABELS.length && readable && <p className="note quiet">A full kit has {LABELS.length - 2} samples. This photo will be read as {samples} sample{samples === 1 ? '' : 's'}.</p>}
        <p className="miss" role="status">
          {locked ? 'To change a label, press Clear and label by hand.' : miss && missNote(miss, stage, zoomed)}
        </p>
        <div className="buttons">
          {editing && stage === 'rings' && (
            <>
              <button type="button" className="primary" disabled={!readable || !url} onClick={toLabels} {...still}>
                Rings are right: label the tubes <kbd>Enter</kbd>
              </button>
              <button type="button" disabled={!undo.length} onClick={back} {...still}>
                Undo{undoes && `: ${undoes.toLowerCase()}`} <kbd>Backspace</kbd>
              </button>
            </>
          )}
          {editing && stage === 'label' && (
            <>
              <button type="button" className="primary" disabled={order.length !== n} onClick={accept} {...still}>
                Read this photo <kbd>Enter</kbd>
              </button>
              {!filled && (
                <>
                  <button type="button" disabled={!order.length} onClick={back} {...still}>
                    Take off the last label <kbd>Backspace</kbd>
                  </button>
                  <button type="button" disabled={!order.length} onClick={clearLabels} {...still}>
                    Clear labels <kbd>C</kbd>
                  </button>
                </>
              )}
              <button type="button" onClick={toRings} {...still}>
                Back to the rings <kbd>Esc</kbd>
              </button>
            </>
          )}
          {!editing && item.found && item.status !== 'reading' && (
            <button type="button" onClick={() => void batch.relabel(item.id)} {...still}>
              Label this photo again
            </button>
          )}
          {item.status === 'left-out' && (
            <button type="button" onClick={() => void batch.putBack(item.id)} {...still}>
              Put it back to label
            </button>
          )}
          <button type="button" aria-pressed={zoomed} onClick={() => setZoomed(!zoomed)} {...still}>
            {zoomed ? 'Zoom out' : 'Zoom in'} <kbd>Z</kbd>
          </button>
        </div>
        <div className="buttons nav">
          <button type="button" onClick={prev} {...still}>
            Previous <kbd>←</kbd>
          </button>
          <button type="button" onClick={next} {...still}>
            {editing ? 'Skip for now' : 'Next'} <kbd>S</kbd>
          </button>
          {editing && (
            <button type="button" onClick={() => (void batch.leaveOut(item.id), next())} {...still}>
              Leave this photo out
            </button>
          )}
        </div>
        {!editing && item.read && <Calls item={item} />}
      </div>
    </section>
  )
}

/** A read photo's status in a few words. */
export function statusLine(item: Item) {
  switch (item.status) {
    case 'read':
      return runWord(item.read!, item.roles!)
    case 'reading':
      return 'Reading…'
    case 'left-out':
      return 'Left out'
    case 'error':
      return "Couldn't open"
    default:
      return item.error ? 'Add it again' : 'Opening…'
  }
}

/** A read photo's calls beside it. */
function Calls({ item }: { item: Item }) {
  const read = item.read!
  return (
    <div className="calls">
      {read.flags.map((f) => (
        <p key={f} className={read.status === 'failed' ? 'alert' : 'note'}>
          {f}
        </p>
      ))}
      <ol>
        {item.roles!.map((_, i) => (
          <li key={i}>
            <span className="tube">{LABELS[i]}</span> {CALL_WORD[read.tubes[i].call]}
          </li>
        ))}
      </ol>
    </div>
  )
}
