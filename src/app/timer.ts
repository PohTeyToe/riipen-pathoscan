// A step timer is only its start time, stored in the run, so a reload or a killed tab loses nothing.

/** Milliseconds left on a timer of `minutes` that started at `startedAt`. Elapsed time is clamped to >= 0, so a clock that moved back shows the full time, never more. */
export function remainingMs(startedAt: number, minutes: number, now: number): number {
  const elapsed = Math.max(0, now - startedAt)
  return Math.max(0, minutes * 60_000 - elapsed)
}

/**
 * How long after zero a timer can still start to ring: time for a page the phone held back to see it run out,
 * and for a grower back in the app a moment late. Never a run opened later than that.
 */
export const RING_LATE_MS = 2 * 60_000

/**
 * Whether a timer of `minutes` that started at `startedAt` starts to ring at `now`: it has run out, less than
 * RING_LATE_MS ago, and its alarm hasn't been stopped (`stopped`, kept with the run, so a reload doesn't ring it
 * again). Once it rings it rings until stopped, however long that takes (Guide).
 */
export function ringsAt(startedAt: number | undefined, minutes: number, now: number, stopped = false): boolean {
  if (startedAt === undefined || stopped) return false
  const late = now - startedAt - minutes * 60_000
  return late >= 0 && late < RING_LATE_MS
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
