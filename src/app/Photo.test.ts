import { describe, expect, it } from 'vitest'
import { missNote, ringsNote } from './Photo'

describe('the line under the ring count', () => {
  it('says why the button is off and what to do, in plain words', () => {
    for (const n of [11, 15]) expect(ringsNote(n)).toBe('Too many rings. Tap the extra ones to remove them.')
    for (const n of [0, 1, 2]) expect(ringsNote(n)).toBe("Too few rings. Tap each missed tube's liquid.")
  })
  it('says how rings are fixed while the count can be read, a tap on liquid to add one, as a ring goes where the finger lands', () => {
    for (const n of [3, 8, 10]) expect(ringsNote(n)).toBe('Tap liquid to add a ring. Tap a ring to remove it.')
  })
})

describe('what a refused tap says', () => {
  it('says to zoom in where the spot to tap is small and the photo is at fit, and not once it is zoomed in', () => {
    expect(missNote('between', 'rings', false)).toBe('That tap was between two rings. Zoom in and tap the middle of one.')
    expect(missNote('between', 'label', true)).toBe('That tap was between two rings. Tap the middle of one.')
    expect(missNote('two', 'rings', false)).toBe('That spot is on two tubes. Zoom in and tap where only one is, or retake with the tubes apart.')
    expect(missNote('two', 'label', false)).toBe('That spot is on two tubes. Zoom in and tap where only one is, or go Back and retake.')
    expect(missNote('two', 'rings', true)).toBe('That spot is on two tubes. Tap where only one is, or retake with the tubes apart.')
  })
  it('never says to zoom in on a spot with no ring, where zooming makes none', () => {
    for (const zoomed of [false, true]) expect(missNote('far', 'label', zoomed)).toBe('That spot is on no ring. Tap the middle of a ring, or tap Back to add one there.')
  })
})
