// The time limit on the account database (account.ts records): an open that never ends makes a read or a sign-in
// fail after five seconds, a call the database starts only after that writes nothing, and an open that fails at
// once leaves no timer behind. In a file of its own: it leaves this process's account database blocked for a while.

import 'fake-indexeddb/auto'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { SESSION_KEY, type Account } from './account'

const A: Account = { id: 'producer-a', email: 'a@example.com' }
const storage = new Map<string, string>([[SESSION_KEY, JSON.stringify({ user: A })]])

beforeAll(() => {
  vi.stubGlobal('__SYNC__', { url: 'http://127.0.0.1:54321', key: 'local' })
  vi.stubGlobal('localStorage', { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => storage.set(k, v), removeItem: (k: string) => storage.delete(k) })
  // Only the limit's timer is faked: fake-indexeddb runs on setImmediate.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
})
afterAll(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

/** Lets IndexedDB's queued work run, with the faked clock standing still. */
const settle = async () => {
  for (let i = 0; i < 50; i++) await new Promise((go) => setImmediate(go))
}

describe('the account database’s time limit', () => {
  it('an open that fails at once fails the call at once, and no timer is left to fail later', async () => {
    const { whose } = await import('./account')
    const open = indexedDB.open.bind(indexedDB)
    const refused = vi.spyOn(indexedDB, 'open').mockImplementation((name: string, version?: number) => {
      if (name === 'pathoscan-account') throw new DOMException('Refused', 'SecurityError')
      return open(name, version)
    })
    await expect(whose()).rejects.toThrow('Refused')
    refused.mockRestore()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('an open that never ends fails a read and a sign-in after five seconds; once it ends, the sign-in that gave up writes nothing', async () => {
    const { account, bind, whose } = await import('./account')
    // Another tab holds the database open while its deletion waits: no new open ends until that tab closes.
    const held = await new Promise<IDBDatabase>((done) => {
      const open = indexedDB.open('pathoscan-account', 1)
      open.onupgradeneeded = () => open.result.createObjectStore('account')
      open.onsuccess = () => done(open.result)
    })
    let deleted = false
    const deleting = indexedDB.deleteDatabase('pathoscan-account')
    deleting.onsuccess = () => (deleted = true)

    const read = whose()
    const signIn = bind(A)
    const acting = account()
    const failures = [expect(read).rejects.toThrow("didn't answer"), expect(signIn).rejects.toThrow("didn't answer")]
    await settle()
    await vi.advanceTimersByTimeAsync(4999)
    await settle()
    expect(vi.getTimerCount()).toBeGreaterThan(0)
    await vi.advanceTimersByTimeAsync(1)
    await Promise.all(failures)
    expect(await acting).toBeNull()

    // The other tab closes: the deletion goes through, then the waiting opens, and the late sign-in binds nothing.
    held.close()
    await settle()
    expect(deleted).toBe(true)
    await settle()
    const left = await new Promise<unknown>((done) => {
      const open = indexedDB.open('pathoscan-account')
      open.onupgradeneeded = () => open.result.createObjectStore('account')
      open.onsuccess = () => {
        const get = open.result.transaction('account').objectStore('account').get('phone')
        get.onsuccess = () => (open.result.close(), done(get.result))
      }
    })
    expect(left).toBeUndefined()
    expect(storage.has('pathoscan-phone')).toBe(false)
  })
})
