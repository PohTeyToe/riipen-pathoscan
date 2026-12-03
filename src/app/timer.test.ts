import { describe, expect, it } from 'vitest'
import { sclerotinia } from './assays/sclerotinia'
import { newRun, withStep } from './run'
import { alarms, clock, howLong, LOUD_MS, nextZero, remainingMs, sessionClock } from './timer'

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

describe('which alarms run and which are due, from the saved run and the time alone', () => {
  const start = 1_700_000_000_000
  const fresh = newRun(sclerotinia, { field: 'F', notes: '' }, start - 60 * MIN, 'id')
  /** The run with the warm-up (20 min) and the oil step (30 min) started at these times, their alarms as given. */
  const started = (preheat: number, oil?: number, alarm: Record<string, 'set' | 'stopped' | undefined> = {}) => {
    const set = (step: string) => (step in alarm ? alarm[step] : 'set')
    let run = withStep(fresh, 'preheat', { timerStartedAt: preheat, alarm: set('preheat') })
    if (oil !== undefined) run = withStep(run, 'oil', { timerStartedAt: oil, alarm: set('oil') })
    return run
  }
  const ids = (ts: { step: { id: string } }[]) => ts.map((t) => t.step.id)

  it('runs a timer until its zero, and from that moment it is due, not a moment before', () => {
    const run = started(start)
    expect(ids(alarms(run, sclerotinia, start + 20 * MIN - 1).running)).toEqual(['preheat'])
    expect(ids(alarms(run, sclerotinia, start + 20 * MIN - 1).due)).toEqual([])
    expect(ids(alarms(run, sclerotinia, start + 20 * MIN).running)).toEqual([])
    expect(ids(alarms(run, sclerotinia, start + 20 * MIN).due)).toEqual(['preheat'])
  })

  it('keeps an alarm due until it is stopped, however long ago its zero was', () => {
    expect(ids(alarms(started(start), sclerotinia, start + 3 * 24 * 60 * MIN).due)).toEqual(['preheat'])
    expect(alarms(started(start, undefined, { preheat: 'stopped' }), sclerotinia, start + 21 * MIN)).toEqual({ running: [], due: [] })
  })

  it('queues alarms that came due close together, oldest first, and the next is due once the first is stopped', () => {
    const at = start + 23 * MIN
    expect(ids(alarms(started(start, start - 10 * MIN + 30_000), sclerotinia, at).due)).toEqual(['preheat', 'oil'])
    expect(ids(alarms(started(start, start - 10 * MIN + 30_000, { preheat: 'stopped' }), sclerotinia, at).due)).toEqual(['oil'])
  })

  it('has no alarm for a timer not started, or one saved by the app before alarms, running or run out', () => {
    expect(alarms(fresh, sclerotinia, start)).toEqual({ running: [], due: [] })
    const before = started(start, undefined, { preheat: undefined })
    expect(alarms(before, sclerotinia, start + MIN)).toEqual({ running: [], due: [] })
    expect(alarms(before, sclerotinia, start + 60 * MIN)).toEqual({ running: [], due: [] })
  })

  it("gives the next zero of any running timer, a timer the app before alarms started too, as the guide counts it down by that", () => {
    const before = started(start, start + 5 * MIN, { preheat: undefined })
    expect(nextZero(fresh, sclerotinia, start)).toBe(Infinity)
    expect(nextZero(before, sclerotinia, start + MIN)).toBe(start + 20 * MIN)
    expect(nextZero(before, sclerotinia, start + 20 * MIN)).toBe(start + 35 * MIN)
    expect(nextZero(before, sclerotinia, start + 35 * MIN)).toBe(Infinity)
  })

  it('runs a timer whose start the phone clock moved back past, never due, and one stopped is never running', () => {
    expect(ids(alarms(started(start), sclerotinia, start - 60 * MIN).running)).toEqual(['preheat'])
    expect(ids(alarms(started(start), sclerotinia, start - 60 * MIN).due)).toEqual([])
    expect(alarms(started(start, undefined, { preheat: 'stopped' }), sclerotinia, start - 60 * MIN)).toEqual({ running: [], due: [] })
  })
})

describe('how long ago an alarm came due', () => {
  it('says it in its largest whole unit, rounded down', () => {
    expect(howLong(0)).toBe('0 minutes')
    expect(howLong(MIN)).toBe('1 minute')
    expect(howLong(LOUD_MS)).toBe('30 minutes')
    expect(howLong(60 * MIN - 1)).toBe('59 minutes')
    expect(howLong(60 * MIN)).toBe('1 hour')
    expect(howLong(119 * MIN)).toBe('1 hour')
    expect(howLong(23 * 60 * MIN)).toBe('23 hours')
    expect(howLong(24 * 60 * MIN)).toBe('1 day')
    expect(howLong(50 * 60 * MIN)).toBe('2 days')
  })
})
