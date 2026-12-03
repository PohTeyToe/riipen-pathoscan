// What sync's end-to-end tests share: the local Supabase (npx supabase start) and its admin API, producers made as
// PathoScan would, codes read from Mailpit, sign-in and a run read as a grower does them, what a phone holds, and the
// two checks of what "backed up" means. Document confirmed: each run whose document the server confirmed holding is
// that document there. Fully backed up: each run the app counts as backed up has that document on the server and a
// photo there of the same bytes as the phone's.

import { execSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { expect, type Page, type Route } from '@playwright/test'
import { createClient } from '@supabase/supabase-js'
import { arm, newRun, readPhoto, syntheticPhoto, walkGuide } from './flow'

/** The local stack's addresses and keys, as the CLI gives them; null when it isn't running. The secret key stays in this file's process. */
export const local = (() => {
  try {
    return JSON.parse(execSync('npx supabase status -o json', { stdio: ['ignore', 'pipe', 'ignore'] }).toString()) as Record<string, string>
  } catch {
    return null
  }
})()
export const admin = createClient(local?.API_URL ?? 'http://127.0.0.1:54321', local?.SERVICE_ROLE_KEY ?? '-', { auth: { persistSession: false, autoRefreshToken: false } })
export const mailpit = local?.MAILPIT_URL ?? local?.INBUCKET_URL

/** A producer PathoScan has added: signups are off, so the admin API makes the account. */
export async function producer() {
  const email = `grower-${randomUUID().slice(0, 8)}@example.com`
  const { data, error } = await admin.auth.admin.createUser({ email, email_confirm: true })
  if (error) throw error
  await admin.from('producers').insert({ id: data.user.id, email, name: 'Test grower' })
  return { email, id: data.user.id }
}

/** The messages Mailpit holds for `email`. */
export const inbox = async (email: string) =>
  (await (await fetch(`${mailpit}/api/v1/search?query=${encodeURIComponent(`to:"${email}"`)}`)).json()).messages as { ID: string; Created: string }[]

/** The newest code mailed to `email` after `since`, from Mailpit's inbox. */
export async function codeFor(email: string, since: number): Promise<string> {
  let code: string | undefined
  await expect
    .poll(async () => {
      const message = (await inbox(email)).find((m) => Date.parse(m.Created) >= since - 1000)
      if (!message) return undefined
      const text = (await (await fetch(`${mailpit}/api/v1/message/${message.ID}`)).json()).Text as string
      return (code = /\b\d{6}\b/.exec(text)?.[0])
    })
    .toBeTruthy()
  return code!
}

/** On the sign-in screen: sends a code to `email` and types it in, as a grower does. */
export async function typeCode(page: Page, email: string) {
  await page.getByLabel('Email').fill(email)
  const since = Date.now()
  await page.getByRole('button', { name: 'Send code' }).click()
  await expect(page.getByText("If this address is on PathoScan's list, a code is on its way.")).toBeVisible()
  await page.getByLabel('Code').fill(await codeFor(email, since))
}

/** Signs in from Runs' link with a code, as a grower does: the phone's first sign-in, or again as its account. */
export async function signIn(page: Page, email: string) {
  await page.getByRole('link', { name: /^Sign in (to back up new runs|again as )/ }).click()
  await expect(page.getByText('This is a test build. It backs up to a test server')).toBeVisible()
  await typeCode(page, email)
  await page.getByRole('button', { name: 'Sign in and back up' }).click()
  await expect(page.getByRole('heading', { name: 'Runs', exact: true })).toBeVisible()
}

/**
 * A new run read on this phone, through the guide: its result on screen. Seed 12: one positive, one held tube.
 * `meanwhile` runs once the run is made, before the guide.
 */
export async function readRun(page: Page, field: string, meanwhile?: () => Promise<void>) {
  await newRun(page, field)
  await meanwhile?.()
  await walkGuide(page, async () => {})
  await arm(page)
  await readPhoto(page, syntheticPhoto('row', { seed: 12 }))
  await expect(page.getByRole('heading', { name: '1 of 8 positive', exact: true })).toBeVisible()
  return decodeURIComponent(page.url().split('#/run/')[1])
}

export const line = (page: Page) => page.locator('.backup')
export const lines = (page: Page) => page.locator('.backup p')
export const runItem = (page: Page, field: string) => page.getByRole('listitem').filter({ hasText: field })
export const toRuns = (page: Page) => page.getByRole('link', { name: '‹ Runs' }).click()
/** Moves the page's clock on a second at a time until `check` passes: the pass a change starts, a second after it. */
export const settle = (page: Page, check: () => Promise<unknown>, expected: unknown, timeout = 15_000) =>
  expect.poll(async () => (await page.clock.runFor(1000), check()), { timeout }).toEqual(expected)

/**
 * Makes IndexedDB writes fail as on a phone whose storage is full, while `window.full` isn't false: in the photo
 * database (`photos`), or in any database but the runs' and the photos' (`others`).
 */
export const fullStorage = (page: Page, where: 'photos' | 'others') =>
  page.addInitScript((where) => {
    for (const m of ['put', 'add'] as const) {
      const real = IDBObjectStore.prototype[m]
      IDBObjectStore.prototype[m] = function (this: IDBObjectStore, ...args: Parameters<IDBObjectStore['put']>) {
        const db = this.transaction.db.name
        const hit = where === 'photos' ? db === 'pathoscan-photos' : db !== 'pathoscan-field' && db !== 'pathoscan-photos'
        if (hit && (window as { full?: boolean }).full !== false) throw new DOMException('The quota has been exceeded.', 'QuotaExceededError')
        return real.apply(this, args)
      }
    }
  }, where)

export interface Stored {
  id: string
  photoKey?: string
  backup?: { owner: string; pulled?: true; version: number | null; doc: string | null; photo: string | null }
  [k: string]: unknown
}

/** What a phone holds: its runs and photos, read straight from IndexedDB. */
export async function phone(page: Page) {
  const held = await page.evaluate(async () => {
    const names = new Set((await indexedDB.databases()).map((d) => d.name))
    const all = (db: string, store: string) =>
      new Promise<Map<string, unknown>>((done, fail) => {
        if (!names.has(db)) return done(new Map())
        const open = indexedDB.open(db)
        open.onerror = () => fail(open.error)
        open.onsuccess = () => {
          const tx = open.result.transaction(store)
          const keys = tx.objectStore(store).getAllKeys()
          const values = tx.objectStore(store).getAll()
          tx.oncomplete = () => done((open.result.close(), new Map(keys.result.map((k, i) => [String(k), values.result[i]]))))
          tx.onerror = () => fail(tx.error)
        }
      })
    const [runs, saved] = await Promise.all([all('pathoscan-field', 'runs'), all('pathoscan-photos', 'photos')])
    const photos = [...saved].map(([k, p]) => [k, Array.from(new Uint8Array((p as { bytes: ArrayBuffer }).bytes))] as const)
    return { runs: [...runs.values()] as Stored[], photos }
  })
  return { runs: held.runs, photos: new Map(held.photos) }
}

/** The document as the server keeps it, and its fingerprint as the app works it out (src/app/sync/state.ts). */
export const docOf = ({ backup: _, ...doc }: Stored) => JSON.parse(JSON.stringify(doc))
export const canonical = (v: unknown): unknown =>
  Array.isArray(v) ? v.map(canonical) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canonical((v as Record<string, unknown>)[k])])) : v
