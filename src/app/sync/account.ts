// Whose phone this is. Phase 1 has one account per phone, and whose() decides it, in one place, from everything the
// phone holds that names an account:
// - the record bound at the phone's first sign-in, in a database of its own (`pathoscan-account`) that only a build
//   with sync on opens, and its copy beside the session in localStorage (PHONE_KEY);
// - the owner of every run read here while signed in, or pulled from the server;
// - the session Supabase's client keeps in localStorage (SESSION_KEY, supabase.ts): only a sign-in the phone
//   accepted keeps one.
// Storage can lose any of these alone (a database deleted, a broken file, the session ended on the server); what is
// left still says whose the phone is. Only bind writes the record and its copy, and the app never changes or deletes
// them. With sync off (__SYNC__ null) every function returns at once, the bundler folds the rest away and the
// database is never made.

import { createStore, get, promisifyRequest, type UseStore } from 'idb-keyval'
import { storedRuns } from '../store'

/** Where Supabase's client keeps the session in localStorage. */
export const SESSION_KEY = 'pathoscan-session'
/** Where the copy of the phone's account record is kept in localStorage. */
export const PHONE_KEY = 'pathoscan-phone'
/** What keepsSignIn writes and removes at once, to learn whether localStorage takes a write. */
const CHECK_KEY = 'pathoscan-check'

/** The Web Lock a pass of sync holds: one pass at a time across tabs. */
export const LOCK = 'pathoscan-sync'

export interface Account {
  /** The user id the server knows the producer by. */
  id: string
  /** The address it signed in with, to name it by. */
  email: string
}

/** An account as something on the phone names it: a run's owner gives only its id. */
type Named = { id: string; email?: string }

/** The phone holds things that name more than one account: only storage changed from outside makes that. */
export const MIXED = 'mixed'

/**
 * Whose phone this is: the account everything on it names (with its address, if anything still holds that); null
 * for a new phone, which holds nothing that names an account; MIXED if things on it name more than one account.
 */
export type Whose = Named | null | typeof MIXED

const decide = (named: (Named | null | undefined)[]): Whose => {
  const known = named.filter((n): n is Named => !!n?.id)
  if (new Set(known.map((n) => n.id)).size > 1) return MIXED
  return known.length ? { id: known[0].id, email: known.find((n) => n.email)?.email } : null
}

/**
 * How long the account database has to start a call before it counts as one that can't be read (records), and how
 * long a screen waits for anything about the account before it says it can't tell (index.ts whenLate).
 */
export const LIMIT = 5000

let db: UseStore | undefined
/**
 * The account database, which must start the call within LIMIT or the call fails as if it couldn't be read: an
 * open that never ends (another tab holding it while its deletion waits) must not hold up a read or a sign-in for
 * ever. A call the database starts only after that does nothing: its caller was already told it failed, so no
 * late write can bind the phone to an account whose sign-in failed. Once started, a call is waited for.
 */
const records: UseStore = (mode, callback) =>
  new Promise((done, fail) => {
    let late = false
    const timer = setTimeout(() => ((late = true), fail(new Error("The phone's account database didn't answer"))), LIMIT)
    // Opening the database can throw at once: that, too, ends here and stops the timer.
    Promise.resolve()
      .then(() =>
        (db ??= createStore('pathoscan-account', 'account'))(mode, (store) => {
          if (late) throw new Error('Too late')
          clearTimeout(timer)
          return callback(store)
        }),
      )
      .then(done, fail)
      .finally(() => clearTimeout(timer))
  })
const PHONE = 'phone'

/** Reads `key` of localStorage as JSON; null if it is missing or isn't JSON. */
function stored(key: string): unknown {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null')
  } catch {
    return null
  }
}

/** The account of the session Supabase's client keeps, or null. Works offline: a token past its time is refreshed later. */
function session(): Named | null {
  const user = (stored(SESSION_KEY) as { user?: Partial<Named> } | null)?.user
  return user?.id ? { id: user.id, email: user.email } : null
}

/** What localStorage holds that names an account: the record's copy and the session. Read at once, so it can be read inside a transaction. */
const inLocalStorage = () => [stored(PHONE_KEY) as Named | null, session()]

/** The owner of every run on the phone that has one. */
const owners = async (): Promise<Named[]> => (await storedRuns()).flatMap((run) => (run.backup ? [{ id: run.backup.owner }] : []))

/** Whose phone this is, from everything on it. Fails if the account database can't be read or doesn't answer. */
export async function whose(): Promise<Whose> {
  if (!__SYNC__) return null
  const [record, runs] = await Promise.all([get<Account>(PHONE, records), owners()])
  return decide([record, ...runs, ...inLocalStorage()])
}

/** The account a phone that is `phone`'s acts for: its own, while the session is that account's. Null otherwise. */
export function signedIn(phone: Whose): Account | null {
  const user = session()
  return phone && phone !== MIXED && user?.id === phone.id ? { id: user.id, email: phone.email ?? '' } : null
}

/**
 * The account to act for: the phone's, while the session is its. Null otherwise, and when the account database
 * can't be read or doesn't answer, so a read is still saved, on this phone only. Every reader goes through it (the
 * owner stored with a read, a pass of sync, a photo download), so nothing here acts for a second account.
 */
export async function account(): Promise<Account | null> {
  if (!__SYNC__ || !session()) return null
  return signedIn(await whose().catch(() => null))
}

/**
 * Binds this phone to `account` if it is a new phone, or already that account's (its record lost, say): the record
 * and its copy are written, together or not at all. Gives whose phone it is then: `account` if bound, else the
 * account or MIXED that refuses it. Once bound by a code the server checked, the phone stays bound, even if the
 * sign-in fails after this. The record is read and written in one transaction, so of two sign-ins at once in two
 * tabs exactly one binds. localStorage and the runs (in another database, read just before) are what the decision
 * is made from; they are not part of that exclusion. Fails, binding nothing, if storage refuses either write or the
 * account database doesn't start the call in time: then the caller keeps no session.
 */
export async function bind(account: Account): Promise<Exclude<Whose, null>> {
  const runs = await owners()
  return records('readwrite', (store) => {
    const read = store.get(PHONE)
    return new Promise((done, fail) => {
      read.onerror = () => fail(read.error)
      read.onsuccess = () => {
        const phone = decide([read.result as Account | undefined, ...runs, ...inLocalStorage()]) ?? account
        const binds = phone !== MIXED && phone.id === account.id
        const copy = localStorage.getItem(PHONE_KEY)
        try {
          if (binds && !read.result) store.add(account, PHONE)
          if (binds) localStorage.setItem(PHONE_KEY, JSON.stringify(account))
        } catch (e) {
          store.transaction.abort()
          return fail(e)
        }
        promisifyRequest(store.transaction).then(
          () => done(phone),
          (e) => (restore(copy), fail(e)),
        )
      }
    })
  })
}

/** Puts back the record's copy as it was: `copy`, or none. */
const restore = (copy: string | null) => (copy === null ? localStorage.removeItem(PHONE_KEY) : localStorage.setItem(PHONE_KEY, copy))

/** Whether this browser lets the app keep a sign-in: localStorage, where the session and the copy live, takes a write. */
export function keepsSignIn(): boolean {
  try {
    localStorage.setItem(CHECK_KEY, '')
    localStorage.removeItem(CHECK_KEY)
    return true
  } catch {
    return false
  }
}
