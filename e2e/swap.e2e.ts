// One phone going from one build of the app to another on the same address, as an update or a rollback does
// (e2e/swap.ts serves main's last build before sync, this build with sync off, and this build with sync on, one at
// a time). An update from main must find every run as main left it; and a build with sync off, left open in a tab
// or rolled back to, must neither touch what sync keeps nor be undone by it.

import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { devices, expect, test, type BrowserContext, type Page } from '@playwright/test'
import { fullyBackedUp, line, lines, local, onServer, phone, producer, readRun, runItem, settle, signIn, toRuns } from './backup'
import { arm, newRun, steps } from './flow'
import { MAIN, out, type Build } from './swap'

const serve = (page: Page, build: Build) => page.request.get(`/__build?name=${build}`)

/**
 * Notes every call any page of `context` makes on localStorage, here in the test, so a call made by a document
 * since navigated away from still counts; each with the document that made it (its `window.doc`). With `refused`,
 * each call throws as in a browser that refuses localStorage.
 */
async function watchLocalStorage(context: BrowserContext, refused: boolean) {
  const calls: { doc: string; method: string }[] = []
  await context.exposeFunction('noteLocalStorage', (doc: string, method: string) => void calls.push({ doc, method }))
  await context.addInitScript((refused) => {
    const w = window as unknown as { doc: string; noteLocalStorage: (doc: string, method: string) => void }
    w.doc = crypto.randomUUID()
    for (const m of ['getItem', 'setItem', 'removeItem', 'clear', 'key'] as const) {
      const real = Storage.prototype[m] as (...args: unknown[]) => unknown
      ;(Storage.prototype as unknown as Record<string, unknown>)[m] = function (this: Storage, ...args: unknown[]) {
        w.noteLocalStorage(w.doc, m)
        if (refused) throw new DOMException('The operation is insecure.', 'SecurityError')
        return real.apply(this, args)
      }
    }
  }, refused)
  return calls
}

/** Every request any page or service worker of `context` makes. Playwright reports a service worker's own requests in Chromium only. */
function watchRequests(context: BrowserContext) {
  const requests: { url: string; worker: boolean }[] = []
  context.on('request', (r) => requests.push({ url: r.url(), worker: !!r.serviceWorker() }))
  return requests
}
const offOrigin = (requests: { url: string }[], page: Page) => requests.filter((r) => new URL(r.url).origin !== new URL(page.url()).origin).map((r) => r.url)

/** The page's databases, and every stored run as IndexedDB gives it back. */
const stored = (page: Page) =>
  page.evaluate(async () => {
    const databases = (await indexedDB.databases()).map((d) => `${d.name} v${d.version}`).sort()
    const runs = await new Promise<unknown[]>((done, fail) => {
      const open = indexedDB.open('pathoscan-field')
      open.onerror = () => fail(open.error)
      open.onsuccess = () => {
        const all = open.result.transaction('runs').objectStore('runs').getAll()
        all.onsuccess = () => (open.result.close(), done(all.result))
      }
    })
    return { databases, runs }
  })

