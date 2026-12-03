// Sync against the local Supabase (npx supabase start), on the build with sync on (playwright.config.ts). Each test
// signs in producers of its own, made with the admin API as PathoScan would, by the code Mailpit received.
// After every test two things hold on every phone it opened. Document confirmed: each run whose document the
// server confirmed holding is that document there. Fully backed up: each run the app counts as backed up has that
// document on the server and a photo there of the same bytes as the phone's. Each test asserts the one it means.

import { randomUUID } from 'node:crypto'
import { devices, expect, test, type Browser, type BrowserContext, type Page, type Route } from '@playwright/test'
import { admin, codeFor, cutPhotos, docOf, documentConfirmed, fingerprint, fullStorage, fullyBackedUp, inbox, line, lines, local, onServer, phone, photoId, producer, readRun, runItem, settle, signIn, toRuns, typeCode, type Stored } from './backup'
import { arm, newRun, readPhoto, syntheticPhoto, walkGuide } from './flow'

test.skip(!local, 'The local Supabase is not running: npx supabase start')

// Every phone a test opens, so both checks run on each after the test.
let phones: Page[] = []
test.beforeEach(() => {
  phones = []
})
test.afterEach(async ({ page }) => {
  for (const p of new Set([page, ...phones]))
    if (!p.isClosed()) {
      await documentConfirmed(p)
      await fullyBackedUp(p)
    }
})

/** A second phone of the same producer: its own browser storage, the same device as the test's. */
async function secondPhone(browser: Browser, project: string): Promise<{ context: BrowserContext; page: Page }> {
  const { defaultBrowserType: _, ...device } = devices[project.includes('webkit') ? 'iPhone 14' : 'Pixel 7']
  const context = await browser.newContext({ ...device, baseURL: test.info().project.use.baseURL })
  const page = await context.newPage()
  phones.push(page)
  return { context, page }
}

test('only a producer PathoScan added gets a code: an unknown address gets the same answer, no code and no account', async ({ page }) => {
  const stranger = `stranger-${randomUUID().slice(0, 8)}@example.com`
  await page.goto('/app.html#/sign-in')
  await page.getByLabel('Email').fill(stranger)
  await page.getByRole('button', { name: 'Send code' }).click()
  await expect(page.getByText("If this address is on PathoScan's list, a code is on its way.")).toBeVisible()
  await page.waitForTimeout(2000)
  expect(await inbox(stranger)).toEqual([])
  const { data } = await admin.auth.admin.listUsers({ perPage: 1000 })
  expect(data.users.map((u) => u.email)).not.toContain(stranger)
})

test('the sign-in screen of a build against the local Supabase says so, and promises nothing not built', async ({ page }) => {
  await page.goto('/app.html#/sign-in')
  const screen = page.getByRole('main')
  await expect(screen).toContainText('This is a test build. It backs up to a test server on the computer it was built on, not to PathoScan')
  await expect(screen).toContainText('Runs read before you sign in stay on this phone only. Signed out, nothing leaves this phone.')
  await expect(screen).not.toContainText(/delete|Canada|in the US/)
})

test('a run read with no signal, after the session needed refreshing, backs up when signal returns', async ({ page, context }) => {
  const grower = await producer()
  await page.goto('/app.html')
  await expect(line(page)).toHaveText('Sign in to back up new runs')
  await signIn(page, grower.email)
  await expect(line(page)).toHaveText('Runs you read from now on are backed up')

  await context.setOffline(true)
  // Two hours on, and left there: the access token is out of date, and with no signal it can't be refreshed.
  const id = await readRun(page, 'Offline field', () => page.clock.fastForward('02:00:00'))
  await toRuns(page)
  await expect(line(page)).toHaveText('1 run waiting to back up')
  await expect(runItem(page, 'Offline field')).toContainText('Not backed up yet')
  expect((await onServer(grower.id)).rows).toEqual([])

  // Signal back: the online event starts a pass, which refreshes the session first.
  const refreshed = page.waitForRequest(/\/auth\/v1\/token\?grant_type=refresh_token/)
  await context.setOffline(false)
  await refreshed
  await expect(line(page)).toHaveText('All runs backed up', { timeout: 15_000 })
  await expect(runItem(page, 'Offline field')).not.toContainText('Not backed up yet')
  const server = await onServer(grower.id)
  expect(server.rows.map((r) => [r.id, r.version])).toEqual([[id, 1]])
  expect(server.objects).toHaveLength(1)
  expect(await fullyBackedUp(page)).toEqual([id])
})

test('a cut between the document and the photo: the server has no photo and the app does not say backed up; then one run and one photo', async ({ page }) => {
  const grower = await producer()
  await page.goto('/app.html')
  await signIn(page, grower.email)
  const restore = await cutPhotos(page)
  const id = await readRun(page, 'Cut field')
  await settle(page, async () => (await onServer(grower.id)).rows.map((r) => r.id), [id])
  await toRuns(page)
  await expect(line(page)).toHaveText('1 run waiting to back up')
  await expect(runItem(page, 'Cut field')).toContainText('Not backed up yet')
  expect((await onServer(grower.id)).objects).toEqual([])
  expect(await documentConfirmed(page)).toEqual([id])
  expect(await fullyBackedUp(page)).toEqual([])

  // Restored: the next pass, on the loop's timer, sends only the photo.
  await restore()
  await expect.poll(async () => (await page.clock.runFor(30_000), line(page).textContent()), { timeout: 30_000 }).toBe('All runs backed up')
  const server = await onServer(grower.id)
  expect(server.rows.map((r) => [r.id, r.version])).toEqual([[id, 1]])
  expect(server.objects).toHaveLength(1)
  expect(await fullyBackedUp(page)).toEqual([id])
})

