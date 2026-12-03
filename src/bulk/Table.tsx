import { memo, useEffect, useMemo, useState } from 'react'
import { flushSync } from 'react-dom'
import type { Batch, State } from './batch'
import { Pick } from './Pick'
import {
  CALL_WORD,
  differences,
  FATE_WORD,
  HEADINGS,
  judge,
  LABELLED_WORD,
  MIN_GAP,
  OWN_WORD,
  readResults,
  reportCsv,
  rowsOf,
  summarise,
  tableCsv,
  typedKey,
  VERDICT_WORD,
  type Fate,
  type Line,
  type Own,
  type Row,
} from './model'

const n = (x: number) => x.toLocaleString('en')
/** Photos drawn into the table at a time. */
const STEP = 25
const plural = (k: number, one: string, many = `${one}s`) => `${n(k)} ${k === 1 ? one : many}`
const today = () => new Date().toISOString().slice(0, 10)

function download(name: string, text: string) {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([text], { type: 'text/csv' }))
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000)
}

/**
 * Every reading, one row per tube, photo by photo, each with a small picture of its tube. With the lab's own
 * results, a summary, and the rows that differ first: their positives the reader called Negative at the top.
 */
export function Table({ batch, state, open }: { batch: Batch; state: State; open: (id: string) => void }) {
  const { items, imports, typed } = state
  const read = useMemo(() => items.filter((i) => i.status === 'read' && i.read), [items])
  const judged = useMemo(() => judge(items, imports, typed), [items, imports, typed])
  const groups = useMemo(() => read.map((item) => rowsOf(item, judged.by.get(item.id))), [read, judged])
  const rows = useMemo(() => groups.flat(), [groups])
  const sum = summarise(read, rows)
  const diffs = differences(rows)
  /** A results file that couldn't be loaded, and why. */
  const [refused, setRefused] = useState<string>()
  // Drawn a few photos at a time, so a table of hundreds never holds up the page for long.
  const [shown, setShown] = useState(STEP)
  useEffect(() => {
    if (shown >= groups.length) return
    const t = setTimeout(() => setShown((k) => k + STEP))
    return () => clearTimeout(t)
  }, [shown, groups.length])

  const left = {
    label: items.filter((i) => i.status === 'label').length,
    opening: items.filter((i) => i.status === 'waiting' || i.status === 'reading').length,
    error: items.filter((i) => i.status === 'error'),
    out: items.filter((i) => i.status === 'left-out').length,
  }
  const { verdicts: v } = sum
  const differ = v.missed + v.differ

  const loadFile = async (file: File) => {
    setRefused(undefined)
    const got = readResults(await file.text(), file.name)
    if ('error' in got) return setRefused(got.error)
    await batch.addImport(got)
  }

  return (
    <section className="table" aria-label="Readings">
      <div className="summary">
        <h2>{read.length ? `${plural(sum.photos, 'photo')} read` : 'No photos read yet'}</h2>
        {read.length > 0 && (
          <p className="lead">
            {plural(sum.valid, 'valid run')}, {plural(sum.invalid, 'invalid run')}
            {sum.notRead > 0 && `, ${plural(sum.notRead, 'photo')} the reader asked to retake`}. {plural(sum.samples, 'sample')}.
          </p>
        )}
        {(left.label > 0 || left.opening > 0 || left.error.length > 0 || left.out > 0) && (
          <p className="note">
            Not in the table:{' '}
            {[
              left.label && `${plural(left.label, 'photo')} still to label`,
              left.opening && `${plural(left.opening, 'photo')} still being opened or read`,
              left.out && `${plural(left.out, 'photo')} left out`,
              left.error.length && `${plural(left.error.length, 'photo')} that couldn't be opened (${left.error.slice(0, 5).map((i) => i.path).join(', ')}${left.error.length > 5 ? ', …' : ''})`,
            ]
              .filter(Boolean)
              .join('; ')}
            .
          </p>
        )}
        {sum.compared > 0 && (
          <>
            <p className="note">
              {plural(sum.compared, 'sample')} have a result of yours to compare with{sum.samples > sum.compared && `; ${plural(sum.samples - sum.compared, 'sample')} have none`}.
            </p>
            <dl className="tally">
              <div className={v.missed ? 'missed' : undefined}>
                <dt>Your positive, called Negative</dt>
                <dd>{n(v.missed)}</dd>
              </div>
              <div className={v.differ ? 'differ' : undefined}>
                <dt>Your negative, called Positive</dt>
                <dd>{n(v.differ)}</dd>
              </div>
              <div>
                <dt>Agree</dt>
                <dd>{n(v.agree)}</dd>
              </div>
              <div>
                <dt>Held for a person to read</dt>
                <dd>{n(v.held)}</dd>
              </div>
              <div>
                <dt>In a run that wasn't valid</dt>
                <dd>{n(v['not-read'])}</dd>
              </div>
            </dl>
          </>
        )}
        <div className="buttons noprint">
          <Pick accept=".csv,.txt,text/csv" onFiles={(f) => void loadFile(f[0])}>
            Load your results (CSV)
          </Pick>
          <button type="button" disabled={!rows.length} onClick={() => download(`pathoscan-readings-${today()}.csv`, tableCsv(rows))}>
            Download the table (CSV)
          </button>
          <button type="button" disabled={!rows.length} onClick={() => (flushSync(() => setShown(groups.length)), print())}>
            Print, or save as PDF
          </button>
          {(imports.length > 0 || Object.keys(typed).length > 0) && (
            <button type="button" onClick={() => confirm('Remove every result of yours from this page, loaded or picked?') && void batch.clearOwn()}>
              Remove your results
            </button>
          )}
        </div>
        <p className="note quiet noprint">
          Your results file is your lab's own CSV whose first line names its columns: {HEADINGS.file[0]} (the photo's file name, or its path in the folder you added), {HEADINGS.tube[0]} (+,
          −, or 1 to 8; POS and NEG work too) and {HEADINGS.result[0]} (Positive or Negative). A table downloaded from this page can't be loaded. You can also pick a result in the
          table, tube by tube. Number your samples in the rack's order, + and − first.
        </p>
        <p className="note quiet">
          Browsers decode a JPEG a little differently, so a tube close to a cut-off can be called in one browser and held in another: on 300 test photos, 3 of 2,360 samples were. Each
          row of the download names the browser that read it.
        </p>
        {refused && (
          <p className="alert noprint" role="alert">
            Not loaded: {refused}
          </p>
        )}
        {imports.length > 0 && <Report lines={judged.lines} files={imports.map((i) => i.name)} />}
      </div>

      {diffs.length > 0 && (
        <>
          <h3>
            Check these first: {plural(differ, 'difference')}
            {v.missed > 0 && `, ${n(v.missed)} of them your positive called Negative`}
          </h3>
          <table className="readings diffs">
            <thead>
              <tr>
                <th scope="col">Photo</th>
                <th scope="col">Tube</th>
                <th scope="col">Picture</th>
                <th scope="col">Place between controls</th>
                <th scope="col">Reader's call</th>
                <th scope="col">Your result</th>
                <th scope="col">Gap between controls</th>
              </tr>
            </thead>
            <tbody>
              {diffs.map((r) => (
                <tr key={`${r.item.id}|${r.i}`} className={r.verdict}>
                  <td>
                    <button type="button" className="link" onClick={() => open(r.item.id)}>
                      {r.item.path}
                    </button>
                  </td>
                  <td className="tube">{r.label}</td>
                  <td>
                    <img src={r.item.crops?.[r.i]} alt="" />
                  </td>
                  <td className="num place">{place(r)}</td>
                  <td className={`call ${r.call}`}>{CALL_WORD[r.call]}</td>
                  <td>
                    <strong>{OWN_WORD[r.own!]}</strong>
                  </td>
                  <td className="num">{gap(r)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}

      {groups.length > 0 && (
        <>
          <h3>Every reading</h3>
          <p className="note quiet">
            Place between controls: where the tube's colour sits between the negative control (0%, pink) and the positive control (100%, yellow). Gap between controls: how far apart the
            two controls' colours are, in degrees of hue; the reader needs at least {MIN_GAP}°.
          </p>
          <table className="readings all">
            <colgroup>
              {['photo', 'run', 'gap', 'tube', 'picture', 'place', 'call', 'why', 'own', 'verdict'].map((c) => (
                <col key={c} className={`col-${c}`} />
              ))}
            </colgroup>
            <thead>
              <tr>
                <th scope="col">Photo</th>
                <th scope="col">Run</th>
                <th scope="col">Gap between controls</th>
                <th scope="col">Tube</th>
                <th scope="col">Picture</th>
                <th scope="col">Place between controls</th>
                <th scope="col">Reader's call</th>
                <th scope="col">Why held</th>
                <th scope="col">Your result</th>
                <th scope="col">Comparison</th>
              </tr>
            </thead>
            {groups.slice(0, shown).map((g) => (
              <PhotoRows key={g[0].item.id} rows={g} batch={batch} open={open} filed={judged.filed} />
            ))}
            {shown < groups.length && (
              <tbody>
                <tr>
                  <td colSpan={10} className="quiet">
                    Showing {n(shown)} of {plural(groups.length, 'photo')}…
                  </td>
                </tr>
              </tbody>
            )}
          </table>
        </>
      )}
    </section>
  )
}

const place = (r: Row) => (r.role === 'pc' ? 'Positive control' : r.role === 'nc' ? 'Negative control' : r.place === undefined ? '' : `${r.place}%`)
const gap = (r: Row) => (r.gap === undefined ? '' : `${r.gap.toFixed(0)}°`)

/** One photo's rows. */
const PhotoRows = memo(function PhotoRows({ rows, batch, open, filed }: { rows: Row[]; batch: Batch; open: (id: string) => void; filed: ReadonlySet<string> }) {
  const { item } = rows[0]
  const failed = item.read?.status === 'failed'
  return (
    <tbody className={failed ? 'failed' : undefined}>
      {rows.map((r, k) => (
        <tr key={r.i} className={r.verdict}>
          {k === 0 && (
            <>
              <th scope="rowgroup" rowSpan={rows.length} className="photo-name">
                <button type="button" className="link" onClick={() => open(item.id)}>
                  {item.path}
                </button>
                {item.labelledBy && item.labelledBy !== 'hand' && <span className="quiet"> Labels: {LABELLED_WORD[item.labelledBy]}.</span>}
              </th>
              <td rowSpan={rows.length} className="run">
                <strong className={failed ? 'alert' : undefined}>{r.run}</strong>
                {r.runWhy.map((f) => (
                  <span key={f} className={failed ? 'why' : 'why quiet'}>
                    {f}
                  </span>
                ))}
              </td>
              <td rowSpan={rows.length} className="num">
                {gap(r)}
              </td>
            </>
          )}
          <td className="tube">{r.label}</td>
          <td>
            <img src={item.crops?.[r.i]} alt="" loading="lazy" />
          </td>
          <td className="num place">{place(r)}</td>
          <td className={`call ${r.call}`}>{CALL_WORD[r.call]}</td>
          <td className="why">{r.why}</td>
          <td>
            <select
              aria-label={`Your result for tube ${r.label} of ${item.path}`}
              value={r.own ?? ''}
              // "—" over a result from a file is a result of its own: none, whatever the file says.
              onChange={(e) => void batch.typeOwn(item, r.label, (e.target.value as Own) || (filed.has(typedKey(item, r.label)) ? 'none' : undefined))}
            >
              <option value="">—</option>
              <option value="pos">Positive</option>
              <option value="neg">Negative</option>
            </select>
            <span className="printonly">{r.own && OWN_WORD[r.own]}</span>
          </td>
          <td className="verdict">{r.conflict ? 'Your results differ: see the import report' : r.verdict && VERDICT_WORD[r.verdict]}</td>
        </tr>
      ))}
    </tbody>
  )
})

/** What became of each kind of line, in the order the report gives them: the ones that need a look first. */
const FATES: Fate[] = ['conflict', 'no-photo', 'no-tube', 'unreadable', 'by-name', 'not-read', 'replaced', 'control', 'compared']

/**
 * The import report: every line of every results file loaded, counted by what became of it, the first few of
 * each kind shown with their line numbers, and all of them in the download. Printed, it lists every line that
 * wasn't used. Nothing is left out unsaid.
 */
function Report({ lines, files }: { lines: Line[]; files: string[] }) {
  const of = (f: Fate) => lines.filter((l) => l.fate === f)
  const at = (l: Line) => `${files.length > 1 ? `${l.from} ` : ''}line ${l.line}`
  const unused = FATES.filter((f) => f !== 'compared' && f !== 'by-name').flatMap(of)
  return (
    <div className="report" role="status" aria-label="Import report">
      <h3>
        Your results: {plural(lines.length, 'line')} loaded from {files.join(', ')}
      </h3>
      <ul>
        {FATES.map((f) => {
          const some = of(f)
          if (!some.length) return null
          const warn = f !== 'compared' && f !== 'control' && f !== 'replaced' && f !== 'not-read'
          return (
            <li key={f} className={warn ? 'warn' : undefined}>
              <strong>
                {FATE_WORD[f]}: {n(some.length)}
              </strong>
              {f !== 'compared' && (
                <ul>
                  {some.slice(0, 4).map((l) => (
                    <li key={`${l.from}|${l.line}`}>
                      {at(l)}: {[l.file, l.tube, l.result].filter(Boolean).join(', ')}. {l.why}
                    </li>
                  ))}
                  {some.length > 4 && <li>and {plural(some.length - 4, 'more line')}, in the report's download.</li>}
                </ul>
              )}
            </li>
          )
        })}
      </ul>
      {unused.length > 0 && (
        <table className="unused">
          <caption>Every line not used</caption>
          <thead>
            <tr>
              {['Line', 'File', 'Tube', 'Result', 'What happened', 'Why'].map((h) => (
                <th key={h} scope="col">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {unused.map((l) => (
              <tr key={`${l.from}|${l.line}`}>
                <td>{at(l)}</td>
                <td>{l.file}</td>
                <td>{l.tube}</td>
                <td>{l.result}</td>
                <td>{FATE_WORD[l.fate]}</td>
                <td>{l.why}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <button type="button" className="noprint" onClick={() => download(`pathoscan-import-report-${today()}.csv`, reportCsv(lines))}>
        Download the import report (CSV)
      </button>
    </div>
  )
}
