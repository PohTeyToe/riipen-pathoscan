import { useCallback, useEffect, useState, type ReactNode } from 'react'
import type { Assay } from './assays/assay'
import { exportRun } from './csv'
import { LABELS } from './reader'
import { asksRetake, finalCalls, heldReason, outcomeLabel, saysRetake, tapsDecided, type Run, type Tap } from './run'
import { Shot } from './Shot'
import { getPhoto, getRun, retakePhoto, setTap } from './store'
import { fetchPhoto, syncOn, type PhotoTrouble } from './sync'
import { Action, Bar } from './ui'
import { useOnRunsChange } from './visible'

const MARK = { pos: '+', neg: '−', held: '?' }

/** How many of the positives came from the grower's taps: "1 of the 2 positives is your call." */
export const yourCalls = (tapped: number, positives: number) =>
  `${tapped} of the ${positives} positives ${tapped === 1 ? 'is your call' : 'are your calls'}.`

/** On a run from another phone changed here, which is this phone's copy now: its result, guide or photo step. */
export const STAYS_HERE = "Changes to this run stay on this phone. They aren't backed up."

/** In place of the advice on a run no spray rule covers: its test has none, or the run is short of the rule's samples. */
export const noAdvice = (assay: Assay) =>
  assay.rule
    ? `The spray rule needs all ${assay.rule.samples} samples, so this run gets no spray advice.`
    : 'This test has no spray rule in the app, so this run gets no spray advice.'

interface Props {
  run: Run
  assay: Assay
  act: (write: () => Promise<unknown>) => Promise<void>
  /** What the grower must do so a running timer rings, if anything (Guide). */
  note?: ReactNode
  error: ReactNode
  /** A run read on another phone, still the server's copy: the calls shown as text, no taps, no Retake. */
  readOnly?: boolean
}