for (const refused of [false, true])
  test(`a run saved part-way through the guide by main's build (${MAIN}), its timer running, goes on unchanged after the update to this build${refused ? ', with localStorage refused' : ''}`, async ({ page, context }, { project }) => {
    const requests = watchRequests(context)
    const calls = await watchLocalStorage(context, refused)
    await serve(page, 'main')
    await page.goto('/app.html')
    // Installed as a grower has it: main's service worker controls the page.
    await page.evaluate(() => navigator.serviceWorker.ready)
    await page.reload()
    expect(await page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true)
    await newRun(page, 'Upgrade North')
    await arm(page)
    await page.getByRole('button', { name: 'Done' }).click()
    await expect(page.getByText(`Step 2 of ${steps}`)).toBeVisible()
    await arm(page)
    await page.getByRole('button', { name: 'Start timer' }).click()
    await expect(page.getByRole('button', { name: 'Done' })).toBeVisible()
    await page.clock.fastForward('02:00')
    const before = await stored(page)
    expect(before.runs).toHaveLength(1)
    expect(before.runs[0]).toMatchObject({ schema: 6, steps: { preheat: { timerStartedAt: expect.any(Number) } } })

    // The update: this build's service worker is found, waits, and takes over when the grower taps Reload.
    await serve(page, 'normal')
    await page.evaluate(async () => (await navigator.serviceWorker.getRegistration('/app.html'))!.update())
    await expect(page.getByText('New version ready.')).toBeVisible({ timeout: 20_000 })
    await page.getByRole('button', { name: 'Reload', exact: true }).click()
    await expect(page.getByText('New version ready.')).toHaveCount(0)
    expect(await page.evaluate(async () => (await fetch('/app-version.json')).json())).toEqual({ build: 'swap-normal' })

    // The same step, its timer still running, and the stored run exactly as main left it.
    await expect(page.getByText(`Step 2 of ${steps}`)).toBeVisible()
    await expect(page.getByRole('button', { name: 'Start timer' })).toHaveCount(0)
    const [m, s] = (await page.getByRole('timer').textContent())!.split(':').map(Number)
    expect(m * 60 + s).toBeGreaterThan(17 * 60)
    expect(m * 60 + s).toBeLessThanOrEqual(18 * 60)
    expect(await stored(page)).toEqual(before)
    await arm(page)
    await page.getByRole('button', { name: 'Done' }).click()
    await expect(page.getByText(`Step 3 of ${steps}`)).toBeVisible()
    const after = await stored(page)
    expect(after.databases).toEqual(before.databases)
    expect(after.runs[0]).not.toHaveProperty('backup')
    // Not one call on localStorage by any document of either build, and no request off the site by a page or the worker.
    await page.evaluate(() => 0)
    expect(calls).toEqual([])
    expect(offOrigin(requests, page)).toEqual([])
    if (project.name.includes('chromium')) expect(requests.some((r) => r.worker)).toBe(true)
  })

