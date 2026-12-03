import { useEffect, useRef, useState, type CSSProperties, type MouseEvent } from 'react'
import type { Region } from '../lib/find'
import { fixTap, LABELS, labelTap, MIN_TUBES, ROLES, tapInOrder, ZOOM, type Miss } from '../app/reader'
import { Shot, type Ring } from '../app/Shot'
import type { Batch } from './batch'
import { CALL_WORD, runWord, sameLayout, type Item } from './model'

/** How long labels offered from the last photo must be on screen before they can be accepted: a double Enter can't take them unseen. */
export const LOOK_MS = 700

/** What the page says after a click that changed nothing, and what to do instead. */
export const missNote = (miss: Miss, stage: 'rings' | 'label', zoomed: boolean) => {
  const click = zoomed ? 'Click' : 'Zoom in (Z) and click'
  return {
    two: stage === 'rings' ? `That spot is on two tubes. ${click} where only one is.` : `That spot is on two tubes. ${click} where only one is, or go back to the rings.`,
    between: `That click was between two rings. ${click} the middle of one.`,
    far: 'That spot is on no ring. Click the middle of a ring, or go back to the rings (Esc) to add one there.',
  }[miss]
}

export const ringsNote = (n: number) =>
  n > LABELS.length
    ? `Too many rings: a run has at most ${LABELS.length} tubes. Click the extra ones to remove them.`
    : n < MIN_TUBES
      ? 'Too few rings: a run needs both controls and at least one sample. Click each tube that has no ring.'
      : 'Click a tube that has no ring to add one. Click a ring that is not on a tube to remove it.'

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
}

/**
 * One photo: check the rings, then label the tubes in the order on the paper (+, −, then the samples), as the
 * field app's Photo screen does, with the same rules for a click (reader.ts). Roles come only from that order.
 * Where the rings sit as the last labelled photo's did, its labels are offered, drawn on the photo with the two
 * controls shown large, to be checked and accepted, or cleared and given by hand.
 */
