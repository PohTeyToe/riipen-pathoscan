import { useEffect } from 'react'
import { CHANGES } from './store'

/** Calls `fn` whenever the page comes back into view: another tab may have changed a run meanwhile. */
export function useOnVisible(fn: () => void) {
  useEffect(() => {
    const onChange = () => document.visibilityState === 'visible' && fn()
    document.addEventListener('visibilitychange', onChange)
    return () => document.removeEventListener('visibilitychange', onChange)
  }, [fn])
}

/** With sync on, calls `fn` whenever runs change under the screens (store.ts announce): a pulled run, or a pass of sync. */
export function useOnRunsChange(fn: () => void) {
  useEffect(() => {
    if (!__SYNC__) return
    const channel = new BroadcastChannel(CHANGES)
    channel.onmessage = fn
    return () => channel.close()
  }, [fn])
}
