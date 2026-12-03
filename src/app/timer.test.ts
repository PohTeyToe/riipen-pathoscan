import { describe, expect, it } from 'vitest'
import { clock, remainingMs, RING_LATE_MS, ringsAt, sessionClock } from './timer'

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

describe("when a timer's alarm starts to ring", () => {
  const start = 1_700_000_000_000
  const end = start + 20 * MIN

  it('rings once the time is up, not a moment before', () => {
    expect(ringsAt(start, 20, end - 1)).toBe(false)
    expect(ringsAt(start, 20, end)).toBe(true)
  })

  it('still rings for a page that sees the time is up a minute late, as a phone holding the page back can', () => {
    expect(ringsAt(start, 20, end + 60_000)).toBe(true)
    expect(RING_LATE_MS).toBe(2 * MIN)
  })

  it('never rings on a run opened later, minutes or hours after its time was up', () => {
    expect(ringsAt(start, 20, end + RING_LATE_MS)).toBe(false)
    expect(ringsAt(start, 20, end + 3 * 60 * MIN)).toBe(false)
  })

  it('never rings again once the grower stopped it', () => {
    expect(ringsAt(start, 20, end, true)).toBe(false)
  })

  it('never rings for a timer not started, or when the phone clock moved back past its start', () => {
    expect(ringsAt(undefined, 20, end)).toBe(false)
    expect(ringsAt(start, 20, start - 60 * MIN)).toBe(false)
  })
})
