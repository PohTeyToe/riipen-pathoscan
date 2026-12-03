// A guide timer's alarm, from the app itself: a beep that repeats and the phone's buzz where the browser has one.
// No server, so both run in this page, in view or not, only while the phone runs it. The screen wake lock keeps the
// phone from locking itself while a timer runs. Which alarm rings is Guide's to say; this file makes it heard.
//
// Every phone feature here is optional and may be missing or throw: each is tried on its own (`attempt`), so a
// failure costs only that feature, never the screen, the timer or the way to stop the sound.
//
// Browsers play sound only after a tap. The tap on Start timer lets this page play from then on, and so does the tap
// on Stop alarm. A reload loses that, and so can a return from the background on an iPhone, until the next tap on
// Guide's button for it.

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'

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
 * time the page is back. Says whether a lock is held now: from its grant to its release, never while only asked for.
 */
function useWakeLock(want: boolean) {
  const [held, setHeld] = useState(false)
  const [lock] = useState(() => ({ want, held: undefined as WakeLockSentinel | undefined, asking: false }))
  useEffect(() => {
    const hold = (sentinel: WakeLockSentinel | undefined) => ((lock.held = sentinel), setHeld(!!sentinel))
    const sync = () => {
      if (!lock.want || document.visibilityState !== 'visible') {
        const sentinel = lock.held
        hold(undefined)
        return attempt(() => void sentinel?.release().catch(() => {}))
      }
      if (lock.held || lock.asking) return
      lock.asking = true
      // In a promise, so a browser with no wake lock, or one that throws, counts as one refused.
      Promise.resolve()
        .then(() => navigator.wakeLock.request('screen'))
        .then(
          (sentinel) => {
            lock.asking = false
            hold(sentinel)
            sentinel.addEventListener('release', () => lock.held === sentinel && hold(undefined))
            sync()
          },
          () => (lock.asking = false),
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
  return held
}

/** What the grower must do so a running timer rings: nothing but stay ('keep'), tap so the sound may play ('tap'), or set their phone's alarm ('set'). */
type Need = 'keep' | 'tap' | 'set'

/**
 * Read from what is true now, never from what an ask may do later. `sound` is the state of the page's sound, if it
 * has one; `tried`, whether a tap has asked it to play since it last played (or since the page loaded); `awake`,
 * whether a wake lock is held. It rings for sure only on sound playing and the screen held on. A tap may help only
 * a sound paused that no tap has tried yet. Anything else, the phone's own alarm.
 */
export function need(sound: string | undefined, tried: boolean, awake: boolean): Need {
  if (sound === 'running') return awake ? 'keep' : 'set'
  return sound === 'suspended' && !tried ? 'tap' : 'set'
}

/**
 * The alarm for the run on screen. While a timer is `running` or an alarm is `loud`, the screen stays on and the
 * sound ready, and `loud` is heard; the sound rests while there is neither, and closes with the screen. Says what
 * the grower must do so a running timer rings (`need`). `unlock` goes in a tap.
 */
export function useAlarm(running: boolean, loud: boolean) {
  const audio = useRef<AudioContext>(undefined)
  const [sound, setSound] = useState<string>()
  const [tried, setTried] = useState(false)
  const active = running || loud
  const awake = useWakeLock(active)

  // Makes the page's sound if need be and asks it to play, with a silent sound a sample long, as older iPhones
  // play later sounds only after one. In a tap this lets it play, or it can't; outside one it may not, which says
  // nothing. Paused later, as an iPhone back from the background does, a tap may let it play again. The state is
  // read as it changes, and again once the ask is answered, if it ever is.
  const play = useCallback((tap: boolean) => {
    const read = (ctx: AudioContext) => (setSound(ctx.state), ctx.state === 'running' && setTried(false))
    attempt(() => {
      if (audio.current) return
      const ctx = (audio.current = new AudioContext())
      ctx.addEventListener('statechange', () => read(ctx))
    })
    const ctx = audio.current
    if (!ctx) return
    // The tap counts at once: a sound already playing clears it again just below.
    if (tap) setTried(true)
    read(ctx)
    // Asked at once, in the tap itself, as an iPhone needs.
    const answered = () => read(ctx)
    new Promise<void>((done) => done(ctx.resume())).then(answered, answered)
    attempt(() => {
      const blip = ctx.createBufferSource()
      blip.buffer = ctx.createBuffer(1, 1, ctx.sampleRate)
      blip.connect(ctx.destination)
      blip.start()
    })
  }, [])
  const unlock = useCallback(() => play(true), [play])
  useEffect(() => () => attempt(() => void audio.current?.close().catch(() => {})), [])

  // Before the screen is drawn, so a page with a timer running shows what it needs at once.
  useLayoutEffect(() => (active ? play(false) : attempt(() => void audio.current?.suspend().catch(() => {}))), [active, play])

  useEffect(() => {
    if (loud) return ring(audio.current)
  }, [loud])

  return { need: need(sound, tried, awake), unlock }
}
