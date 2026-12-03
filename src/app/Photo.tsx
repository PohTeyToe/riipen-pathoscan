import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { Region } from '../lib/find'
import { loadImage } from '../lib/photo'
import type { Img } from '../lib/synth'
import type { Assay } from './assays/assay'
import { encodePhoto } from './camera'
import { findRings, fixTap, LABELS, labelTap, MIN_TUBES, readTubes, ROLES, tapInOrder, ZOOM, type Miss } from './reader'
import { runAt, treatAtFor, type Run } from './run'
import { Shot } from './Shot'
import { getPhoto, saveRead, takePhoto } from './store'
import { Bar, useArmed } from './ui'

/**
 * The line under the ring count: while the count can't be read, why and what to do; else how rings are fixed. A
 * ring goes exactly where the finger lands, so the line says to tap the liquid: a ring on a tube's empty top reads
 * clear plastic, and the tube is held (reader.test.ts). Two lines beside Zoom in on a 360 px phone, as before.
 */
export const ringsNote = (n: number) =>
  n > LABELS.length
    ? 'Too many rings. Tap the extra ones to remove them.'
    : n < MIN_TUBES
      ? "Too few rings. Tap each missed tube's liquid."
      : 'Tap liquid to add a ring. Tap a ring to remove it.'

/**
 * What the screen says after a tap that changed nothing at a stage: why, and what to do instead. Where the spot
 * a finger needs is small on screen, and the photo isn't zoomed in yet, it says to zoom in first.
 */
export const missNote = (miss: Miss, stage: 'rings' | 'label', zoomed: boolean) => {
  const tap = zoomed ? 'Tap' : 'Zoom in and tap'
  return {
    // Where two found tubes overlap no tap can pick either, and a ring wholly inside another found tube has no other spot: say the way out.
    two:
      stage === 'rings'
        ? `That spot is on two tubes. ${tap} where only one is, or retake with the tubes apart.`
        : `That spot is on two tubes. ${tap} where only one is, or go Back and retake.`,
    between: `That tap was between two rings. ${tap} the middle of one.`,
    // Only while labelling: while fixing, a tap on no ring adds one. Zoom makes no ring.
    far: 'That spot is on no ring. Tap the middle of a ring, or tap Back to add one there.',
  }[miss]
}

interface Props {
  run: Run
  assay: Assay
  act: (write: () => Promise<unknown>) => Promise<void>
  /** The Back button, given what to do the moment it is tapped. */
  back: (leaving: () => void) => ReactNode
  /** What the grower must do so a running timer rings, if anything (Guide). */
  note?: ReactNode
  error: ReactNode
}

/**
 * Take the photo, fix the rings, then label them by tapping the tubes in the order of the labels on the paper.
 * While fixing, Undo takes back the last change exactly, the only way a ring taken off comes back as it was.
 * Roles come only from that order, never from where a tube sits. Continue reads the run and saves it. Guide
 * gives each stored photo its own instance of this screen, so the rings on show are always the stored photo's.
 * A run may have fewer samples than a full kit: then the button says how many it will read, and a line under
 * it says a full kit has more, so a tube the finder missed isn't read as a short run unnoticed. Zoom in shows
 * the photo larger in a box that scrolls on its own, so a finger covers less of it; the rule is the same, as
 * each tap tells it the photo pixels per CSS pixel it was made at.
 */
