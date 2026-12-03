import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { assays } from './assays'
import type { Step } from './assays/assay'
import { Photo } from './Photo'
import { Result, STAYS_HERE } from './Result'
import { attempt, useAlarm } from './alarm'
import { currentStep, withStep, type Run } from './run'
import { getRun, NewerRun, onAlarmStopped, setStepDone, startTimer, stopAlarm } from './store'
import { fromServer, syncOn } from './sync'
import { alarms, clock, howLong, LOUD_MS, nextZero, remainingMs, sessionClock } from './timer'
import { Action, Bar, useArmed } from './ui'
import { useOnRunsChange, useOnVisible } from './visible'

const KEEP = 'Stay here, sound on. It rings at 0:00.'
const TAP = 'Tap here so the timer can ring.'
const SET = "Set your phone's alarm too."

export function Guide({ id }: { id: string }) {
  const [saved, setRun] = useState<Run | null>()
  // Alarms stopped on this page: stopped here at once, whatever their save does. One whose save failed shows again
  // only once the page is reloaded.
  const [hushed, setHushed] = useState<string[]>([])
  const run = saved && hushed.reduce((r, step) => withStep(r, step, { alarm: 'stopped' }), saved)
  const [failed, setFailed] = useState(false)
  // Saved by a newer version of the app (another tab updated): only Reload, offered above, can open it.
  const [newer, setNewer] = useState(false)
  const [time] = useState(sessionClock)
  const [now, setNow] = useState(time.now)
  const fail = useCallback((e: unknown) => (e instanceof NewerRun ? setNewer(true) : setFailed(true)), [])
  const load = useCallback(() => void getRun(id).then((r) => setRun(r ?? null), fail), [id, fail])
  useEffect(load, [load])
  // An alarm of this run stopped in another tab stops here too, in view or not.
  useEffect(() => onAlarmStopped(id, load), [id, load])
  useOnVisible(
    useCallback(() => {
      time.resync()
      setNow(time.now())
      load()
    }, [time, load]),
  )
  useOnRunsChange(load)
  const readOnly = useReadOnly(saved)

  const assay = run && assays[run.assay]
  // The oldest alarm due shows on whatever screen of the run is up, as the warm-up runs on while the grower does the
  // next steps; out loud for LOUD_MS after its zero. A run this app can't show rings for nothing.
  const { running, due } = run && assay && !newer ? alarms(run, assay, now) : { running: [], due: [] }
  const ringing = due[0]
  const loud = !!ringing && now - ringing.end < LOUD_MS
  // While any timer runs, its alarm set or not, or an alarm shows, the time each second, and at the next zero too: a
  // page out of view gets its repeating timers once a minute at most, but a single one on time.
  const next = run && assay && !newer ? nextZero(run, assay, now) : Infinity
  const ticking = next < Infinity || due.length > 0
  useEffect(() => {
    if (!ticking) return
    const tick = () => setNow(time.now())
    tick()
    const each = setInterval(tick, 1000)
    const zero = next < Infinity ? setTimeout(tick, next - time.now()) : undefined
    return () => (clearInterval(each), clearTimeout(zero))
  }, [time, ticking, next])
  const alarm = useAlarm(running.length > 0, loud)
  // Each screen opens at its top. Left where the last one was scrolled to, a result opened from a tall photo
  // started halfway down, its headline out of view and its last tubes under the actions.
  const screen = run && assay && (run.read ? 'result' : currentStep(run, assay))
  useLayoutEffect(() => {
    scrollTo(0, 0)
  }, [screen])
  if (newer || !run || !assay) {
    const missing = run === null || failed || (run && !assay)
    return (
      <div className="screen">
        <Bar />
        <main className="body">{(newer || missing) && <p className="alert">{newer ? 'Reload to open this run.' : 'Run not found.'}</p>}</main>
      </div>
    )
  }

  // Each tap writes only its own change, then shows the run as stored, which may include another tab's progress.
  // A write from a screen another tab has moved on from is refused, and the run as it is now shows instead.
  const act = async (write: () => Promise<unknown>) => {
    try {
      await write()
      setRun((await getRun(id)) ?? null)
      setFailed(false)
    } catch (e) {
      fail(e)
    }
  }
  const i = currentStep(run, assay)
  const prev = assay.steps[(i === -1 ? assay.steps.length : i) - 1]
  // `leaving` runs first, on the tap itself: the Photo screen stops reading a photo there, before the step is saved.
  const back = (leaving?: () => void) =>
    prev && (
      <Action ghost onClick={() => (leaving?.(), act(() => setStepDone(run, prev.id, false)))}>
        Back
      </Action>
    )
  const error = failed && <p className="alert">Couldn't save. Try again.</p>

  // A run from another phone changed here (retaken, say): the result says so itself; the photo and the steps here.
  const below = syncOn ? (
    <>
      {run.backup?.pulled && <p className="note">{STAYS_HERE}</p>}
      {error}
    </>
  ) : (
    error
  )
  const step = assay.steps[i]
  const at = step && run.steps[step.id]
  // A stopped alarm's timer is done, whatever the clock says.
  const left = !step?.timerMin || at?.alarm === 'stopped' ? 0 : at?.timerStartedAt === undefined ? step.timerMin * 60_000 : remainingMs(at.timerStartedAt, step.timerMin, now)
  // One line, so every step still fits, and never a ring the page can't make. On every screen of the run while a timer
  // runs, what the grower must do so it rings (`need` in alarm.ts): a tap while one may let the sound play, else their
  // phone's alarm, if the sound isn't playing or the screen isn't held on. Else, under a step's own running timer,
  // that it rings, with the phone's sound on, as a phone on silent can mute it; or, for a timer the app before alarms
  // started, which never rings, the phone's alarm.
  const counting = !!at && at.timerStartedAt !== undefined && left > 0
  const must = running.length > 0 && alarm.need !== 'keep' && (alarm.need === 'tap' ? TAP : SET)
  const line = must || (counting && (at.alarm === 'set' ? KEEP : SET))
  const note =
    line === TAP ? (
      <button type="button" className="link tap" onClick={alarm.unlock}>
        {TAP}
      </button>
    ) : (
      line && <p className="note">{line}</p>
    )

  return (
    <>
      {syncOn && readOnly ? (
        // A run read on another phone, pulled from the server, opens read only: its result, or while that phone
        // retakes the photo, one line. Changed here since, it is this phone's copy, and opens as any other run.
        run.read ? (
          <Result run={run} assay={assay} act={act} note={note} error={error} readOnly />
        ) : (
          <div className="screen">
            <Bar field={run.field} />
            <main className="body">
              <p className="lead">Being retaken on another phone</p>
            </main>
          </div>
        )
      ) : run.read ? (
        <Result run={run} assay={assay} act={act} note={note} error={error} />
      ) : i === -1 ? (
        <Photo key={run.photoKey} run={run} assay={assay} act={act} back={back} note={note} error={below} />
      ) : (
        <div className="screen guide">
          <Bar field={run.field} step={`Step ${i + 1} of ${assay.steps.length}`} />
          <StepView
            key={step.id}
            step={step}
            started={at?.timerStartedAt !== undefined}
            left={left}
            note={note}
            onStart={() => (alarm.unlock(), act(() => startTimer(run, step.id, time.now())))}
            onDone={() => act(() => setStepDone(run, step.id, true))}
            back={back()}
            error={below}
          />
        </div>
      )}
      {ringing && (
        <Alarm
          key={ringing.step.id}
          step={ringing.step}
          ago={loud ? undefined : howLong(now - ringing.end)}
          // The tap lets the sound play too, so an alarm due after this one is heard after a reload.
          onStop={() => (alarm.unlock(), setHushed((h) => [...h, ringing.step.id]), act(() => stopAlarm(run, ringing.step.id)))}
        />
      )}
    </>
  )
}

