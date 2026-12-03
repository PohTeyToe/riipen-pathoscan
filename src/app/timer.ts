// A step timer is only its start time, stored in the run, so a reload or a killed tab loses nothing.

import type { Assay, Step } from './assays/assay'
import type { Run } from './run'

/** Milliseconds left on a timer of `minutes` that started at `startedAt`. Elapsed time is clamped to >= 0, so a clock that moved back shows the full time, never more. */
export function remainingMs(startedAt: number, minutes: number, now: number): number {
  const elapsed = Math.max(0, now - startedAt)
  return Math.max(0, minutes * 60_000 - elapsed)
}

/** An alarm rings out loud only this long after its timer's zero; after that its panel shows alone. */
export const LOUD_MS = 30 * 60_000

/**
 * The run's alarms set at `now`, from the saved run alone: each with its step and its timer's zero, `running` until
 * that zero, then `due`, oldest first, however long ago, until the grower stops it. The app before alarms set none.
 */
export function alarms(run: Run, assay: Assay, now: number) {
  const set = assay.steps.flatMap((step): { step: Step; end: number }[] => {
    const at = run.steps[step.id]
    return step.timerMin === undefined || at?.timerStartedAt === undefined || at.alarm !== 'set' ? [] : [{ step, end: at.timerStartedAt + step.timerMin * 60_000 }]
  })
  return { running: set.filter((t) => t.end > now), due: set.filter((t) => t.end <= now).sort((a, b) => a.end - b.end) }
}

/** The next zero of any timer the run has running, its alarm set or not: Infinity once none runs. */
export function nextZero(run: Run, assay: Assay, now: number) {
  const ends = assay.steps.flatMap((step) => {
    const at = run.steps[step.id]?.timerStartedAt
    return step.timerMin === undefined || at === undefined ? [] : [at + step.timerMin * 60_000]
  })
  return Math.min(...ends.filter((end) => end > now))
}

/** "19:05". Rounds up, so a running timer shows 0:00 only once it is done. */
export function clock(ms: number): string {
  const s = Math.ceil(ms / 1000)
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

/** "30 minutes", "1 hour", "2 days": how long `ms` is, rounded down, in its largest whole unit. */
export function howLong(ms: number): string {
  const [n, unit] = ms < 3_600_000 ? [Math.floor(ms / 60_000), 'minute'] : ms < 86_400_000 ? [Math.floor(ms / 3_600_000), 'hour'] : [Math.floor(ms / 86_400_000), 'day']
  return `${n} ${unit}${n === 1 ? '' : 's'}`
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
