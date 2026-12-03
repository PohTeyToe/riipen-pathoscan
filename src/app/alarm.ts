// A guide timer's alarm, from the app itself: a beep that repeats until the grower stops it, the phone's buzz
// where the browser has one, and a notification where the browser allows one. No server, so all of it runs in
// this page: it rings while the page is open and running, and can't once the phone suspends it (locked, or
// another app in front for long). The screen wake lock keeps the phone from locking itself while a timer runs.
//
// Browsers play sound only after a tap. The tap on Start timer lets this page play from then on. A reload loses
// that, and so can a return from the background on an iPhone: until the next tap, useAlarm says there is no
// sound, the step says to tap, and the next tap anywhere lets it play again.

import { useEffect, useSyncExternalStore } from 'react'
import { ios } from './install'

let audio: AudioContext | undefined
let awake: 'yes' | 'no' = 'wakeLock' in navigator ? 'yes' : 'no'
const subs = new Set<() => void>()
const changed = () => subs.forEach((f) => f())

/** Makes the page's sound if it has none, and asks it to play: in a tap this lets it play, outside one it may not. */
function wake() {
  try {
    if (!audio) {
      audio = new AudioContext()
      audio.addEventListener('statechange', changed)
    }
    void audio.resume().catch(() => {})
  } catch {
    // No sound in this browser: the screen still shows the alarm.
  }
  changed()
}

/**
 * In the tap on Start timer, while the browser counts it as a tap: lets the alarm play, and asks once, in
 * context, to show a notification. Not on an iPhone: it can't run this page in the background to show one.
 */
export function onStartTap() {
  wake()
  // A sound started in the tap, silent and a sample long: older iPhones play later sounds only after one.
  if (audio) {
    const blip = audio.createBufferSource()
    blip.buffer = audio.createBuffer(1, 1, audio.sampleRate)
    blip.connect(audio.destination)
    blip.start()
  }
  if (typeof Notification !== 'undefined' && Notification.permission === 'default' && !ios) void Notification.requestPermission().catch(() => {})
}

/** One beep pattern, about a second and a half, looped: three short beeps and a rest. */
function pattern(ctx: AudioContext) {
  const rate = ctx.sampleRate
  const buf = ctx.createBuffer(1, Math.round(rate * 1.4), rate)
  const out = buf.getChannelData(0)
  for (const start of [0, 0.2, 0.4])
    for (let i = 0; i < rate * 0.14; i++) {
      const t = i / rate
      const fade = Math.min(1, t / 0.005, (0.14 - t) / 0.005)
      out[Math.round(start * rate) + i] = 0.5 * fade * (Math.sin(2 * Math.PI * 880 * t) + 0.4 * Math.sin(2 * Math.PI * 1760 * t))
    }
  return buf
}

/**
 * Starts the alarm for `step`: the beep, the buzz, and a notification if the page is out of view (another tab,
 * or the screen just turned off) and the grower allowed them. Gives the function that stops it.
 */
export function ring(step: string): () => void {
  wake()
  // On an iPhone, sound from a page is quiet under the silent switch unless it says it is for playback.
  const session = (navigator as { audioSession?: { type: string } }).audioSession
  if (session) session.type = 'playback'
  let tone: AudioBufferSourceNode | undefined
  if (audio) {
    tone = audio.createBufferSource()
    tone.buffer = pattern(audio)
    tone.loop = true
    tone.connect(audio.destination)
    tone.start()
  }
  const buzz = () => navigator.vibrate?.([600, 200, 600])
  buzz()
  const buzzing = setInterval(buzz, 1400)
  if (document.visibilityState === 'hidden' && typeof Notification !== 'undefined' && Notification.permission === 'granted')
    void navigator.serviceWorker
      ?.getRegistration()
      .then((reg) => reg?.showNotification("Time's up", { body: step, tag: 'pathoscan-timer', requireInteraction: true }))
      .catch(() => {})
  return () => {
    tone?.stop()
    clearInterval(buzzing)
    navigator.vibrate?.(0)
    if (session) session.type = 'auto'
  }
}

const subscribe = (f: () => void) => {
  subs.add(f)
  return () => void subs.delete(f)
}
const state = () => `${audio?.state === 'running'}/${awake}`

/**
 * While `active`, a timer is running or ringing: keep the screen on, and let the alarm play. Says whether it can
 * play now (`sound`: false until a tap after a reload) and whether the screen stays on by itself (`awake`).
 */
export function useAlarm(active: boolean): { sound: boolean; awake: boolean } {
  useEffect(() => {
    if (!active) return
    wake()
    // The next tap anywhere lets sound play again, if a reload or the background stopped it.
    const tap = () => audio?.state !== 'running' && wake()
    const events = ['pointerdown', 'pointerup', 'keydown'] as const
    for (const e of events) document.addEventListener(e, tap, true)
    // The wake lock ends when the page goes out of view, so it is taken again each time the page is back.
    let lock: WakeLockSentinel | undefined
    let gone = false
    const keepOn = () => {
      if (gone || document.visibilityState !== 'visible' || awake === 'no') return
      navigator.wakeLock.request('screen').then(
        (l) => (gone ? void l.release() : (lock = l)),
        () => {
          awake = 'no'
          changed()
        },
      )
    }
    const back = () => {
      if (document.visibilityState !== 'visible') return
      wake()
      keepOn()
    }
    keepOn()
    document.addEventListener('visibilitychange', back)
    return () => {
      gone = true
      for (const e of events) document.removeEventListener(e, tap, true)
      document.removeEventListener('visibilitychange', back)
      void lock?.release().catch(() => {})
    }
  }, [active])
  const [sound, on] = useSyncExternalStore(subscribe, state).split('/')
  return { sound: sound === 'true', awake: on === 'yes' }
}
