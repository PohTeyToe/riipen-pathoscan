import { useSyncExternalStore } from 'react'
import { Guide } from './Guide'
import { NewRun } from './NewRun'
import { runAt } from './run'
import { Runs } from './Runs'
import { SignIn } from './SignIn'
import { syncOn } from './sync'
import { useUpdate } from './update'

// Routes: #/ (runs), #/new, #/run/<id>, and with sync on #/sign-in. The hash keeps every screen inside /app.html, which is what works offline.
const onHash = (f: () => void) => {
  addEventListener('hashchange', f)
  return () => removeEventListener('hashchange', f)
}

export default function App() {
  const hash = useSyncExternalStore(onHash, () => location.hash)
  const run = runAt(hash)
  const update = useUpdate()
  return (
    <>
      {update && (
        <div className="update" role="status">
          New version ready.
          <button type="button" onClick={update}>
            Reload
          </button>
        </div>
      )}
      {hash === '#/new' ? <NewRun /> : run !== undefined ? <Guide key={run} id={run} /> : syncOn && hash === '#/sign-in' ? <SignIn /> : <Runs />}
    </>
  )
}