export function Photo({ run, assay, act, back, note, error }: Props) {
  const [shot, setShot] = useState<{ url: string; img: Img }>()
  /** The tubes, one per ring on show (reader.tubeAt): the finder's boxes, then what the taps leave. */
  const [tubes, setTubes] = useState<Region[]>([])
  /** The finder's boxes, on show or not: each owns the taps inside it (reader.tubeAt). */
  const [found, setFound] = useState<Region[]>([])
  /** The tubes before each change while fixing, the last change last: Undo takes it back. */
  const [undo, setUndo] = useState<Region[][]>([])
  const [stage, setStage] = useState<'rings' | 'label'>('rings')
  /** Tube indices in label order: order[0] is +, order[1] is −, then the samples from 1. */
  const [order, setOrder] = useState<number[]>([])
  const [busy, setBusy] = useState(false)
  /** How much of the camera's photo has been read, from 0 to 1, while one is read. */
  const [done, setDone] = useState(0)
  const [bad, setBad] = useState(false)
  /** Why the last tap changed nothing, until the next tap or pick does something. */
  const [miss, setMiss] = useState<Miss>()
  /**
   * Whether the photo is zoomed in (reader.ZOOM). Only the Zoom button changes it: Undo, Continue and Back
   * leave it as it is, and a retaken photo opens a new screen, at fit.
   */
  const [zoomed, setZoomed] = useState(false)
  /** Where on the photo the last tap was: zooming in centres on it. */
  const [lastTap, setLastTap] = useState<[number, number]>()
  // Opened by Done on the last step: a double tap there mustn't also open the camera.
  const armed = useArmed()
  // Continue and Back take away or turn off the button they were, so focus would be nowhere, and WebKit's Tab
  // then goes nowhere either. The heading takes it: a screen reader reads the new count, and Tab goes on from
  // there to Zoom in and the rings. Never scrolled to, so the photo stays still under the finger.
  const heading = useRef<HTMLHeadingElement>(null)
  const shown = useRef(stage)
  useEffect(() => {
    if (shown.current === stage) return
    shown.current = stage
    heading.current?.focus({ preventScroll: true })
  }, [stage])

  /** The camera's photo being read, if one is: Back stops it on the tap, and the screen going stops it too. */
  const importing = useRef<AbortController>(undefined)
  useEffect(() => () => importing.current?.abort(), [])
  // Always from the saved file, so a reload or a reread sees the same pixels.
  useEffect(() => {
    const leave = new AbortController()
    const signal = leave.signal
    if (run.photoKey)
      getPhoto(run.photoKey)
        .then(async (blob) => {
          if (!blob) throw new Error('No saved photo')
          const img = await loadImage(blob, { signal })
          if (signal.aborted) return
          setShot({ url: URL.createObjectURL(blob), img })
          const rings = findRings(img)
          setFound(rings)
          setTubes(rings)
        })
        .catch(() => signal.aborted || setBad(true))
    return () => leave.abort()
  }, [run.photoKey])
  useEffect(() => {
    if (shot) return () => URL.revokeObjectURL(shot.url)
  }, [shot])

  // The store refuses a photo if another tab has taken one or read the run meanwhile; the refresh then shows that.
  const take = async (file: File) => {
    const { signal } = (importing.current = new AbortController())
    setBusy(true)
    setBad(false)
    setDone(0)
    try {
      const jpeg = await encodePhoto(file, { signal, progress: setDone })
      // The one rule for keeping the photo, checked once, inside the store's write, at the moment the run would point
      // at it: the grower is still on this run's Photo screen. That is, Back not tapped and the screen still up (the
      // signal), and the address, read then, still opens this run, so Runs, the back gesture or a typed address count
      // from the moment the address changes, before the page hears of it. So nothing is kept once the grower has left.
      // A grower who leaves after that moment leaves with the photo kept, as after any save.
      await act(() => takePhoto(run, jpeg, () => !signal.aborted && runAt(location.hash) === run.id))
    } catch {
      // Stopped: no message. If Back then can't save the step, this screen stays, ready for a photo at once.
      if (!signal.aborted) setBad(true)
    }
    setBusy(false)
  }

  /** A change of rings while fixing, kept so Undo can take it back. */
  const change = (next: Region[]) => {
    setUndo([...undo, tubes])
    setTubes(next)
  }
  /** Tube k chosen by a key: its ring taken off while fixing rings, else labelled or unlabelled. */
  const pick = (k: number) => {
    setMiss(undefined)
    if (stage === 'rings') change(tubes.filter((_, j) => j !== k))
    else setOrder(tapInOrder(order, k))
  }
  // Stored in label order, so each tube's role and name is its position.
  const save = () => {
    const rings = order.map((k) => tubes[k])
    const roles = ROLES.slice(0, rings.length)
    // Refused if the run was read or its photo changed in another tab meanwhile; the refresh shows what's stored.
    void act(() => saveRead(run, rings, roles, readTubes(shot!.img, rings, roles), treatAtFor(assay, rings.length - 2)))
  }
  /** A tap on the photo: one rule (reader.tubeAt) says which tube it means at both stages, or why none. */
  const tap = (x: number, y: number, px: number) => {
    const w = shot!.img.width
    setLastTap([x, y])
    const out = stage === 'rings' ? fixTap(tubes, found, x, y, w, px) : labelTap(tubes, found, order, x, y, w, px)
    setMiss(typeof out === 'string' ? out : undefined)
    if (typeof out === 'string') return
    if (stage === 'rings') change(out as Region[])
    else setOrder(out as number[])
  }
  const toRings = () => {
    setOrder([])
    setStage('rings')
    setMiss(undefined)
  }

  // A photo is being read: the camera's, counted, or once it is saved the saved file, small and quick, not counted.
  const reading = busy || (!!run.photoKey && !shot && !bad)
  const camera = (label: string, ghost?: boolean) => (
    <label className={ghost ? 'btn ghost camera' : 'btn camera'} data-arming={armed ? undefined : ''}>
      {reading ? (
        <>
          Reading… {busy && <span aria-hidden="true">{Math.floor(done * 100)}%</span>}
        </>
      ) : (
        label
      )}
      <input
        type="file"
        accept="image/*"
        capture="environment"
        disabled={reading || !armed}
        onChange={(e) => {
          const file = e.target.files?.[0]
          e.target.value = ''
          if (file) void take(file)
        }}
      />
    </label>
  )
  const status = bad && <p className="alert">Couldn't read that photo. Take it again.</p>

  if (!shot)
    return (
      <div className="screen">
        <Bar field={run.field} step="Photo" />
        <main className="body">
          <h1>Take photo</h1>
          <p className="lead">All the tubes, + and − too, on white paper, in shade. Flash off.</p>
          {note}
          {status}
          {error}
        </main>
        <footer className="actions">
          {back(() => importing.current?.abort())}
          {camera('Take photo')}
        </footer>
      </div>
    )

  const n = tubes.length
  const kit = LABELS.length
  const readable = n >= MIN_TUBES && n <= kit
  // A full kit reads as it always has. A run of fewer tubes says how many samples it reads, on the button itself.
  const samples = n - 2
  const short = readable && n < kit
  const go = short ? `Read ${samples} sample${samples === 1 ? '' : 's'}` : 'Continue'
  const next = LABELS[order.length]
  const labels = tubes.map((region, i) => {
    const label = stage === 'label' ? (LABELS[order.indexOf(i)] ?? '') : ''
    return {
      region,
      label,
      tone: label ? ('picked' as const) : undefined,
      action:
        stage === 'rings'
          ? `Ring ${i + 1}, tap to remove`
          : label
            ? `Ring ${i + 1}, labelled ${label}: tap to undo`
            : next
              ? `Ring ${i + 1}: tap to label ${next}`
              : `Ring ${i + 1}`,
    }
  })
  return (
    <div className={zoomed ? 'screen photo zoomed' : 'screen photo'}>
      <Bar field={run.field} step="Photo" />
      <main className="body">
        <div className="side">
          <h1 ref={heading} tabIndex={-1}>{stage === 'label' ? `${order.length} of ${n} labelled` : n === kit ? `${n} tubes` : `${n} of ${kit} tubes`}</h1>
          <div className="tools">
            <p className="note">
              {stage === 'rings' ? ringsNote(n) : `Tap the tubes in order: +, −, then ${samples === 1 ? '1' : `1 to ${samples}`}.`}
            </p>
            <button type="button" className="zoom" aria-pressed={zoomed} onClick={() => setZoomed(!zoomed)}>
              Zoom in
            </button>
          </div>
          {note}
          {status}
          {error}
        </div>
        <Shot
          src={shot.url}
          rings={labels}
          onTap={tap}
          onRing={pick}
          hint={stage === 'rings' ? 'Adding a ring needs a tap on the photo.' : undefined}
          zoom={zoomed ? ZOOM : 1}
          at={lastTap}
          onError={() => setBad(true)}
        />
      </main>
      <footer className="actions">
        {stage === 'rings' ? (
          <>
            {camera('Retake', true)}
            <button
              type="button"
              className="btn ghost"
              disabled={!undo.length}
              onClick={() => (setTubes(undo[undo.length - 1]), setUndo(undo.slice(0, -1)), setMiss(undefined))}
            >
              Undo
            </button>
          </>
        ) : (
          <button type="button" className="btn ghost" onClick={toRings}>
            Back
          </button>
        )}
        <button
          type="button"
          className="btn"
          disabled={stage === 'rings' ? !readable : order.length !== n}
          onClick={stage === 'rings' ? () => (setMiss(undefined), setStage('label')) : save}
        >
          {go}
        </button>
        {short && (
          <p className="note under">
            A full kit has {kit - 2} samples. {stage === 'rings' ? 'Tap the liquid in any tube with no ring.' : 'Tap Back to ring a tube that has none.'}
          </p>
        )}
        {/* Down here, not above the photo, so a message never moves the photo under the finger. */}
        <p className="note under miss" role="status">
          {miss && missNote(miss, stage, zoomed)}
        </p>
      </footer>
    </div>
  )
}
