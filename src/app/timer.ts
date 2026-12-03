// A step timer is only its start time, stored in the run, so a reload or a killed tab loses nothing.

import type { Assay, Step } from './assays/assay'
import type { Run } from './run'

/** Milliseconds left on a timer of `minutes` that started at `startedAt`. Elapsed time is clamped to >= 0, so a clock that moved back shows the full time, never more. */
export function remainingMs(startedAt: number, minutes: number, now: number): number {
  const elapsed = Math.max(0, now - startedAt)
  return Math.max(0, minutes * 60_000 - elapsed)
}

/**
 * A timer that ran out before its run was opened rings if that was less than this before: a reload, or a phone
 * that reopened the page, a moment late. A run opened later never rings for it.
 */
export const OPENED_LATE_MS = 2 * 60_000

/** A started timer of a run: its step, when it reaches zero, and whether the grower stopped its alarm. */
export interface Timer {
  step: Step
  end: number
  stopped: boolean
}

/**
 * The run's timers at `now`, from the saved run alone: those still counting down (`running`), and those due to
 * ring (`due`), oldest first: at zero, the alarm not stopped, and run out since `since`, when the run was opened
 * less OPENED_LATE_MS. The app rings for the first due one while the run is on screen, and Stop stores it stopped,
 * which leaves the next.
 */
export function timers(run: Run, assay: Assay, now: number, since: number) {
  const started = assay.steps.flatMap((step): Timer[] => {
    const at = run.steps[step.id]
    return step.timerMin === undefined || at?.timerStartedAt === undefined ? [] : [{ step, end: at.timerStartedAt + step.timerMin * 60_000, stopped: !!at.alarmStopped }]
  })
  return {
    running: started.filter((t) => t.end > now),
    due: started.filter((t) => t.end <= now && t.end >= since && !t.stopped).sort((a, b) => a.end - b.end),
  }
}

/** "19:05". Rounds up, so a running timer shows 0:00 only once it is done. */
export function clock(ms: number): string {
  const s = Math.ceil(ms / 1000)
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

/**
 * The time the guide counts against. It reads the wall clock once and then advances with
 * performance.now(), so changing the phone's clock while the guide is open doesn't move a timer.
 * performance.now() can stop while a phone sleeps, so `resync` takes the wall clock again when the
 * page comes back into view. Across a reload or a return from the background only the wall clock
 * exists, and remainingMs clamps for a clock that moved back.
 */
export function sessionClock(wall = () => Date.now(), mono = () => performance.now()) {
  let base = wall()
  let at = mono()
  return {
    now: () => base + (mono() - at),
    resync() {
      base = wall()
      at = mono()
    },
  }
}

export type SessionClock = ReturnType<typeof sessionClock>