export function Label({ batch, item, where, zoomed, setZoomed, next, prev }: Props) {
  const [url, setUrl] = useState<string>()
  useEffect(() => {
    let live = true
    let made: string | undefined
    void batch.photo(item.id).then((b) => live && b && setUrl((made = URL.createObjectURL(b))))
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
  /** Labels offered from the last photo: from which, the order, and from when they may be accepted; or why none were offered. */
  const [offer, setOffer] = useState<{ from: Item; order: number[]; at: number } | { why: string }>()
  const [now, setNow] = useState(0)
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => heading.current?.focus({ preventScroll: true }), [stage, item.id])

  const n = tubes.length
  const readable = n >= MIN_TUBES && n <= LABELS.length
  const samples = n - 2
  const offered = offer && 'order' in offer && offer.order.length === order.length && offer.order.every((k, i) => order[i] === k) ? offer : undefined
  const looking = offered && now < offered.at
  useEffect(() => {
    if (!offered) return
    const t = setTimeout(() => setNow(Date.now()), Math.max(0, offered.at - Date.now()))
    return () => clearTimeout(t)
  }, [offered])

  const change = (to: Region[]) => {
    setUndo([...undo, tubes])
    setTubes(to)
  }
  const toLabels = () => {
    if (!readable) return
    setMiss(undefined)
    setStage('label')
    const last = batch.lastLabelled()
    if (!last?.rings || last.id === item.id) return setOffer(undefined), setOrder([])
    const layout = sameLayout(last.rings, tubes)
    if ('order' in layout) {
      setOffer({ from: last, order: layout.order, at: Date.now() + LOOK_MS })
      setNow(Date.now())
      setOrder(layout.order)
    } else setOffer(layout), setOrder([])
  }
  const toRings = () => {
    setStage('rings')
    setOrder([])
    setOffer(undefined)
    setMiss(undefined)
  }
  const accept = () => {
    if (stage !== 'label' || order.length !== n || (offered && Date.now() < offered.at)) return
    void batch.label(
      item.id,
      order.map((k) => tubes[k]),
      ROLES.slice(0, n),
      offered ? 'layout' : 'hand',
    )
    next()
  }
  const back = () => {
    setMiss(undefined)
    if (stage === 'rings' && undo.length) setTubes(undo[undo.length - 1]), setUndo(undo.slice(0, -1))
    if (stage === 'label') setOrder(order.slice(0, -1))
  }
  const tap = (x: number, y: number, px: number) => {
    const w = item.width!
    setLastTap([x, y])
    const out = stage === 'rings' ? fixTap(tubes, item.found!, x, y, w, px) : labelTap(tubes, item.found!, order, x, y, w, px)
    setMiss(typeof out === 'string' ? out : undefined)
    if (typeof out === 'string') return
    if (stage === 'rings') change(out as Region[])
    else setOrder(out as number[])
  }
  const pick = (k: number) => {
    setMiss(undefined)
    if (stage === 'rings') change(tubes.filter((_, j) => j !== k))
    else setOrder(tapInOrder(order, k))
  }

  // Keys, unless typing in a box or on a button a key would press anyway.
  const keys = useRef<(e: KeyboardEvent) => void>(undefined)
  keys.current = (e) => {
    const t = e.target as HTMLElement
    if (t.closest?.('input, select, textarea') || e.altKey) return
    const k = e.key.toLowerCase()
    // Enter held down repeats: only a fresh press reads, so labels offered can't be taken by holding it.
    if (e.repeat && k === 'enter') return
    if ((e.ctrlKey || e.metaKey) && k === 'z' && editing) return e.preventDefault(), back()
    if (e.ctrlKey || e.metaKey) return
    if ((k === 'enter' || k === ' ') && t.closest?.('button, a, [role=group]')) return
    const act: Record<string, (() => void) | undefined> = {
      enter: editing ? (stage === 'rings' ? toLabels : accept) : undefined,
      backspace: editing ? back : undefined,
      escape: editing && stage === 'label' ? toRings : undefined,
      c: editing && stage === 'label' ? () => (setOrder([]), setMiss(undefined)) : undefined,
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
          action: stage === 'rings' ? `Ring ${i + 1}, press to remove` : label ? `Ring ${i + 1}, labelled ${label}: press to undo` : nextLabel ? `Ring ${i + 1}: press to label ${nextLabel}` : `Ring ${i + 1}`,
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
          <p className="wait">{item.status === 'error' ? item.error : 'Opening…'}</p>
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
        {editing && stage === 'rings' && <p className="note">{ringsNote(n)}</p>}
        {editing && stage === 'label' && !offered && (
          <p className="note">
            Click the tubes in the order on the paper: +, −, then {samples === 1 ? '1' : `1 to ${samples}`}. Click a labelled tube to take its label off, and every label after it.
          </p>
        )}
        {editing && stage === 'label' && offer && 'why' in offer && <p className="note quiet">Not labelled like the last photo: {offer.why}</p>}
        {offered && (
          <div className="offer" role="status">
            <p>
              <strong>Labelled like the last photo</strong> ({offered.from.name}). Check every label, above all + and −. If one is wrong, click it to relabel from there, or clear them (C).
            </p>
            <div className="controls">
              {[0, 1].map((i) => (
                <figure key={i}>
                  <Crop url={url} region={tubes[order[i]]} item={item} />
                  <figcaption>{i === 0 ? '+ positive control' : '− negative control'}</figcaption>
                </figure>
              ))}
            </div>
          </div>
        )}
        {editing && n < LABELS.length && readable && <p className="note quiet">A full kit has {LABELS.length - 2} samples. This photo will be read as {samples} sample{samples === 1 ? '' : 's'}.</p>}
        <p className="miss" role="status">
          {miss && missNote(miss, stage, zoomed)}
        </p>
        <div className="buttons">
          {editing && stage === 'rings' && (
            <>
              <button type="button" className="primary" disabled={!readable} onClick={toLabels} {...still}>
                Rings are right: label the tubes <kbd>Enter</kbd>
              </button>
              <button type="button" disabled={!undo.length} onClick={back} {...still}>
                Undo <kbd>Backspace</kbd>
              </button>
            </>
          )}
          {editing && stage === 'label' && (
            <>
              <button type="button" className="primary" disabled={order.length !== n || !!looking} onClick={accept} {...still}>
                {offered ? 'Labels are right: read' : 'Read this photo'} <kbd>Enter</kbd>
              </button>
              <button type="button" disabled={!order.length} onClick={back} {...still}>
                Take off the last label <kbd>Backspace</kbd>
              </button>
              <button type="button" disabled={!order.length} onClick={() => (setOrder([]), setMiss(undefined))} {...still}>
                Clear labels <kbd>C</kbd>
              </button>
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
      return 'Opening…'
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

/** A tube cut from the kept photo, with a little paper round it, fitted in a CROP_PX box. */
const CROP_PX = 120
function Crop({ url, region, item }: { url?: string; region?: Region; item: Item }) {
  if (!url || !region) return null
  const [w, h] = [(region.x1 - region.x0) * 1.5 + 8, (region.y1 - region.y0) * 1.25 + 8]
  const k = CROP_PX / Math.max(w, h)
  const style: CSSProperties = {
    width: w * k,
    height: h * k,
    backgroundImage: `url(${url})`,
    backgroundSize: `${item.width! * k}px ${item.height! * k}px`,
    backgroundPosition: `${-(region.cx - w / 2) * k}px ${-(region.cy - h / 2) * k}px`,
  }
  return <div className="crop" style={style} role="img" aria-label="The tube, larger" />
}
