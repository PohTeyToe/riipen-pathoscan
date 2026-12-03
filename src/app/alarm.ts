// A guide timer's alarm, from the app itself: a beep that repeats until the grower stops it, the phone's buzz
// where the browser has one, and a notification where the browser allows one. No server, so all of it runs in
// this page, and only while the phone runs it. The screen wake lock keeps the phone from locking itself while a
// timer runs. Which alarm rings, if any, is Guide's to say, from the saved run; this file only makes it heard.
//
// Every phone feature here is optional and may be missing or throw: each is tried on its own (`attempt`), so a
// failure costs only that feature, never the screen, the timer or the way to stop the sound.
//
// Browsers play sound only after a tap. The tap on Start timer lets this page play from then on. A reload loses
// that, and so can a return from the background on an iPhone: until the next tap, useAlarm says there is no
// sound, the screen says to tap, and the next tap anywhere lets it play again.

import { useCallback, useEffect, useRef, useState } from 'react'
import { ios } from './install'

/** Runs `f`, and shrugs off whatever it throws: a phone feature the browser lacks or refuses. */
function attempt(f: () => unknown) {
  try {
    f()
  } catch {
    // That feature is out; the rest goes on.
  }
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
 * Starts the alarm for `step`: the beep on `audio`, the buzz, and a notification if the page is out of view
 * (another tab, or the screen just turned off) and the grower allowed them. Gives the function that stops it.
 */
function ring(audio: AudioContext | undefined, step: string): () => void {
  const stops: (() => void)[] = []
  attempt(() => {
    const tone = audio!.createBufferSource()
    tone.buffer = pattern(audio!)
    tone.loop = true
    tone.connect(audio!.destination)
    tone.start()
    stops.push(() => tone.stop())
  })
  // On an iPhone, sound from a page is quiet under the silent switch unless it says it is for playback.
  attempt(() => {
    const session = (navigator as { audioSession?: { type: string } }).audioSession
    if (!session) return
    session.type = 'playback'
    stops.push(() => (session.type = 'auto'))
  })
  const buzz = () => attempt(() => navigator.vibrate([600, 200, 600]))
  buzz()
  const buzzing = setInterval(buzz, 1400)
  stops.push(() => clearInterval(buzzing), () => navigator.vibrate(0))
  attempt(() => {
    if (document.visibilityState === 'hidden' && Notification.permission === 'granted')
      void navigator.serviceWorker
        .getRegistration()
        .then((reg) => reg?.showNotification("Time's up", { body: step, tag: 'pathoscan-timer', requireInteraction: true }))
        .catch(() => {})
  })
  return () => stops.forEach(attempt)
}

/**
 * The alarm for the run on screen. While a timer is `running` or one is `ringing` (its step's title), it keeps
 * the screen on and the sound ready; `ringing` is heard until it changes. The sound rests while there is neither,
 * and closes with the screen. Says whether it can play now (`sound`: false until a tap after a reload), and
 * whether the screen stays on by itself (`awake`: the wake lock held or on its way, not refused or let go of;
 * before a timer runs, whether the browser has one). `startTap` goes in the tap on Start timer.
 */
export function useAlarm(running: boolean, ringing: string | undefined) {
  const audio = useRef<AudioContext>(undefined)
  const [sound, setSound] = useState(false)
  // The wake lock was refused, or the phone let go of it, since the page was last back in view.
  const [lost, setLost] = useState(false)
  const active = running || ringing !== undefined

  const heard = useCallback(() => setSound(audio.current?.state === 'running'), [])
  /** Makes the page's sound if it has none, and asks it to play: in a tap this lets it play, outside one it may not. */
  const wake = useCallback(
    () =>
      attempt(() => {
        if (!audio.current) (audio.current = new AudioContext()).addEventListener('statechange', heard)
        void audio.current.resume().catch(() => {})
      }),
    [heard],
  )
  useEffect(
    () => () => {
      const made = audio.current
      audio.current = undefined
      attempt(() => (made?.removeEventListener('statechange', heard), void made?.close().catch(() => {})))
    },
    [heard],
  )

  useEffect(() => {
    if (!active) return attempt(() => void audio.current?.suspend().catch(() => {}))
    wake()
    // The next tap anywhere lets sound play again, if a reload or the background stopped it.
    const tap = () => audio.current?.state !== 'running' && wake()
    const events = ['pointerdown', 'pointerup', 'keydown'] as const
    for (const e of events) document.addEventListener(e, tap, true)
    // The phone lets go of the wake lock when the page goes out of view, or when it chooses (low battery), so it
    // is asked for again each time the page is back, and `lock` says whether one is held.
    let held: WakeLockSentinel | undefined
    let gone = false
    const lose = () => ((held = undefined), gone || setLost(true))
    const keepOn = () => {
      if (gone || held || document.visibilityState !== 'visible') return
      setLost(false)
      // In a promise, so a browser with no wake lock, or one that throws, counts as one refused.
      Promise.resolve()
        .then(() => navigator.wakeLock.request('screen'))
        .then((l) => (gone ? void l.release().catch(() => {}) : ((held = l), l.addEventListener('release', lose))), lose)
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
      attempt(() => void held?.release().catch(() => {}))
      setLost(false)
    }
  }, [active, wake])

  useEffect(() => {
    if (ringing !== undefined) return ring(audio.current, ringing)
  }, [ringing])

  /**
   * In the tap on Start timer, while the browser counts it as a tap: lets the alarm play, and asks once, in
   * context, to show a notification. Not on an iPhone: it can't run this page in the background to show one.
   */
  const startTap = () => {
    wake()
    // A sound started in the tap, silent and a sample long: older iPhones play later sounds only after one.
    attempt(() => {
      const blip = audio.current!.createBufferSource()
      blip.buffer = audio.current!.createBuffer(1, 1, audio.current!.sampleRate)
      blip.connect(audio.current!.destination)
      blip.start()
    })
    attempt(() => Notification.permission === 'default' && !ios && void Notification.requestPermission().catch(() => {}))
  }

  return { sound, awake: active ? !lost : 'wakeLock' in navigator, startTap }
}
