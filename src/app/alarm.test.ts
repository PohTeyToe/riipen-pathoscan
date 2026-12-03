import { describe, expect, it } from 'vitest'
import { need } from './alarm'

describe('what a running timer needs of the grower', () => {
  // Every state of the page's sound (none made yet is undefined), whether a tap has tried it, and whether a wake lock is held.
  const cases: [string | undefined, boolean, boolean, string][] = [
    ['running', false, true, 'keep'],
    ['running', true, true, 'keep'],
    ['running', false, false, 'set'],
    ['running', true, false, 'set'],
    ['suspended', false, true, 'tap'],
    ['suspended', false, false, 'tap'],
    ['suspended', true, true, 'set'],
    ['suspended', true, false, 'set'],
    ['closed', false, true, 'set'],
    ['closed', true, true, 'set'],
    ['closed', false, false, 'set'],
    ['closed', true, false, 'set'],
    // Safari's sound paused by a call or another app.
    ['interrupted', false, true, 'set'],
    ['interrupted', true, true, 'set'],
    ['interrupted', false, false, 'set'],
    ['interrupted', true, false, 'set'],
    [undefined, false, true, 'set'],
    [undefined, true, true, 'set'],
    [undefined, false, false, 'set'],
    [undefined, true, false, 'set'],
  ]
  it.each(cases)('sound %s, tried %s, screen held %s: %s', (sound, tried, awake, want) => {
    expect(need(sound, tried, awake)).toBe(want)
  })
})