/**
 * A timer's alarm, a modal dialog over the run: nothing behind it takes a tap or a key until it is stopped. Stop
 * takes a tap a second after it shows (useArmed), so a double tap stops only the first, then has focus. Once it
 * goes, the heading of the screen behind has focus. `ago`: how long since its zero, once it no longer rings out loud.
 */
function Alarm({ step, ago, onStop }: { step: Step; ago?: string; onStop: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const stop = useRef<HTMLButtonElement>(null)
  const armed = useArmed()
  // Escape, or Back on Android, can close it with the alarm still on: then it opens again at once.
  const open = () => attempt(() => dialog.current?.open || dialog.current?.showModal())
  useLayoutEffect(open, [])
  useEffect(() => {
    if (armed) stop.current?.focus()
  }, [armed])
  // Gone, it leaves focus nowhere, and WebKit's Tab then goes nowhere either; unless the next alarm took it already.
  useEffect(
    () => () => {
      const heading = document.querySelector<HTMLElement>('.screen h1')
      if (!heading || (document.activeElement && document.activeElement !== document.body)) return
      heading.tabIndex = -1
      heading.focus({ preventScroll: true })
    },
    [],
  )
  return (
    <dialog ref={dialog} className="alarm" aria-label="Time's up" onCancel={(e) => e.preventDefault()} onClose={open}>
      <p className="up">Time's up</p>
      <p className="what">{step.title}</p>
      {ago && <p className="ago">Ran out {ago} ago.</p>}
      <button ref={stop} type="button" className="btn" disabled={!armed} data-arming={armed ? undefined : ''} onClick={onStop}>
        Stop alarm
      </button>
    </dialog>
  )
}

interface StepProps {
  step: Step
  /** Whether its timer has started, and the time left on it. */
  started: boolean
  left: number
  /** Under the step's own timer, what keeps it ringing; on any step, what the grower must do so a timer rings (Guide). */
  note: ReactNode
  onStart: () => void
  onDone: () => void
  back: ReactNode
  error: ReactNode
}

/** One step. A timed step starts with Start timer; after that, and on every other step, the one action is Done. */
function StepView({ step, started, left, note, onStart, onDone, back, error }: StepProps) {
  const [body, setBody] = useState<HTMLElement | null>(null)
  const scrolls = useOverflows(body)
  const title = useId()

  // A step taller than the screen scrolls above the actions. Keys scroll it only once it has focus, so then Tab
  // stops on it, named by the step's title.
  return (
    <>
      <main className="body" ref={setBody} tabIndex={scrolls ? 0 : undefined} aria-labelledby={title}>
        {step.image && <img className="picture" src={step.image.src} alt={step.image.alt} />}
        <h1 id={title}>{step.title}</h1>
        <p className="lead">{step.body}</p>
        {step.timerMin !== undefined && (
          <p className={left === 0 ? 'timer up' : 'timer'} role="timer">
            {left === 0 ? "Time's up" : clock(left)}
          </p>
        )}
        {note}
        {error}
      </main>
      <footer className="actions">
        {back}
        {step.timerMin !== undefined && !started ? (
          <Action key="start" onClick={onStart}>
            Start timer
          </Action>
        ) : (
          <Action key="done" onClick={onDone}>
            Done
          </Action>
        )}
      </footer>
    </>
  )
}

/** Whether `el`'s content is taller than it, kept up to date as it or anything in it changes size. */
function useOverflows(el: HTMLElement | null) {
  const [overflows, setOverflows] = useState(false)
  useLayoutEffect(() => {
    if (!el) return
    const check = () => setOverflows(el.scrollHeight > el.clientHeight)
    const sizes = new ResizeObserver(check)
    sizes.observe(el)
    for (const child of el.children) sizes.observe(child)
    return () => sizes.disconnect()
  }) // after every render, which can change what is inside
  return overflows
}

/**
 * With sync on, whether `run` opens read only: pulled from another phone and still the server's copy. Read only
 * too until that is worked out. With sync off, never, and the bundler drops the rest.
 */
const useReadOnly = syncOn ? useFromServer : (_: Run | null | undefined) => false
function useFromServer(run: Run | null | undefined) {
  const [known, setKnown] = useState<{ run: Run; serverCopy: boolean }>()
  const pulled = !!run?.backup?.pulled
  useEffect(() => {
    if (!pulled || !run) return
    let live = true
    void fromServer(run).then((serverCopy) => live && setKnown({ run, serverCopy }))
    return () => {
      live = false
    }
  }, [pulled, run])
  return pulled && (known?.run !== run || known.serverCopy)
}
