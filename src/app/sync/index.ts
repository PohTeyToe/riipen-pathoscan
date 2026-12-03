// What the screens use of sync. Sync is off unless the app was built or started with VITE_SYNC_URL and
// VITE_SYNC_KEY set (`--mode sync` reads them from .env.sync, the local Supabase). vite.config.ts turns them into
// __SYNC__, null when off: then every function here returns at once, the build holds neither Supabase's client
// nor the loop (each import below is behind __SYNC__, which the bundler folds away), and the app makes no request
// it didn't make before. On, Supabase's client loads only once there is a session to use, or on the sign-in screen.

import type { Run, StoredRun } from '../run'
import { keepPhoto, photoKeys } from '../store'
import { account, bind, keepsSignIn, LIMIT, MIXED, signedIn, whose, type Account, type Whose } from './account'
import { NotKept, NotUploaded, photoId, WrongCode, type Backend } from './backend'

export const syncOn = __SYNC__ !== null
/** Sync talks to a server on this computer, the local Supabase of the tests, not to PathoScan's. */
export const testServer = __SYNC__ !== null && /^https?:\/\/(127\.0\.0\.1|localhost)[:/]/.test(__SYNC__.url)

const off = () => Promise.reject(new Error('Sync is off'))
let backend: Promise<Backend> | undefined
const load = () => (backend ??= __SYNC__ ? import('./supabase').then((m) => m.supabaseBackend(__SYNC__!.url, __SYNC__!.key)) : off())
const code = () => (__SYNC__ ? import('./sync') : off())
const state = () => (__SYNC__ ? import('./state') : off())

let loop: Promise<() => void> | undefined
/** Starts the sync loop, in every tab: a pass does nothing until someone signs in, here or in another tab. */
export function startSync() {
  if (__SYNC__) loop ??= code().then((sync) => sync.startLoop(load))
}

/** Whose phone this is, signed in or not: the sign-in screen names its address. Whether this browser can keep a sign-in. */
export { keepsSignIn, MIXED, whose }

export async function sendCode(email: string) {
  await (await load()).sendCode(email)
}

/** Why a sign-in failed, each with its own words on the sign-in screen. */
export type SignInTrouble = 'wrong-code' | 'too-many' | 'offline' | 'server' | 'not-kept' | 'no-storage'

/** verifyCode's failure, before the code is used, in a browser that won't keep a sign-in (keepsSignIn). */
export class NoStorage extends Error {}

/** What a failed verifyCode means for the grower: only the server's own word makes a code wrong. */
export function signInTrouble(e: unknown): SignInTrouble {
  if (e instanceof NoStorage) return 'no-storage'
  if (e instanceof WrongCode) return 'wrong-code'
  if (e instanceof NotKept) return 'not-kept'
  const status = (e as { status?: number }).status
  if (status === 429) return 'too-many'
  return !status || navigator.onLine === false ? 'offline' : 'server'
}

/** What the grower reads on a phone that holds things of more than one account: nothing acts for any of them. */
export const MIXED_PHONE =
  'This phone has been used with more than one account, so in this version it backs up nothing. Your runs stay on this phone. Ask PathoScan for help.'

/**
 * Signs in, on the phone's account only. Once the server has checked the code, the phone is bound to the account
 * if it is a new phone or already that account's (account.ts bind); if it is another's, the session is dropped
 * before any tab can use it, and the reason comes back. A browser that won't keep a sign-in is told so before the
 * code is used. Once the phone is bound it stays bound, even if keeping the session then fails: the code was that
 * account's. Fails as signInTrouble says.
 */
export async function verifyCode(email: string, code: string): Promise<string | null> {
  if (!keepsSignIn()) throw new NoStorage()
  let phone: Whose = null
  let signingIn: Account | undefined
  const result = await (await load()).verifyCode(email, code, async (account) => {
    signingIn = account
    phone = await bind(account)
    return phone !== MIXED && phone.id === account.id
  })
  if (result === 'refused') return refused(phone, signingIn!)
  // Other tabs hear of the session from storage; this one starts a pass now.
  void loop?.then((now) => now())
  return null
}
const refused = (phone: Whose, account: Account) =>
  phone === MIXED
    ? MIXED_PHONE
    : !phone?.email
      ? 'This phone holds runs that belong to another account. In this version only that account can sign in on this phone.'
      : phone.email === account.email
        ? // The same address, another account: PathoScan removed the producer and added them again.
          `This phone is set up for an earlier account with the address ${phone.email}. In this version no other account can sign in on this phone, even a new one with the same address.`
        : `This phone is set up for ${phone.email}. In this version no other account can sign in on this phone, even one with no runs here.`

