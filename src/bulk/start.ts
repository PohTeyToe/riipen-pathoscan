// Starting the page: one tab at a time, and only where its work can be kept safe. A second tab would load the
// batch as it was and save over the first tab's later work, so it shows why it won't start and nothing else.
// A tab that loses the lock later (another tab took it by force) stops for good.

import { Batch, Db, said, stopped, type Work } from './batch'

/** The lock the page holds for as long as it is open. */
export const LOCK = 'pathoscan-bulk'

export const OTHER_TAB =
  "The bulk reader is already open in another tab or window of this browser. Work there: two pages at once would save over each other's work, so this one does nothing. To work here instead, close the other one, then reload this page."
export const NO_LOCKS =
  "This browser can't make sure only one tab works on the bulk reader at a time, so the page can't keep your work safe here and won't start. Use a recent Chrome, Edge, Firefox or Safari."
export const LOST_LOCK = 'Another tab took over the bulk reader. This page has stopped, so nothing more is saved from it.'
export const noStorage = (e: unknown) =>
  `The page couldn't open its storage in this browser, so it can't keep photos or results, and won't start. A private window, or storage turned off for this site, can do this. ${said(e)}`

/** The batch, loaded and running; or why the page won't start. */
export async function start(work: Work, locks: LockManager | undefined = globalThis.navigator?.locks, open = () => Db.open()): Promise<Batch | { refused: string }> {
  if (!locks?.request) return { refused: NO_LOCKS }
  // Held until the page closes: the callback's promise never settles. The request settles only if the lock is
  // lost, and then the batch stops.
  let lost: string | undefined
  let batch: Batch | undefined
  const lose = (e: unknown) => ((lost = stopped(LOST_LOCK, e)), batch?.halt(lost))
  try {
    const held = await new Promise<boolean>((ok, fail) => {
      let got = false
      locks.request(LOCK, { ifAvailable: true }, (lock) => ((got = !!lock), ok(got), lock ? new Promise<never>(() => {}) : undefined)).then(
        () => got && lose(new DOMException('The lock was let go.', 'AbortError')),
        (e) => (got ? lose(e) : fail(e)),
      )
    })
    if (!held) return { refused: OTHER_TAB }
  } catch (e) {
    return { refused: `${NO_LOCKS} ${said(e)}` }
  }
  try {
    batch = new Batch(await open(), work)
    if (lost) batch.halt(lost)
    await batch.load()
    return batch
  } catch (e) {
    return { refused: noStorage(e) }
  }
}