/** Drawn from the stored run only. The reader doesn't run again. */
export function Result({ run, assay, act, note, error, readOnly: pulled }: Props) {
  // Only sync pulls runs from another phone: with it off, the bundler drops what is for them.
  const readOnly = syncOn && !!pulled
  const photo = useShownPhoto(run)
  const read = run.read!
  const roles = run.roles!
  const samples = roles.flatMap((r, i) => (r === 'sample' ? [i] : []))
  const failed = run.outcome === 'failed'
  const positives = (run.readerPositives ?? 0) + (run.tappedPositives ?? 0)
  const calls = finalCalls(run)
  // Every write and the export name the take on show. A stale tab's is refused; the refresh shows the run now.
  const tap = (i: number, t: Tap) => act(() => setTap(run, i, run.taps[i] === t ? null : t))
  const exportNow = () =>
    act(async () => {
      const now = await getRun(run.id)
      if (now?.read && now.take === run.take) await exportRun(now)
    })

  return (
    <div className="screen result">
      <Bar field={run.field} />
      <main className="body">
        <div className="summary">
          {failed ? (
            <>
              <h1>{outcomeLabel(run)}</h1>
              {/* The reader's own reason, which says what to do: retake the photo, check the controls, or rerun. */}
              {(read.flags.length ? read.flags : ["The controls didn't separate. Rerun with fresh reagents."]).map((f) => (
                <p key={f} className="lead">
                  {f}
                </p>
              ))}
            </>
          ) : (
            <>
              <h1 className="count">
                {positives} of {samples.length} positive
              </h1>
              <p className="lead">
                {!run.rule
                  ? noAdvice(assay)
                  : run.outcome === 'treat'
                    ? assay.rule?.treat
                    : run.outcome === 'dont-treat'
                      ? assay.rule?.dontTreat
                      : readOnly
                        ? 'The held tubes are not called yet.'
                        : 'Call the held tubes below.'}
              </p>
              {!run.rule && !run.outcome && <p className="note">{readOnly ? 'The held tubes are not called yet.' : 'Call the held tubes below.'}</p>}
              {tapsDecided(run) && (
                <p className="note">
                  {run.outcome === 'treat' ? yourCalls(run.tappedPositives ?? 0, positives) : 'Your calls decided this.'}
                </p>
              )}
              {read.flags.map((f) => (
                // On a run that was read, a retake is only a way to read the held tubes, which the grower can call
                // instead, so it isn't shown as a warning. A flag about the controls is.
                <p key={f} className={saysRetake(f) ? 'note' : 'alert'}>
                  {f}
                </p>
              ))}
              <p className="note">A guide, not a diagnosis.</p>
            </>
          )}
          {note}
          {/* A run from another phone: the server's copy while unchanged here, this phone's own once changed. */}
          {syncOn && run.backup?.pulled && <p className="note">{readOnly ? 'Changed only on the phone that read it.' : STAYS_HERE}</p>}
          {!readOnly && asksRetake(read) && (
            // Back to the photo step for this run: the guide's progress stays, the photo and its read go.
            <Action ghost onClick={() => act(() => retakePhoto(run))}>
              Retake photo
            </Action>
          )}
        </div>
        {syncOn && photo.trouble && <p className="note">{PHOTO_TROUBLE[photo.trouble]}</p>}
        <Shot src={photo.url} rings={run.regions!.map((region, i) => ({ region, label: LABELS[i] + (roles[i] === 'sample' ? MARK[calls[i]] : ''), tone: calls[i] }))} />
        <div className="calls">
          {failed && <p className="note">Your calls are notes. They don't count.</p>}
          <ol className="tubes">
            {samples.map((i) => (
              <li key={i}>
                <span className="no">{LABELS[i]}</span>
                {read.tubes[i].call === 'held' && readOnly ? (
                  <span className="pick">
                    {heldReason(read, i) && <span className="why">{heldReason(read, i)}</span>}
                    <span>{run.taps[i] ? `Your call: ${run.taps[i] === 'pos' ? 'yellow' : 'pink'}` : 'Held, not called yet'}</span>
                  </span>
                ) : read.tubes[i].call === 'held' ? (
                  <span className="pick">
                    {heldReason(read, i) && <span className="why">{heldReason(read, i)}</span>}
                    {run.taps[i] ? <span>Your call</span> : <span className="ask">Look again: yellow or pink?</span>}
                    <span className="choices">
                      {(['pos', 'neg'] as const).map((t) => (
                        <button key={t} type="button" aria-pressed={run.taps[i] === t} onClick={() => tap(i, t)}>
                          {t === 'pos' ? 'Yellow' : 'Pink'}
                        </button>
                      ))}
                    </span>
                  </span>
                ) : (
                  <span className="call">{read.tubes[i].call === 'pos' ? 'Positive' : 'Negative'}</span>
                )}
              </li>
            ))}
          </ol>
          {error}
        </div>
      </main>
      <footer className="actions">
        <Action ghost onClick={() => void exportNow()}>
          Export
        </Action>
        <Action href="#/">Done</Action>
      </footer>
    </div>
  )
}

/** Why a photo of a run read on another phone isn't here, and that it is tried again. */
const PHOTO_TROUBLE: Record<PhotoTrouble, string> = {
  'not-uploaded': "The phone that read this run hasn't uploaded its photo yet. It will show here once that phone has.",
  offline: "Couldn't download the photo: no signal. It will try again when there is.",
  'signed-out': "Couldn't download the photo: this phone is signed out. It will try again once you sign in.",
  full: "Couldn't keep the photo: this phone's storage is full. It will try again.",
  storage: "Couldn't keep the photo on this phone. It will try again.",
  server: "Couldn't download the photo: the server didn't answer. It will try again.",
}

/** The photo the result shows. With sync off, the one on this phone, as before sync. */
const useShownPhoto = syncOn ? usePhotoOrDownload : (run: Run) => ({ url: usePhoto(run.photoKey), trouble: null })

/** An object URL for the saved photo, freed when the screen closes. */
function usePhoto(key?: string) {
  const [url, setUrl] = useState<string>()
  useEffect(() => {
    if (!key) return
    let live = true
    let made: string | undefined
    getPhoto(key).then((blob) => {
      if (!live || !blob) return
      made = URL.createObjectURL(blob)
      setUrl(made)
    })
    return () => {
      live = false
      if (made) URL.revokeObjectURL(made)
    }
  }, [key])
  return url
}

/**
 * With sync on, usePhoto, except that a run from another phone, changed here or not, may not have its photo here
 * yet: then it is downloaded, and tried again whenever runs change (each pass of sync), and `trouble` says why it
 * isn't here meanwhile. The URL shown is always the photo the run names now, never an earlier one.
 */
function usePhotoOrDownload(run: Run) {
  const key = run.photoKey
  const download = !!run.backup?.pulled
  const [photo, setPhoto] = useState<{ key: string; url: string }>()
  const [trouble, setTrouble] = useState<PhotoTrouble | null>(null)
  const [tries, setTries] = useState(0)
  useOnRunsChange(useCallback(() => setTries((n) => n + 1), []))
  const shown = photo && photo.key === key ? photo.url : undefined
  useEffect(() => {
    if (!key || shown) return
    let live = true
    void (async () => {
      let blob = await getPhoto(key)
      if (!blob && download) {
        const why = await fetchPhoto(run.id, key)
        if (live) setTrouble(why)
        if (!why) blob = await getPhoto(key)
      }
      if (live && blob) setPhoto({ key, url: URL.createObjectURL(blob) })
    })()
    return () => {
      live = false
    }
  }, [run.id, key, shown, download, tries])
  useEffect(() => {
    const url = photo?.url
    if (url) return () => URL.revokeObjectURL(url)
  }, [photo])
  return { url: shown, trouble: shown ? null : trouble }
}
