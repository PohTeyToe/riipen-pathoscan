import { memo, useEffect, useMemo, useState } from 'react'
import { flushSync } from 'react-dom'
import { READER_VERSION } from '../app/run'
import type { Batch, State } from './batch'
import { CALL_WORD, differences, loadResults, MIN_GAP, OWN_WORD, ownByPhoto, rowsOf, summarise, tableCsv, VERDICT_WORD, type Loaded, type Own, type Row } from './model'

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
  const { items, own } = state
  const read = useMemo(() => items.filter((i) => i.status === 'read' && i.read), [items])
  const { by, unmatched } = useMemo(() => ownByPhoto(items, own), [items, own])
  const groups = useMemo(() => read.map((item) => rowsOf(item, by.get(item.id))), [read, by])
  const rows = useMemo(() => groups.flat(), [groups])
  const sum = summarise(read, rows)
  const diffs = differences(rows)
  const [loaded, setLoaded] = useState<Loaded & { name: string }>()
  // Drawn a few photos at a time, so a table of hundreds never holds up the page for long.
  const [shown, setShown] = useState(STEP)
  useEffect(() => {
    if (shown >= groups.length) return
    const t = setTimeout(() => setShown((k) => k + STEP))
    return () => clearTimeout(t)
  }, [shown, groups.length])

  const left = {
    label: items.filter((i) => i.status === 'label').length,
    opening: items.filter((i) => i.status === 'waiting' || i.status === 'preparing' || i.status === 'reading').length,
    error: items.filter((i) => i.status === 'error'),
    out: items.filter((i) => i.status === 'left-out').length,
  }
  const { verdicts: v } = sum
  const differ = v.missed + v.differ

  const loadFile = async (file: File) => {
    const got = loadResults(await file.text())
    await batch.addOwn(got.rows)
    setLoaded({ ...got, name: file.name })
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
          <label className="button">
            Load your results (CSV)
            <input
              type="file"
              accept=".csv,.txt,text/csv"
              onChange={(e) => {
                const f = e.target.files?.[0]
                e.target.value = ''
                if (f) void loadFile(f)
              }}
            />
          </label>
          <button type="button" disabled={!rows.length} onClick={() => download(`pathoscan-readings-${today()}.csv`, tableCsv(rows, { version: READER_VERSION, build: __APP_BUILD__ }))}>
            Download the table (CSV)
          </button>
          <button type="button" disabled={!rows.length} onClick={() => (flushSync(() => setShown(groups.length)), print())}>
            Print, or save as PDF
          </button>
          {own.length > 0 && (
            <button type="button" onClick={() => confirm('Remove every result of yours from this page, loaded or typed?') && void batch.clearOwn()}>
              Remove your results
            </button>
          )}
        </div>
        <p className="note quiet noprint">
          Your results file needs three columns: the photo's file name, the tube (+, −, or 1 to 8; POS and NEG work too) and your result (Positive or Negative). You can also pick a result in the table, tube by tube.
        </p>
        {loaded && (
          <div className="loaded noprint" role="status">
            <p>
              Loaded {plural(loaded.rows.length, 'result')} from {loaded.name}.
            </p>
            {loaded.skipped.length > 0 && (
              <p className="alert">
                {plural(loaded.skipped.length, 'line')} not used:{' '}
                {loaded.skipped
                  .slice(0, 5)
                  .map((s) => `line ${s.line}, ${s.why}`)
                  .join('; ')}
                {loaded.skipped.length > 5 && '; …'}
              </p>
            )}
          </div>
        )}
        {unmatched.length > 0 && (
          <p className="alert noprint">
            {plural(unmatched.length, 'result')} of yours {unmatched.length === 1 ? "doesn't" : "don't"} match a photo here:{' '}
            {unmatched
              .slice(0, 6)
              .map((u) => `${u.file} (${u.tube})${u.why === 'two' ? ', more than one photo has that name' : ''}`)
              .join('; ')}
            {unmatched.length > 6 && '; …'}. Add those photos, or check the file names.
          </p>
        )}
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
              <PhotoRows key={g[0].item.id} rows={g} batch={batch} open={open} />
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

/** One photo's rows. Drawn again only when its rows change, so a result picked in one photo leaves the others be. */
const PhotoRows = memo(
  function PhotoRows({ rows, batch, open }: { rows: Row[]; batch: Batch; open: (id: string) => void }) {
    const { item } = rows[0]
    const failed = item.read?.status === 'failed'
    return (
      <tbody className={failed ? 'failed' : undefined}>
        {rows.map((r, k) => (
          <tr key={r.i} className={r.verdict}>
            {k === 0 && (
              <>
                <th scope="rowgroup" rowSpan={rows.length} className="photo">
                  <button type="button" className="link" onClick={() => open(item.id)}>
                    {item.path}
                  </button>
                  {item.labelledBy === 'layout' && <span className="quiet"> Labelled like the photo before, checked.</span>}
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
                onChange={(e) => void batch.typeOwn(item, r.label, (e.target.value || undefined) as Own | undefined)}
              >
                <option value="">—</option>
                <option value="pos">Positive</option>
                <option value="neg">Negative</option>
              </select>
              <span className="printonly">{r.own && OWN_WORD[r.own]}</span>
            </td>
            <td className="verdict">{r.verdict && VERDICT_WORD[r.verdict]}</td>
          </tr>
        ))}
      </tbody>
    )
  },
  // Rows are made afresh on every change; the same photo with the same results draws the same.
  (a, b) => a.rows[0].item === b.rows[0].item && a.rows.every((r, i) => r.own === b.rows[i].own) && a.batch === b.batch,
)