export const fingerprint = (run: Stored) => createHash('sha256').update(JSON.stringify(canonical(docOf(run)))).digest('hex')
export const photoId = (key: string) => key.split('/')[1]

/** Each run on the phone whose document the server confirmed holding is that document there. Gives their ids. */
export async function documentConfirmed(page: Page) {
  const checked: string[] = []
  for (const run of (await phone(page)).runs) {
    const b = run.backup
    if (!b || b.version === null) continue
    const { data: row } = await admin.from('runs').select('version, doc').eq('id', run.id).maybeSingle()
    // Read here: confirmed when the server took this document. Pulled: when the server still has the version pulled
    // and the run is unchanged here since.
    if (b.doc !== fingerprint(run) || (b.pulled && row?.version !== b.version)) continue
    expect(row?.doc, `run ${run.id} on the server`).toEqual(docOf(run))
    checked.push(run.id)
  }
  return checked
}

/**
 * Each run the app counts as backed up (read here: document and photo confirmed; pulled: unchanged here, and its photo here) has this
 * document on the server and a photo there with the phone's bytes. Gives their ids.
 */
export async function fullyBackedUp(page: Page) {
  const held = await phone(page)
  const checked: string[] = []
  for (const run of held.runs) {
    const b = run.backup
    const photo = run.photoKey && held.photos.get(run.photoKey)
    const counted = b && b.doc === fingerprint(run) && (b.pulled ? !run.photoKey || photo : !run.photoKey || b.photo === photoId(run.photoKey))
    if (!counted) continue
    const { data: row } = await admin.from('runs').select('owner, doc').eq('id', run.id).single()
    expect(row?.doc, `run ${run.id} on the server`).toEqual(docOf(run))
    if (run.photoKey) {
      expect(photo, `run ${run.id}'s photo on the phone`).toBeTruthy()
      const { data: blob } = await admin.storage.from('photos').download(`${row!.owner}/${run.id}/${photoId(run.photoKey)}.jpg`)
      expect(blob, `run ${run.id}'s photo on the server`).not.toBeNull()
      expect(Buffer.from(await blob!.arrayBuffer()).equals(Buffer.from(photo as number[]))).toBe(true)
    }
    checked.push(run.id)
  }
  return checked
}

/** The server's rows and photo objects of a producer. */
export async function onServer(owner: string) {
  const { data: rows } = await admin.from('runs').select('id, version, doc').eq('owner', owner)
  const objects: string[] = []
  for (const run of rows ?? []) {
    const { data } = await admin.storage.from('photos').list(`${owner}/${run.id}`)
    objects.push(...(data ?? []).map((o) => `${run.id}/${o.name}`))
  }
  return { rows: rows ?? [], objects }
}

/** Cuts photo uploads as if the signal dropped right after the document went. Gives what restores them. */
export async function cutPhotos(page: Page) {
  const cut = (route: Route) => (route.request().method() === 'POST' ? route.abort('internetdisconnected') : route.fallback())
  await page.route('**/storage/v1/object/photos/**', cut)
  return () => page.unroute('**/storage/v1/object/photos/**', cut)
}

