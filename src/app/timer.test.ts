import { describe, expect, it } from 'vitest'
import { sclerotinia } from './assays/sclerotinia'
import { newRun, withStep } from './run'
import { clock, OPENED_LATE_MS, remainingMs, sessionClock, timers } from './timer'

const MIN = 60_000

describe('step timer', () => {
  const start = 1_700_000_000_000

  it('has the full time at the start and counts down', () => {
    expect(remainingMs(start, 20, start)).toBe(20 * MIN)
    expect(remainingMs(start, 20, start + 5 * MIN)).toBe(15 * MIN)
  })

  it('works out the time left from the stored start alone, as after a reload', () => {
    expect(remainingMs(start, 30, start + 29 * MIN + 30_000)).toBe(30_000)
  })

  it('stops at zero', () => {
    expect(remainingMs(start, 5, start + 5 * MIN)).toBe(0)
    expect(remainingMs(start, 5, start + 60 * MIN)).toBe(0)
  })

  it('never shows more than the full time if the phone clock moved back', () => {
    expect(remainingMs(start, 5, start - 10 * MIN)).toBe(5 * MIN)
  })

  it('shows minutes and seconds, rounded up', () => {
    expect(clock(20 * MIN)).toBe('20:00')
    expect(clock(15 * MIN - 1)).toBe('15:00')
    expect(clock(61_000)).toBe('1:01')
    expect(clock(1)).toBe('0:01')
    expect(clock(0)).toBe('0:00')
  })
})

describe('the guide clock', () => {
  const fake = () => {
    const t = { wall: 1_700_000_000_000, mono: 500 }
    return { t, c: sessionClock(() => t.wall, () => t.mono) }
  }

  it('ignores a change to the phone clock while the guide is open', () => {
    const { t, c } = fake()
    const start = c.now()
    t.mono += 60_000
    t.wall += 60 * MIN // the clock is moved an hour forward
    expect(remainingMs(start, 20, c.now())).toBe(19 * MIN)
    t.wall -= 3 * 60 * MIN // and then back
    expect(remainingMs(start, 20, c.now())).toBe(19 * MIN)
  })

  it('takes the wall clock again on resync, for time the phone slept through', () => {
    const { t, c } = fake()
    const start = c.now()
    t.wall += 10 * MIN // asleep: the wall clock moved, the monotonic clock didn't
    expect(remainingMs(start, 20, c.now())).toBe(20 * MIN)
    c.resync()
    expect(remainingMs(start, 20, c.now())).toBe(10 * MIN)
  })
})

describe('which timers run and which ring, from the saved run and the time alone', () => {
  const opened = 1_700_000_000_000
  const since = opened - OPENED_LATE_MS
  const fresh = newRun(sclerotinia, { field: 'F', notes: '' }, opened - 60 * MIN, 'id')
  /** The run with the warm-up (20 min) and the oil step (30 min) started at these times, and these alarms stopped. */
  const started = (preheat: number, oil?: number, stopped: string[] = []) => {
    let run = withStep(fresh, 'preheat', { timerStartedAt: preheat, alarmStopped: stopped.includes('preheat') || undefined })
    if (oil !== undefined) run = withStep(run, 'oil', { timerStartedAt: oil, alarmStopped: stopped.includes('oil') || undefined })
    return run
  }
  const ids = (ts: { step: { id: string } }[]) => ts.map((t) => t.step.id)

  it('runs a timer until its zero, and from that moment it is due, not a moment before', () => {
    const run = started(opened)
    expect(ids(timers(run, sclerotinia, opened + 20 * MIN - 1, since).running)).toEqual(['preheat'])
    expect(ids(timers(run, sclerotinia, opened + 20 * MIN - 1, since).due)).toEqual([])
    expect(ids(timers(run, sclerotinia, opened + 20 * MIN, since).running)).toEqual([])
    expect(ids(timers(run, sclerotinia, opened + 20 * MIN, since).due)).toEqual(['preheat'])
  })

  it('keeps a timer due until it is stopped, however long ago its zero was, if that was after the run was opened', () => {
    const run = started(opened)
    expect(ids(timers(run, sclerotinia, opened + 5 * 60 * MIN, since).due)).toEqual(['preheat'])
    expect(ids(timers(started(opened, undefined, ['preheat']), sclerotinia, opened + 21 * MIN, since).due)).toEqual([])
  })

  it('queues timers that ran out close together, oldest first, and the next is due once the first is stopped', () => {
    const run = started(opened, opened - 10 * MIN + 30_000)
    const at = opened + 23 * MIN
    expect(ids(timers(run, sclerotinia, at, since).due)).toEqual(['preheat', 'oil'])
    expect(ids(timers(started(opened, opened - 10 * MIN + 30_000, ['preheat']), sclerotinia, at, since).due)).toEqual(['oil'])
  })

  it('rings for a timer that ran out just before the run was opened, as on a reload, but never one from longer before', () => {
    expect(ids(timers(started(opened - 20 * MIN - MIN), sclerotinia, opened, since).due)).toEqual(['preheat'])
    expect(ids(timers(started(opened - 20 * MIN - OPENED_LATE_MS - 1), sclerotinia, opened, since).due)).toEqual([])
    expect(ids(timers(started(opened - 3 * 60 * MIN), sclerotinia, opened, since).due)).toEqual([])
  })

  it('runs no timer not started, and a timer whose start the phone clock moved back past runs on, never due', () => {
    expect(timers(fresh, sclerotinia, opened, since)).toEqual({ running: [], due: [] })
    const run = started(opened)
    expect(ids(timers(run, sclerotinia, opened - 60 * MIN, since).running)).toEqual(['preheat'])
    expect(ids(timers(run, sclerotinia, opened - 60 * MIN, since).due)).toEqual([])
  })
})
