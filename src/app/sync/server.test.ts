// The server's half of the account rule, against the local Supabase (npx supabase start) with the app's own
// Backend (supabase.ts) and sync loop: a session that changes during a pass makes its calls fail, never land in
// the other account, and the server takes writes only from producers it lists. Skipped when the stack isn't running.

import 'fake-indexeddb/auto'
import { execSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createClient } from '@supabase/supabase-js'
import { clear, createStore, keys } from 'idb-keyval'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RunRead } from '../../lib/readers'
import { sclerotinia } from '../assays/sclerotinia'
import { ROLES } from '../reader'
import { newRun, type Run } from '../run'
import { addRun, getRun, joined, retakePhoto, saveRead, setTap, storedRuns, takePhoto } from '../store'
import { bind, PHONE_KEY, SESSION_KEY, type Account } from './account'
import type { Backend } from './backend'
import { stateOf } from './state'
import { supabaseBackend } from './supabase'
import { syncOnce } from './sync'

const local = (() => {
  try {
    return JSON.parse(execSync('npx supabase status -o json', { stdio: ['ignore', 'pipe', 'ignore'] }).toString()) as Record<string, string>
  } catch {
    return null
  }
})()

describe.skipIf(!local)('against the local Supabase', () => {
  const admin = createClient(local?.API_URL ?? 'http://127.0.0.1', local?.SERVICE_ROLE_KEY ?? '-', { auth: { persistSession: false, autoRefreshToken: false } })
  const storage = new Map<string, string>()
  const runsDb = createStore('pathoscan-field', 'runs')
  const photosDb = createStore('pathoscan-photos', 'photos')
  const accountDb = createStore('pathoscan-account', 'account')
  let backend: Backend
  /** Each account and the session Supabase's client keeps for it, as stored in localStorage. */
  const sessions = new Map<string, string>()
  const made: string[] = []
  const keep = (account: Account) => storage.set(SESSION_KEY, sessions.get(account.id)!)

  /** A user signed in on the app's client by a code; `listed`: with a producers row, or with one marked deleted. */
  async function user(listed: 'listed' | 'unlisted' | 'deleted'): Promise<Account> {
    const email = `server-test-${randomUUID().slice(0, 8)}@example.com`
    const { data, error } = await admin.auth.admin.createUser({ email, email_confirm: true })
    if (error) throw error
    made.push(data.user.id)
    if (listed !== 'unlisted') await admin.from('producers').insert({ id: data.user.id, email, deleted_at: listed === 'deleted' ? new Date().toISOString() : null })
    const link = await admin.auth.admin.generateLink({ type: 'magiclink', email })
    if (link.error) throw link.error
    const account = await backend.verifyCode(email, link.data.properties.email_otp, async () => true)
    if (account === 'refused') throw new Error('refused')
    sessions.set(account.id, storage.get(SESSION_KEY)!)
    return account
  }

  let A: Account
  let B: Account
  beforeAll(async () => {
    // Supabase's client keeps its session in localStorage only in a browser: these stand in for one.
    vi.stubGlobal('localStorage', { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => storage.set(k, v), removeItem: (k: string) => storage.delete(k) })
    vi.stubGlobal('window', globalThis)
    vi.stubGlobal('document', { visibilityState: 'hidden', addEventListener() {}, removeEventListener() {} })
    vi.stubGlobal('__SYNC__', { url: local!.API_URL, key: local!.PUBLISHABLE_KEY })
    backend = supabaseBackend(local!.API_URL, local!.PUBLISHABLE_KEY)
    A = await user('listed')
    B = await user('listed')
  })
  afterAll(async () => {
    if (!local) return
    const { data: rows } = await admin.from('runs').select('id, owner').in('owner', made)
    for (const r of rows ?? []) {
      const { data: files } = await admin.storage.from('photos').list(`${r.owner}/${r.id}`)
      if (files?.length) await admin.storage.from('photos').remove(files.map((f) => `${r.owner}/${r.id}/${f.name}`))
    }
    await admin.from('runs').delete().in('owner', made)
    for (const id of made) await admin.auth.admin.deleteUser(id)
    vi.unstubAllGlobals()
  })
  beforeEach(async () => {
    await Promise.all([clear(runsDb), clear(photosDb), clear(accountDb)])
    storage.delete(PHONE_KEY)
    keep(A)
    expect(await bind(A)).toMatchObject({ id: A.id })
  })

  const read: RunRead = {
    status: 'ok',
    flags: [],
    tubes: ROLES.map((r, i) => ({ call: r === 'pc' || i === 2 ? 'pos' : i === 4 ? 'held' : 'neg', reason: '' })),
  }
  const regions = ROLES.map((_, i) => ({ x0: i, y0: 0, x1: i + 1, y1: 1, cx: i, cy: 0 }))
  const jpeg = (text: string) => new Blob([text], { type: 'image/jpeg' })
  async function readRun(): Promise<Run> {
    const run = newRun(sclerotinia, { field: 'Server field', notes: '' })
    await addRun(run)
    await takePhoto({ id: run.id, take: 0 }, jpeg(`photo of ${run.id}`))
    expect(await saveRead({ id: run.id, take: 1 }, regions, ROLES, read, 3)).toBe(true)
    await joined()
    return (await getRun(run.id))!
  }
  const state = async (id: string) => stateOf((await getRun(id))!, new Set((await keys(photosDb)).map(String)), A.id)
  const row = async (id: string) => (await admin.from('runs').select('owner, version, doc').eq('id', id).maybeSingle()).data
  const objects = async (account: Account, id: string) => ((await admin.storage.from('photos').list(`${account.id}/${id}`)).data ?? []).map((f) => f.name)
  /** The app's backend, with B's session written just before its `nth` call of `method`. */
  const swapAt = (method: keyof Backend, nth = 1): Backend =>
    new Proxy(backend, {
      get: (target, k: keyof Backend) =>
        (...args: never[]) => {
          if (k === method && !--nth) keep(B)
          return (target[k] as (...a: never[]) => unknown)(...args)
        },
    })

  it('a session swapped before a first push: the server refuses it, the run stays waiting, and B holds nothing', async () => {
    const run = await readRun()
    await syncOnce(swapAt('pushRun'), A)
    expect(await row(run.id)).toBeNull()
    expect(await state(run.id)).toBe('waiting')
    keep(A)
    await syncOnce(backend, A)
    expect(await row(run.id)).toMatchObject({ owner: A.id, version: 1 })
    expect(await objects(A, run.id)).toHaveLength(1)
    expect(await state(run.id)).toBe('backed-up')
  })

  it('a session swapped before a later push or a photo: the row stays as it was and the run waits', async () => {
    const run = await readRun()
    await syncOnce(backend, A)
    await setTap(run, 4, 'pos')
    await syncOnce(swapAt('pushRun'), A)
    expect(await row(run.id)).toMatchObject({ owner: A.id, version: 1, doc: { taps: Array(10).fill(null) } })
    expect(await state(run.id)).toBe('waiting')
    keep(A)
    await retakePhoto((await getRun(run.id))!)
    await takePhoto((await getRun(run.id))!, jpeg('second'))
    await syncOnce(swapAt('uploadPhoto'), A)
    expect(await row(run.id)).toMatchObject({ owner: A.id, version: 2 })
    expect(await objects(A, run.id)).toHaveLength(1)
    expect(await objects(B, run.id)).toEqual([])
    expect(await state(run.id)).toBe('waiting')
  })

  it('a session swapped before a pull lists or fetches: nothing of B’s is stored here', async () => {
    const theirs = newRun(sclerotinia, { field: 'B’s field', notes: '' })
    const ours = newRun(sclerotinia, { field: 'From A’s other phone', notes: '' })
    await admin.from('runs').insert([
      { id: theirs.id, owner: B.id, doc: theirs },
      { id: ours.id, owner: A.id, doc: ours },
    ])
    for (const swapped of [swapAt('listRuns'), swapAt('getRuns')]) {
      await syncOnce(swapped, A)
      expect((await storedRuns()).map((r) => r.id)).toEqual([])
      keep(A)
    }
    // Under A's session the pull brings A's rows, the other phone's among them, and still nothing of B's.
    await syncOnce(backend, A)
    const stored = await storedRuns()
    expect(stored.find((r) => r.id === ours.id)?.backup).toMatchObject({ owner: A.id, pulled: true })
    expect(stored.find((r) => r.id === theirs.id)).toBeUndefined()
    expect(new Set(stored.map((r) => r.backup?.owner))).toEqual(new Set([A.id]))
  })

  it('B’s session written before a pass starts its calls: nothing of B’s is stored here, and nothing lands in B’s rows', async () => {
    const run = await readRun()
    const theirs = newRun(sclerotinia, { field: 'B’s own', notes: '' })
    await admin.from('runs').insert({ id: theirs.id, owner: B.id, doc: theirs })
    keep(B)
    await syncOnce(backend, A)
    expect(await storedRuns()).toEqual([expect.objectContaining({ id: run.id })])
    expect(await row(run.id)).toBeNull()
    expect(await row(theirs.id)).toMatchObject({ owner: B.id, version: 1 })
    expect(await state(run.id)).toBe('waiting')
    keep(A)
    await syncOnce(backend, A)
    expect(await row(run.id)).toMatchObject({ owner: A.id })
  })

  it('takes no run or photo from a user who is not a listed producer, or one marked deleted', async () => {
    for (const kind of ['unlisted', 'deleted'] as const) {
      const them = await user(kind)
      keep(them)
      const run = { ...newRun(sclerotinia, { field: 'Not listed', notes: '' }), photoKey: `${randomUUID()}/p` }
      await expect(backend.pushRun(them, run, null)).rejects.toMatchObject({ code: '42501' })
      expect(await row(run.id)).toBeNull()
      // A row of theirs from before: neither changed nor given a photo.
      const doc = { ...run, photoKey: `${run.id}/p` }
      await admin.from('runs').insert({ id: run.id, owner: them.id, doc })
      await expect(backend.pushRun(them, { ...doc, notes: 'changed' }, 1)).rejects.toMatchObject({ code: '42501' })
      expect(await row(run.id)).toMatchObject({ version: 1, doc: { notes: '' } })
      await expect(backend.uploadPhoto(them, run.id, 'p', jpeg('p'))).rejects.toBeTruthy()
      expect(await objects(them, run.id)).toEqual([])
    }
  })
})