test('a second phone of the same producer sees the run read only, its photo and its later taps', async ({ page, browser }, { project }) => {
  const grower = await producer()
  await page.goto('/app.html')
  await signIn(page, grower.email)
  const id = await readRun(page, 'Shared field')
  await toRuns(page)
  await settle(page, () => line(page).textContent(), 'All runs backed up')

  const other = await secondPhone(browser, project.name)
  await other.page.goto('/app.html')
  await signIn(other.page, grower.email)
  await expect(runItem(other.page, 'Shared field')).toContainText('Call 1 held tube')
  await expect(runItem(other.page, 'Shared field')).toContainText('Photo not here yet')
  await expect(line(other.page)).toHaveText('1 run from another phone without its photo yet')
  await runItem(other.page, 'Shared field').getByRole('link').click()
  await expect(other.page.getByRole('heading', { name: '1 of 8 positive', exact: true })).toBeVisible()
  await expect(other.page.getByText('Changed only on the phone that read it.')).toBeVisible()
  await expect(other.page.getByText('Held, not called yet')).toBeVisible()
  await expect(other.page.getByRole('button', { name: 'Yellow' })).toHaveCount(0)
  await expect(other.page.getByRole('button', { name: 'Retake photo' })).toHaveCount(0)
  // The photo came down when the run opened: the same bytes as the reader read.
  await expect(other.page.locator('.shot img')).toBeVisible()
  expect(await fullyBackedUp(other.page)).toEqual([id])
  await other.page.getByRole('link', { name: '‹ Runs' }).click()
  await expect(line(other.page)).toHaveText('All runs backed up')

  // The first phone calls the held tube; the second shows the call once it syncs (here, on opening again).
  await page.getByRole('link', { name: /Shared field/ }).click()
  await arm(page)
  await page.getByRole('button', { name: 'Yellow' }).click()
  await expect(page.getByRole('heading', { name: '2 of 8 positive', exact: true })).toBeVisible()
  await settle(page, async () => (await onServer(grower.id)).rows[0]?.version, 2)
  await other.page.reload()
  await runItem(other.page, 'Shared field').getByRole('link').click()
  await expect(other.page.getByRole('heading', { name: '2 of 8 positive', exact: true })).toBeVisible()
  await expect(other.page.getByText('Your call: yellow')).toBeVisible()
  expect(await fullyBackedUp(other.page)).toEqual([id])
  await other.context.close()
})

test('a run read while signed in is backed up though every write outside the runs and photos fails', async ({ page }) => {
  // 32dc646 enrolled the run in a database of its own after the read: with that write failing, the run never
  // went and the line said all was backed up. Now nothing but the run's own write says it is to be backed up.
  const grower = await producer()
  await fullStorage(page, 'others')
  await page.goto('/app.html')
  // Signing in stores the phone's account, a write that must go: the writes fail from then on.
  await page.evaluate(() => ((window as { full?: boolean }).full = false))
  await signIn(page, grower.email)
  await page.evaluate(() => ((window as { full?: boolean }).full = true))
  const id = await readRun(page, 'Full phone')
  await settle(page, async () => (await onServer(grower.id)).objects.length, 1)
  await toRuns(page)
  await expect(line(page)).toHaveText('All runs backed up')
  expect(await fullyBackedUp(page)).toEqual([id])
})

test('a run read in a tab opened signed out, after signing in in another tab, is backed up', async ({ page, context }) => {
  const grower = await producer()
  await page.goto('/app.html')
  await expect(line(page)).toHaveText('Sign in to back up new runs')
  const other = await context.newPage()
  phones.push(other)
  await other.goto('/app.html')
  await signIn(other, grower.email)
  // The first tab, never reloaded, reads a run: it is backed up, and the tab's line says so.
  const id = await readRun(page, 'Other tab')
  await settle(page, async () => (await onServer(grower.id)).objects.length, 1)
  expect((await onServer(grower.id)).rows.map((r) => r.id)).toEqual([id])
  await toRuns(page)
  await expect(line(page)).toHaveText('All runs backed up')
  expect(await fullyBackedUp(page)).toEqual([id])
})

test('the Runs line counts every run not backed up: one read signed out, one waiting for its photo, and one from another phone without it', async ({ page, browser }, { project }) => {
  const grower = await producer()
  await page.goto('/app.html')
  await readRun(page, 'Before sign-in')
  await toRuns(page)
  await expect(line(page)).toHaveText('Sign in to back up new runs')
  await signIn(page, grower.email)
  await expect(line(page)).toHaveText('1 run kept on this phone only')
  await expect(runItem(page, 'Before sign-in')).toContainText('On this phone only')

  const restore = await cutPhotos(page)
  const id = await readRun(page, 'Photo held up')
  await settle(page, async () => (await onServer(grower.id)).rows.length, 1)
  await toRuns(page)
  await expect(lines(page)).toHaveText(['1 run waiting to back up', '1 run kept on this phone only'])
  await expect(runItem(page, 'Photo held up')).toContainText('Not backed up yet')

  const other = await secondPhone(browser, project.name)
  await other.page.goto('/app.html')
  await signIn(other.page, grower.email)
  await expect(line(other.page)).toHaveText('1 run from another phone without its photo yet')
  await expect(runItem(other.page, 'Photo held up')).toContainText('Photo not here yet')
  expect(await fullyBackedUp(other.page)).toEqual([])

  await restore()
  await expect.poll(async () => (await page.clock.runFor(30_000), line(page).textContent()), { timeout: 30_000 }).toBe('1 run kept on this phone only')
  expect(await fullyBackedUp(page)).toEqual([id])
  await other.context.close()
})

