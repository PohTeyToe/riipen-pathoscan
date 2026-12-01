import { useCallback, useEffect, useId, useLayoutEffect, useState, type ReactNode } from 'react'
import { assays } from './assays'
import type { Step } from './assays/assay'
import { Photo } from './Photo'
import { Result } from './Result'
import { currentStep, type Run } from './run'
import { getRun, NewerRun, setStepDone, startTimer } from './store'
import { clock, remainingMs, sessionClock, type SessionClock } from './timer'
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

  if (run.read) return <Result run={run} assay={assay} act={act} error={error} />
  if (i === -1) return <Photo key={run.photoKey} run={run} assay={assay} act={act} back={back} error={error} />
  const step = assay.steps[i]

  return (
    <div className="screen guide">
      <Bar field={run.field} step={`Step ${i + 1} of ${assay.steps.length}`} />
      <StepView
        key={step.id}
        step={step}
        startedAt={run.steps[step.id]?.timerStartedAt}
        time={time}
        onStart={() => act(() => startTimer(run, step.id, time.now()))}
        onDone={() => act(() => setStepDone(run, step.id, true))}
        back={back()}
        error={error}
      />
    </div>
  )
}

interface StepProps {
  step: Step
  startedAt?: number
  time: SessionClock
  onStart: () => void
  onDone: () => void
  back: ReactNode
  error: ReactNode
}

/** One step. A timed step starts with Start timer; after that, and on every other step, the one action is Done. */
function StepView({ step, startedAt, time, onStart, onDone, back, error }: StepProps) {
  const now = useNow(time, step.timerMin !== undefined && startedAt !== undefined)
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
            <p className="note">Set your phone's alarm too.</p>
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

/** The session clock's time, refreshed every second while `ticking`. */
function useNow(time: SessionClock, ticking: boolean) {
  const [now, setNow] = useState(time.now)
  useEffect(() => {
    if (!ticking) return
    setNow(time.now())
    const t = setInterval(() => setNow(time.now()), 1000)
    return () => clearInterval(t)
  }, [time, ticking])
  return now
}
