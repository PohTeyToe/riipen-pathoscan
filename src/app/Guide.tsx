import { useCallback, useEffect, useId, useLayoutEffect, useState, type ReactNode } from 'react'
import { assays } from './assays'
import type { Step } from './assays/assay'
import { Photo } from './Photo'
import { Result } from './Result'
import { useAlarm } from './alarm'
import { currentStep, withStep, type Run } from './run'
import { getRun, NewerRun, setStepDone, startTimer, stopAlarm } from './store'
import { clock, OPENED_LATE_MS, remainingMs, sessionClock, timers } from './timer'
import { Action, Bar, useArmed } from './ui'
import { useOnVisible } from './visible'

export function Guide({ id }: { id: string }) {
  const [run, setRun] = useState<Run | null>()
  const [failed, setFailed] = useState(false)
  // Saved by a newer version of the app (another tab updated): only Reload, offered above, can open it.
  const [newer, setNewer] = useState(false)
  const [time] = useState(sessionClock)
  const [now, setNow] = useState(time.now)
  // When the run was opened, less a moment for a reload: a timer that ran out before that never rings.
  const [since] = useState(() => time.now() - OPENED_LATE_MS)
  const fail = useCallback((e: unknown) => (e instanceof NewerRun ? setNewer(true) : setFailed(true)), [])
  const load = useCallback(() => void getRun(id).then((r) => setRun(r ?? null), fail), [id, fail])
  useEffect(load, [load])
  useOnVisible(
    useCallback(() => {
      time.resync()
      setNow(time.now())
      load()
    }, [time, load]),
  )

  const assay = run && assays[run.assay]
  // Every timer of the run rings at zero on whatever screen of the run is up: the 20-minute warm-up runs on
  // while the grower does the next steps. Which one rings comes from the saved run and the time alone: the
  // oldest due (timers), until Stop stores it stopped. A run this app can't show rings for nothing.
  const { running, due } = run && assay && !newer ? timers(run, assay, now, since) : { running: [], due: [] }
  const ringing = due[0]?.step
  // While a timer runs, the time each second, and at its zero too: a page out of view gets its repeating timers
  // once a minute at most, but a single one on time.
  const next = Math.min(...running.map((t) => t.end))
  useEffect(() => {
    if (next === Infinity) return
    const tick = () => setNow(time.now())
    tick()
    const each = setInterval(tick, 1000)
    const zero = setTimeout(tick, next - time.now())
    return () => (clearInterval(each), clearTimeout(zero))
  }, [time, next])
  const alarm = useAlarm(running.length > 0, ringing?.title)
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
  // Stopped at once on screen; stored so a reload, another screen or another tab never rings it again.
  const stop = (step: Step) => {
    setRun(withStep(run, step.id, { alarmStopped: true }))
    void act(() => stopAlarm(run, step.id))
  }
  const step = assay.steps[i]
  // What the grower does so a timer rings, under the step's own timer, yet to start or running. A reload or the
  // background can stop the sound on any screen, so the tap it then needs is asked for on every screen of the run
  // while a timer runs; the rest is said once, under the timer, so a step that fits the screen still fits.
  const own = step?.timerMin !== undefined && (run.steps[step.id]?.timerStartedAt === undefined || running.some((t) => t.step === step))
  const says =
    running.length > 0 && !alarm.sound
      ? 'Tap here so the timer can ring.'
      : own && (alarm.awake ? 'Stay on this run. It rings at 0:00.' : "Set your phone's alarm too.")
  const note = says && <p className="note">{says}</p>

  return (
    <>
      {run.read ? (
        <Result run={run} assay={assay} act={act} note={note} error={error} />
      ) : i === -1 ? (
        <Photo key={run.photoKey} run={run} assay={assay} act={act} back={back} note={note} error={error} />
      ) : (
        <div className="screen guide">
          <Bar field={run.field} step={`Step ${i + 1} of ${assay.steps.length}`} />
          <StepView
            key={step.id}
            step={step}
            startedAt={run.steps[step.id]?.timerStartedAt}
            now={now}
            note={note}
            onStart={() => (alarm.startTap(), act(() => startTimer(run, step.id, time.now())))}
            onDone={() => act(() => setStepDone(run, step.id, true))}
            back={back()}
            error={error}
          />
        </div>
      )}
      {ringing && <Alarm key={ringing.id} step={ringing} onStop={() => stop(ringing)} />}
    </>
  )
}

/**
 * A timer's alarm, over whatever screen of the run is up. A tap anywhere on it stops it, once it has been in view
 * a second (useArmed): the next alarm due shows the moment one is stopped, and a double tap stops only the first.
 */
function Alarm({ step, onStop }: { step: Step; onStop: () => void }) {
  const armed = useArmed()
  return (
    <button type="button" className="alarm" autoFocus data-arming={armed ? undefined : ''} onClick={armed ? onStop : undefined}>
      <span className="up">Time's up</span>
      <span className="what">{step.title}</span>
      <span className="btn">Stop alarm</span>
    </button>
  )
}

interface StepProps {
  step: Step
  startedAt?: number
  now: number
  /** Under the step's own timer, what keeps it ringing; on any step, what the grower must do so a timer rings (Guide). */
  note: ReactNode
  onStart: () => void
  onDone: () => void
  back: ReactNode
  error: ReactNode
}

/** One step. A timed step starts with Start timer; after that, and on every other step, the one action is Done. */
function StepView({ step, startedAt, now, note, onStart, onDone, back, error }: StepProps) {
  const left = step.timerMin === undefined ? 0 : startedAt === undefined ? step.timerMin * 60_000 : remainingMs(startedAt, step.timerMin, now)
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
        {step.timerMin !== undefined && startedAt === undefined ? (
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