/** What the phone's own account record holds (src/app/sync/account.ts), read straight from IndexedDB. */
const bound = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<unknown>((done, fail) => {
        const open = indexedDB.open('pathoscan-account')
        open.onerror = () => fail(open.error)
        open.onupgradeneeded = () => open.transaction!.abort()
        open.onsuccess = () => {
          const read = open.result.transaction('account').objectStore('account').get('phone')
          read.onsuccess = () => (open.result.close(), done(read.result ?? null))
        }
      }).catch(() => null),
  )
const sessionUser = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem('pathoscan-session') ?? 'null')?.user?.id ?? null)
/** The sign-in has answered: Runs, signed in, or a message why not. */
const answered = (page: Page) => expect(page.locator('.alert').or(page.getByRole('heading', { name: 'Runs', exact: true }))).toBeVisible()
const refusal = (email: string) =>
  `This phone is set up for ${email}. In this version no other account can sign in on this phone, even one with no runs here.`

test('a phone signed in as one account refuses another once its code is checked, names the address it is set up for, and keeps nothing of the other', async ({ page }) => {
  const a = await producer()
  const b = await producer()
  await page.goto('/app.html')
  await signIn(page, a.email)
  const id = await readRun(page, 'Account A')
  await toRuns(page)
  await settle(page, () => line(page).textContent(), 'All runs backed up')

  await page.goto('/app.html#/sign-in')
  // B's address gets a code: the phone decides by the account the server names once the code is checked.
  await typeCode(page, b.email)
  await page.getByRole('button', { name: 'Sign in and back up' }).click()
  await answered(page)
  expect(await sessionUser(page)).toBe(a.id)
  await expect(page.getByText(refusal(a.email))).toBeVisible()
  await expect(page.getByLabel('Code')).toHaveCount(0)
  expect(await bound(page)).toEqual({ id: a.id, email: a.email })
  expect(await page.evaluate(() => Object.keys(localStorage).sort())).toEqual(['pathoscan-phone', 'pathoscan-session'])
  expect((await onServer(b.id)).rows).toEqual([])
  // Before the grower types, the screen says which address this phone is set up for.
  await page.reload()
  await expect(page.getByText(`This phone is set up for ${a.email}. In this version only that account can sign in on it.`)).toBeVisible()
  await expect(page.getByLabel('Email')).toHaveValue(a.email)
  await page.getByRole('link', { name: '‹ Runs' }).click()
  await expect(line(page)).toHaveText('All runs backed up')
  expect(await fullyBackedUp(page)).toEqual([id])
})

test('a phone signed in as one account with no runs at all refuses another', async ({ page }) => {
  const a = await producer()
  const b = await producer()
  await page.goto('/app.html')
  await signIn(page, a.email)
  await expect(line(page)).toHaveText('Runs you read from now on are backed up')
  await page.goto('/app.html#/sign-in')
  await typeCode(page, b.email)
  await page.getByRole('button', { name: 'Sign in and back up' }).click()
  await answered(page)
  expect(await sessionUser(page)).toBe(a.id)
  await expect(page.getByText(refusal(a.email))).toBeVisible()
  expect(await bound(page)).toEqual({ id: a.id, email: a.email })
})

test.describe(() => {
  // WebKit doesn't route the requests of a page a service worker controls, as the second tab would be.
  test.use({ serviceWorkers: 'block' })

  test('a read saved in one tab while another tab checks a second account’s code stays the first account’s, and nothing reaches the second', async ({ page, context }) => {
    // e07c9e8: the read was stamped with A while B's session was being kept, and B could then open and edit it.
    const a = await producer()
    const b = await producer()
    await page.goto('/app.html')
    await signIn(page, a.email)
    await newRun(page, 'Read during sign-in')
    await walkGuide(page, async () => {})
    await arm(page)
    await readPhoto(page, syntheticPhoto('row', { seed: 12 }), false)

    const other = await context.newPage()
    phones.push(other)
    await other.goto('/app.html#/sign-in')
    await typeCode(other, b.email)
    // B's code is checked by the server; the next call the sign-in makes (keeping the session, or dropping it) is
    // held there while the first tab saves its read.
    let release!: () => void
    const held = new Promise<void>((go) => (release = go))
    let checked!: () => void
    const atServer = new Promise<void>((go) => (checked = go))
    await other.route(/\/auth\/v1\/(user|logout)/, async (route) => {
      checked()
      await held
      await route.continue()
    })
    await other.getByRole('button', { name: 'Sign in and back up' }).click()
    await atServer
    // Back in the first tab, which a hidden page's frames would never arm.
    await page.bringToFront()
    await arm(page)
    await page.getByRole('button', { name: 'Continue' }).click()
    await expect(page.getByRole('heading', { name: '1 of 8 positive', exact: true })).toBeVisible()
    const id = decodeURIComponent(page.url().split('#/run/')[1])
    expect((await phone(page)).runs.find((r) => r.id === id)?.backup?.owner).toBe(a.id)
    release()
    await answered(other)
    expect(await sessionUser(other)).toBe(a.id)
    await expect(other.getByText(refusal(a.email))).toBeVisible()
    expect(await bound(other)).toEqual({ id: a.id, email: a.email })
    // The run goes to A, and nothing to B.
    await settle(page, async () => (await onServer(a.id)).objects.length, 1)
    expect((await onServer(a.id)).rows.map((r) => r.id)).toEqual([id])
    expect(await onServer(b.id)).toEqual({ rows: [], objects: [] })
    await toRuns(page)
    await expect(line(page)).toHaveText('All runs backed up')
    expect(await fullyBackedUp(page)).toEqual([id])
  })
})