/** A run pulled from another phone and unchanged here: it opens read only. False with sync off. */
export async function fromServer(run: StoredRun): Promise<boolean> {
  return !!__SYNC__ && !!run.backup?.pulled && (await state()).serverCopy(run)
}

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

/** What Runs says of backups: the sign-in link, the lines above the runs, and each run's mark. */
export interface BackupStatus {
  signIn: string | null
  lines: string[]
  marks: Map<string, string>
}

/**
 * What Runs says when a load couldn't work out what is backed up (storage failed, or the account database didn't
 * answer): one line, and no link or mark, so nothing an earlier load claimed stands.
 */
/**
 * Calls `late` if `work` hasn't ended within LIMIT, however it is stuck: a screen then says it can't tell, and still
 * shows the answer if it comes. Changes nothing `work` does.
 */
export function whenLate(work: Promise<unknown>, late: () => void) {
  const timer = setTimeout(late, LIMIT)
  const stop = () => clearTimeout(timer)
  work.then(stop, stop)
}

export const cantTell = (): BackupStatus => ({ signIn: null, lines: ["Can't tell right now which runs are backed up."], marks: new Map() })

/**
 * With sync on: the sign-in link, the lines above the runs and each run's mark. Worked out from every run on the
 * phone each time, so it says only what is true. Null with sync off.
 */
export async function backupStatus(runs: Run[]): Promise<BackupStatus | null> {
  if (!__SYNC__) return null
  const { stateOf } = await state()
  const [photos, phone] = await Promise.all([photoKeys(), whose()])
  // Nothing on the phone names an account: every run is on it only, which the link's words already say.
  if (!phone) return { signIn: 'Sign in to back up new runs', lines: [], marks: new Map() }
  // Nothing acts for any account: no run is called backed up, nor kept here only, as some may be on the server.
  if (phone === MIXED) return { signIn: null, lines: [MIXED_PHONE], marks: new Map() }
  const states = await Promise.all(runs.map(async (r) => [r.id, await stateOf(r, photos, phone.id)] as const))
  const n = { 'backed-up': 0, waiting: 0, 'phone-only': 0, 'changed-here': 0, 'no-photo': 0 }
  for (const [, s] of states) if (s) n[s]++
  const lines = [
    n.waiting && count(n.waiting, 'run waiting to back up', 'runs waiting to back up'),
    n['phone-only'] && count(n['phone-only'], 'run kept on this phone only', 'runs kept on this phone only'),
    n['changed-here'] &&
      count(n['changed-here'], 'run from another phone changed here, kept on this phone only', 'runs from another phone changed here, kept on this phone only'),
    n['no-photo'] && count(n['no-photo'], 'run from another phone without its photo yet', 'runs from another phone without their photos yet'),
  ].filter((l): l is string => !!l)
  if (!lines.length && n['backed-up']) lines.push('All runs backed up')
  else if (!lines.length && signedIn(phone)) lines.push('Runs you read from now on are backed up')
  const mark = { waiting: 'Not backed up yet', 'phone-only': 'On this phone only', 'changed-here': 'Changed here, on this phone only', 'no-photo': 'Photo not here yet' }
  const marks = new Map(states.flatMap(([id, s]) => (s && s !== 'backed-up' ? [[id, mark[s]]] : [])))
  return { signIn: signedIn(phone) ? null : phone.email ? `Sign in again as ${phone.email} to back up` : 'Sign in again to back up', lines, marks }
}

/** Why a photo of a run read on another phone isn't on this phone. */
export type PhotoTrouble = 'not-uploaded' | 'offline' | 'signed-out' | 'full' | 'storage' | 'server'

/** Downloads the photo of a run read on another phone and keeps it here. Null once it is here, else why not. */
export async function fetchPhoto(runId: string, key: string): Promise<PhotoTrouble | null> {
  const phone = __SYNC__ && (await account())
  if (!phone) return 'signed-out'
  let jpeg: Blob
  try {
    jpeg = await (await load()).getPhoto(phone, runId, photoId(key))
  } catch (e) {
    if (e instanceof NotUploaded) return 'not-uploaded'
    const status = (e as { status?: number }).status
    if (status === 401 || status === 403) return 'signed-out'
    return status === undefined || navigator.onLine === false ? 'offline' : 'server'
  }
  try {
    await keepPhoto(runId, key, jpeg)
    return null
  } catch (e) {
    return (e as Error).name === 'QuotaExceededError' ? 'full' : 'storage'
  }
}
