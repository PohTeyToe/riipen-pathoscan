// A guide timer's alarm, from the app itself: a beep that repeats and the phone's buzz where the browser has one.
// No server, so both run in this page, in view or not, only while the phone runs it. The screen wake lock keeps the
// phone from locking itself while a timer runs. Which alarm rings is Guide's to say; this file makes it heard.
//
// Every phone feature here is optional and may be missing or throw: each is tried on its own (`attempt`), so a
// failure costs only that feature, never the screen, the timer or the way to stop the sound.
//
// Browsers play sound only after a tap. The tap on Start timer lets this page play from then on. A reload loses
// that, and so can a return from the background on an iPhone, until the next tap on Guide's button for it.

import { useCallback, useEffect, useRef, useState } from 'react'

/** Runs `f`, and shrugs off whatever it throws: a phone feature the browser lacks or refuses. */
export function attempt(f: () => unknown) {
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

/** Starts the beep on `audio` and the buzz. Gives the function that stops them. */
function ring(audio: AudioContext | undefined): () => void {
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
  return () => stops.forEach(attempt)
}

/**
 * Holds a screen wake lock exactly while `want` and the page is in view: one ask at a time, and any lock granted
 * let go of once not wanted. The phone lets go of it out of view or on low battery, so it is asked for again each
 * time the page is back. Says whether the screen stays on: false once the lock is refused or let go of, until then.
 */
function useWakeLock(want: boolean) {
  const [lost, setLost] = useState(false)
  const [lock] = useState(() => ({ want, held: undefined as WakeLockSentinel | undefined, asking: false }))
  useEffect(() => {
    const sync = () => {
      if (!lock.want || document.visibilityState !== 'visible') {
        const held = lock.held
        lock.held = undefined
        return attempt(() => void held?.release().catch(() => {}))
      }
      if (lock.held || lock.asking) return
      lock.asking = true
      setLost(false)
      // In a promise, so a browser with no wake lock, or one that throws, counts as one refused.
      Promise.resolve()
        .then(() => navigator.wakeLock.request('screen'))
        .then(
          (held) => {
            lock.asking = false
            lock.held = held
            held.addEventListener('release', () => lock.held === held && ((lock.held = undefined), setLost(true)))
            sync()
          },
          () => ((lock.asking = false), setLost(true)),
        )
    }
    lock.want = want
    sync()
    document.addEventListener('visibilitychange', sync)
    return () => {
      document.removeEventListener('visibilitychange', sync)
      lock.want = false
      sync()
    }
  }, [lock, want])
  return !lost
}

/**
 * The alarm for the run on screen. While a timer is `running` or an alarm is `loud`, the screen stays on and the
 * sound ready, and `loud` is heard; the sound rests while there is neither, and closes with the screen. Says whether
 * it can play now (`sound`) and whether the screen stays on (`awake`). `unlock` goes in a tap.
 */
export function useAlarm(running: boolean, loud: boolean) {
  const audio = useRef<AudioContext>(undefined)
  const [sound, setSound] = useState(false)
  const active = running || loud
  const awake = useWakeLock(active)

  // Makes the page's sound if need be and asks it to play, with a silent sound a sample long, as older iPhones
  // play later sounds only after one. In a tap this lets it play; outside one it may not.
  const unlock = useCallback(() => {
    attempt(() => {
      if (!audio.current) (audio.current = new AudioContext()).addEventListener('statechange', (e) => setSound((e.target as AudioContext).state === 'running'))
      void audio.current.resume().catch(() => {})
    })
    attempt(() => {
      const blip = audio.current!.createBufferSource()
      blip.buffer = audio.current!.createBuffer(1, 1, audio.current!.sampleRate)
      blip.connect(audio.current!.destination)
      blip.start()
    })
  }, [])
  useEffect(() => () => attempt(() => void audio.current?.close().catch(() => {})), [])

  useEffect(() => (active ? unlock() : attempt(() => void audio.current?.suspend().catch(() => {}))), [active, unlock])

  useEffect(() => {
    if (loud) return ring(audio.current)
  }, [loud])

  return { sound, awake, unlock }
}
