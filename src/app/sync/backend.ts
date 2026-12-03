import type { StoredRun } from '../run'
import type { Account } from './account'

/** A run's row on the server: its compare-and-set version, and when it was deleted there. */
export interface Row {
  id: string
  version: number
  deletedAt: string | null
}

/** getPhoto's failure when the server has no such photo: the phone that read the run hasn't uploaded it yet. */
export class NotUploaded extends Error {}

/** verifyCode's failure when the server said the code is wrong or has expired, and only then. */
export class WrongCode extends Error {}

/** verifyCode's failure once the code was right: this phone couldn't keep the session. The code is used up. */
export class NotKept extends Error {}

/**
 * The server, as sync sees it. Supabase in the app (supabase.ts), an object in memory in the unit tests. Every call
 * of a pass names the account it is for, the phone's (account.ts), and the server refuses it unless the session the
 * call carries is that account's: a session that changes during a pass makes its calls fail, and can't put a run
 * in another account's rows or bring another account's rows here.
 */
export interface Backend {
  /** Mails a six-digit code to an address on the list. Says nothing about whether it is on the list. */
  sendCode(email: string): Promise<void>
  /**
   * Checks the code, then keeps the session only if `accept` takes its account: until then no tab sees it.
   * 'refused' if `accept` didn't: the session is dropped here, and its sign-out on the server is tried. Fails with WrongCode if the server said the
   * code is wrong or expired; with NotKept if `accept` or keeping the session failed after the code was right; with
   * anything else (no signal, the server failed) when the same code can be tried again.
   */
  verifyCode(email: string, code: string, accept: (account: Account) => Promise<boolean>): Promise<Account | 'refused'>
  /**
   * Inserts (baseVersion null) the row as `account`'s, or updates `account`'s row if its version is still
   * baseVersion. 'conflict' if the id is taken or the version moved on; fails if the session isn't `account`'s.
   */
  pushRun(account: Account, doc: StoredRun, baseVersion: number | null): Promise<{ version: number } | 'conflict'>
  /** Stores the photo under `account`. 'exists' if a photo of that id was stored before: a photo id names one photo, so it holds the same bytes. */
  uploadPhoto(account: Account, runId: string, photoId: string, jpeg: Blob): Promise<'stored' | 'exists'>
  /** Every row of `account`'s, deleted ones too. None while the session is another account's. */
  listRuns(account: Account): Promise<Row[]>
  /** Those rows of `account`'s with their documents. A purged row's document is null. */
  getRuns(account: Account, ids: string[]): Promise<(Row & { doc: StoredRun | null })[]>
  /** Fails with NotUploaded if the server has no such photo of `account`'s; with an error that has the HTTP `status` if it refused. */
  getPhoto(account: Account, runId: string, photoId: string): Promise<Blob>
}

/** The id of the photo saved under `key` (`<run id>/<uuid>`, made in takePhoto): the uuid. */
export const photoId = (key: string) => key.slice(key.indexOf('/') + 1)