test('two tabs of a new phone sending codes of two accounts at once: one signs in and binds the phone, the other is refused', async ({ page, context }) => {
  const a = await producer()
  const b = await producer()
  const other = await context.newPage()
  phones.push(other)
  await page.goto('/app.html#/sign-in')
  await other.goto('/app.html#/sign-in')
  await typeCode(page, a.email)
  await typeCode(other, b.email)
  await Promise.all([page.getByRole('button', { name: 'Sign in and back up' }).click(), other.getByRole('button', { name: 'Sign in and back up' }).click()])
  const runs = (p: Page) => p.getByRole('heading', { name: 'Runs', exact: true })
  await expect(runs(page).or(page.getByText(/^This phone is set up for/))).toBeVisible()
  await expect(runs(other).or(other.getByText(/^This phone is set up for/))).toBeVisible()
  const won = (await runs(page).isVisible()) ? a : b
  const lost = won === a ? other : page
  expect([await runs(page).isVisible(), await runs(other).isVisible()].filter(Boolean)).toHaveLength(1)
  await expect(lost.getByText(refusal(won.email))).toBeVisible()
  expect(await bound(page)).toEqual({ id: won.id, email: won.email })
  expect(await sessionUser(page)).toBe(won.id)
  expect(await sessionUser(other)).toBe(won.id)
})

test('a session ended on the server: the phone asks to sign in again as its account, refuses another, and the waiting run goes to its account', async ({ page, context }) => {
  const a = await producer()
  const b = await producer()
  await page.goto('/app.html')
  await signIn(page, a.email)
  await context.setOffline(true)
  const id = await readRun(page, 'Queued')
  await toRuns(page)
  await expect(line(page)).toHaveText('1 run waiting to back up')
  // An admin ends every session of A's. Back online two hours on, the phone's token is out of date and can't be renewed.
  const token = await page.evaluate(() => JSON.parse(localStorage.getItem('pathoscan-session')!).access_token as string)
  expect((await admin.auth.admin.signOut(token, 'global')).error).toBeNull()
  await page.clock.fastForward('02:00:00')
  await context.setOffline(false)
  await expect(lines(page)).toHaveText([`Sign in again as ${a.email} to back up`, '1 run waiting to back up'], { timeout: 15_000 })
  expect(await sessionUser(page)).toBeNull()

  await page.getByRole('link', { name: `Sign in again as ${a.email} to back up` }).click()
  await typeCode(page, b.email)
  await page.getByRole('button', { name: 'Sign in and back up' }).click()
  await expect(page.getByText(refusal(a.email))).toBeVisible()
  await page.getByLabel('Email').fill('')
  await typeCode(page, a.email)
  await page.getByRole('button', { name: 'Sign in and back up' }).click()
  await expect(page.getByRole('heading', { name: 'Runs', exact: true })).toBeVisible()
  await settle(page, () => line(page).textContent(), 'All runs backed up')
  expect((await onServer(a.id)).rows.map((r) => r.id)).toEqual([id])
  expect(await onServer(b.id)).toEqual({ rows: [], objects: [] })
  expect(await fullyBackedUp(page)).toEqual([id])
})

test('a code the server could not check is not called wrong: no signal or a server failure says so, and the same code then signs in', async ({ page }) => {
  const a = await producer()
  await page.goto('/app.html#/sign-in')
  await typeCode(page, a.email)
  const sign = page.getByRole('button', { name: 'Sign in and back up' })
  await page.route('**/auth/v1/verify', (route) => route.fulfill({ status: 503, contentType: 'application/json', body: '{"message":"Service Unavailable"}' }), { times: 1 })
  await sign.click()
  await answered(page)
  await expect(page.getByText('That code is wrong or has expired.')).toHaveCount(0)
  await expect(page.getByText("Couldn't check the code: the server didn't answer. Try the same code again.")).toBeVisible()
  await page.route('**/auth/v1/verify', (route) => route.abort('internetdisconnected'), { times: 1 })
  await sign.click()
  await expect(page.getByText("Couldn't check the code: no signal. Try the same code again when you have some.")).toBeVisible()
  expect(await bound(page)).toBeNull()
  await sign.click()
  await expect(page.getByRole('heading', { name: 'Runs', exact: true })).toBeVisible()
  expect(await sessionUser(page)).toBe(a.id)
})

test('a code the server says is wrong is called wrong', async ({ page }) => {
  const a = await producer()
  await page.goto('/app.html#/sign-in')
  await typeCode(page, a.email)
  const code = await page.getByLabel('Code').inputValue()
  await page.getByLabel('Code').fill(code === '000000' ? '111111' : '000000')
  await page.getByRole('button', { name: 'Sign in and back up' }).click()
  await expect(page.getByText('That code is wrong or has expired.')).toBeVisible()
  expect(await sessionUser(page)).toBeNull()
})

test("a missing photo from another phone says it isn't uploaded yet", async ({ page, browser }, { project }) => {
  const grower = await producer()
  await page.goto('/app.html')
  await signIn(page, grower.email)
  await cutPhotos(page)
  await readRun(page, 'Not uploaded')
  await settle(page, async () => (await onServer(grower.id)).rows.length, 1)

  const other = await secondPhone(browser, project.name)
  await other.page.goto('/app.html')
  await signIn(other.page, grower.email)
  await runItem(other.page, 'Not uploaded').getByRole('link').click()
  await expect(other.page.getByText("The phone that read this run hasn't uploaded its photo yet. It will show here once that phone has.")).toBeVisible()
  await other.context.close()
})

