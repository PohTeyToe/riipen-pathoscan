import { useCallback, useEffect, useId, useLayoutEffect, useState, type ReactNode } from 'react'
import { assays } from './assays'
import type { Step } from './assays/assay'
import { Photo } from './Photo'
import { Result } from './Result'
import { onStartTap, ring, useAlarm } from './alarm'
import { currentStep, withStep, type Run } from './run'
import { getRun, NewerRun, setStepDone, startTimer, stopAlarm } from './store'
import { clock, remainingMs, RING_LATE_MS, ringsAt, sessionClock, type SessionClock } from './timer'
import { Action, Bar } from './ui'
import { useOnVisible } from './visible'

export function Guide({ id }: { id: string }) {
  const [run, setRun] = useState<Run | null>()
  const [failed, setFailed] = useState(false)
  // Saved by a newer version of the app (another tab updated): only Reload, offered above, can open it.
  const [newer, setNewer] = useState(false)
  const [time] = useState(sessionClock)
  const fail = useCallback((e: unknown) => (e instanceof NewerRun ? setNewer(true) : setFailed(true)), [])
  const load = useCallback(() => void getRun(id).then((r) => setRun(r ?? null), fail), [id, fail])
  useEffect(load, [load])
  useOnVisible(
    useCallback(() => {
      time.resync()
      load()
    }, [time, load]),
  )

  const assay = run && assays[run.assay]
  // Every timer of the run rings at zero on whatever screen of the run is up: the 20-minute warm-up runs on
  // while the grower does the next steps. A timer rings until the grower stops it, then never again.
  const timers = (run && assay?.steps.filter((s) => s.timerMin !== undefined && run.steps[s.id]?.timerStartedAt !== undefined)) || []
  const end = (s: Step) => run!.steps[s.id]!.timerStartedAt! + s.timerMin! * 60_000
  const [ringing, setRinging] = useState<Step>()
  // Until each can no longer start to ring, the guide keeps time, the screen on and the sound ready.
  const waiting = timers.filter((s) => !run!.steps[s.id]!.alarmStopped && end(s) + RING_LATE_MS > time.now())
  const now = useNow(time, waiting.length > 0, Math.min(...waiting.map(end)))
  const due = !ringing && timers.find((s) => ringsAt(run!.steps[s.id]!.timerStartedAt, s.timerMin!, now, run!.steps[s.id]!.alarmStopped))
  if (due) setRinging(due)
  useEffect(() => {
    if (ringing) return ring(ringing.title)
  }, [ringing])
  const alarm = useAlarm(waiting.length > 0 || !!ringing)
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
    setRinging(undefined)
    setRun(withStep(run, step.id, { alarmStopped: true }))
    void act(() => stopAlarm(run, step.id))
  }
  const step = assay.steps[i]

  return (
    <>
      {run.read ? (
        <Result run={run} assay={assay} act={act} error={error} />
      ) : i === -1 ? (
        <Photo key={run.photoKey} run={run} assay={assay} act={act} back={back} error={error} />
      ) : (
        <div className="screen guide">
          <Bar field={run.field} step={`Step ${i + 1} of ${assay.steps.length}`} />
          <StepView
            key={step.id}
            step={step}
            startedAt={run.steps[step.id]?.timerStartedAt}
            now={now}
            alarm={alarm}
            onStart={() => (onStartTap(), act(() => startTimer(run, step.id, time.now())))}
            onDone={() => act(() => setStepDone(run, step.id, true))}
            back={back()}
            error={error}
          />
        </div>
      )}
      {ringing && <Alarm step={ringing} onStop={() => stop(ringing)} />}
    </>
  )
}

/** A timer's alarm, over whatever screen of the run is up. A tap anywhere on it stops it. */
function Alarm({ step, onStop }: { step: Step; onStop: () => void }) {
  return (
    <button type="button" className="alarm" autoFocus onClick={onStop}>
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
  alarm: { sound: boolean; awake: boolean }
  onStart: () => void
  onDone: () => void
  back: ReactNode
  error: ReactNode
}

/**
 * One step. A timed step starts with Start timer; after that, and on every other step, the one action is Done.
 * Under a timer that hasn't run out, what the grower does so it rings: keep the app open, or, where it can't play
 * until a tap (after a reload), tap; where the app can't keep the phone from locking, set the phone's alarm too.
 */
function StepView({ step, startedAt, now, alarm, onStart, onDone, back, error }: StepProps) {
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
          <>
            <p className={left === 0 ? 'timer up' : 'timer'} role="timer">
              {left === 0 ? "Time's up" : clock(left)}
            </p>
            {left > 0 && (
              <p className="note">
                {!alarm.awake ? "Set your phone's alarm too." : startedAt !== undefined && !alarm.sound ? 'Tap the screen so it can ring.' : 'Keep the app open. It rings at 0:00.'}
              </p>
            )}
          </>
        )}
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

/**
 * The session clock's time, refreshed every second while `ticking`, and at `next` too: a page out of view gets
 * its repeating timers once a minute at most, but a single one on time.
 */
function useNow(time: SessionClock, ticking: boolean, next: number) {
  const [now, setNow] = useState(time.now)
  useEffect(() => {
    if (!ticking) return
    setNow(time.now())
    const t = setInterval(() => setNow(time.now()), 1000)
    return () => clearInterval(t)
  }, [time, ticking])
  useEffect(() => {
    const wait = next - time.now()
    if (!ticking || !(wait > 0) || wait === Infinity) return
    const t = setTimeout(() => setNow(time.now()), wait)
    return () => clearTimeout(t)
  }, [time, ticking, next])
  return now
}
