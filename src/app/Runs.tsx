import { useCallback, useEffect, useRef, useState } from 'react'
import { assays } from './assays'
import { useInstall } from './install'
import { outcomeLabel, type Run } from './run'
import { listRuns } from './store'
import { backupStatus, cantTell, syncOn, whenLate, type BackupStatus } from './sync'
import { useOnRunsChange, useOnVisible } from './visible'

const when = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })

/**
 * The runs, newest first, and with sync on what is backed up of them, worked out from those same runs: the
 * sign-in link and the lines above the list, and the mark of each run not backed up. With sync on every load ends
 * in one of three: that status, the line of a new phone (both from backupStatus), or that it can't tell (cantTell).
 */
async function loadRuns(): Promise<{ runs?: Run[]; backup?: BackupStatus | null }> {
  const runs = await listRuns()
  return syncOn ? { runs, backup: await backupStatus(runs).catch(cantTell) } : { runs }
}

export function Runs() {
  const [view, setView] = useState<Awaited<ReturnType<typeof loadRuns>> | null>(null)
  const [failed, setFailed] = useState(false)
  const install = useInstall()
  // One load gives the runs and their status together. With sync on only the latest load shows, so an older status
  // ending later can't put back what a newer one replaced; with sync off every load shows as it ends.
  const last = useRef(0)
  const load = useCallback(() => {
    const mine = ++last.current
    const shows = () => !syncOn || mine === last.current
    const loading = loadRuns()
    // With sync on, a load that hasn't given its status within the limit, stuck however it is, says it can't tell
    // meanwhile, so nothing an earlier load claimed stays up; its own answer still shows if it comes while latest.
    if (syncOn) whenLate(loading, () => shows() && setView((v) => ({ runs: v?.runs, backup: cantTell() })))
    void loading.then(
      (v) => shows() && setView(v),
      () => {
        if (!shows()) return
        setFailed(true)
        // With sync on, the list stays as before, but nothing it said of backups stands.
        if (syncOn) setView((v) => ({ runs: v?.runs, backup: cantTell() }))
      },
    )
  }, [])
  const runs = view?.runs
  const backup = syncOn ? view?.backup : null
  useEffect(load, [load])
  useOnVisible(load)
  useOnRunsChange(load)

  return (
    <div className="screen">
      <header className="bar">
        <span className="brand">PathoScan Field</span>
      </header>
      <main className="body">
        <h1>Runs</h1>
        {install === 'ios' && <p className="note">Install first: tap Share, then Add to Home Screen.</p>}
        {install && install !== 'ios' && (
          <button type="button" className="btn ghost" onClick={install.prompt}>
            Install this app
          </button>
        )}
        {failed && <p className="alert">Can't open storage on this phone.</p>}
        {backup && (
          <div className="note backup">
            {backup.signIn && (
              <p>
                <a href="#/sign-in">{backup.signIn}</a>
              </p>
            )}
            {backup.lines.map((line) => (
              <p key={line}>{line}</p>
            ))}
          </div>
        )}
        {runs?.length === 0 && <p className="note">No runs yet.</p>}
        {runs && runs.length > 0 && (
          <ul className="runs">
            {runs.map((r) => {
              const outcome = r.outcome ?? 'open'
              return (
                <li key={r.id}>
                  <a href={`#/run/${encodeURIComponent(r.id)}`}>
                    <span className="field">{r.field}</span>
                    <span className="test">{assays[r.assay]?.name ?? r.assay}</span>
                    <span className="date">{when.format(r.createdAt)}</span>
                    <span className={`chip ${outcome}`}>{outcomeLabel(r)}</span>
                    {backup?.marks.has(r.id) && <span className="unsent">{backup.marks.get(r.id)}</span>}
                  </a>
                </li>
              )
            })}
          </ul>
        )}
        <p className="build">Build {__APP_BUILD__}</p>
      </main>
      <footer className="actions">
        <a className="btn" href="#/new">
          New run
        </a>
      </footer>
    </div>
  )
}