test("a photo this phone can't keep says so, not that it isn't uploaded, and comes once it can", async ({ page, browser }, { project }) => {
  const grower = await producer()
  await page.goto('/app.html')
  await signIn(page, grower.email)
  const id = await readRun(page, 'Storage full')
  await settle(page, async () => (await onServer(grower.id)).objects.length, 1)

  const other = await secondPhone(browser, project.name)
  await fullStorage(other.page, 'photos')
  await other.page.goto('/app.html')
  await signIn(other.page, grower.email)
  await runItem(other.page, 'Storage full').getByRole('link').click()
  await expect(other.page.getByText("Couldn't keep the photo: this phone's storage is full. It will try again.")).toBeVisible()
  await expect(other.page.getByText(/uploaded/)).toHaveCount(0)
  // Room again: the next pass of sync tries again.
  await other.page.evaluate(() => ((window as { full?: boolean }).full = false))
  await other.page.evaluate(() => dispatchEvent(new Event('online')))
  await expect(other.page.locator('.shot img')).toBeVisible()
  await expect(other.page.getByText(/Couldn't keep the photo/)).toHaveCount(0)
  expect(await fullyBackedUp(other.page)).toEqual([id])
  await other.context.close()
})

test("a failed push goes on the next pass though the phone's clock was set back a day", async ({ page }) => {
  const grower = await producer()
  await page.goto('/app.html')
  await signIn(page, grower.email)
  // Every push of the document fails, as a server error would, until put right.
  let failed = 0
  const fail = (route: Route) => (['POST', 'PATCH'].includes(route.request().method()) ? (failed++, route.fulfill({ status: 500, body: '{}' })) : route.fallback())
  await page.route('**/rest/v1/runs**', fail)
  const id = await readRun(page, 'Clock back')
  await settle(page, async () => failed > 0, true)
  await page.unroute('**/rest/v1/runs**', fail)
  await page.clock.setSystemTime((await page.evaluate(() => Date.now())) - 24 * 3600_000)
  // Coming back into view starts a pass: the run goes then, whatever the clock says.
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await expect.poll(async () => (await onServer(grower.id)).objects.length, { timeout: 10_000 }).toBe(1)
  await toRuns(page)
  await expect(line(page)).toHaveText('All runs backed up')
  expect(await fullyBackedUp(page)).toEqual([id])
})

/** Writes `value` under `key` in a store of the phone's IndexedDB, as another build or tab would. */
const put = (page: Page, db: string, store: string, key: string, value: unknown) =>
  page.evaluate(
    ({ db, store, key, value }) =>
      new Promise<void>((done, fail) => {
        const open = indexedDB.open(db)
        open.onupgradeneeded = () => open.result.createObjectStore(store)
        open.onerror = () => fail(open.error)
        open.onsuccess = () => {
          const tx = open.result.transaction(store, 'readwrite')
          tx.objectStore(store).put(value, key)
          tx.oncomplete = () => (open.result.close(), done())
          tx.onerror = () => fail(tx.error)
        }
      }),
    { db, store, key, value },
  )

/**
 * Makes run `id`, read on this phone signed out, a run read on another phone of a new producer's and pulled here,
 * as a pass leaves it: the row and the photo on the server, the run marked pulled, the phone bound to the producer.
 * The phone stays signed out, so no pass changes any of it. Gives the producer.
 */
async function pulledHere(page: Page, id: string) {
  const grower = await producer()
  const held = await phone(page)
  const run = held.runs.find((r) => r.id === id)!
  const { data: row, error } = await admin.from('runs').insert({ id, owner: grower.id, doc: docOf(run) }).select('version').single()
  if (error) throw error
  await admin.storage.from('photos').upload(`${grower.id}/${id}/${photoId(run.photoKey!)}.jpg`, Buffer.from(held.photos.get(run.photoKey!) as number[]), { contentType: 'image/jpeg' })
  await put(page, 'pathoscan-account', 'account', 'phone', { id: grower.id, email: grower.email })
  await put(page, 'pathoscan-field', 'runs', id, { ...run, backup: { owner: grower.id, pulled: true, version: row.version, doc: fingerprint(run), photo: null } })
  return grower
}

/** Calls the held tube of run `id` yellow straight in storage, as a build with sync off does: the run is changed here. */
async function changeHere(page: Page, id: string) {
  const run = (await phone(page)).runs.find((r) => r.id === id) as Stored & { read: { tubes: { call: string }[] }; taps: (string | null)[] }
  const held = run.read.tubes.findIndex((t) => t.call === 'held')
  await put(page, 'pathoscan-field', 'runs', id, { ...run, taps: run.taps.map((t, i) => (i === held ? 'pos' : t)) })
}

test('an older backup status that ends after a newer one never replaces it: a run changed here stays marked so', async ({ page, context }) => {
  await page.goto('/app.html')
  const id = await readRun(page, 'Pulled field')
  await toRuns(page)
  await pulledHere(page, id)
  await page.reload()
  await expect(lines(page)).toHaveText([/^Sign in again as /, 'All runs backed up'])

  // The next fingerprint's result is held back: the load it belongs to ends last.
  await page.evaluate(() => {
    const w = window as { release?: () => void; held?: boolean }
    const digest = crypto.subtle.digest.bind(crypto.subtle)
    crypto.subtle.digest = async (...args: Parameters<SubtleCrypto['digest']>) => {
      const result = await digest(...args)
      if (w.held) return result
      w.held = true
      return new Promise<ArrayBuffer>((go) => (w.release = () => go(result)))
    }
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await expect.poll(() => page.evaluate(() => !!(window as { release?: () => void }).release)).toBe(true)
  // Meanwhile another tab changes the run and says so: a newer load shows the warning.
  const other = await context.newPage()
  await other.goto('/app.html')
  await changeHere(other, id)
  await other.evaluate(() => new BroadcastChannel('pathoscan-runs').postMessage(null))
  await expect(runItem(page, 'Pulled field')).toContainText('Changed here, on this phone only')
  await expect(lines(page)).toHaveText([/^Sign in again as /, '1 run from another phone changed here, kept on this phone only'])

  // The older load ends now, and changes nothing on the screen.
  await page.evaluate(() => (window as { release?: () => void }).release!())
  await page.evaluate(() => new Promise((go) => setTimeout(go, 0)))
  await page.clock.runFor(1000)
  await expect(lines(page)).toHaveText([/^Sign in again as /, '1 run from another phone changed here, kept on this phone only'])
  await expect(runItem(page, 'Pulled field')).toContainText('Changed here, on this phone only')
  await other.close()
})

test('a run from another phone opens read only while unchanged; changed here, it opens to edit and says the changes stay here', async ({ page }) => {
  await page.goto('/app.html')
  const id = await readRun(page, 'Their field')
  await toRuns(page)
  await pulledHere(page, id)
  await page.reload()
  await runItem(page, 'Their field').getByRole('link').click()
  await expect(page.getByText('Changed only on the phone that read it.')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Yellow' })).toHaveCount(0)
  await expect(page.getByText("Changes to this run stay on this phone. They aren't backed up.")).toHaveCount(0)

  await changeHere(page, id)
  await page.reload()
  await expect(page.getByText("Changes to this run stay on this phone. They aren't backed up.")).toBeVisible()
  await expect(page.getByText('Changed only on the phone that read it.')).toHaveCount(0)
  await arm(page)
  await page.getByRole('button', { name: 'Pink' }).click()
  await expect(page.getByRole('button', { name: 'Pink', pressed: true })).toBeVisible()
  await expect(page.getByText("Changes to this run stay on this phone. They aren't backed up.")).toBeVisible()
})

// A long address is one word with no place to break: made up, as long as a real farm's can be.
const long = 'fieldmanager.northquarter@prairiesunflowergrowers.example'
for (const size of [
  { width: 360, height: 740 },
  { width: 375, height: 667 },
])
  test(`a long address wraps in every line that shows it, at ${size.width}×${size.height}`, async ({ page }) => {
    await page.setViewportSize(size)
    // How far the page runs past the width the phone was given: innerWidth grows with the page in mobile Chromium.
    const overflow = async () => (await page.evaluate(() => document.fonts.ready.then(() => document.documentElement.scrollWidth))) - size.width
    const b = await producer()
    await page.goto('/app.html')
    await put(page, 'pathoscan-account', 'account', 'phone', { id: randomUUID(), email: long })
    await page.reload()
    await expect(page.getByRole('link', { name: `Sign in again as ${long} to back up` })).toBeVisible()
    expect(await overflow()).toBeLessThanOrEqual(0)
    await page.getByRole('link', { name: /^Sign in again/ }).click()
    await expect(page.getByText(`This phone is set up for ${long}. In this version only that account can sign in on it.`)).toBeVisible()
    expect(await overflow()).toBeLessThanOrEqual(0)
    await typeCode(page, b.email)
    await page.getByRole('button', { name: 'Sign in and back up' }).click()
    await expect(page.getByText(refusal(long))).toBeVisible()
    expect(await overflow()).toBeLessThanOrEqual(0)
  })

test('a code that is wrong or expired: a new code from the same screen, and it signs in', async ({ page }) => {
  const a = await producer()
  await page.goto('/app.html#/sign-in')
  await typeCode(page, a.email)
  const code = await page.getByLabel('Code').inputValue()
  await page.getByLabel('Code').fill(code === '000000' ? '111111' : '000000')
  await page.getByRole('button', { name: 'Sign in and back up' }).click()
  await expect(page.getByText('That code is wrong or has expired.')).toBeVisible()
  // The server sends a code to an address at most once a second.
  await page.waitForTimeout(1100)
  const since = Date.now()
  await page.getByRole('button', { name: 'Send a new code' }).click()
  await expect(page.getByText('That code is wrong or has expired.')).toHaveCount(0)
  await expect(page.getByText("If this address is on PathoScan's list, a code is on its way.")).toBeVisible()
  await expect(page.getByLabel('Code')).toHaveValue('')
  await page.getByLabel('Code').fill(await codeFor(a.email, since))
  await page.getByRole('button', { name: 'Sign in and back up' }).click()
  await expect(page.getByRole('heading', { name: 'Runs', exact: true })).toBeVisible()
  expect(await sessionUser(page)).toBe(a.id)
})

test('a phone that lost its account record and everything in localStorage still holds that account’s runs: Runs keeps their line, another account is refused, saying why, and the first signs in again', async ({ page }) => {
  const a = await producer()
  const b = await producer()
  await page.goto('/app.html')
  await signIn(page, a.email)
  const id = await readRun(page, 'Kept field')
  await toRuns(page)
  await settle(page, () => line(page).textContent(), 'All runs backed up')
  // Storage loses the account database's record and localStorage (the session and the record's copy), but not the runs.
  await page.evaluate(
    () =>
      new Promise<void>((done, fail) => {
        localStorage.clear()
        const open = indexedDB.open('pathoscan-account')
        open.onerror = () => fail(open.error)
        open.onsuccess = () => {
          const tx = open.result.transaction('account', 'readwrite')
          tx.objectStore('account').clear()
          tx.oncomplete = () => (open.result.close(), done())
        }
      }),
  )
  await page.reload()
  // The run still names its account, though nothing here names its address.
  await expect(lines(page)).toHaveText(['Sign in again to back up', 'All runs backed up'])
  await page.getByRole('link', { name: 'Sign in again to back up' }).click()
  await typeCode(page, b.email)
  await page.getByRole('button', { name: 'Sign in and back up' }).click()
  await expect(page.getByText('This phone holds runs that belong to another account. In this version only that account can sign in on this phone.')).toBeVisible()
  expect(await bound(page)).toBeNull()
  expect(await sessionUser(page)).toBeNull()
  expect((await onServer(b.id)).rows).toEqual([])
  await typeCode(page, a.email)
  await page.getByRole('button', { name: 'Sign in and back up' }).click()
  await expect(page.getByRole('heading', { name: 'Runs', exact: true })).toBeVisible()
  expect(await bound(page)).toEqual({ id: a.id, email: a.email })
  await expect(line(page)).toHaveText('All runs backed up')
  expect(await fullyBackedUp(page)).toEqual([id])
})

test('a sign-in that ends after the grower left the screen signs in, and leaves the new run they are filling in alone', async ({ page }) => {
  const a = await producer()
  await page.goto('/app.html#/sign-in')
  await typeCode(page, a.email)
  // The server's answer to the code is slow; meanwhile the grower goes back to Runs and starts a new run.
  let answer!: () => void
  const asked = new Promise<void>((go) =>
    page.route('**/auth/v1/verify', async (route) => {
      go()
      await new Promise<void>((on) => (answer = on))
      await route.continue()
    }),
  )
  await page.getByRole('button', { name: 'Sign in and back up' }).click()
  await asked
  await page.getByRole('link', { name: '‹ Runs' }).click()
  await page.getByRole('link', { name: 'New run', exact: true }).click()
  await page.getByLabel('Field name').fill('Not saved yet')
  answer()
  await expect.poll(() => sessionUser(page)).toBe(a.id)
  await page.waitForTimeout(500)
  expect(new URL(page.url()).hash).toBe('#/new')
  await expect(page.getByLabel('Field name')).toHaveValue('Not saved yet')
  expect(await bound(page)).toEqual({ id: a.id, email: a.email })
})

test('with the account database blocked by another tab, the sign-in screen shows its form at once, says what is wrong, and signs in once the tab closes', async ({ page, context }) => {
  const a = await producer()
  await page.goto('/app.html')
  // Another tab holds the account database open while something asks to delete it: until that tab closes, no
  // other can open the database, and the browser never says so to the one waiting.
  const other = await context.newPage()
  await other.goto('/app.html')
  await other.evaluate(
    () =>
      new Promise<void>((done) => {
        const open = indexedDB.open('pathoscan-account', 1)
        open.onupgradeneeded = () => open.result.createObjectStore('account')
        open.onsuccess = () => {
          ;(window as unknown as { held: IDBDatabase }).held = open.result
          indexedDB.deleteDatabase('pathoscan-account').onblocked = () => done()
        }
      }),
  )
  await page.goto('/app.html#/sign-in')
  await page.reload()
  await expect(page.getByLabel('Email')).toBeVisible({ timeout: 1000 })
  await expect(page.getByText("This phone's storage isn't answering, so signing in can't finish. Close PathoScan in other tabs, then open this screen again.")).toBeVisible({ timeout: 10_000 })
  // A code checked meanwhile can't be kept, and the screen says so.
  await typeCode(page, a.email)
  await page.getByRole('button', { name: 'Sign in and back up' }).click()
  await expect(page.getByText("This phone couldn't finish signing in, and that code is used up. Send a new code to try again.")).toBeVisible({ timeout: 10_000 })
  expect(await sessionUser(page)).toBeNull()
  await other.close()
  await page.reload()
  await expect(page.getByText("This phone's storage isn't answering")).toHaveCount(0)
  await typeCode(page, a.email)
  await page.getByRole('button', { name: 'Sign in and back up' }).click()
  await expect(page.getByRole('heading', { name: 'Runs', exact: true })).toBeVisible()
  expect(await sessionUser(page)).toBe(a.id)
})

const CANT_TELL = "Can't tell right now which runs are backed up."

test('a newest load of Runs that fails says it can’t tell, and keeps no “All runs backed up” from before', async ({ page, context }) => {
  await page.goto('/app.html')
  const id = await readRun(page, 'Pulled field')
  await toRuns(page)
  await pulledHere(page, id)
  await page.reload()
  await expect(lines(page)).toHaveText([/^Sign in again as /, 'All runs backed up'])
  // From now on this tab can't list the runs; another tab changes the run, and this one loads again.
  await page.evaluate(() => {
    const getAll = IDBObjectStore.prototype.getAll
    ;(window as unknown as { heal: () => void }).heal = () => (IDBObjectStore.prototype.getAll = getAll)
    IDBObjectStore.prototype.getAll = function (this: IDBObjectStore, ...args: Parameters<IDBObjectStore['getAll']>) {
      if (this.transaction.db.name === 'pathoscan-field') throw new DOMException('The phone failed', 'UnknownError')
      return getAll.apply(this, args)
    }
  })
  const other = await context.newPage()
  await other.goto('/app.html')
  await changeHere(other, id)
  await other.close()
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await expect(page.getByText("Can't open storage on this phone.")).toBeVisible()
  await expect(lines(page)).toHaveText([CANT_TELL])
  await expect(runItem(page, 'Pulled field')).toBeVisible()
  await page.evaluate(() => (window as unknown as { heal: () => void }).heal())
})

test('a load whose backup status fails says it can’t tell, rather than dropping the marks without a word', async ({ page }) => {
  await page.goto('/app.html')
  const id = await readRun(page, 'Pulled field')
  await toRuns(page)
  await pulledHere(page, id)
  await changeHere(page, id)
  await page.reload()
  await expect(runItem(page, 'Pulled field')).toContainText('Changed here, on this phone only')
  await page.evaluate(() => {
    crypto.subtle.digest = async () => {
      throw new Error('The fingerprint failed')
    }
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await expect(lines(page)).toHaveText([CANT_TELL])
  await expect(runItem(page, 'Pulled field')).not.toContainText('Changed here, on this phone only')
  await expect(page.getByText("Can't open storage on this phone.")).toHaveCount(0)
})

test('with the account database blocked by another tab, Runs shows the runs and, once the limit is up, that it can’t tell what is backed up', async ({ page, context }) => {
  await page.goto('/app.html')
  await newRun(page, 'Blocked field')
  const other = await context.newPage()
  await other.goto('/app.html')
  await other.evaluate(
    () =>
      new Promise<void>((done) => {
        const open = indexedDB.open('pathoscan-account', 1)
        open.onupgradeneeded = () => open.result.createObjectStore('account')
        open.onsuccess = () => {
          ;(window as unknown as { held: IDBDatabase }).held = open.result
          indexedDB.deleteDatabase('pathoscan-account').onblocked = () => done()
        }
      }),
  )
  await page.goto('/app.html#/')
  await page.reload()
  await expect(lines(page)).toHaveText([CANT_TELL], { timeout: 10_000 })
  await expect(runItem(page, 'Blocked field')).toBeVisible()
  await other.close()
  await page.reload()
  await expect(lines(page)).toHaveText(['Sign in to back up new runs'])
})

test('a read is stored as soon as Continue is tapped, however slow the account is to answer, and joins the account once it does', async ({ page }) => {
  // No pass runs here: the account database's first answer below is the read's own.
  await page.addInitScript(() => {
    Object.getPrototypeOf(navigator.locks).request = async () => undefined
  })
  const account = { id: randomUUID(), email: 'slow-account@example.com' }
  await page.goto('/app.html')
  await put(page, 'pathoscan-account', 'account', 'phone', account)
  await page.evaluate((account) => localStorage.setItem('pathoscan-session', JSON.stringify({ user: account })), account)
  await page.reload()
  await newRun(page, 'Slow account')
  await walkGuide(page, async () => {})
  await arm(page)
  await readPhoto(page, syntheticPhoto('row', { seed: 12 }), false)
  await arm(page)
  await page.evaluate(() => {
    const get = IDBObjectStore.prototype.get
    IDBObjectStore.prototype.get = function (this: IDBObjectStore, ...args: Parameters<IDBObjectStore['get']>) {
      const request = get.apply(this, args)
      if (this.transaction.db.name !== 'pathoscan-account') return request
      IDBObjectStore.prototype.get = get
      const own = Object.getOwnPropertyDescriptor(IDBRequest.prototype, 'onsuccess')!
      Object.defineProperty(request, 'onsuccess', {
        get: () => own.get!.call(request),
        set: (answer: (e: Event) => void) => own.set!.call(request, (e: Event) => void ((window as unknown as { answer: () => void }).answer = () => answer.call(request, e))),
      })
      return request
    }
  })
  await page.getByRole('button', { name: 'Continue', exact: true }).click()
  await expect.poll(() => page.evaluate(() => !!(window as unknown as { answer?: () => void }).answer)).toBe(true)
  // The result shows while the account hasn't answered: no screen of rings is left open to edit and lose.
  await expect(page.getByRole('heading', { name: '1 of 8 positive', exact: true })).toBeVisible()
  expect((await phone(page)).runs[0]).not.toHaveProperty('backup')
  await page.evaluate(() => (window as unknown as { answer: () => void }).answer())
  await expect.poll(async () => (await phone(page)).runs[0].backup?.owner).toBe(account.id)
  await expect(page.getByRole('heading', { name: '1 of 8 positive', exact: true })).toBeVisible()
})

test('a browser that won’t keep a sign-in is told so once, and is asked for no code', async ({ page }) => {
  await page.addInitScript(() => {
    Storage.prototype.setItem = () => {
      throw new DOMException('Storage is refused', 'SecurityError')
    }
  })
  await page.goto('/app.html#/sign-in')
  await expect(page.getByText("This browser won't let PathoScan keep a sign-in, so this phone can't back up here. Your runs stay on this phone.")).toBeVisible()
  await page.getByLabel('Email').fill('anyone@example.com')
  await expect(page.getByRole('button', { name: 'Send code' })).toBeDisabled()
})

test('a Runs load whose account read waits behind another tab’s transaction says it can’t tell once the limit is up, and shows its answer when it comes', async ({ page, context }) => {
  await page.goto('/app.html')
  const id = await readRun(page, 'Pulled field')
  await toRuns(page)
  await pulledHere(page, id)
  await page.reload()
  await expect(lines(page)).toHaveText([/^Sign in again as /, 'All runs backed up'])
  // Another tab keeps a transaction on the account database going: this tab's reads of it wait behind it, unanswered.
  const other = await context.newPage()
  await other.goto('/index.html')
  await other.evaluate(
    () =>
      new Promise<void>((done, fail) => {
        const open = indexedDB.open('pathoscan-account')
        open.onerror = () => fail(open.error)
        open.onsuccess = () => {
          const w = window as unknown as { going: boolean; release: () => void }
          w.going = true
          w.release = () => (w.going = false)
          const store = open.result.transaction('account', 'readwrite').objectStore('account')
          const again = (): void => void (store.get('phone').onsuccess = () => w.going && again())
          again()
          done()
        }
      }),
  )
  await changeHere(other, id)
  await page.evaluate(() => {
    const w = window as unknown as { asked: number }
    w.asked = 0
    const get = IDBObjectStore.prototype.get
    IDBObjectStore.prototype.get = function (this: IDBObjectStore, ...args: Parameters<IDBObjectStore['get']>) {
      if (this.transaction.db.name === 'pathoscan-account') w.asked++
      return get.apply(this, args)
    }
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await expect.poll(() => page.evaluate(() => (window as unknown as { asked: number }).asked)).toBeGreaterThan(0)
  await page.clock.runFor(5600)
  await expect(lines(page)).toHaveText([CANT_TELL])
  // The other tab's transaction ends: the waiting load's own answer shows.
  await other.evaluate(() => (window as unknown as { release: () => void }).release())
  await expect(runItem(page, 'Pulled field')).toContainText('Changed here, on this phone only')
  await expect(lines(page)).toHaveText([/^Sign in again as /, '1 run from another phone changed here, kept on this phone only'])
  await other.close()
})