// What a build holds, every file; and a list of words only sync's code has. A normal build must hold the same files
// as main's, by name less its hash, and none of these words. The list catches sync's own strings and the ordinary
// forms of its wording; it is a check against sync code coming back, not a proof that no other code of sync is there.
const files = (build: Build) =>
  readdirSync(join(out, build), { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile())
    .map((f) => relative(join(out, build), join(f.parentPath, f.name)))
    .sort()
const inventory = (build: Build) => files(build).map((f) => f.replace(/-[A-Za-z0-9_-]{8}(?=\.[a-z0-9]+$)/, '-HASH')).sort()
const SYNC_WORDS = [
  /supabase/i,
  /pathoscan-(account|session|phone|check|sync|runs)/,
  // back up, backs up, backed up, backing up, back-up, backup, backups
  /\bback(s|ed|ing)?[ -]?ups?\b/i,
  // sign in, signs in, signed in, signing in, sign-in, signin; and the same of out and up
  /\bsign(s|ed|ing)?[ -]?(in|out|up)\b/i,
  /\baccounts?\b/i,
  /\bsync(s|ed|ing)?\b/i,
  /localStorage/,
  /SHA-256/,
  /another phone|this phone only|stay on this phone/i,
  /\bpulled\b/,
  // The class name of the mark of a run not backed up.
  /\bunsent\b/,
]
/** Each sync word in a build's text files, as `file: word`. Its stylesheet keeps sync's few rules, which a build can't drop without a second stylesheet: their selectors are left out. */
const syncWords = (build: Build) =>
  files(build)
    .filter((f) => /\.(js|css|html|json|webmanifest)$/.test(f))
    .flatMap((f) => {
      let text = readFileSync(join(out, build, f), 'utf8')
      if (f.endsWith('.css')) text = text.replace(/\.(backup|signin|unsent)\b/g, '')
      return SYNC_WORDS.flatMap((word) => (word.test(text) ? [`${f}: ${text.match(word)![0]}`] : []))
    })

test(`the build with sync off holds the files main's build (${MAIN}) holds, and none of the listed words of sync: its keys, Supabase, accounts, signing in or out, backing up`, () => {
  expect(inventory('normal')).toEqual(inventory('main'))
  expect(syncWords('normal')).toEqual([])
  expect(syncWords('main')).toEqual([])
  // The words are found where they are: the build with sync on has them.
  expect(syncWords('sync').length).toBeGreaterThan(5)
})

test.describe('with sync on, then off, then on again', () => {
  test.skip(!local, 'The local Supabase is not running: npx supabase start')
  // A plain reload brings each build: no service worker in between.
  test.use({ serviceWorkers: 'block' })

  test("a build with sync off, on the same address, changes a run from another phone and one read here: the first is never called backed up nor overwritten, the second goes", async ({ page, browser }, { project }) => {
    const grower = await producer()
    await serve(page, 'sync')
    // Another phone of the same producer reads a run and backs it up.
    const { defaultBrowserType: _, ...device } = devices[project.name.includes('webkit') ? 'iPhone 14' : 'Pixel 7']
    const otherContext = await browser.newContext({ ...device, baseURL: test.info().project.use.baseURL })
    const other = await otherContext.newPage()
    await other.goto('/app.html')
    await signIn(other, grower.email)
    const theirs = await readRun(other, 'Their field')
    await toRuns(other)
    await settle(other, () => line(other).textContent(), 'All runs backed up')

    // This phone reads one of its own, and opens the other phone's, so its photo comes down.
    const calls = await watchLocalStorage(page.context(), false)
    await page.goto('/app.html')
    await signIn(page, grower.email)
    const mine = await readRun(page, 'My field')
    await toRuns(page)
    await runItem(page, 'Their field').getByRole('link').click()
    await expect(page.getByText('Changed only on the phone that read it.')).toBeVisible()
    await expect(page.locator('.shot img')).toBeVisible()
    await toRuns(page)
    await settle(page, () => line(page).textContent(), 'All runs backed up')
    expect((await fullyBackedUp(page)).sort()).toEqual([mine, theirs].sort())

    // The build with sync off takes this address: a rollback, or a tab left open from before.
    await serve(page, 'normal')
    const requests = watchRequests(page.context())
    await page.reload()
    expect(await page.evaluate(async () => (await fetch('/app-version.json')).json())).toEqual({ build: 'swap-normal' })
    const normal = await page.evaluate(() => (window as unknown as { doc: string }).doc)
    await expect(page.getByRole('heading', { name: 'Runs', exact: true })).toBeVisible()
    await expect(line(page)).toHaveCount(0)
    // It opens both as main does, and calls the held tube of each yellow.
    for (const field of ['Their field', 'My field']) {
      await runItem(page, field).getByRole('link').click()
      await arm(page)
      await page.getByRole('button', { name: 'Yellow' }).click()
      await expect(page.getByRole('heading', { name: '2 of 8 positive', exact: true })).toBeVisible()
      await toRuns(page)
    }
    await page.evaluate(() => 0)
    expect(calls.filter((c) => c.doc === normal)).toEqual([])
    expect(offOrigin(requests, page)).toEqual([])

    // Sync on again. The run read here goes with its change; the other phone's, changed here, is this phone's copy.
    await serve(page, 'sync')
    await page.reload()
    await expect(runItem(page, 'Their field')).toContainText('Changed here, on this phone only')
    await settle(page, () => lines(page).allTextContents(), ['1 run from another phone changed here, kept on this phone only'])
    const server = async () => new Map((await onServer(grower.id)).rows.map((r) => [r.id, r]))
    expect((await server()).get(mine)).toMatchObject({ version: 2, doc: { tappedPositives: 1 } })
    expect((await server()).get(theirs)).toMatchObject({ version: 1, doc: { tappedPositives: 0 } })
    expect(await fullyBackedUp(page)).toEqual([mine])

    // The other phone calls its tube pink. That comes down to no one here: this phone keeps its own copy.
    await runItem(other, 'Their field').getByRole('link').click()
    await arm(other)
    await other.getByRole('button', { name: 'Pink' }).click()
    await settle(other, async () => (await server()).get(theirs)?.version, 2)
    // A pass here lists the rows, sees the new version, and leaves this phone's copy alone.
    const listed = page.waitForResponse((r) => r.request().method() === 'GET' && /\/rest\/v1\/runs\?select=id%2Cversion%2Cdeleted_at/.test(r.url()))
    await page.evaluate(() => dispatchEvent(new Event('online')))
    await listed
    await page.waitForTimeout(1000)
    const here = (await phone(page)).runs.find((r) => r.id === theirs)!
    expect(here).toMatchObject({ tappedPositives: 1, backup: { version: 1 } })
    expect((await server()).get(theirs)).toMatchObject({ version: 2, doc: { tappedPositives: 0, taps: expect.arrayContaining(['neg']) } })
    // It opens as any run of this phone's.
    await runItem(page, 'Their field').getByRole('link').click()
    await expect(page.getByRole('heading', { name: '2 of 8 positive', exact: true })).toBeVisible()
    await expect(page.getByText('Changed only on the phone that read it.')).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Yellow', pressed: true })).toBeVisible()
    await otherContext.close()
  })
})
