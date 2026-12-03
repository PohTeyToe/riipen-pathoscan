import { execSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { devices, expect, test, webkit, type Browser, type Locator, type Page } from '@playwright/test'
import jpegjs from 'jpeg-js'
import { PNG } from 'pngjs'
import { darken as darkenBy, liquidCentre, makeRun, photograph, render, type Conditions, type Img, type Lamp, type Layout } from '../src/lib/synth'

// run.ts imports package.json, which this runner can't load, so its reader version is read from the source.
const READER_VERSION = readFileSync(new URL('../src/app/run.ts', import.meta.url), 'utf8').match(/READER_VERSION = '([^']+)'/)![1]

const secondsLeft = async (page: Page) => {
  const [m, s] = (await page.getByRole('timer').textContent())!.split(':').map(Number)
  return m * 60 + s
}

/**
 * An image's width once it has loaded, or 0 once it has failed to. It waits on the image's own load or error,
 * not a fixed time, so a busy machine only makes it slower, and a picture that can't load fails at once.
 */
const loadedWidth = (img: Locator) =>
  img.evaluate(
    (el: HTMLImageElement) =>
      new Promise<number>((done) => {
        if (el.complete) return done(el.naturalWidth)
        el.addEventListener('load', () => done(el.naturalWidth), { once: true })
        el.addEventListener('error', () => done(0), { once: true })
      }),
  )

/** The paths the service worker has cached. */
function precached(page: Page) {
  return page.evaluate(async () => {
    const paths: string[] = []
    for (const name of await caches.keys()) for (const req of await (await caches.open(name)).keys()) paths.push(new URL(req.url).pathname)
    return paths
  })
}

test('the field app installs its service worker, works offline and keeps a timer across a reload', async ({ page, context }) => {
  await context.grantPermissions(['geolocation'])
  await context.setGeolocation({ latitude: 52.13, longitude: -106.67, accuracy: 9 })
  await page.clock.install()

  await page.goto('/app.html')
  await expect(page.getByRole('heading', { name: 'Runs', exact: true })).toBeVisible()
  await page.evaluate(() => navigator.serviceWorker.ready)

  // The precache holds the app, every icon its manifest lists, and none of the demo.
  const cached = await precached(page)
  expect(cached.some((u) => u.startsWith('/app.html'))).toBe(true)
  const { icons } = await (await page.request.get('/app.webmanifest')).json()
  expect(icons.map((i: { src: string }) => i.src).filter((src: string) => !cached.includes(src))).toEqual([])
  expect(cached.filter((u) => u === '/' || u.startsWith('/index.html') || u.startsWith('/assets/index-'))).toEqual([])

  await context.setOffline(true)
  await page.reload()
  await expect(page.getByText('No runs yet.')).toBeVisible()

  // New run
  await page.getByRole('link', { name: 'New run' }).click()
  const start = page.getByRole('button', { name: 'Start run' })
  await expect(start).toBeDisabled()
  await page.getByLabel('Field name').fill('North 40')
  await page.getByLabel('Notes').fill('Wet after rain')
  await page.getByRole('button', { name: 'Add location' }).click()
  await expect(page.getByText('52.13000, -106.67000 ±9 m')).toBeVisible()
  await start.click()

  // Step 1 has no timer; step 2 has a 20 minute one.
  await expect(page.getByRole('heading', { name: 'Pick eight field samples', exact: true })).toBeVisible()
  await expect(page.getByText('Step 1 of 9')).toBeVisible()
  await expect(page.getByRole('timer')).toHaveCount(0)
  await page.getByRole('button', { name: 'Done' }).click()
  await expect(page.getByRole('heading', { name: 'Warm up the PathoBox', exact: true })).toBeVisible()
  await expect(page.getByText('Step 2 of 9')).toBeVisible()
  await expect(page.getByRole('timer')).toHaveText('20:00')
  await page.getByRole('button', { name: 'Start timer' }).click()
  await expect(page.getByRole('button', { name: 'Done' })).toBeVisible()

  // Moving the phone's clock an hour forward while the guide is open doesn't end the timer.
  await page.clock.setSystemTime(Date.now() + 60 * 60_000)
  await page.waitForTimeout(1500)
  await expect(page.getByRole('timer')).not.toHaveText("Time's up")
  expect(await secondsLeft(page)).toBeGreaterThan(19 * 60)
  await page.clock.setSystemTime(Date.now())

  // Five minutes later the tab is reloaded, still offline: the time left comes from the stored start.
  await page.clock.fastForward('05:00')
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Warm up the PathoBox', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Start timer' })).toHaveCount(0)
  const left = await secondsLeft(page)
  expect(left).toBeGreaterThan(14 * 60)
  expect(left).toBeLessThanOrEqual(15 * 60)

  // Done moves to step 3; Back returns with the timer still running.
  await page.getByRole('button', { name: 'Done' }).click()
  await expect(page.getByRole('heading', { name: 'Label the reaction tubes', exact: true })).toBeVisible()
  await expect(page.getByText('Step 3 of 9')).toBeVisible()
  await page.getByRole('button', { name: 'Back' }).click()
  await expect(page.getByRole('heading', { name: 'Warm up the PathoBox', exact: true })).toBeVisible()
  expect(await secondsLeft(page)).toBeLessThanOrEqual(15 * 60)

  // The run is listed, in progress.
  await page.getByRole('link', { name: '‹ Runs' }).click()
  const item = page.getByRole('listitem').filter({ hasText: 'North 40' })
  await expect(item).toContainText('In progress')

  // The demo at / is not the service worker's: offline it fails, online it loads uncontrolled.
  await expect(page.goto('/')).rejects.toThrow()
  await context.setOffline(false)
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto('/')
  expect(await page.evaluate(() => navigator.serviceWorker.controller)).toBeNull()
  // The demo renders and responds: its headline, the hero run, and a Lab control that redraws the slider.
  await expect(page.getByRole('heading', { level: 1 })).toContainText('A weak positive control fools a midpoint rule.')
  await expect(page.getByRole('img', { name: /Synthetic run of ten tubes/ })).toBeVisible()
  const light = page.getByRole('group', { name: 'What to change' }).getByRole('button', { name: 'Light colour' })
  // The Lab draws its run once it is near the screen. Scrolled there first, so the run isn't drawn, moving the
  // button, under the click (WebKit draws it later than Chromium).
  await page.locator('#lab').scrollIntoViewIfNeeded()
  await expect(page.locator('#lab .rack-wait')).toHaveCount(0)
  await light.click()
  await expect(light).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('label[for="lab-slider"]')).toContainText('Light colour')
  expect(errors).toEqual([])
})

type Pt = [number, number]

/**
 * A synthetic run from the demo's own renderer, as a camera file, laid out as a row, two rows of five, a row
 * tilted 12 degrees, or a small row on a big sheet (tubes 23 px apart, so a ring's button reaches over its
 * neighbours). Seed 0: two positives and one tube the reader holds, the paper short of clipping. `tubes` are
 * the liquid centres in the photo, in label order: +, −, then 1 to 8. `cond` pins the run's light as makeRun
 * does; `lamp`: a lamp of that colour temperature at one edge of the photo (`from`, the left by default),
 * fading to daylight at the far edge, or with 0 a plain shade, 15% darker there; `ev`: stops added to the
 * run's exposure; `darken`: stops the photo is darkened by after the camera clipped it. All as
 * scripts/lamp-sweep.ts makes them (synth.ts photograph and darken). `edit` changes the camera's pixels. `above`:
 * rows of paper added above the tubes, for a photo taller than the layout's own.
 */
function syntheticPhoto(
  layout: Layout = 'row',
  {
    seed = 0,
    cond,
    lamp,
    from = 'left',
    ev = 0,
    darken = 0,
    edit,
    above = 0,
  }: { seed?: number; cond?: Conditions; lamp?: number; from?: Lamp['from']; ev?: number; darken?: number; edit?: (img: Img, tubes: Pt[]) => void; above?: number } = {},
) {
  const run = makeRun(seed, 'typical', cond)
  run.ev += ev
  const shot = photograph(run, layout, lamp === undefined ? undefined : { kelvin: lamp, from })
  let img = darken ? darkenBy(shot.img, darken) : shot.img
  let tubes = shot.tubes
  if (above) {
    const data = new Uint32Array(img.width * (img.height + above)).fill(new Uint32Array(img.data.buffer)[0])
    data.set(new Uint32Array(img.data.buffer), img.width * above)
    img = { width: img.width, height: img.height + above, data: new Uint8ClampedArray(data.buffer) }
    tubes = tubes.map(([x, y]) => [x, y + above])
  }
  edit?.(img, tubes)
  const png = new PNG({ width: img.width, height: img.height })
  png.data = Buffer.from(img.data.buffer)
  return { file: { name: 'tubes.png', mimeType: 'image/png', buffer: PNG.sync.write(png) }, size: [img.width, img.height] as Pt, tubes, run }
}

/** The exported CSV, downloaded: its rows by column name. */
async function exportCsv(page: Page) {
  await page.evaluate(() => Object.defineProperty(navigator, 'canShare', { value: undefined, configurable: true }))
  const downloaded = page.waitForEvent('download')
  await arm(page)
  await page.getByRole('button', { name: 'Export' }).click()
  const csv = readFileSync((await (await downloaded).path())!, 'utf8')
  const [head, ...rows] = csv.slice(1).trimEnd().split('\r\n').map((line) => line.split(','))
  return (name: string) => rows.map((r) => r[head.indexOf(name)])
}

/** A finger's tap on the photo, at a point in its pixels, scrolled into view first as a grower would. */
async function tapPhoto(page: Page, size: Pt, [x, y]: Pt) {
  const svg = page.locator('.shot svg')
  const box = (await svg.boundingBox())!
  // Playwright fails the click if anything else, such as a ring's button, would take the tap at that point.
  await svg.click({ position: { x: (x * box.width) / size[0], y: (y * box.height) / size[1] } })
}

/** Taps every tube in label order and goes on to the result. */
async function label(page: Page, photo: ReturnType<typeof syntheticPhoto>) {
  await page.getByRole('button', { name: 'Continue' }).click()
  await expect(page.getByText('Tap the tubes in order: +, −, then 1 to 8.')).toBeVisible()
  for (const [i, tube] of photo.tubes.entries()) {
    await tapPhoto(page, photo.size, tube)
    await expect(page.getByRole('heading', { name: `${i + 1} of 10 labelled`, exact: true })).toBeVisible()
  }
  await page.getByRole('button', { name: 'Continue' }).click()
}

test('a run goes from the guide to a photo, rings, labels tapped in order and a saved result that opens offline', async ({ page, context }) => {
  await page.goto('/app.html')
  await page.evaluate(() => navigator.serviceWorker.ready)
  await toPhoto(page, 'Synthetic')
  const photo = syntheticPhoto('row', { seed: 12 }) // one positive and one held tube: the grower's call decides the run
  await page.locator('input[type=file]').setInputFiles(photo.file)
  await expect(page.getByRole('heading', { name: '10 tubes', exact: true })).toBeVisible()
  const rings = page.locator('.shot ellipse')
  const continueBtn = page.getByRole('button', { name: 'Continue' })
  await expect(continueBtn).toBeEnabled()

  // A tap on empty paper adds an eleventh ring and Continue locks; a tap on that ring removes it.
  const paper: Pt = [photo.size[0] / 2, photo.size[1] * 0.99]
  await tapPhoto(page, photo.size, paper)
  await expect(page.getByRole('heading', { name: '11 of 10 tubes', exact: true })).toBeVisible()
  await expect(continueBtn).toBeDisabled()
  await expect(page.getByText('Too many rings. Tap the extra ones to remove them.')).toBeVisible()
  await tapPhoto(page, photo.size, paper)
  await expect(page.getByRole('heading', { name: '10 tubes', exact: true })).toBeVisible()
  // A ring taken off a tube: a run of fewer samples, which the button counts.
  await tapPhoto(page, photo.size, photo.tubes[4])
  await expect(continueBtn).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Read 7 samples' })).toBeEnabled()
  await page.reload() // the photo was saved: the rings come back as found
  await expect(page.getByRole('heading', { name: '10 tubes', exact: true })).toBeVisible()

  // Each tap labels a tube at once; a wrong tap is undone by tapping it again, with every label after it.
  await continueBtn.click()
  await expect(page.getByRole('heading', { name: '0 of 10 labelled', exact: true })).toBeVisible()
  for (const i of [0, 1, 3]) await tapPhoto(page, photo.size, photo.tubes[i])
  await expect(page.getByRole('heading', { name: '3 of 10 labelled', exact: true })).toBeVisible()
  await expect(page.locator('.shot text').filter({ hasText: /./ })).toHaveText(['+', '−', '1'])
  await tapPhoto(page, photo.size, photo.tubes[1])
  await expect(page.getByRole('heading', { name: '1 of 10 labelled', exact: true })).toBeVisible()
  await expect(continueBtn).toBeDisabled()
  for (const i of [1, 2, 3, 4, 5, 6, 7, 8]) await tapPhoto(page, photo.size, photo.tubes[i])
  await expect(continueBtn).toBeDisabled()
  await tapPhoto(page, photo.size, photo.tubes[9])
  await expect(page.locator('.shot text')).toHaveText(['+', '−', '1', '2', '3', '4', '5', '6', '7', '8'])
  await continueBtn.click()

  // One positive, one held tube: no advice until the grower calls it.
  await expect(page.getByRole('heading', { name: '1 of 8 positive', exact: true })).toBeVisible()
  await expect(page.getByText('Call the held tubes below.')).toBeVisible()
  const held = page.getByRole('listitem').filter({ has: page.getByRole('button', { name: 'Yellow' }) })
  await expect(held).toHaveCount(1)
  await expect(held).toContainText('Look again: yellow or pink?')
  await held.getByRole('button', { name: 'Yellow' }).click()
  await expect(page.getByRole('heading', { name: '2 of 8 positive', exact: true })).toBeVisible()
  // Called: the tube no longer asks, in red, to be looked at again.
  await expect(held).not.toContainText('Look again')
  await expect(held.getByText('Your call', { exact: true })).toHaveCSS('color', await page.locator('.tubes .no').first().evaluate((el) => getComputedStyle(el).color))
  await expect(page.getByText('Enough positives to treat.')).toBeVisible()
  await expect(page.getByText('1 of the 2 positives is your call.')).toBeVisible()

  // Saved: a reload opens the same result, and so does the list, offline.
  await page.reload()
  await expect(page.getByRole('heading', { name: '2 of 8 positive', exact: true })).toBeVisible()
  await expect(held.getByRole('button', { name: 'Yellow' })).toHaveAttribute('aria-pressed', 'true')
  await context.setOffline(true)
  await page.goto('/app.html')
  await expect(page.getByRole('listitem').filter({ hasText: 'Synthetic' })).toContainText('Treat')
  await expect(page.getByRole('listitem').filter({ hasText: 'Synthetic' })).toContainText('Sclerotinia on canola')
  await page.getByRole('link', { name: /Synthetic/ }).click()
  await expect(page.getByRole('heading', { name: '2 of 8 positive', exact: true })).toBeVisible()
  expect(await loadedWidth(page.locator('.shot img'))).toBe(1000)
  await expect(rings).toHaveCount(10)

  // Export, still offline. With no file sharing it downloads: a BOM, a header and one row per tube.
  await page.evaluate(() => Object.defineProperty(navigator, 'canShare', { value: undefined, configurable: true }))
  const downloaded = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Export' }).click()
  const download = await downloaded
  const bytes = readFileSync((await download.path())!)
  const csv = bytes.toString('utf8')
  expect(csv.charCodeAt(0)).toBe(0xfeff)
  const [head, ...rows] = csv.slice(1).trimEnd().split('\r\n').map((line) => line.split(','))
  const column = (name: string) => rows.map((r) => r[head.indexOf(name)])
  expect(column('Tube')).toEqual(['POS', 'NEG', '1', '2', '3', '4', '5', '6', '7', '8'])
  for (const [name, value] of [['Field', 'Synthetic'], ['Test', 'Sclerotinia on canola'], ['Result', 'Treat'], ['Positives', '2'], ['Samples', '8'], ['Treat at', '2']])
    expect(column(name)).toEqual(Array(10).fill(value))
  // The held tube is the grower's Yellow, and it counts.
  expect(column('Reader call').filter((c) => c === 'Held')).toHaveLength(1)
  expect(column('Grower call').filter(Boolean)).toEqual(['Positive'])
  expect(column('Final call').filter((c) => c === 'Positive')).toHaveLength(3) // the positive control and 2 samples
  expect(download.suggestedFilename()).toBe(`pathoscan-synthetic-${column('Date')[0]}.csv`)

  // Where the phone can share files, Export shares the same file instead.
  await page.evaluate(() => {
    const shared = ((window as unknown as { shared: unknown }).shared = [] as { name: string; type: string; bytes: number[] }[])
    Object.defineProperty(navigator, 'canShare', { value: ({ files }: ShareData) => files?.length === 1 })
    Object.defineProperty(navigator, 'share', {
      value: async ({ files }: ShareData) => shared.push({ name: files![0].name, type: files![0].type, bytes: [...new Uint8Array(await files![0].arrayBuffer())] }),
    })
  })
  await page.getByRole('button', { name: 'Export' }).click()
  await expect.poll(() => page.evaluate(() => (window as unknown as { shared: unknown[] }).shared)).toEqual([{ name: download.suggestedFilename(), type: 'text/csv', bytes: [...bytes] }])
  await context.setOffline(false)
})

/** Steps in the Sclerotinia guide. */
const steps = 9

/** A new run, on its first guide step, with a fake clock on the page (in step with real time until arm moves it). */
async function newRun(page: Page, field: string) {
  await page.clock.install()
  await page.getByRole('link', { name: 'New run' }).click()
  await page.getByLabel('Field name').fill(field)
  await page.getByRole('button', { name: 'Start run' }).click()
  await expect(page.getByText(`Step 1 of ${steps}`)).toBeVisible()
}

/**
 * Moves the page's clock on past the wait before a new screen's buttons take a tap (useArmed in ui.tsx: two frames,
 * then a second), so a test doesn't spend real seconds on it. That wait starts when the page runs the new screen's
 * effects, which can be after the test already sees the screen (often in WebKit), so the clock moves on again
 * until no button is still waiting.
 */
const arm = (page: Page) => expect.poll(async () => (await page.clock.runFor(1100), page.locator('[data-arming]').count())).toBe(0)

const browserName = (page: Page) => page.context().browser()!.browserType().name()

/**
 * What a grower needs of the guide step on screen, at the page's size. The step fills the screen below the new
 * version bar, if that shows, down to the bottom of the screen; nothing is off to the side and the page itself doesn't
 * scroll. A step taller than that scrolls on its own, above the actions, and only once its picture has shrunk to its
 * 6rem. The main button is wholly on the screen, and so is the timer on a timer step, clear of the actions: with no
 * scrolling, or with the step scrolled to its end. With `fits`, the step fits with no scrolling at all. With `byHand`,
 * a step that scrolls is scrolled as a person would, with the wheel over it and with Tab, Home and End.
 */
async function checkStep(page: Page, at: string, { fits = false, byHand = false } = {}) {
  const got = await page.evaluate(() => {
    const box = (e: Element) => e.getBoundingClientRect().toJSON() as DOMRect
    const body = document.querySelector('main.body')!
    const timer = body.querySelector('.timer')
    const actions = document.querySelector('.actions')!
    body.scrollTop = 0
    const top = { body: box(body).top, timer: timer && box(timer) }
    body.scrollTop = body.scrollHeight
    const end = { scrolled: body.scrollTop, timer: timer && box(timer) }
    body.scrollTop = 0
    return {
      screen: { width: innerWidth, height: innerHeight },
      pageScrolls: [document.documentElement.scrollWidth - innerWidth, document.documentElement.scrollHeight - innerHeight],
      sideways: body.scrollWidth - body.clientWidth,
      scrolls: body.scrollHeight - body.clientHeight,
      sixRem: 6 * parseFloat(getComputedStyle(document.documentElement).fontSize),
      picture: box(body.querySelector('.picture')!).height,
      actions: box(actions),
      main: box(actions.querySelector('.btn:not(.ghost)')!),
      top,
      end,
    }
  })
  expect(got.pageScrolls, `${at}: the page scrolls`).toEqual([0, 0])
  expect(got.actions.bottom, `${at}: the step doesn't reach the bottom of the screen`).toBeCloseTo(got.screen.height, 0)
  expect(got.sideways, `${at}: the step scrolls sideways`).toBeLessThanOrEqual(0)
  if (fits) expect(got.scrolls, `${at}: the step is taller than the screen`).toBeLessThanOrEqual(0)
  expect(got.picture, `${at}: the picture`).toBeGreaterThanOrEqual(got.sixRem - 0.5)
  if (got.scrolls > 0) expect(got.picture, `${at}: the step scrolls before its picture has shrunk`).toBeLessThanOrEqual(got.sixRem + 0.5)
  const clear = (b: DOMRect | null) => !b || (b.top >= got.top.body - 0.5 && b.bottom <= got.actions.top + 0.5 && b.left >= 0 && b.right <= got.screen.width)
  expect(got.main.top >= got.actions.top && got.main.bottom <= got.screen.height + 0.5 && got.main.right <= got.screen.width, `${at}: the main button is off the screen`).toBe(true)
  expect(clear(got.top.timer) || clear(got.end.timer), `${at}: the timer is under the actions however far the step is scrolled`).toBe(true)
  const body = page.locator('main.body')
  if (got.scrolls <= 0) return expect(body, `${at}: Tab stops on a step that doesn't scroll`).not.toHaveAttribute('tabindex')
  if (!byHand) return

  // Within a pixel and a half: Chromium can stop a fraction of a pixel short of where a script scrolled to.
  const scrolled = () => body.evaluate((el) => el.scrollTop)
  // Playwright's mobile WebKit has no wheel, and none of its browsers can swipe: the wheel stands in for a finger in Chromium.
  if (browserName(page) === 'chromium') {
    await page.mouse.move(got.screen.width / 2, (got.top.body + got.actions.top) / 2)
    await page.mouse.wheel(0, got.scrolls + 100)
    await expect.poll(scrolled, { message: `${at}: the wheel doesn't scroll the step to its end` }).toBeGreaterThanOrEqual(got.end.scrolled - 1.5)
    await page.mouse.wheel(0, -got.scrolls - 100)
    await expect.poll(scrolled, { message: `${at}: the wheel doesn't scroll the step back` }).toBeLessThanOrEqual(1.5)
  }
  await tabTo(page, body)
  await expect(body).toHaveAccessibleName((await page.locator('main h1').textContent())!)
  expect(await body.evaluate((el) => el.matches(':focus-visible') && getComputedStyle(el).outlineStyle), `${at}: no ring on the step Tab reached`).toBe('solid')
  await page.keyboard.press('End')
  await expect.poll(scrolled, { message: `${at}: End doesn't scroll the step` }).toBeGreaterThanOrEqual(got.end.scrolled - 1.5)
  await page.keyboard.press('Home')
  await expect.poll(scrolled, { message: `${at}: Home doesn't scroll the step` }).toBeLessThanOrEqual(1.5)
}

/** The guide steps on screen now, and the screen after Start timer on a timer step, checked by `check`. Ends on the Photo screen. */
async function walkGuide(page: Page, check: (at: string) => Promise<void>) {
  for (let i = 1; i <= steps; i++) {
    await expect(page.getByText(`Step ${i} of ${steps}`)).toBeVisible()
    await check(`step ${i}`)
    await arm(page)
    if (await page.getByRole('button', { name: 'Start timer' }).isVisible()) {
      await page.getByRole('button', { name: 'Start timer' }).click()
      await expect(page.getByRole('button', { name: 'Done' })).toBeVisible()
      // Once Done takes a tap: while it waits, Tab in WebKit goes nowhere.
      await arm(page)
      await check(`step ${i}, its timer started`)
    }
    await page.getByRole('button', { name: 'Done' }).click()
  }
  await expect(page.getByRole('heading', { name: 'Take photo', exact: true })).toBeVisible()
}

/**
 * A new run, through the guide to the Photo screen. Each step shows its own picture, loaded, and fits the screen
 * (checkStep), before and after its timer starts. With `fits` false, a step may scroll. Returns the pictures.
 */
async function toPhoto(page: Page, field: string, { fits = true } = {}) {
  await newRun(page, field)
  const pictures = new Set<string>()
  await walkGuide(page, async (at) => {
    const picture = page.getByRole('main').getByRole('img')
    await expect(picture).toHaveAccessibleName(/\w+ \w+ \w+/)
    expect(await loadedWidth(picture)).toBeGreaterThan(0)
    pictures.add(await picture.evaluate((img: HTMLImageElement) => img.src))
    await checkStep(page, at, { fits })
  })
  await arm(page)
  await expect(page.locator('input[type=file]')).toBeEnabled()
  expect(pictures.size).toBe(steps)
  return pictures
}

test('offline on a 360 x 740 phone, every guide step shows its picture with no scrolling', async ({ page, context }) => {
  await page.setViewportSize({ width: 360, height: 740 })
  await page.goto('/app.html')
  await page.evaluate(() => navigator.serviceWorker.ready)
  const cached = await precached(page)
  await context.setOffline(true)
  await page.reload()
  // Each picture is its own file, as a photo swapped in would be, and came from the precache.
  for (const src of await toPhoto(page, 'Pictures')) expect(cached).toContain(new URL(src).pathname)
})

// iPhones: an SE's screen, an iPhone 14 in Safari (what its bars leave), and a Pro Max's screen. The timer steps
// 2, 7 and 9 are the tallest: in Safari on an iPhone 14 they went 31 and 54 px past the screen.
for (const [width, height] of [
  [375, 667],
  [390, 664],
  [430, 932],
])
  test(`on a ${width} x ${height} iPhone, every guide step fits the screen with its main button in view`, async ({ page }) => {
    await page.setViewportSize({ width, height })
    await page.goto('/app.html')
    await toPhoto(page, 'iPhone')
  })

// Phones 375 and 390 wide from 940 px tall down to 540 (an SE in Safari), every 20 px and every 10 from 640 to 760
// where the spacing changes; a Pro Max, two small Androids, a phone on its side, and an iPhone 14 in Safari with its
// text made 125% and 150% as large. With `fits`, every step fits with no scrolling, as the README says. With `byHand`,
// a step that scrolls is scrolled as a person would: on a phone on its side, an SE in Safari, and with large text.
const heights = [...new Set([...Array.from({ length: 21 }, (_, i) => 940 - 20 * i), ...Array.from({ length: 13 }, (_, i) => 760 - 10 * i)])].sort((a, b) => b - a)
const sizes: { width: number; height: number; text?: number; fits?: boolean; byHand?: boolean }[] = [
  { width: 844, height: 390, byHand: true },
  { width: 430, height: 932, fits: true },
  ...[390, 375].flatMap((width) => heights.map((height) => ({ width, height, fits: height >= 660, byHand: width === 375 && height === 540 }))),
  { width: 360, height: 740, fits: true },
  { width: 360, height: 640 },
  { width: 390, height: 664, text: 125 },
  { width: 390, height: 664, text: 150, byHand: true },
]

for (const bar of [false, true])
  test(`at every phone size${bar ? ', under the new version bar,' : ''} each guide step shows its timer and main button clear of the actions, and one taller than the screen scrolls by hand`, async ({ page }) => {
    test.setTimeout(180_000)
    await page.goto('/app.html')
    await expect(page.getByText('No runs yet.')).toBeVisible()
    if (bar) {
      // A run a newer version saved: from then on the page offers Reload in the bar.
      const newer = { schema: 99, id: 'newer', field: 'Newer', createdAt: Date.now() }
      await storeRaw(page, newer)
      await page.reload()
      await expect(page.getByRole('status')).toContainText('New version ready.')
    }
    await newRun(page, 'Sizes')
    let textNow = 100
    await walkGuide(page, async (at) => {
      for (const { width, height, text = 100, fits = false, byHand = false } of sizes) {
        await page.setViewportSize({ width, height })
        if (text !== textNow) await page.evaluate((text) => (document.documentElement.style.fontSize = `${text}%`), (textNow = text))
        await checkStep(page, `${at}, ${width} x ${height}${text === 100 ? '' : `, text at ${text}%`}`, { fits: fits && !bar, byHand })
      }
      if (bar) await expect(page.getByRole('status')).toBeVisible()
    })
  })

/**
 * A finger's two taps on the middle of `target`, `ms` apart on the page's paused clock. The second comes once
 * `opened`, the screen the first tap opens, is on show.
 */
async function doubleTap(page: Page, target: Locator, ms: number, opened: Locator) {
  const box = (await target.boundingBox())!
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2]
  await page.touchscreen.tap(x, y)
  await expect(opened).toBeVisible()
  await page.clock.runFor(ms)
  await page.touchscreen.tap(x, y)
}

/** Stops the page's clock: from here on, time passes only by runFor. */
const pauseClock = async (page: Page) => page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1000)

/**
 * Once the page has run the effects of what it last drew. React runs them in a task of its own, posted as a message,
 * which the clock doesn't control and WebKit can leave until after the test's next steps. A message posted now
 * comes after it.
 */
const effectsRun = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((done) => {
        const { port1, port2 } = new MessageChannel()
        port1.onmessage = () => done()
        port2.postMessage(null)
      }),
  )

/** The steps the run has finished, once any write a tap started is stored. */
async function finished(page: Page) {
  const run = (await storedRun(page, runId(page))) as { steps: Record<string, { done?: boolean }> }
  return Object.keys(run.steps).filter((s) => run.steps[s].done)
}

test('the second tap of a double tap, even a slow one, never acts on the screen its first tap opened', async ({ page }) => {
  await page.goto('/app.html')
  await pauseClock(page)
  const done = page.getByRole('button', { name: 'Done' })
  const start = page.getByRole('button', { name: 'Start timer' })
  const step = (i: number) => page.getByText(`Step ${i} of ${steps}`)
  // Each second tap lands on the main button of the screen the first one opened. A button that took it would
  // have written by the time the next one is armed.
  await page.getByRole('link', { name: 'New run' }).click()
  await page.getByLabel('Field name').fill('Double tap')
  await doubleTap(page, page.getByRole('button', { name: 'Start run' }), 700, step(1))
  await arm(page)
  expect(await finished(page)).toEqual([])
  await doubleTap(page, done, 120, step(2))
  await arm(page)
  await expect(page.getByRole('timer')).toHaveText('20:00') // not started
  await doubleTap(page, start, 350, done)
  await arm(page)
  expect(await finished(page)).toEqual(['pick'])
  await doubleTap(page, done, 700, step(3))
  await arm(page)
  await doubleTap(page, done, 950, step(4))
  await arm(page)
  await expect(step(4)).toBeVisible()
  expect(await finished(page)).toEqual(['pick', 'preheat', 'label'])

  // The last step's Done, then Take photo: the camera doesn't open.
  for (let i = 4; i < steps; i++) {
    if (await start.isVisible()) {
      await start.click()
      await expect(done).toBeVisible()
      await arm(page)
    }
    await done.click()
    await expect(step(i + 1)).toBeVisible()
    await arm(page)
  }
  await start.click()
  await expect(done).toBeVisible()
  await arm(page)
  let chooser = false
  page.on('filechooser', () => (chooser = true))
  await doubleTap(page, done, 700, page.getByRole('heading', { name: 'Take photo', exact: true }))
  await arm(page)
  expect(chooser).toBe(false)
  expect(await finished(page)).toHaveLength(steps)

  // Continue on the labelled photo, then Done on the result: the result stays on show.
  const photo = syntheticPhoto()
  await page.locator('input[type=file]').setInputFiles(photo.file)
  await page.getByRole('button', { name: 'Continue' }).click()
  for (const tube of photo.tubes) await tapPhoto(page, photo.size, tube)
  const result = page.getByRole('heading', { name: '2 of 8 positive', exact: true })
  await doubleTap(page, page.getByRole('button', { name: 'Continue' }), 700, result)
  // Until it is armed, Done is no link at all, so a middle click can't follow it either.
  await expect(page.getByRole('link', { name: 'Done' })).toHaveCount(0)
  await arm(page)
  await expect(page.getByRole('link', { name: 'Done' })).toHaveCount(1)
  await expect(result).toBeVisible()
  expect(page.url()).toContain('#/run/')
})

/** Shows or hides the page, as switching apps or tabs does. Headless, a page is always in view, so its state is set here. */
const setVisible = (page: Page, visible: boolean) =>
  page.evaluate((visible) => {
    Object.defineProperty(document, 'visibilityState', { value: visible ? 'visible' : 'hidden', configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
  }, visible)

test('a new step takes no tap until it has been in view for a second, whether the page was hidden before it was drawn or after', async ({ page }) => {
  await page.goto('/app.html')
  await newRun(page, 'Hidden')
  await pauseClock(page)
  await arm(page)
  const start = page.getByRole('button', { name: 'Start timer' })
  const done = page.getByRole('button', { name: 'Done' })

  // Hidden before step 2 is drawn: time hidden counts for nothing.
  await setVisible(page, false)
  await done.click()
  await expect(page.getByText(`Step 2 of ${steps}`)).toBeVisible()
  await page.clock.runFor(10_000)
  await expect(start).toBeDisabled()
  await effectsRun(page)
  await setVisible(page, true)
  await page.clock.runFor(900)
  await expect(start).toBeDisabled()
  await page.clock.runFor(200)
  await expect(start).toBeEnabled()

  // Hidden 600 ms into Done's wait: back in view, the wait starts again.
  await start.click()
  await expect(done).toBeVisible()
  await effectsRun(page)
  await page.clock.runFor(600)
  await setVisible(page, false)
  await page.clock.runFor(10_000)
  await expect(done).toBeDisabled()
  await setVisible(page, true)
  await page.clock.runFor(900)
  await expect(done).toBeDisabled()
  await page.clock.runFor(200)
  await expect(done).toBeEnabled()
})

/** The middle of the ring nearest the point `at` in the photo, on screen. */
async function ringCentre(page: Page, at: Pt) {
  const rings = await page.locator('.shot ellipse').all()
  const near = await Promise.all(rings.map(async (r) => Math.hypot(Number(await r.getAttribute('cx')) - at[0], Number(await r.getAttribute('cy')) - at[1])))
  const box = (await rings[near.indexOf(Math.min(...near))].boundingBox())!
  return [box.x + box.width / 2, box.y + box.height / 2] as Pt
}

for (const [width, height] of [
  [390, 844],
  [360, 640],
])
  test(`on a ${width} x ${height} phone, a tall photo is as wide as the screen, and scrolled to its end the last tube is clear of the actions, on the photo and the result`, async ({ page }) => {
    await page.setViewportSize({ width, height })
    await page.goto('/app.html')
    await toPhoto(page, 'Tall photo', { fits: height > 640 }) // at 640, steps 2, 7 and 9 scroll a little
    const photo = syntheticPhoto('2x5', { above: 150 }) // 500 x 990: the tubes low in a photo taller than 9:16
    await page.locator('input[type=file]').setInputFiles(photo.file)
    await expect(page.getByRole('heading', { name: '10 tubes', exact: true })).toBeVisible()
    expect((await page.locator('.shot svg').boundingBox())!.width).toBe(width)
    await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight))
    const [x, y] = await ringCentre(page, photo.tubes[9])
    expect(await page.evaluate(([x, y]) => !!document.elementFromPoint(x, y)?.closest('.shot'), [x, y])).toBe(true)
    await label(page, photo)
    // The result opens at its top, not where the photo was scrolled to, and its last tube scrolls clear of the actions.
    await expect(page.getByRole('heading', { name: '2 of 8 positive', exact: true })).toBeInViewport({ ratio: 1 })
    // Scrolled once the photo has loaded: until then it takes no height (WebKit loads it later than Chromium).
    expect(await loadedWidth(page.locator('.shot img'))).toBeGreaterThan(0)
    await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight))
    const last = (await page.locator('.tubes li').last().boundingBox())!
    expect(last.y + last.height).toBeLessThanOrEqual((await page.locator('.actions').boundingBox())!.y)
  })

// A laptop, as shared on a call for a demo. Its own browser settings: not a phone.
const { defaultBrowserType: _, ...laptop } = devices['Desktop Chrome']
test.describe('on a 1280 x 720 laptop', () => {
  test.use(laptop)
  test.skip(({ browserName }) => browserName === 'webkit', 'a laptop on a call is in Chrome, and the WebKit project is an iPhone')

  test('timer steps fit the screen, the photo takes its height beside the actions, the result shows the held tube beside the photo, and Export downloads', async ({ page }) => {
    await page.goto('/app.html')
    await toPhoto(page, 'Laptop') // every step, timer steps 2, 7 and 9 too, with no scrolling
    const photo = syntheticPhoto('2x5')
    await page.locator('input[type=file]').setInputFiles(photo.file)
    await expect(page.getByRole('heading', { name: '10 tubes', exact: true })).toBeInViewport({ ratio: 1 })
    await expect(page.getByRole('button', { name: 'Continue' })).toBeInViewport({ ratio: 1 })
    const box = (await page.locator('.shot svg').boundingBox())!
    expect(box.y).toBeGreaterThanOrEqual((await page.locator('.bar').boundingBox())!.height)
    expect(box.y + box.height).toBeLessThanOrEqual(720)
    expect(box.height).toBeGreaterThan(560) // the height under the bar, less a margin
    expect(box.width / box.height).toBeCloseTo(photo.size[0] / photo.size[1], 2)
    expect(await page.evaluate(() => document.documentElement.scrollHeight - innerHeight)).toBeLessThanOrEqual(0)
    await label(page, photo)

    await expect(page.getByRole('heading', { name: '2 of 8 positive', exact: true })).toBeInViewport({ ratio: 1 })
    await expect(page.getByRole('listitem').filter({ hasText: 'Look again: yellow or pink?' })).toBeInViewport({ ratio: 1 })
    await expect(page.locator('.shot img')).toBeInViewport({ ratio: 1 })
    expect(await page.evaluate(() => document.documentElement.scrollHeight - innerHeight)).toBeLessThanOrEqual(0)

    // Chrome on Windows can share a file, but its share box saves nothing: a laptop downloads the file.
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'canShare', { value: () => true })
      Object.defineProperty(navigator, 'share', { value: async () => void ((window as unknown as { shared: boolean }).shared = true) })
    })
    const downloaded = page.waitForEvent('download')
    await arm(page)
    await page.getByRole('button', { name: 'Export' }).click()
    expect((await downloaded).suggestedFilename()).toMatch(/^pathoscan-laptop-.+\.csv$/)
    expect(await page.evaluate(() => (window as unknown as { shared?: boolean }).shared)).toBeUndefined()
  })

  test('where the browser offers to install the app, Runs offers it in words true on a laptop too', async ({ page }) => {
    await page.goto('/app.html')
    await expect(page.getByRole('heading', { name: 'Runs', exact: true })).toBeVisible()
    await page.evaluate(() => {
      const offer = Object.assign(new Event('beforeinstallprompt'), { prompt: async () => void ((window as unknown as { asked: boolean }).asked = true) })
      dispatchEvent(offer)
    })
    await page.getByRole('button', { name: 'Install this app' }).click()
    expect(await page.evaluate(() => (window as unknown as { asked?: boolean }).asked)).toBe(true)
    await expect(page.getByRole('button', { name: /^Install/ })).toHaveCount(0)
  })
})

/**
 * Puts a run into the phone's store exactly as given, as another version of the app might have saved it. Only once
 * the app has made its store, as the Runs list showing proves: opened first from here, the database would be made
 * with no table for the app to find.
 */
function storeRaw(page: Page, run: { id: string; [field: string]: unknown }) {
  return page.evaluate(
    (run) =>
      new Promise((done, fail) => {
        const open = indexedDB.open('pathoscan-field')
        open.onsuccess = () => {
          try {
            const tx = open.result.transaction('runs', 'readwrite')
            tx.objectStore('runs').put(run, run.id)
            tx.oncomplete = () => done(open.result.close())
            tx.onerror = () => fail(tx.error)
          } catch (e) {
            fail(e)
          }
        }
      }),
    run,
  )
}

test('a run saved mid-guide by the 8-step app opens on its cool-down, each timer on its own step', async ({ page }) => {
  await page.goto('/app.html')
  await expect(page.getByText('No runs yet.')).toBeVisible()
  // Stored as the 8-step app did: progress by position in preheat, label, mix, crush, dip, oil, shade, cool.
  const min = 60_000
  const now = Date.now()
  const old = {
    schema: 1,
    id: 'saved-by-8-steps',
    assay: 'sclerotinia',
    field: 'Old app',
    notes: '',
    createdAt: now - 90 * min,
    steps: [{ done: true, timerStartedAt: now - 80 * min }, ...Array(4).fill({ done: true }), { done: true, timerStartedAt: now - 40 * min }, { done: true }, { done: false, timerStartedAt: now - 2 * min }],
    taps: Array(10).fill(null),
    appVersion: '0.0.0',
    readerVersion: '1',
  }
  await storeRaw(page, old)
  await page.goto(`/app.html#/run/${old.id}`)
  await expect(page.getByRole('heading', { name: 'Cool the tubes', exact: true })).toBeVisible()
  await expect(page.getByText('Step 9 of 9')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Done' })).toBeVisible()
  const left = await secondsLeft(page)
  expect(left).toBeGreaterThan(2 * 60)
  expect(left).toBeLessThanOrEqual(3 * 60)
  // Back: the shade step has no timer, and the oil step's 30 minutes ran out 10 minutes ago.
  await page.getByRole('button', { name: 'Back' }).click()
  await expect(page.getByRole('heading', { name: 'Shade the tubes before the photo', exact: true })).toBeVisible()
  await expect(page.getByRole('timer')).toHaveCount(0)
  await page.getByRole('button', { name: 'Back' }).click()
  await expect(page.getByRole('heading', { name: 'Run the test', exact: true })).toBeVisible()
  await expect(page.getByRole('timer')).toHaveText("Time's up")
  // Its timers ran out 10 and 70 minutes ago, but the app that saved it set no alarm for them, so none rings.
  await expect(page.getByRole('button', { name: /Stop alarm/ })).toHaveCount(0)
})

/** What the page's stand-in phone did: sound, buzz and screen wake locks (fakePhone). */
interface PhoneLog {
  /** Alarm sounds playing now, and ever started. One plays on its page's sound, which may be paused (`sound`). */
  playing: number
  started: number
  /** Alarm sounds playing now on a page sound that is running: what can be heard. */
  audible: number
  /** Silent sounds a sample long started, as a tap that lets the page's sound play starts one for older iPhones. */
  blips: number
  /** The loudest sample of the last alarm sound started, from 0 to 1. */
  peak: number
  /** The state of each sound the page made, in order: running, suspended or closed. */
  sound: string[]
  /** Each call to navigator.vibrate, its pattern. */
  buzzes: unknown[]
  /** Screen wake locks held now, and asks for one not yet answered (`slowLock`). */
  locks: number
  asking: number
}

const phoneLog = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as { phone: PhoneLog; sounds: BaseAudioContext[]; tones: { on: BaseAudioContext }[] }
    return { ...w.phone, sound: w.sounds.map((s) => s.state as string), audible: w.tones.filter((t) => t.on.state === 'running').length }
  })

/**
 * A phone's sound, buzz and wake lock, stood in for so a test can see what the alarm did. Sound `plays` as browsers
 * allow it: a page's sound starts paused, and plays only once a tap on the page has let it, which a reload undoes.
 * A click alone counts as a tap: a screen reader's activation is only a click. With `waits`, no tap lets it play,
 * and the ask to play waits on, as Chrome's does; with `refuses`, no tap lets it play, and the ask says so at once;
 * with `missing`, the page can't make a sound at all. With `real`, the page keeps its real sound, and `heard()` is
 * the loudest of what reached its speaker lately. With `wakeLock` false, the browser can't keep the screen on;
 * `dropLocks()` lets go of the locks held, as a phone low on battery does; with `slowLock`, each ask for a lock
 * waits for `grantLocks()`. With `broken`, the buzz and the wake lock throw when called.
 */
async function fakePhone(
  page: Page,
  { wakeLock = true, slowLock = false, sound = 'plays', broken = false }: { wakeLock?: boolean; slowLock?: boolean; sound?: 'plays' | 'waits' | 'refuses' | 'missing' | 'real'; broken?: boolean } = {},
) {
  await page.addInitScript(
    ({ wakeLock, slowLock, sound, broken }) => {
      const phone = { playing: 0, started: 0, blips: 0, peak: 0, buzzes: [] as unknown[], locks: 0, asking: 0 }
      const sounds: { state: string }[] = []
      /** Each alarm sound playing now, and the page sound it plays on. */
      const tones: { on: { state: string } }[] = []
      Object.assign(window, { phone, sounds, tones })
      const peak = (data: Float32Array) => data.reduce((most, v) => Math.max(most, Math.abs(v)), 0)
      let tapped = false
      for (const e of ['pointerdown', 'pointerup', 'keydown', 'click']) addEventListener(e, (ev) => (ev.isTrusted || e === 'click') && (tapped = sound === 'plays'), true)
      if (sound === 'missing')
        Object.assign(window, {
          AudioContext: function () {
            throw new DOMException('No audio device', 'NotSupportedError')
          },
        })
      else if (sound !== 'real') {
        class FakeAudio extends EventTarget {
          state: AudioContextState = 'suspended'
          sampleRate = 48_000
          destination = {}
          constructor() {
            super()
            sounds.push(this)
          }
          to(state: AudioContextState) {
            if (this.state === state || this.state === 'closed') return Promise.resolve()
            this.state = state
            this.dispatchEvent(new Event('statechange'))
            return Promise.resolve()
          }
          resume() {
            return tapped ? this.to('running') : sound === 'waits' ? new Promise<void>(() => {}) : Promise.resolve()
          }
          suspend() {
            return this.to('suspended')
          }
          close() {
            return this.to('closed')
          }
          createBuffer(_: number, length: number) {
            const data = new Float32Array(length)
            return { length, getChannelData: () => data }
          }
          createBufferSource() {
            const tone = { on: this }
            return {
              loop: false,
              buffer: null as null | { getChannelData: () => Float32Array },
              connect() {},
              start() {
                if (this.loop) (phone.playing++, phone.started++, tones.push(tone), (phone.peak = peak(this.buffer!.getChannelData())))
                else phone.blips++
              },
              stop() {
                if (this.loop) (phone.playing--, tones.splice(tones.indexOf(tone), 1))
              },
            }
          }
        }
        Object.assign(window, { AudioContext: FakeAudio })
      } else {
        // The real sound, but its speaker (destination) is a gain on the way to the real one, through an analyser.
        const Real = AudioContext
        const speakers = new WeakMap<AudioContext, GainNode>()
        const ears: AnalyserNode[] = []
        class Heard extends Real {
          constructor(options?: AudioContextOptions) {
            super(options)
            sounds.push(this)
            const speaker = new GainNode(this)
            const ear = new AnalyserNode(this, { fftSize: 32768 })
            speaker.connect(ear).connect(super.destination)
            speakers.set(this, speaker)
            ears.push(ear)
          }
          get destination(): AudioDestinationNode {
            return speakers.get(this) as unknown as AudioDestinationNode
          }
        }
        const heard = () =>
          Math.max(
            0,
            ...ears.map((ear) => {
              const data = new Float32Array(ear.fftSize)
              ear.getFloatTimeDomainData(data)
              return peak(data)
            }),
          )
        Object.assign(window, { AudioContext: Heard, heard })
      }
      const broke = () => {
        throw new TypeError('This phone broke it.')
      }
      Object.defineProperty(Navigator.prototype, 'vibrate', { configurable: true, value: broken ? broke : (p: unknown) => (phone.buzzes.push(p), true) })
      if (wakeLock) {
        const held = new Set<EventTarget & { release(): Promise<void> }>()
        const waiting: (() => void)[] = []
        class Lock extends EventTarget {
          released = false
          async release() {
            if (this.released) return
            this.released = true
            held.delete(this)
            phone.locks--
            this.dispatchEvent(new Event('release'))
          }
        }
        const take = () => {
          const lock = new Lock()
          held.add(lock)
          phone.locks++
          return lock
        }
        Object.assign(window, {
          dropLocks: () => [...held].forEach((l) => void l.release()),
          grantLocks: () => waiting.splice(0).forEach((grant) => grant()),
        })
        Object.defineProperty(Navigator.prototype, 'wakeLock', {
          configurable: true,
          get: () => ({
            request: broken
              ? broke
              : () =>
                  slowLock
                    ? new Promise((done) => (phone.asking++, waiting.push(() => (phone.asking--, done(take())))))
                    : Promise.resolve(take()),
          }),
        })
      } else delete (Navigator.prototype as { wakeLock?: unknown }).wakeLock
    },
    { wakeLock, slowLock, sound, broken },
  )
}

/** The alarm over the screen, and its Stop button. */
const panel = (page: Page) => page.locator('.alarm')
const stopAlarm = (page: Page) => page.getByRole('button', { name: /Stop alarm/ })
/** Taps Stop alarm once it takes a tap: a second after it shows, so a double tap never stops the alarm after it. */
const stopNow = async (page: Page) => (await arm(page), await stopAlarm(page).click())

/** The line under a step's own timer; what any screen of the run says while a timer runs and the grower must act. */
const KEEP = 'Stay here, sound on. It rings at 0:00.'
const TAP = 'Tap here so the timer can ring.'
const SET = "Set your phone's alarm too."
const tapHere = (page: Page) => page.getByRole('button', { name: TAP })

/** A new run on its timer step 2, the 20-minute warm-up, with the page's clock in hand and the step's buttons armed. */
async function toWarmUp(page: Page, field: string) {
  await page.goto('/app.html')
  await newRun(page, field)
  await arm(page)
  await page.getByRole('button', { name: 'Done' }).click()
  await expect(page.getByText(`Step 2 of ${steps}`)).toBeVisible()
  await arm(page)
}

/** Starts the timer of the step on screen. */
async function startTimer(page: Page) {
  await page.getByRole('button', { name: 'Start timer' }).click()
  await expect(page.getByRole('button', { name: 'Done' })).toBeVisible()
}

/** On to the next step, once its button takes a tap. */
async function done(page: Page, next: number) {
  await arm(page)
  await page.getByRole('button', { name: 'Done' }).click()
  await expect(page.getByText(`Step ${next} of ${steps}`)).toBeVisible()
}

/** The run as stored, its steps typed. */
type Stored = { id: string; schema: number; steps: Record<string, { done: boolean; timerStartedAt?: number; alarm?: string }> }
const runNow = async (page: Page) => (await storedRun(page, runId(page))) as Stored

/** Saves `run` as another tab would, while this page is out of view, then brings the page back. */
async function savedElsewhere<R extends { id: string }>(page: Page, run: R) {
  await setVisible(page, false)
  await storeRaw(page, run)
  await setVisible(page, true)
}

/** Moves the phone's clock by `ms` with the page out of view, as a phone asleep or a clock set by hand: no timer of the page fires. */
async function clockMoved(page: Page, ms: number, { reload = false } = {}) {
  await setVisible(page, false)
  await page.clock.setSystemTime((await page.evaluate(() => Date.now())) + ms)
  if (reload) await page.reload()
  else await setVisible(page, true)
}

test('a timer rings in the app at zero, with sound and a buzz, on the step the grower is on, until Stop, and never again', async ({ page }) => {
  await fakePhone(page)
  await toWarmUp(page, 'Alarm')
  // Before Start timer the page's sound isn't playing yet, so nothing promises a ring.
  await expect(page.getByRole('main').locator('.note')).toHaveCount(0)
  await startTimer(page)
  await expect(page.getByText(KEEP)).toBeVisible()
  // The screen stays on while the timer runs, and the tap on Start timer let the sound play, with a silent sound
  // started in that tap for older iPhones.
  await expect.poll(async () => (await phoneLog(page)).locks).toBe(1)
  expect(await phoneLog(page)).toMatchObject({ sound: ['running'] })
  expect((await phoneLog(page)).blips).toBeGreaterThan(0)
  // The grower carries on with the next step while the PathoBox warms up. With nothing to do so it rings, the
  // step says nothing of it, and fits the screen as it did.
  await done(page, 3)
  await expect(page.getByRole('main').locator('.note')).toHaveCount(0)

  await page.clock.runFor('19:50')
  await expect(panel(page)).toHaveCount(0)
  expect((await phoneLog(page)).started).toBe(0)
  await page.clock.runFor(15_000)
  await expect(panel(page)).toContainText("Time's up")
  await expect(panel(page)).toContainText('Warm up the PathoBox')
  await expect(panel(page)).not.toContainText('ago')
  let log = await phoneLog(page)
  // A sound that is heard: playing, and not silence.
  expect(log).toMatchObject({ playing: 1, started: 1, sound: ['running'] })
  expect(log.peak).toBeGreaterThan(0.2)
  const buzzes = log.buzzes.length
  expect(buzzes).toBeGreaterThan(0)

  // Still ringing and buzzing three minutes later: it goes on until it is stopped.
  await page.clock.runFor('03:00')
  log = await phoneLog(page)
  expect(log).toMatchObject({ playing: 1, started: 1 })
  expect(log.buzzes.length).toBeGreaterThan(buzzes + 100)

  await stopNow(page)
  await expect(panel(page)).toHaveCount(0)
  await expect(page.getByText(`Step 3 of ${steps}`)).toBeVisible()
  // Nothing left to ring: no sound, no buzz, no wake lock, and the page's sound put to rest.
  log = await phoneLog(page)
  expect(log).toMatchObject({ playing: 0, started: 1, locks: 0, sound: ['suspended'] })
  expect(log.buzzes.at(-1)).toBe(0)

  // Never again: not on this screen, nor back on its own step, nor after a reload.
  await page.clock.runFor(30_000)
  await arm(page)
  await page.getByRole('button', { name: 'Back' }).click()
  await expect(page.getByRole('timer')).toHaveText("Time's up")
  // Leaving the run closes its sound.
  const url = page.url()
  await page.getByRole('link', { name: '‹ Runs' }).click()
  await expect(page.getByRole('link', { name: 'New run' })).toBeVisible()
  expect((await phoneLog(page)).sound).toEqual(['closed'])
  await page.goto(url)
  await expect(page.getByText(`Step 2 of ${steps}`)).toBeVisible()
  await page.reload()
  await expect(page.getByText(`Step 2 of ${steps}`)).toBeVisible()
  await page.clock.runFor(5_000)
  await expect(panel(page)).toHaveCount(0)
  expect((await phoneLog(page)).started).toBe(0)
  expect((await runNow(page)).steps.preheat).toMatchObject({ alarm: 'stopped' })
})

test('the alarm holds the screen: Stop is disabled for its first second, then has focus; Tab never leaves it, Escape never closes it, and once stopped the step\'s heading has focus', async ({ page }) => {
  await fakePhone(page)
  await toWarmUp(page, 'Modal')
  await startTimer(page)
  await page.clock.runFor('20:00')
  await expect(stopAlarm(page)).toBeVisible()
  await expect(stopAlarm(page)).toBeDisabled()
  await arm(page)
  await expect(stopAlarm(page)).toBeEnabled()
  await expect(stopAlarm(page)).toBeFocused()
  // Nothing behind the alarm takes focus: the Runs link and the step's buttons are out of reach.
  const outside = () => page.evaluate(() => !!document.activeElement?.closest('.screen'))
  for (let i = 0; i < 4; i++) {
    await page.keyboard.press('Tab')
    expect(await outside(), `Tab ${i + 1} reached the page behind the alarm`).toBe(false)
  }
  for (let i = 0; i < 2; i++) await page.keyboard.press('Escape')
  await expect(panel(page)).toBeVisible()
  await expect(stopAlarm(page)).toBeVisible()
  expect(page.url()).toContain('#/run/')
  await stopAlarm(page).click()
  await expect(panel(page)).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Done' })).toBeVisible()
  // Not left on nothing: a screen reader reads where the grower is, and Tab goes on from there.
  await expect(page.getByRole('heading', { name: 'Warm up the PathoBox', exact: true })).toBeFocused()
})

test('after a reload, every screen of a run with a timer running has a button to tap so it can ring, the Photo screen too; a click alone on it lets the sound play, and the timers ring oldest first', async ({ page }) => {
  await fakePhone(page)
  await toWarmUp(page, 'Reload')
  await startTimer(page)
  await done(page, 3)
  await page.reload()
  await expect(page.getByText(`Step 3 of ${steps}`)).toBeVisible()
  await expect(tapHere(page)).toBeVisible()
  // A screen reader's activation is a click with no press before it: that lets the sound play too, in the same
  // way as Start timer, with the silent sound for older iPhones.
  const blips = (await phoneLog(page)).blips
  await tapHere(page).dispatchEvent('click')
  await expect(tapHere(page)).toHaveCount(0)
  expect(await phoneLog(page)).toMatchObject({ sound: ['running'], blips: blips + 1 })

  // On through the guide, starting its other timers, to the Photo screen.
  for (let i = 3; i <= steps; i++) {
    await expect(page.getByText(`Step ${i} of ${steps}`)).toBeVisible()
    await arm(page)
    if (await page.getByRole('button', { name: 'Start timer' }).isVisible()) {
      await startTimer(page)
      await arm(page)
    }
    await page.getByRole('button', { name: 'Done' }).click()
  }
  await expect(page.getByRole('heading', { name: 'Take photo', exact: true })).toBeVisible()
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Take photo', exact: true })).toBeVisible()
  await tapHere(page).click()
  await expect(tapHere(page)).toHaveCount(0)

  // The 5-minute cool-down runs out first, then the warm-up: each shows in turn, oldest first, and the beep goes
  // on from one to the next until the last is stopped.
  await page.clock.runFor('20:00')
  await expect(panel(page)).toContainText('Cool the tubes')
  expect(await phoneLog(page)).toMatchObject({ playing: 1, started: 1, sound: ['running'] })
  await stopNow(page)
  await expect(panel(page)).toContainText('Warm up the PathoBox')
  expect(await phoneLog(page)).toMatchObject({ playing: 1, started: 1 })
  await stopNow(page)
  await expect(panel(page)).toHaveCount(0)
  expect(await phoneLog(page)).toMatchObject({ playing: 0, started: 1 })
})

test('a page the phone discarded, back three minutes after zero, shows the alarm and buzzes, its beep unheard until a tap and nothing on screen promising one; 30 minutes after zero it goes quiet and says how long ago; a run saved before alarms never shows one', async ({ page }) => {
  await fakePhone(page)
  await toWarmUp(page, 'Discarded')
  await startTimer(page)
  await done(page, 3)
  // Out of view, the page is discarded: none of its timers run, and it comes back as a reload, 23 minutes on.
  await clockMoved(page, 23 * 60_000, { reload: true })
  await expect(panel(page)).toContainText('Warm up the PathoBox')
  await expect(panel(page)).not.toContainText('ago')
  // The phone buzzes now. The beep is started, but after a reload the browser lets the page's sound play only after a
  // tap, so nothing can be heard yet. Whoever can tap is looking at the panel already, and no line on the screen
  // promises a ring.
  let log = await phoneLog(page)
  expect(log).toMatchObject({ playing: 1, started: 1, audible: 0, sound: ['suspended'] })
  expect(log.buzzes.length).toBeGreaterThan(0)
  for (const line of [KEEP, TAP]) await expect(page.getByText(line)).toHaveCount(0)

  // Unstopped, it buzzes on until 30 minutes after zero, then the panel stays, still, and says when it ran out.
  await page.clock.runFor('26:50')
  expect(await phoneLog(page)).toMatchObject({ playing: 1, started: 1, audible: 0 })
  await page.clock.runFor(15_000)
  await expect(panel(page)).toContainText('Ran out 30 minutes ago.')
  log = await phoneLog(page)
  expect(log).toMatchObject({ playing: 0, started: 1 })
  expect(log.buzzes.at(-1)).toBe(0)
  await stopNow(page)
  await expect(panel(page)).toHaveCount(0)
  await expect(page.getByText(`Step 3 of ${steps}`)).toBeVisible()

  // A run opened long after its timer ran out shows the panel alone, saying how long ago.
  const run = await runNow(page)
  const now = await page.evaluate(() => Date.now())
  const before = await phoneLog(page)
  await storeRaw(page, { ...run, id: 'opened-late', steps: { ...run.steps, preheat: { ...run.steps.preheat, timerStartedAt: now - 80 * 60_000, alarm: 'set' } } })
  await page.goto('/app.html#/run/opened-late')
  await expect(panel(page)).toContainText('Ran out 1 hour ago.')
  await page.clock.runFor(3_000)
  log = await phoneLog(page)
  expect(log).toMatchObject({ playing: 0, started: before.started })
  expect(log.buzzes).toHaveLength(before.buzzes.length)
  await stopNow(page)
  await expect(panel(page)).toHaveCount(0)
  expect((await storedRun(page, 'opened-late')).steps).toMatchObject({ preheat: { alarm: 'stopped' } })

  // Saved by the app before alarms: its timer ran out, but nothing was ever set to ring for it.
  const { alarm: _, ...unset } = run.steps.preheat
  await storeRaw(page, { ...run, id: 'saved-before-alarms', steps: { ...run.steps, preheat: { ...unset, timerStartedAt: now - 25 * 60_000 } } })
  await page.goto('/app.html#/run/saved-before-alarms')
  await expect(page.getByText(`Step 3 of ${steps}`)).toBeVisible()
  await page.clock.runFor(3_000)
  await expect(panel(page)).toHaveCount(0)
})

// Timers follow the phone's clock (README), so a clock change moves them. This covers two changes only: the clock
// set back before Start timer, and set back again after Stop. Not a change while a timer runs or an alarm shows:
// forward, that ends the timer early; back, it runs again and rings again at its zero on the moved clock.
test('with the phone clock set back an hour before Start timer, the timer rings 20 minutes on; once stopped, the clock set back another hour leaves it finished, with no line promising a ring', async ({ page }) => {
  await fakePhone(page)
  await toWarmUp(page, 'Clock back')
  await clockMoved(page, -60 * 60_000)
  await arm(page)
  await startTimer(page)
  await page.clock.runFor('20:00')
  await expect(panel(page)).toContainText('Warm up the PathoBox')
  expect(await phoneLog(page)).toMatchObject({ playing: 1, started: 1 })
  await stopNow(page)
  await expect(panel(page)).toHaveCount(0)
  // Stopped is stopped: its start is now an hour ahead of the clock, and still it shows finished.
  await clockMoved(page, -60 * 60_000)
  await expect(page.getByRole('timer')).toHaveText("Time's up")
  await expect(page.getByText(KEEP)).toHaveCount(0)
  await page.clock.runFor(5_000)
  await expect(panel(page)).toHaveCount(0)
  expect((await phoneLog(page)).started).toBe(1)
})

test('an alarm stopped in another tab stops in this one at once, though this one is out of view', async ({ page, context }) => {
  await fakePhone(page)
  await toWarmUp(page, 'Two tabs')
  await startTimer(page)
  const other = await context.newPage()
  await fakePhone(other)
  await other.goto(page.url())
  await expect(other.getByText(`Step 2 of ${steps}`)).toBeVisible()
  await other.getByText(TAP).click()
  await setVisible(page, false)
  await page.clock.runFor('20:00')
  await expect(panel(other)).toBeVisible()
  await expect(panel(page)).toBeVisible()
  expect(await phoneLog(page)).toMatchObject({ playing: 1 })
  await stopNow(other)
  await expect(panel(other)).toHaveCount(0)
  // No return to view here: the other tab's word is enough.
  await expect(panel(page)).toHaveCount(0)
  expect(await phoneLog(page)).toMatchObject({ playing: 0, started: 1 })
  await other.close()
})

test('a wake lock asked for once stays the only one however the page goes out of view and back while it is on its way, and leaving the run lets it go', async ({ page }) => {
  await fakePhone(page, { slowLock: true })
  await toWarmUp(page, 'Slow lock')
  await startTimer(page)
  const grant = () => page.evaluate(() => (window as unknown as { grantLocks: () => void }).grantLocks())
  await expect.poll(async () => (await phoneLog(page)).asking).toBe(1)
  await setVisible(page, false)
  await setVisible(page, true)
  await grant()
  await expect.poll(async () => (await phoneLog(page)).locks).toBe(1)
  expect((await phoneLog(page)).asking).toBe(0)
  // Out of view, the lock goes. One asked for on the way back, granted only once out of view again, is let go of.
  await setVisible(page, false)
  await expect.poll(async () => (await phoneLog(page)).locks).toBe(0)
  await setVisible(page, true)
  await setVisible(page, false)
  await grant()
  await expect.poll(async () => (await phoneLog(page)).asking).toBe(0)
  await expect.poll(async () => (await phoneLog(page)).locks).toBe(0)
  await setVisible(page, true)
  await expect.poll(async () => (await phoneLog(page)).asking).toBe(1)
  await grant()
  await expect.poll(async () => (await phoneLog(page)).locks).toBe(1)
  await page.getByRole('link', { name: '‹ Runs' }).click()
  await expect(page.getByRole('link', { name: 'New run' })).toBeVisible()
  await expect.poll(async () => (await phoneLog(page)).locks).toBe(0)
})

test("a wake lock the phone lets go of, as on low battery, puts the phone's alarm line on whatever step is up, and back in view it is taken again", async ({ page }) => {
  await fakePhone(page)
  await toWarmUp(page, 'Low battery')
  await startTimer(page)
  await expect(page.getByText(KEEP)).toBeVisible()
  await expect.poll(async () => (await phoneLog(page)).locks).toBe(1)
  await done(page, 3)
  await expect(page.getByRole('main').locator('.note')).toHaveCount(0)
  await page.evaluate(() => (window as unknown as { dropLocks: () => void }).dropLocks())
  await expect(page.getByText(SET)).toBeVisible()
  await setVisible(page, false)
  await setVisible(page, true)
  await expect(page.getByText(SET)).toHaveCount(0)
  await expect.poll(async () => (await phoneLog(page)).locks).toBe(1)
  await arm(page)
  await page.getByRole('button', { name: 'Back' }).click()
  await expect(page.getByText(KEEP)).toBeVisible()
})

test("where the browser can't keep the screen on, the phone's alarm line shows on every step while a timer runs", async ({ page }) => {
  await fakePhone(page, { wakeLock: false })
  await toWarmUp(page, 'No wake lock')
  await expect(page.getByText(KEEP)).toHaveCount(0)
  await startTimer(page)
  await expect(page.getByText(SET)).toBeVisible()
  await expect(page.getByText(KEEP)).toHaveCount(0)
  await done(page, 3)
  await expect(page.getByText(SET)).toBeVisible()
})

/** Whether `line` takes one line on screen: no taller than it is kept from wrapping. */
const oneLine = (line: Locator) =>
  line.evaluate((el: HTMLElement) => {
    const height = el.getBoundingClientRect().height
    el.style.whiteSpace = 'nowrap'
    const unwrapped = el.getBoundingClientRect().height
    el.style.whiteSpace = ''
    return height <= unwrapped + 0.5
  })

// TAP shows after a reload, before any tap: so after each Start timer, which is a tap, the page is reloaded. KEEP shows
// only under a step's own running timer.
for (const [line, options] of [
  [SET, { wakeLock: false }],
  [TAP, { sound: 'waits' }],
  [KEEP, {}],
] as const)
  test(`while a timer runs, "${line}" shows on one line on every screen of the run it is for, and every guide step still fits a 360 x 740 and a 375 x 667 phone, the Photo screen and the result keep their place`, async ({ page }) => {
    test.setTimeout(180_000)
    await fakePhone(page, options)
    await page.goto('/app.html')
    await newRun(page, 'Line')
    await walkGuide(page, async (at) => {
      const started = at.endsWith('its timer started')
      if (line === TAP && started) {
        await page.reload()
        await expect(page.getByRole('button', { name: 'Done' })).toBeVisible()
        await arm(page)
      }
      const shows = line === KEEP ? started : !/^step [12]$/.test(at)
      for (const [width, height] of [
        [360, 740],
        [375, 667],
      ]) {
        await page.setViewportSize({ width, height })
        await checkStep(page, `${at}, ${width} x ${height}`, { fits: true })
        if (!shows) continue
        await expect(page.getByText(line), `${at}, ${width} x ${height}`).toBeInViewport({ ratio: 1 })
        expect(await oneLine(page.getByText(line)), `${at}, ${width} x ${height}: on one line`).toBe(true)
      }
    })
    if (line === KEEP) return
    const photo = syntheticPhoto('row', { seed: 12 })
    for (const stage of ['before the photo', 'rings', 'result']) {
      if (stage === 'rings') await page.locator('input[type=file]').setInputFiles(photo.file)
      if (stage === 'result') await label(page, photo)
      for (const [width, height] of [
        [360, 740],
        [375, 667],
      ]) {
        await page.setViewportSize({ width, height })
        const at = `${stage}, ${width} x ${height}`
        await expect(page.getByText(line), at).toBeVisible()
        expect(await oneLine(page.getByText(line)), `${at}: on one line`).toBe(true)
        await expect(page.getByRole('heading', { level: 1 }), at).toBeInViewport({ ratio: 1 })
        expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), `${at}: the page scrolls sideways`).toBeLessThanOrEqual(0)
        if (stage === 'before the photo') expect(await page.evaluate(() => document.documentElement.scrollHeight - innerHeight), `${at}: the page scrolls`).toBeLessThanOrEqual(0)
        if (stage === 'rings') await expect(page.getByRole('button', { name: 'Continue' }), at).toBeInViewport({ ratio: 1 })
      }
    }
  })

test('a phone whose buzz and wake lock throw still starts the timer, rings at zero and stops', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await fakePhone(page, { broken: true })
  await toWarmUp(page, 'Broken')
  await startTimer(page)
  // No wake lock to be had, so the phone's own alarm too.
  await expect(page.getByText(SET)).toBeVisible()
  await page.clock.runFor('20:00')
  await expect(panel(page)).toContainText('Warm up the PathoBox')
  expect(await phoneLog(page)).toMatchObject({ playing: 1, started: 1, sound: ['running'] })
  await stopNow(page)
  await expect(panel(page)).toHaveCount(0)
  await expect(page.getByRole('timer')).toHaveText("Time's up")
  expect(await phoneLog(page)).toMatchObject({ playing: 0, started: 1 })
  expect(errors).toEqual([])
})

test('back in view after the phone held the page past zero, the timer shows the time is up and rings', async ({ page }) => {
  await fakePhone(page)
  await toWarmUp(page, 'Held')
  await startTimer(page)
  await page.clock.runFor('10:00')
  expect(await secondsLeft(page)).toBeLessThanOrEqual(10 * 60)
  // Out of view for 23 minutes, the page held all that time: its clock jumps, and none of its timers fire.
  await clockMoved(page, 23 * 60_000)
  await expect(page.getByRole('timer')).toHaveText("Time's up")
  await expect(panel(page)).toContainText('Warm up the PathoBox')
  expect(await phoneLog(page)).toMatchObject({ playing: 1, started: 1 })
})

test('two timers that run out close together each show in turn, ringing on from one to the next however long the first rang, and a double tap on Stop stops only the first', async ({ page }) => {
  await fakePhone(page)
  await toWarmUp(page, 'Two timers')
  await startTimer(page)
  // The oil step's 30 minutes, as started 10 minutes before the warm-up, less 30 seconds: they run out 30 seconds apart.
  const run = await runNow(page)
  run.steps.oil = { done: false, timerStartedAt: run.steps.preheat.timerStartedAt! - 10 * 60_000 + 30_000, alarm: 'set' }
  await savedElsewhere(page, run)
  await page.clock.runFor('20:00')
  await expect(panel(page)).toContainText('Warm up the PathoBox')
  await page.clock.runFor('03:00')
  await expect(panel(page)).toContainText('Warm up the PathoBox')
  await arm(page)
  await stopAlarm(page).dblclick()
  await expect(panel(page)).toContainText('Run the test')
  expect(await phoneLog(page)).toMatchObject({ playing: 1, started: 1 })
  await stopNow(page)
  await expect(panel(page)).toHaveCount(0)
  expect(await phoneLog(page)).toMatchObject({ playing: 0, started: 1 })
  expect((await runNow(page)).steps).toMatchObject({ preheat: { alarm: 'stopped' }, oil: { alarm: 'stopped' } })
})

test('an alarm stopped in a run saved elsewhere stops here once the page is back in view, and so does one on a run only a newer app can open', async ({ page }) => {
  await fakePhone(page)
  await toWarmUp(page, 'Other tab')
  await startTimer(page)
  await page.clock.runFor('20:00')
  await expect(panel(page)).toBeVisible()
  const run = await runNow(page)
  run.steps.preheat.alarm = 'stopped'
  await savedElsewhere(page, run)
  await expect(panel(page)).toHaveCount(0)
  await expect(page.getByRole('timer')).toHaveText("Time's up")
  expect(await phoneLog(page)).toMatchObject({ playing: 0, started: 1 })

  // Another tab started the oil step's 30 minutes long enough ago that they run out now: that rings here.
  run.steps.oil = { done: false, timerStartedAt: (await page.evaluate(() => Date.now())) - 30 * 60_000, alarm: 'set' }
  await savedElsewhere(page, run)
  await expect(panel(page)).toContainText('Run the test')
  expect(await phoneLog(page)).toMatchObject({ playing: 1, started: 2 })
  // Then a newer app saves the run: this one can't show it, so it can't ring for it either.
  await savedElsewhere(page, { ...run, schema: run.schema + 1 })
  await expect(page.getByText('Reload to open this run.')).toBeVisible()
  await expect(panel(page)).toHaveCount(0)
  expect(await phoneLog(page)).toMatchObject({ playing: 0, started: 2 })
})

test("the page's own sound sends a loud beep to its speaker at zero, rests once stopped and closes as the run is left", async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await fakePhone(page, { sound: 'real' })
  await toWarmUp(page, 'Beep')
  await startTimer(page)
  await expect.poll(async () => (await phoneLog(page)).sound).toEqual(['running'])
  const heard = () => page.evaluate(() => (window as unknown as { heard: () => number }).heard())
  expect(await heard()).toBe(0)
  await page.clock.runFor('20:00')
  await expect(stopAlarm(page)).toBeVisible()
  // What reaches the speaker, as the browser plays it: the sound's own clock is real time, so this waits on it.
  await expect.poll(heard, { timeout: 10_000 }).toBeGreaterThan(0.2)
  await stopNow(page)
  await expect(panel(page)).toHaveCount(0)
  await expect.poll(async () => (await phoneLog(page)).sound).toEqual(['suspended'])
  await page.getByRole('link', { name: '‹ Runs' }).click()
  await expect(page.getByRole('link', { name: 'New run' })).toBeVisible()
  await expect.poll(async () => (await phoneLog(page)).sound).toEqual(['closed'])
  expect(errors).toEqual([])
})

test('a timer the app before alarms started counts down on its step after the update, to zero on time, as it did there: with the line to set the phone\'s alarm, and no alarm', async ({ page }) => {
  await fakePhone(page)
  await toWarmUp(page, 'Started before alarms')
  // As the app before alarms saved it: the warm-up started two minutes ago, with no alarm.
  const run = await runNow(page)
  run.steps.preheat = { done: false, timerStartedAt: (await page.evaluate(() => Date.now())) - 2 * 60_000 }
  await storeRaw(page, run)
  await page.reload()
  await expect(page.getByText(`Step 2 of ${steps}`)).toBeVisible()
  await expectStartedBeforeAlarms(page)
})

/**
 * On the step of a running timer the app before alarms started, with more than five minutes left: it counts down as
 * that app's did, says to set the phone's alarm as that app's did, and at zero shows the time is up, on time, with no
 * alarm, sound, buzz or wake lock.
 */
async function expectStartedBeforeAlarms(page: Page) {
  const left = await secondsLeft(page)
  await page.clock.runFor('05:00')
  await expect.poll(() => secondsLeft(page), { message: 'the timer stopped counting' }).toBeLessThanOrEqual(left - 299)
  await expect(page.getByText(SET)).toBeVisible()
  await page.clock.runFor((left - 302) * 1000)
  await expect(page.getByRole('timer')).toHaveText('0:01')
  await page.clock.runFor(1500)
  await expect(page.getByRole('timer')).toHaveText("Time's up")
  await page.clock.runFor(5_000)
  await expect(panel(page)).toHaveCount(0)
  for (const line of [KEEP, TAP]) await expect(page.getByText(line)).toHaveCount(0)
  expect(await phoneLog(page)).toMatchObject({ started: 0, buzzes: [], locks: 0, sound: [] })
}

test("a Stop that can't be saved still stops the alarm and closes it on this page at once, with the save's message on the step behind; the run goes on, and only a reload shows the alarm again", async ({ page }) => {
  await fakePhone(page)
  await toWarmUp(page, 'Full storage')
  await startTimer(page)
  await done(page, 3)
  await page.clock.runFor('20:00')
  await expect(panel(page)).toContainText('Warm up the PathoBox')
  // From here the phone refuses every write to the runs, as with its storage full.
  await page.evaluate(() => {
    const own = IDBObjectStore.prototype.put
    Object.assign(window, { unstick: () => (IDBObjectStore.prototype.put = own) })
    IDBObjectStore.prototype.put = function (this: IDBObjectStore, ...args: Parameters<typeof own>) {
      if (this.name !== 'runs') return own.apply(this, args)
      throw new DOMException('No room', 'QuotaExceededError')
    }
  })
  await stopNow(page)
  await expect(panel(page)).toHaveCount(0)
  const log = await phoneLog(page)
  expect(log).toMatchObject({ playing: 0, started: 1 })
  expect(log.buzzes.at(-1)).toBe(0)
  await expect(page.getByText(`Step 3 of ${steps}`)).toBeVisible()
  await expect(page.getByRole('main').getByText("Couldn't save. Try again.")).toBeInViewport()
  // Read again from storage, back in view, it stays stopped on this page.
  await setVisible(page, false)
  await setVisible(page, true)
  await page.clock.runFor(5_000)
  await expect(panel(page)).toHaveCount(0)
  expect((await phoneLog(page)).started).toBe(1)
  // Once the phone saves again, the run goes on.
  await page.evaluate(() => (window as unknown as { unstick: () => void }).unstick())
  await done(page, 4)
  await expect(page.getByText("Couldn't save. Try again.")).toHaveCount(0)
  // Its stop was never saved, so after a reload it shows again, and this time Stop is saved.
  await page.reload()
  await expect(panel(page)).toContainText('Warm up the PathoBox')
  await stopNow(page)
  await expect(panel(page)).toHaveCount(0)
  expect((await runNow(page)).steps.preheat).toMatchObject({ alarm: 'stopped' })
})

for (const wakeLock of [false, true])
  test(`where the page can't make a sound${wakeLock ? '' : " or keep the screen on"}, the line says to set the phone's alarm, never to tap or that it rings, on every step and after a reload, and the alarm still shows and stops`, async ({ page }) => {
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    await fakePhone(page, { sound: 'missing', wakeLock })
    await toWarmUp(page, 'No sound')
    await startTimer(page)
    const onlySet = async (at: string) => {
      await expect(page.getByText(SET), at).toBeVisible()
      for (const line of [TAP, KEEP]) await expect(page.getByText(line), at).toHaveCount(0)
    }
    await onlySet('its own step')
    await done(page, 3)
    await onlySet('the next step')
    await page.reload()
    await expect(page.getByText(`Step 3 of ${steps}`)).toBeVisible()
    await onlySet('after a reload')
    await page.clock.runFor('20:00')
    await expect(panel(page)).toContainText('Warm up the PathoBox')
    await stopNow(page)
    await expect(panel(page)).toHaveCount(0)
    expect(errors).toEqual([])
  })

for (const sound of ['refuses', 'waits'] as const)
  test(`where a tap doesn't let the page's sound play, its ask ${sound === 'refuses' ? 'refused at once' : 'never answered'}, the line says to set the phone's alarm from that tap on; after a reload it asks for a tap once, and after one that fails says the phone's alarm again; at zero the alarm shows unheard, promising nothing`, async ({ page }) => {
    await fakePhone(page, { sound })
    await toWarmUp(page, 'Refused')
    // The tap on Start timer tried, whatever the ask to play does later.
    await startTimer(page)
    await expect(page.getByText(SET)).toBeVisible()
    for (const line of [TAP, KEEP]) await expect(page.getByText(line)).toHaveCount(0)
    await done(page, 3)
    await expect(page.getByText(SET)).toBeVisible()
    // A reload: nothing has been tried since, so a tap might still let it play.
    await page.reload()
    await expect(page.getByText(`Step 3 of ${steps}`)).toBeVisible()
    await tapHere(page).click()
    await expect(page.getByText(SET)).toBeVisible()
    await expect(tapHere(page)).toHaveCount(0)
    await page.clock.runFor('20:00')
    await expect(panel(page)).toContainText('Warm up the PathoBox')
    expect(await phoneLog(page)).toMatchObject({ playing: 1, audible: 0, sound: ['suspended'] })
    for (const line of [TAP, KEEP]) await expect(page.getByText(line)).toHaveCount(0)
  })

test("while the wake lock is asked for and not yet granted, the line says to set the phone's alarm; it says the timer rings only once the lock is held, and not after the phone lets go of it", async ({ page }) => {
  await fakePhone(page, { slowLock: true })
  await toWarmUp(page, 'Lock on its way')
  await startTimer(page)
  await expect.poll(async () => (await phoneLog(page)).asking).toBe(1)
  expect(await phoneLog(page)).toMatchObject({ locks: 0, sound: ['running'] })
  await expect(page.getByText(SET)).toBeVisible()
  for (const line of [TAP, KEEP]) await expect(page.getByText(line)).toHaveCount(0)
  await page.evaluate(() => (window as unknown as { grantLocks: () => void }).grantLocks())
  await expect(page.getByText(KEEP)).toBeVisible()
  await expect(page.getByText(SET)).toHaveCount(0)
  await page.evaluate(() => (window as unknown as { dropLocks: () => void }).dropLocks())
  await expect(page.getByText(SET)).toBeVisible()
  await expect(page.getByText(KEEP)).toHaveCount(0)
})

test("a page sound closed while a timer runs can't play again: the line says to set the phone's alarm, and never asks for a tap", async ({ page }) => {
  await fakePhone(page)
  await toWarmUp(page, 'Closed')
  await startTimer(page)
  await expect.poll(async () => (await phoneLog(page)).sound).toEqual(['running'])
  await page.evaluate(() => (window as unknown as { sounds: AudioContext[] }).sounds[0].close())
  await expect(page.getByText(SET)).toBeVisible()
  for (const line of [TAP, KEEP]) await expect(page.getByText(line)).toHaveCount(0)
  await done(page, 3)
  await expect(page.getByText(SET)).toBeVisible()
  await expect(tapHere(page)).toHaveCount(0)
})

test('after a reload past zero the alarm shows unheard until a tap, and the tap on Stop lets the next alarm be heard', async ({ page }) => {
  await fakePhone(page)
  await toWarmUp(page, 'Next alarm')
  await startTimer(page)
  // The oil step's 30 minutes, started 5 minutes after the warm-up: they run out 15 minutes after it.
  const run = await runNow(page)
  run.steps.oil = { done: false, timerStartedAt: run.steps.preheat.timerStartedAt! + 5 * 60_000, alarm: 'set' }
  await savedElsewhere(page, run)
  await done(page, 3)
  await clockMoved(page, 21 * 60_000, { reload: true })
  await expect(panel(page)).toContainText('Warm up the PathoBox')
  expect(await phoneLog(page)).toMatchObject({ playing: 1, audible: 0, sound: ['suspended'] })
  await stopNow(page)
  await expect(panel(page)).toHaveCount(0)
  expect(await phoneLog(page)).toMatchObject({ playing: 0, sound: ['running'] })
  await page.clock.runFor('15:00')
  await expect(panel(page)).toContainText('Run the test')
  expect(await phoneLog(page)).toMatchObject({ playing: 1, audible: 1, sound: ['running'] })
})

test('a run saved by a newer version of the app is left alone, and Reload is offered', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto('/app.html')
  await expect(page.getByText('No runs yet.')).toBeVisible()
  const future = { schema: 7, id: 'saved-by-a-newer-app', field: 'Future', createdAt: Date.now(), steps: 'a shape this app has never seen' }
  await storeRaw(page, future)
  await page.reload()
  await expect(page.getByRole('status')).toContainText('New version ready.')
  await expect(page.getByRole('status').getByRole('button', { name: 'Reload' })).toBeVisible()
  await expect(page.getByText('Future')).toHaveCount(0)
  await page.goto(`/app.html#/run/${future.id}`)
  await expect(page.getByText('Reload to open this run.')).toBeVisible()
  // With Reload on offer, a run that isn't there is still just not found.
  await page.goto('/app.html#/run/never-saved')
  await expect(page.getByText('Run not found.')).toBeVisible()
  await expect(page.getByRole('status')).toContainText('New version ready.')
  await expect(page.getByText('Reload to open this run.')).toHaveCount(0)
  expect(errors).toEqual([])
})

test('every step picture moves, and none move when the phone asks for reduced motion', async ({ page }) => {
  await page.goto('/app.html')
  const pictures = [...(await toPhoto(page, 'Motion'))]
  // Open each drawing as its own page, where emulated media reaches its styles, and count the animations running.
  const running = async () => {
    const counts: number[] = []
    for (const src of pictures) {
      await page.goto(src)
      counts.push(await page.evaluate(() => document.getAnimations().filter((a) => a.playState === 'running').length))
    }
    return counts
  }
  expect((await running()).filter((n) => n > 0).length).toBe(pictures.length - 1) // shade.svg is the one still picture
  await page.emulateMedia({ reducedMotion: 'reduce' })
  expect(await running()).toEqual(pictures.map(() => 0))
})

/** Tab until `target` has focus, as a keyboard user would. */
async function tabTo(page: Page, target: Locator) {
  for (let i = 0; i < 60; i++) {
    if (await target.evaluate((el) => el === document.activeElement)) return
    await page.keyboard.press('Tab')
  }
  throw new Error('not reachable with Tab')
}

test('with the keyboard alone, rings can be removed, the tubes labelled and the run read', async ({ page }) => {
  await page.goto('/app.html')
  await toPhoto(page, 'Keys')
  const camera = async () => {
    await arm(page) // each photo opens a new Photo screen, its camera locked for a moment
    await tabTo(page, page.locator('input[type=file]'))
    const chooser = page.waitForEvent('filechooser')
    await page.keyboard.press(' ') // Space opens a file input; Enter doesn't in Chromium
    await (await chooser).setFiles(syntheticPhoto().file)
  }
  await camera()
  await expect(page.getByRole('heading', { name: '10 tubes', exact: true })).toBeVisible()
  await expect(page.getByRole('group', { name: '10 rings' })).toHaveAccessibleDescription('Adding a ring needs a tap on the photo.')

  // An assistive tech click (detail 0, no position) removes that ring; it isn't a tap on the photo.
  await page.getByRole('button', { name: 'Ring 3, tap to remove' }).dispatchEvent('click')
  await expect(page.getByRole('heading', { name: '9 of 10 tubes', exact: true })).toBeVisible()
  await camera()
  await expect(page.getByRole('heading', { name: '10 tubes', exact: true })).toBeVisible()

  // Removing is a key press, and focus moves on to the next ring, or back to the one before after the last.
  const ring = (n: number) => page.getByRole('button', { name: `Ring ${n}, tap to remove` })
  await tabTo(page, ring(10))
  await page.keyboard.press('Enter')
  await expect(page.getByRole('heading', { name: '9 of 10 tubes', exact: true })).toBeVisible()
  await expect(ring(9)).toBeFocused()
  await page.keyboard.press(' ')
  await expect(page.getByRole('heading', { name: '8 of 10 tubes', exact: true })).toBeVisible()
  await expect(ring(8)).toBeFocused()
  await tabTo(page, ring(3))
  await page.keyboard.press('Enter')
  await expect(page.getByRole('heading', { name: '7 of 10 tubes', exact: true })).toBeVisible()
  await expect(ring(3)).toBeFocused() // the ring that was 4
  // Undo is a key press too: each takes back one ring, in its place, until there is nothing to take back.
  const undo = page.getByRole('button', { name: 'Undo' })
  await tabTo(page, undo)
  for (const n of [8, 9]) {
    await page.keyboard.press('Enter')
    await expect(page.getByRole('heading', { name: `${n} of 10 tubes`, exact: true })).toBeVisible()
  }
  await page.keyboard.press('Enter')
  await expect(page.getByRole('heading', { name: '10 tubes', exact: true })).toBeVisible()
  await expect(undo).toBeDisabled()
  await tabTo(page, page.getByRole('button', { name: 'Continue' }))
  await page.keyboard.press('Enter')

  // Labelling: an assistive tech click labels that ring only, and a second one undoes it.
  await expect(page.getByRole('heading', { name: '0 of 10 labelled', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Ring 4: tap to label +' }).dispatchEvent('click')
  await expect(page.getByRole('heading', { name: '1 of 10 labelled', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: /labelled/ })).toHaveAccessibleName('Ring 4, labelled +: tap to undo')
  await page.getByRole('button', { name: 'Ring 4, labelled +: tap to undo' }).dispatchEvent('click')
  await expect(page.getByRole('heading', { name: '0 of 10 labelled', exact: true })).toBeVisible()

  // The synthetic row reads left to right as +, −, then 1 to 8: Enter or Space on rings 1 to 10 in turn.
  for (let n = 1; n <= 10; n++) {
    await tabTo(page, page.getByRole('button', { name: new RegExp(`^Ring ${n}: tap to label`) }))
    await page.keyboard.press(n % 2 ? 'Enter' : ' ')
    await expect(page.getByRole('heading', { name: `${n} of 10 labelled`, exact: true })).toBeVisible()
  }
  await expect(page.getByRole('button', { name: 'Ring 2, labelled −: tap to undo' })).toBeVisible()
  await tabTo(page, page.getByRole('button', { name: 'Continue' }))
  await page.keyboard.press('Enter')
  await expect(page.getByRole('heading', { name: '2 of 8 positive', exact: true })).toBeVisible()
})

test('two rows of five and a tilted row are labelled by taps in order and read', async ({ page }) => {
  await page.goto('/app.html')
  for (const layout of ['2x5', 'tilted'] as const) {
    await toPhoto(page, layout)
    const photo = syntheticPhoto(layout)
    await page.locator('input[type=file]').setInputFiles(photo.file)
    await expect(page.getByRole('heading', { name: '10 tubes', exact: true })).toBeVisible()
    await label(page, photo)
    await expect(page.getByRole('heading', { name: '2 of 8 positive', exact: true })).toBeVisible()
    await page.getByRole('link', { name: 'Done' }).click()
  }
})

test('a run of six samples says so on its button before reading, counts six and gives no spray advice', async ({ page }) => {
  await page.goto('/app.html')
  await toPhoto(page, 'Six')
  const photo = syntheticPhoto()
  await page.locator('input[type=file]').setInputFiles(photo.file)
  await expect(page.getByRole('heading', { name: '10 tubes', exact: true })).toBeVisible()
  await expect(page.getByText('A full kit has 8 samples.')).toHaveCount(0)
  // The last two tubes aren't in this run: their rings come off.
  for (const tube of photo.tubes.slice(8)) await tapPhoto(page, photo.size, tube)
  await expect(page.getByRole('heading', { name: '8 of 10 tubes', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Continue' })).toHaveCount(0)
  await expect(page.getByText('A full kit has 8 samples. Tap the liquid in any tube with no ring.')).toBeVisible()
  await page.getByRole('button', { name: 'Read 6 samples' }).click()
  await expect(page.getByText('Tap the tubes in order: +, −, then 1 to 6.')).toBeVisible()
  await expect(page.getByText('A full kit has 8 samples. Tap Back to ring a tube that has none.')).toBeVisible()
  const read = page.getByRole('button', { name: 'Read 6 samples' })
  for (const [i, tube] of photo.tubes.slice(0, 8).entries()) {
    await expect(read).toBeDisabled()
    await tapPhoto(page, photo.size, tube)
    await expect(page.getByRole('heading', { name: `${i + 1} of 8 labelled`, exact: true })).toBeVisible()
  }
  await read.click()

  await expect(page.getByRole('heading', { name: /^\d of 6 positive$/ })).toBeVisible()
  await expect(page.getByText('The spray rule needs all 8 samples, so this run gets no spray advice.')).toBeVisible()
  await expect(page.getByText(/to treat/)).toHaveCount(0)
  await expect(page.locator('.tubes li')).toHaveCount(6)
  for (const held of await page.getByRole('button', { name: 'Pink' }).all()) await held.click()
  const column = await exportCsv(page)
  expect(column('Tube')).toEqual(['POS', 'NEG', '1', '2', '3', '4', '5', '6'])
  for (const [name, value] of [['Result', 'No advice'], ['Samples', '6'], ['Treat at', '']]) expect(column(name)).toEqual(Array(8).fill(value))
  await page.getByRole('link', { name: 'Done' }).click()
  await expect(page.getByRole('listitem').filter({ hasText: 'Six' })).toContainText('No advice')
})

test('a run of another PathoBox test goes straight to the photo, is read the same way and gives no spray advice', async ({ page }) => {
  await page.goto('/app.html')
  await page.getByRole('link', { name: 'New run' }).click()
  await expect(page.getByRole('radio', { name: 'Sclerotinia on canola' })).toBeChecked()
  // The choice says what it changes, as part of its name.
  await expect(page.getByRole('radio', { name: 'Another PathoBox test Colour reading only. No guide or spray advice.' })).toBeVisible()
  await page.getByRole('radio', { name: 'Another PathoBox test' }).check()
  await page.getByLabel('Field name').fill('Other test')
  await page.getByRole('button', { name: 'Start run' }).click()
  await expect(page.getByRole('heading', { name: 'Take photo', exact: true })).toBeVisible()
  const photo = syntheticPhoto('row', { seed: 12 }) // one positive and one held tube
  await page.locator('input[type=file]').setInputFiles(photo.file)
  await expect(page.getByRole('heading', { name: '10 tubes', exact: true })).toBeVisible()
  await label(page, photo)
  await expect(page.getByRole('heading', { name: '1 of 8 positive', exact: true })).toBeVisible()
  await expect(page.getByText('This test has no spray rule in the app, so this run gets no spray advice.')).toBeVisible()
  await expect(page.getByText('Call the held tubes below.')).toBeVisible()
  await page.getByRole('button', { name: 'Yellow' }).click()
  await expect(page.getByRole('heading', { name: '2 of 8 positive', exact: true })).toBeVisible()
  await expect(page.getByText(/to treat/)).toHaveCount(0)
  const column = await exportCsv(page)
  for (const [name, value] of [['Test', 'Another PathoBox test'], ['Result', 'No advice'], ['Treat at', '']]) expect(column(name)).toEqual(Array(10).fill(value))
  await page.getByRole('link', { name: 'Done' }).click()
  await expect(page.getByRole('listitem').filter({ hasText: 'Other test' })).toContainText('Another PathoBox test')
  await expect(page.getByRole('listitem').filter({ hasText: 'Other test' })).toContainText('No advice')
})

test('under a warm lamp at one end of the rack, the reader holds the tubes it cannot read and calls none wrong', async ({ page }) => {
  // Seed 70: positives 5 and 8 turned only part way, so the lamp's cast, left uncorrected, reads them as
  // negative. Through the app's own path: the camera file, the saved JPEG, the rings, the taps, the export.
  await page.goto('/app.html')
  await toPhoto(page, 'Lamp')
  const photo = syntheticPhoto('row', { seed: 70, lamp: 3000 })
  await page.locator('input[type=file]').setInputFiles(photo.file)
  await expect(page.getByRole('heading', { name: '10 tubes', exact: true })).toBeVisible()
  await label(page, photo)
  await expect(page.getByText('Call the held tubes below.')).toBeVisible()
  const column = await exportCsv(page)
  const truth = photo.run.tubes.map((t) => (t.truth === 'pos' ? 'Positive' : 'Negative'))
  const calls = column('Reader call')
  expect(calls.filter((c, i) => c !== 'Held' && c !== truth[i])).toEqual([])
  expect([calls[6], calls[9]]).not.toContain('Negative')
  expect(column('Reader version')).toEqual(Array(10).fill(READER_VERSION))
  // The build that read it, as Runs names it and the service worker serves it.
  const { build } = await (await page.request.get('/app-version.json')).json()
  expect(column('Build')).toEqual(Array(10).fill(build))
  // Until the grower calls them, the file and the list say what the result screen asks for.
  const held = calls.slice(2).filter((c) => c === 'Held').length
  const waiting = `Call ${held} held ${held === 1 ? 'tube' : 'tubes'}`
  expect(held).toBeGreaterThan(0)
  expect(column('Result')).toEqual(Array(10).fill(waiting))
  await page.getByRole('link', { name: 'Done' }).click()
  await expect(page.getByRole('listitem').filter({ hasText: 'Lamp' })).toContainText(waiting)
})

for (const [seed, acidic] of [
  [130, 4],
  [142, 5],
] as const)
  test(`two rows of five under a warm lamp at the left: seed ${seed}'s acidic negative is not called positive`, async ({ page }) => {
    // In even light this negative reads 77 to 78% like the positive control and is held. The 3000 K lamp
    // across the photo once pushed it past 80%, a positive call; the white's range under the lamp holds it.
    // Seed 142's own light also clips the paper, so its run is now held as too bright before that.
    await page.goto('/app.html')
    await toPhoto(page, 'Lamp rows')
    const photo = syntheticPhoto('2x5', { seed, lamp: 3000 })
    await page.locator('input[type=file]').setInputFiles(photo.file)
    await expect(page.getByRole('heading', { name: '10 tubes', exact: true })).toBeVisible()
    await label(page, photo)
    const column = await exportCsv(page)
    const truth = photo.run.tubes.map((t) => (t.truth === 'pos' ? 'Positive' : 'Negative'))
    const calls = column('Reader call')
    expect(calls.filter((c, i) => c !== 'Held' && c !== truth[i])).toEqual([])
    expect(calls[acidic]).toBe('Held')
  })

for (const [light, lamp, from] of [
  ['a plain shade at the right', 0, 'right'],
  ['a warm lamp at the right', 3000, 'right'],
] as const)
  test(`two rows of five under ${light}: seed 732's weak positive is not called negative`, async ({ page }) => {
    // In even light this positive reads 17% like the positive control and is held, its range just reaching
    // the band. The light moves it a few points lower, and with a margin of only 1° the range stopped short of
    // the band: a negative call.
    await page.goto('/app.html')
    await toPhoto(page, 'Shade rows')
    const photo = syntheticPhoto('2x5', { seed: 732, lamp, from })
    await page.locator('input[type=file]').setInputFiles(photo.file)
    await expect(page.getByRole('heading', { name: '10 tubes', exact: true })).toBeVisible()
    await label(page, photo)
    const column = await exportCsv(page)
    const truth = photo.run.tubes.map((t) => (t.truth === 'pos' ? 'Positive' : 'Negative'))
    const calls = column('Reader call')
    // The only wrong calls are on a positive whose colour never changed, which no colour reader gets right.
    const wrong = calls.flatMap((c, i) => (c !== 'Held' && c !== truth[i] ? [photo.run.tubes[i].kind] : []))
    expect(wrong.filter((kind) => kind !== 'unchanged')).toEqual([])
    expect(calls[3]).not.toBe('Negative')
  })

/**
 * Takes a photo for the run on the Photo screen, taps a ring onto each tube the finder missed, as a grower
 * would, and labels them: the read result.
 */
async function readPhoto(page: Page, photo: ReturnType<typeof syntheticPhoto>) {
  await page.locator('input[type=file]').setInputFiles(photo.file)
  await expect(page.getByRole('heading', { name: /tubes$/ })).toBeVisible()
  // The rings are drawn once the photo has loaded, which in WebKit can be after the heading shows.
  await expect(page.locator('.shot svg')).toBeVisible()
  const rings = await page.locator('.shot ellipse').evaluateAll((els) => els.map((e) => [Number(e.getAttribute('cx')), Number(e.getAttribute('cy'))]))
  for (const tube of photo.tubes) if (!rings.some(([x, y]) => Math.hypot(x - tube[0], y - tube[1]) < 30)) await tapPhoto(page, photo.size, tube)
  await expect(page.getByRole('heading', { name: '10 tubes', exact: true })).toBeVisible()
  await label(page, photo)
}

/** The reader's calls the export gives, against each tube's truth: the tubes called wrong, by kind. */
async function wrongCalls(page: Page, photo: ReturnType<typeof syntheticPhoto>) {
  const column = await exportCsv(page)
  const calls = column('Reader call')
  return { calls, warnings: column('Reader warnings'), wrong: calls.flatMap((c, i) => (c !== 'Held' && c !== (photo.run.tubes[i].truth === 'pos' ? 'Positive' : 'Negative') ? [photo.run.tubes[i].kind] : [])) }
}

test("under a 10000 K light half a stop brighter, seed 732's pale positive is not called negative", async ({ page }) => {
  // The paper clipped to [236, 254, 255] while the tube read [215, 139, 151]: the white it was read against had
  // lost light in green and blue, which made the tube look pinker than it is. A tube read against a clipped
  // white is held, with a retake asked.
  await page.goto('/app.html')
  await toPhoto(page, 'Cool bright')
  const photo = syntheticPhoto('row', { seed: 732, cond: { kelvin: 10000, ev: 0.5 } })
  await readPhoto(page, photo)
  const { calls, wrong } = await wrongCalls(page, photo)
  expect(wrong).toEqual([])
  expect(calls[3]).not.toBe('Negative')
  await expect(page.getByRole('button', { name: 'Retake photo' })).toBeVisible()
})

test("a stop brighter under a warm lamp at the top, seed 3's acidic negative is not called positive", async ({ page }) => {
  await page.goto('/app.html')
  await toPhoto(page, 'Warm bright')
  const photo = syntheticPhoto('row', { seed: 3, ev: 1, lamp: 3000, from: 'top' })
  await readPhoto(page, photo)
  const { calls, wrong } = await wrongCalls(page, photo)
  expect(wrong).toEqual([])
  expect(calls[2]).not.toBe('Positive')
})

test('a run failed for a clipped control is retaken from the result, keeping the guide, and reads the new photo', async ({ page }) => {
  // Seed 3 half a stop brighter: the camera clips the red of the paper and of the orange tubes. Read as it was,
  // its acidic negative looked yellower than the controls and was called positive.
  await page.goto('/app.html')
  await toPhoto(page, 'Retake')
  const bright = syntheticPhoto('row', { seed: 3, ev: 0.5 })
  await readPhoto(page, bright)
  await expect(page.getByRole('heading', { name: 'Photo not read', exact: true })).toBeVisible()
  await expect(page.getByText(/^Too bright at the (positive|negative) control\. Retake with less light\.$/)).toBeVisible()
  const { warnings } = await wrongCalls(page, bright)
  expect(new Set(warnings).size).toBe(1)
  expect(warnings[0]).toMatch(/^Too bright at the/)

  // Retake: back to the photo step of the same run, and a reload stays there instead of opening the old result.
  await page.getByRole('button', { name: 'Retake photo' }).click()
  await expect(page.getByRole('heading', { name: 'Take photo', exact: true })).toBeVisible()
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Take photo', exact: true })).toBeVisible()
  // The guide's progress stays: Back goes to its last step.
  await page.getByRole('button', { name: 'Back' }).click()
  await expect(page.getByText(`Step ${steps} of ${steps}`)).toBeVisible()
  await page.getByRole('button', { name: 'Done' }).click()

  // The same tubes with less light are read, and the result is the run's from now on.
  const darker = syntheticPhoto('row', { seed: 3, ev: -1 })
  await readPhoto(page, darker)
  await expect(page.getByRole('heading', { name: '2 of 8 positive', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Retake photo' })).toHaveCount(0)
  expect((await wrongCalls(page, darker)).wrong).toEqual([])
  await page.reload()
  await expect(page.getByRole('heading', { name: '2 of 8 positive', exact: true })).toBeVisible()
  await page.goto('/app.html')
  await expect(page.getByRole('listitem').filter({ hasText: 'Retake' })).toHaveCount(1)
})

test("a stop brighter and darkened after the camera clipped, seed 3's acidic negative is not called positive", async ({ page }) => {
  // A phone's tone curve can lower the clipped paper to 247, under the 250 a fixed cut-off looked for: the
  // acidic negative read 98% like the positive control, with nothing held. The clipped light still piles up
  // on one value, and the reader finds it there.
  await page.goto('/app.html')
  await toPhoto(page, 'Tone mapped')
  const photo = syntheticPhoto('row', { seed: 3, ev: 1, darken: 0.1 })
  await readPhoto(page, photo)
  const { calls, wrong } = await wrongCalls(page, photo)
  expect(wrong).toEqual([])
  expect(calls[2]).not.toBe('Positive')
  await expect(page.getByRole('button', { name: 'Retake photo' })).toBeVisible()
})

test('a positive control whose paper is blown out on its upper side fails the run, since that side sets its range', async ({ page }) => {
  // The rest of the photo reads as usual; only the paper above the positive control and beside its upper half
  // is at 255, so the white the range takes from that side has lost light.
  await page.goto('/app.html')
  await toPhoto(page, 'Blown side')
  const photo = syntheticPhoto('row', {
    edit: (img, [[x, y]]) => {
      const top = y - 70 // the liquid's top: it reaches 140 px up from the tip, and y is halfway
      const white = (x0: number, y0: number, x1: number, y1: number) => {
        for (let py = Math.round(y0); py <= y1; py++) for (let px = Math.round(x0); px <= x1; px++) img.data.set([255, 255, 255], (py * img.width + px) * 4)
      }
      white(x - 56, top - 32, x + 56, top - 3)
      white(x - 56, top, x - 28, y)
      white(x + 28, top, x + 56, y)
    },
  })
  await readPhoto(page, photo)
  await expect(page.getByRole('heading', { name: 'Photo not read', exact: true })).toBeVisible()
  await expect(page.getByText('Too bright at the positive control. Retake with less light.')).toBeVisible()
})

test("a tap on a stale tab's old result can't change the result of the photo taken since", async ({ page, context }) => {
  // Tab B still shows the failed result of a clipped photo, every sample held. Tab A retakes it with less
  // light: two positives and sample 1 held. Yellow for sample 1 on tab B must not count on that photo.
  await page.goto('/app.html')
  await toPhoto(page, 'Two tabs')
  await readPhoto(page, syntheticPhoto('row', { seed: 3, ev: 0.5 }))
  await expect(page.getByRole('heading', { name: 'Photo not read', exact: true })).toBeVisible()
  const stale = await context.newPage()
  await stale.goto(page.url())
  await expect(stale.getByRole('heading', { name: 'Photo not read', exact: true })).toBeVisible()

  await page.getByRole('button', { name: 'Retake photo' }).click()
  await page.getByRole('button', { name: 'Back' }).click()
  await page.getByRole('button', { name: 'Done' }).click()
  const darker = syntheticPhoto('row', { seed: 3, ev: -1 })
  await readPhoto(page, darker)
  await expect(page.getByRole('heading', { name: '2 of 8 positive', exact: true })).toBeVisible()
  const before = await exportCsv(page)

  await stale.locator('ol.tubes li').first().getByRole('button', { name: 'Yellow' }).click()
  // The stale tab is refused and shows the run as it is now.
  await expect(stale.getByRole('heading', { name: '2 of 8 positive', exact: true })).toBeVisible()
  await expect(stale.getByText('Enough positives to treat.')).toBeVisible()
  await page.reload()
  await expect(page.getByRole('heading', { name: '2 of 8 positive', exact: true })).toBeVisible()
  await expect(page.locator('ol.tubes li').first().getByRole('button', { name: 'Yellow' })).toHaveAttribute('aria-pressed', 'false')
  const after = await exportCsv(page)
  for (const column of ['Reader call', 'Grower call', 'Final call', 'Result', 'Positives']) expect(after(column)).toEqual(before(column))
})

/** The run as stored. A readwrite transaction, so it waits for any write a page has under way. */
function storedRun(page: Page, id: string) {
  return page.evaluate(
    (id) =>
      new Promise<Record<string, unknown>>((done, fail) => {
        const open = indexedDB.open('pathoscan-field')
        open.onsuccess = () => {
          const get = open.result.transaction('runs', 'readwrite').objectStore('runs').get(id)
          get.onsuccess = () => done((open.result.close(), get.result))
          get.onerror = () => fail(get.error)
        }
      }),
    id,
  )
}

/** The keys of the saved photos. */
function photoKeys(page: Page) {
  return page.evaluate(
    () =>
      new Promise<string[]>((done, fail) => {
        const open = indexedDB.open('pathoscan-photos')
        open.onsuccess = () => {
          const all = open.result.transaction('photos').objectStore('photos').getAllKeys()
          all.onsuccess = () => done((open.result.close(), all.result.map(String)))
          all.onerror = () => fail(all.error)
        }
      }),
  )
}

const runId = (page: Page) => decodeURIComponent(page.url().split('#/run/')[1])

/** The live app's store (e2e/live-store-8ea660e.js), as an old tab of that app has it. */
interface LiveStore {
  getRun(id: string): Promise<{ schema: number }>
  listRuns(): Promise<unknown[]>
  setTap(id: string, i: number, tap: 'pos' | 'neg' | null, treatAt: number): Promise<void>
  setStepDone(id: string, step: string, done: boolean): Promise<void>
  startTimer(id: string, step: string, at: number): Promise<void>
  takePhoto(id: string, jpeg: Blob): Promise<string | null>
  saveRead(id: string, photoKey: string, regions: unknown[], roles: unknown[], read: unknown, treatAt: number): Promise<boolean>
  currentUpdate(): (() => void) | null
}
declare global {
  interface Window {
    live: LiveStore
  }
}

test("an old tab of an earlier app (schema 2) can't change a run this app has opened, and is offered Reload", async ({ page, context, browserName }) => {
  // The live app's store binds a tap to no photo. Left open on a result while this app retakes and reads
  // another photo, its Yellow was written to the new photo's result. This app stores the run as schema 6 once
  // it opens it, and that store leaves alone a run of a schema over its own.
  await page.goto('/app.html')
  await toPhoto(page, 'Live tab')
  await readPhoto(page, syntheticPhoto('row', { seed: 3, ev: 0.5 }))
  await expect(page.getByRole('heading', { name: 'Photo not read', exact: true })).toBeVisible()
  const id = runId(page)
  // As the live app saved it: schema 2, no take.
  const { take, ...saved } = await storedRun(page, id)
  expect(take).toBe(1)
  const asLiveSaved = { ...saved, id, schema: 2 }
  await storeRaw(page, asLiveSaved)

  // The old tab runs that app's store alone, on a page of this origin that loads none of this app.
  const old = await context.newPage()
  await old.goto('/app-version.json')
  const src = readFileSync(new URL('./live-store-8ea660e.js', import.meta.url), 'utf8')
  await old.evaluate((src) => void (window.live = new Function(`${src}\nreturn live`)()), src)
  // Its result is on show, and it can write the run as that app saved it: a tap on a failed run is a note.
  expect(await old.evaluate((id) => window.live.getRun(id).then((r) => r.schema), id)).toBe(2)
  await old.evaluate((id) => window.live.setTap(id, 2, 'neg', 3), id)
  expect(await storedRun(page, id)).toMatchObject({ schema: 2, taps: [null, null, 'neg', ...Array(7).fill(null)] })

  // This app opens the run, retakes it and reads a photo with less light: two positives, sample 1 held.
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Photo not read', exact: true })).toBeVisible()
  expect(await storedRun(page, id)).toMatchObject({ schema: 6, take: 0 })
  await page.getByRole('button', { name: 'Retake photo' }).click()
  await page.getByRole('button', { name: 'Back' }).click()
  await page.getByRole('button', { name: 'Done' }).click()
  await readPhoto(page, syntheticPhoto('row', { seed: 3, ev: -1 }))
  await expect(page.getByRole('heading', { name: '2 of 8 positive', exact: true })).toBeVisible()
  const before = { run: await storedRun(page, id), photos: await photoKeys(page), csv: await exportCsv(page) }

  // Every write path of the old tab's store is refused before it edits, and Reload is offered there.
  expect(await old.evaluate(() => window.live.currentUpdate())).toBeNull()
  const refused = await old.evaluate(
    async ({ id, photoKey }) => {
      const writes = [
        () => window.live.setTap(id, 2, 'pos', 3), // Yellow for sample 1
        () => window.live.setStepDone(id, 'cool', false),
        () => window.live.startTimer(id, 'preheat', Date.now()),
        () => window.live.takePhoto(id, new Blob(['late'], { type: 'image/jpeg' })),
        () => window.live.saveRead(id, photoKey, [], [], { status: 'ok', flags: [], tubes: [] }, 3),
        () => window.live.getRun(id),
      ]
      const out: (string | null)[] = []
      for (const write of writes) await write().then(() => out.push('written'), (e: Error | null) => out.push(e?.message ?? null))
      return out
    },
    { id, photoKey: before.run.photoKey as string },
  )
  // That app's takePhoto saves the photo as a Blob before it reads the run. Playwright's WebKit pages are private,
  // and a private WebKit tab refuses a Blob in IndexedDB, with no reason given: there the save fails first.
  // Either way nothing is written, as the store below shows.
  const refusal = `Run ${id} is from a newer version of the app`
  expect(refused).toEqual([refusal, refusal, refusal, browserName === 'webkit' ? null : refusal, refusal, refusal])
  expect(await old.evaluate(() => typeof window.live.currentUpdate())).toBe('function')
  expect(await old.evaluate(() => window.live.listRuns().then((runs) => runs.length))).toBe(0)

  expect(await storedRun(page, id)).toEqual(before.run)
  expect(await photoKeys(page)).toEqual(before.photos)
  await page.reload()
  await expect(page.getByRole('heading', { name: '2 of 8 positive', exact: true })).toBeVisible()
  await expect(page.locator('ol.tubes li').first().getByRole('button', { name: 'Yellow' })).toHaveAttribute('aria-pressed', 'false')
  const after = await exportCsv(page)
  for (const column of ['Reader call', 'Grower call', 'Final call', 'Result', 'Positives']) expect(after(column)).toEqual(before.csv(column))
})

test("a stale Photo screen's Back can't reopen the guide of a run retaken in another tab", async ({ page, context }) => {
  // Tab B was left on the Photo screen before any photo. Tab A reads a photo and retakes it: the run is on the
  // photo step again, with no photo, as B shows it. B's screen is still of the take before.
  await page.goto('/app.html')
  await toPhoto(page, 'Stale photo')
  const stale = await context.newPage()
  await stale.goto(page.url())
  await expect(stale.getByRole('heading', { name: 'Take photo', exact: true })).toBeVisible()
  await readPhoto(page, syntheticPhoto('row', { seed: 3, ev: 0.5 }))
  await page.getByRole('button', { name: 'Retake photo' }).click()
  await expect(page.getByRole('heading', { name: 'Take photo', exact: true })).toBeVisible()
  const id = runId(page)
  const before = await storedRun(page, id)
  expect(before).toMatchObject({ take: 2, steps: { cool: { done: true } } })

  // The click's write is under way before the read, which waits for it.
  await stale.getByRole('button', { name: 'Back' }).click()
  expect(await storedRun(stale, id)).toEqual(before)
  // Refused, the stale tab shows the run as it is now.
  await expect(stale.getByRole('heading', { name: 'Take photo', exact: true })).toBeVisible()
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Take photo', exact: true })).toBeVisible()

  // Now drawn from the run as it is, Back works.
  await stale.getByRole('button', { name: 'Back' }).click()
  await expect(stale.getByText(`Step ${steps} of ${steps}`)).toBeVisible()
  expect(await storedRun(page, id)).toMatchObject({ take: 2, steps: { cool: { done: false } } })
})

/** The photo's own size in pixels, from the drawing over it. */
const photoSize = async (page: Page) => (await page.locator('.shot svg').getAttribute('viewBox'))!.split(' ').slice(2).map(Number) as Pt

/** Each ring's ellipse as drawn, in photo pixels. */
const ellipses = (page: Page) =>
  page.locator('.shot ellipse').evaluateAll((all) => all.map((e) => ['cx', 'cy', 'rx', 'ry'].map((a) => Number(e.getAttribute(a)))))

/**
 * The box the finder found for each ring, in photo pixels: the ellipse drawn round it less its margin, a fifth of
 * a label (reader.ringShape). Only for tubes big enough that the ring isn't held at its smallest size.
 */
async function foundBoxes(page: Page) {
  const f = (await photoSize(page))[0] / 22
  return (await ellipses(page)).map(([cx, cy, rx, ry]) => {
    expect(Math.min(rx, ry)).toBeGreaterThan(0.4 * f)
    return { x0: cx - rx + 0.2 * f, x1: cx + rx - 0.2 * f, y0: cy - ry + 0.2 * f, y1: cy + ry - 0.2 * f, cx, cy }
  })
}

/** Photo pixels in one CSS pixel. */
const cssPx = async (page: Page) => (await photoSize(page))[0] / (await page.locator('.shot svg').boundingBox())!.width

/** A photo of two rows of five on a phone `width` CSS px wide, its ten rings found: the photo, the boxes, and photo px per CSS px. */
async function twoRows(page: Page, width: number) {
  await page.goto('/app.html')
  await toPhoto(page, `Two rows ${width}`)
  await page.setViewportSize({ width, height: 800 }) // after the guide, whose longest steps need more height
  const photo = syntheticPhoto('2x5')
  await page.locator('input[type=file]').setInputFiles(photo.file)
  await expect(page.getByRole('heading', { name: '10 tubes', exact: true })).toBeVisible()
  const size = await photoSize(page)
  const k = size[0] / photo.size[0] // the saved photo may be smaller than the camera's
  return { size, boxes: await foundBoxes(page), px: await cssPx(page), tubes: photo.tubes.map(([x, y]) => [x * k, y * k] as Pt) }
}

test('3: a ring taken off a tube in a close pair comes back with Undo, the same ring in the same place, and no other ring changes', async ({ page }) => {
  await page.goto('/app.html')
  await toPhoto(page, 'Close tubes')
  const photo = syntheticPhoto('small')
  await page.locator('input[type=file]').setInputFiles(photo.file)
  const rings = page.locator('.shot ellipse')
  await expect(rings).not.toHaveCount(0)
  const n = await rings.count() // the finder misses some tubes this small; that's not what this tests
  const all = await ellipses(page)
  const undo = page.getByRole('button', { name: 'Undo' })
  await expect(undo).toBeDisabled()
  for (const i of [3, 6]) {
    const b = (await rings.nth(i).boundingBox())!
    await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2)
    await expect(rings).toHaveCount(n - 1)
    expect(await ellipses(page)).toEqual(all.filter((_, j) => j !== i))
    await undo.click()
    await expect(rings).toHaveCount(n)
    expect(await ellipses(page)).toEqual(all)
    await expect(undo).toBeDisabled()
  }
})

/** The heading's count of rings while fixing them, on a kit of ten. */
const count = (page: Page, n: number) => expect(page.getByRole('heading', { name: n === 10 ? '10 tubes' : `${n} of 10 tubes`, exact: true })).toBeVisible()

test('4: with a ring taken off, taps near the top and the bottom of its tube are two rings, too many to go on, and Undo takes back each tap', async ({ page }) => {
  const { size, boxes, px } = await twoRows(page, 360)
  const all = await ellipses(page)
  const b = boxes[0]
  const [go, undo] = [page.getByRole('button', { name: 'Continue' }), page.getByRole('button', { name: 'Undo' })]
  await tapPhoto(page, size, [b.cx, b.cy])
  await count(page, 9)
  await tapPhoto(page, size, [b.cx, b.y0 + 2 * px])
  await count(page, 10)
  await tapPhoto(page, size, [b.cx, b.y1 - 2 * px])
  await count(page, 11)
  await expect(page.getByText('Too many rings. Tap the extra ones to remove them.')).toBeVisible()
  await expect(go).toBeDisabled()
  await undo.click()
  await count(page, 10)
  await undo.click()
  await count(page, 9)
  expect(await ellipses(page)).toEqual(all.slice(1))
  await undo.click()
  await count(page, 10)
  expect(await ellipses(page)).toEqual(all)
  await expect(undo).toBeDisabled()
  await expect(go).toBeEnabled()
})

test('4: two tubes the finder found as one box, as a coloured bridge between them makes, are ringed apart by a tap on each', async ({ page }) => {
  await page.goto('/app.html')
  await toPhoto(page, 'Bridged tubes')
  // A band of the third tube's colour 10 px tall from its middle to the fourth's.
  const photo = syntheticPhoto('row', {
    edit: (img, tubes) => {
      const [a, b] = [tubes[2], tubes[3]].map((p) => p.map(Math.round))
      const o = (a[1] * img.width + a[0]) * 4
      for (let x = a[0]; x <= b[0]; x++) for (let y = a[1] - 5; y < a[1] + 5; y++) img.data.set(img.data.slice(o, o + 4), (y * img.width + x) * 4)
    },
  })
  await page.locator('input[type=file]').setInputFiles(photo.file)
  await count(page, 9)
  const size = await photoSize(page)
  const k = size[0] / photo.size[0]
  const [p, q] = [photo.tubes[2], photo.tubes[3]].map(([x, y]) => [x * k, y * k] as Pt)
  // The box over both comes off with a tap between them, then a tap on each tube rings it.
  await tapPhoto(page, size, [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2])
  await count(page, 8)
  await tapPhoto(page, size, p)
  await count(page, 9)
  await tapPhoto(page, size, q)
  await count(page, 10)
  await label(page, photo)
  await expect(page.getByRole('heading', { name: /of 8 positive$/ })).toBeVisible()
})

test('4: two tubes one above the other found as one box, as a coloured band down between the rows makes, are ringed apart by a tap on each', async ({ page }) => {
  await page.goto('/app.html')
  await toPhoto(page, 'Bridged rows')
  // A band 10 px wide of the first tube's colour from its middle down to the middle of the tube below it.
  const photo = syntheticPhoto('2x5', {
    edit: (img, tubes) => {
      const [a, b] = [tubes[0], tubes[5]].map((p) => p.map(Math.round))
      const o = (a[1] * img.width + a[0]) * 4
      for (let y = a[1]; y <= b[1]; y++) for (let x = a[0] - 5; x < a[0] + 5; x++) img.data.set(img.data.slice(o, o + 4), (y * img.width + x) * 4)
    },
  })
  await page.locator('input[type=file]').setInputFiles(photo.file)
  await count(page, 9)
  const size = await photoSize(page)
  const k = size[0] / photo.size[0]
  const [p, q] = [photo.tubes[0], photo.tubes[5]].map(([x, y]) => [x * k, y * k] as Pt)
  await tapPhoto(page, size, [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2])
  await count(page, 8)
  await tapPhoto(page, size, p)
  await count(page, 9)
  await tapPhoto(page, size, q)
  await count(page, 10)
  await label(page, photo)
  await expect(page.getByRole('heading', { name: /of 8 positive$/ })).toBeVisible()
})

/**
 * A photo 1400 x 800 px of liquids drawn on paper, as a PNG: each a box `w` x `h` CSS px round (x, y), turned
 * by `turn` radians with its top to the left, pink unless `blue` (a colour the finder never takes for liquid), at
 * 1400 / 390 photo px to a CSS px. Positions below are in those CSS px, on a 390 px phone.
 */
function drawnPhoto(liquids: { x: number; y: number; w: number; h: number; turn?: number; blue?: boolean }[]) {
  const [W, H, k] = [1400, 800, 1400 / 390]
  const png = new PNG({ width: W, height: H })
  for (let py = 0; py < H; py++)
    for (let px = 0; px < W; px++) {
      const [x, y] = [(px + 0.5) / k, (py + 0.5) / k]
      const on = liquids.find((l) => {
        const [dx, dy, c, s] = [x - l.x, y - l.y, Math.cos(l.turn ?? 0), Math.sin(l.turn ?? 0)]
        return Math.abs(dx * c - dy * s) <= l.w / 2 && Math.abs(dx * s + dy * c) <= l.h / 2
      })
      png.data.set(!on ? [242, 240, 235, 255] : on.blue ? [110, 130, 205, 255] : [215, 95, 125, 255], (py * W + px) * 4)
    }
  return { file: { name: 'tubes.png', mimeType: 'image/png', buffer: PNG.sync.write(png) }, size: [W, H] as Pt, k }
}

/** A drawn photo on the Photo screen of a 390 px phone: a tap at (x, y) CSS px of the drawing. */
async function onPhone(page: Page, field: string, photo: ReturnType<typeof drawnPhoto>) {
  await page.goto('/app.html')
  await toPhoto(page, field)
  await page.setViewportSize({ width: 390, height: 800 })
  await page.locator('input[type=file]').setInputFiles(photo.file)
  await expect(page.locator('.shot ellipse')).not.toHaveCount(0)
  const size = await photoSize(page)
  return (x: number, y: number) => tapPhoto(page, size, [(x * photo.k * size[0]) / photo.size[0], (y * photo.k * size[0]) / photo.size[0]])
}

test('a tall tube turned 12 degrees, its ring taken off, then tapped near its top and its bottom: two rings, too many to go on, until Undo', async ({ page }) => {
  // Ten liquids 10 px wide, 30 px apart, turned 12 degrees; the first 80 px tall, the rest 10.
  const turn = (12 * Math.PI) / 180
  const tap = await onPhone(page, 'Tall tube', drawnPhoto(Array.from({ length: 10 }, (_, i) => ({ x: 45 + 30 * i, y: 110, w: 10, h: i ? 10 : 80, turn }))))
  await count(page, 10)
  await tap(45, 110)
  await count(page, 9)
  await tap(38.35, 78.7)
  await count(page, 10)
  await tap(51.65, 141.3)
  await count(page, 11)
  await expect(page.getByText('Too many rings. Tap the extra ones to remove them.')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Continue' })).toBeDisabled()
  await page.getByRole('button', { name: 'Undo' }).click()
  await count(page, 10)
  await expect(page.getByRole('button', { name: 'Continue' })).toBeEnabled()
})

test('a run of three with two tubes found as one box: the box comes off, a tap on each tube rings it, and all three are labelled', async ({ page }) => {
  // Liquids 20 x 50 px at 30 and 70 joined by a band, and a third at 140.
  const tap = await onPhone(
    page,
    'Three tubes',
    drawnPhoto([
      { x: 30, y: 100, w: 20, h: 50 },
      { x: 50, y: 100, w: 20, h: 10 },
      { x: 70, y: 100, w: 20, h: 50 },
      { x: 140, y: 100, w: 20, h: 50 },
    ]),
  )
  const heading = (name: string) => expect(page.getByRole('heading', { name, exact: true })).toBeVisible()
  await heading('2 of 10 tubes')
  await tap(50, 100)
  await heading('1 of 10 tubes')
  await tap(30, 100)
  await heading('2 of 10 tubes')
  await tap(70, 100)
  await heading('3 of 10 tubes')
  await page.getByRole('button', { name: 'Read 1 sample' }).click()
  for (const [i, x] of [30, 70, 140].entries()) {
    await tap(x, 100)
    await heading(`${i + 1} of 3 labelled`)
  }
  await expect(page.getByRole('button', { name: 'Read 1 sample' })).toBeEnabled()
})

test("Codex's four tubes: after the first tube's ring comes off and a ring goes on its top, a tap on its liquid labels no other tube", async ({ page }) => {
  // A tube 20 x 100 px at 40, and three 6 px across.
  const tap = await onPhone(page, 'Four tubes', drawnPhoto([{ x: 40, y: 100, w: 20, h: 100 }, ...[64, 180, 310].map((x) => ({ x, y: 100, w: 6, h: 6 }))]))
  const heading = (name: string) => expect(page.getByRole('heading', { name, exact: true })).toBeVisible()
  await heading('4 of 10 tubes')
  await tap(40, 100)
  await heading('3 of 10 tubes')
  await tap(40, 60)
  await heading('4 of 10 tubes')
  await page.getByRole('button', { name: 'Read 2 samples' }).click()
  await tap(49.5, 100)
  await expect(page.getByRole('status')).toHaveText('That spot is on no ring. Tap the middle of a ring, or tap Back to add one there.')
  await heading('0 of 4 labelled')
  await tap(40, 60)
  await heading('1 of 4 labelled')
  await expect(page.getByRole('button', { name: 'Ring 4, labelled +: tap to undo' })).toBeAttached()
})

test("Codex's round 4: a small tube 2.5 px from a tall one, both rings off and the small one ringed again; a tap on the tall one's liquid beside it never means the small one", async ({ page }) => {
  // Codex's layout, but the small tube 7 px across and 2.5 px off: the finder takes 8 px at 3 px as one box with
  // the tall tube.
  const tap = await onPhone(
    page,
    'Round four',
    drawnPhoto([
      { x: 40, y: 100, w: 20, h: 100 },
      { x: 56.5, y: 100, w: 7, h: 7 },
      ...[187, 317].map((x) => ({ x, y: 100, w: 20, h: 20 })),
    ]),
  )
  const heading = (name: string) => expect(page.getByRole('heading', { name, exact: true })).toBeVisible()
  const note = page.getByRole('status')
  await heading('4 of 10 tubes')
  for (const [[x, y], n] of [
    [[40, 100], 3],
    [[56.5, 100], 2],
    [[56.5, 100], 3],
  ] as const) {
    await tap(x, y)
    await heading(`${n} of 10 tubes`)
  }
  // While fixing, a tap on the tall tube's liquid beside the small one's new ring rings the tall tube; Undo.
  await tap(49, 100)
  await heading('4 of 10 tubes')
  await page.getByRole('button', { name: 'Undo' }).click()
  await heading('3 of 10 tubes')
  await page.getByRole('button', { name: 'Read 1 sample' }).click()
  // While labelling, the same tap labels nothing and says what to do; a tap on the small tube labels it.
  await tap(49, 100)
  await expect(note).toHaveText('That spot is on no ring. Tap the middle of a ring, or tap Back to add one there.')
  await heading('0 of 3 labelled')
  await tap(56.5, 100)
  await heading('1 of 3 labelled')
  await expect(page.getByRole('button', { name: 'Ring 3, labelled +: tap to undo' })).toBeAttached()
})

test('a tall tube the finder never saw, ringed at its top, is labelled only from inside that ring, never from the neighbour beside it', async ({ page }) => {
  // A blue liquid 12 x 120 px the finder takes for paper, a small pink tube 3 px to its right, and two more.
  const tap = await onPhone(page, 'Unseen tube', drawnPhoto([{ x: 36, y: 100, w: 12, h: 120, blue: true }, ...[48, 180, 310].map((x) => ({ x, y: 100, w: 6, h: 6 }))]))
  const heading = (name: string) => expect(page.getByRole('heading', { name, exact: true })).toBeVisible()
  await heading('3 of 10 tubes')
  await tap(36, 50)
  await heading('4 of 10 tubes')
  await page.getByRole('button', { name: 'Read 2 samples' }).click()
  // Lower on its liquid, past the small tube's drawn ring: nothing.
  await tap(36, 100)
  await expect(page.getByRole('status')).toHaveText('That spot is on no ring. Tap the middle of a ring, or tap Back to add one there.')
  await heading('0 of 4 labelled')
  await tap(36, 50)
  await heading('1 of 4 labelled')
  await expect(page.getByRole('button', { name: 'Ring 4, labelled +: tap to undo' })).toBeAttached()
})

for (const width of [360, 430])
  test(`7: on a ${width} px phone, a tap 2 px beside each tube of two rows labels that tube, and the run reads`, async ({ page }) => {
    const { size, boxes, px, tubes } = await twoRows(page, width)
    await page.getByRole('button', { name: 'Continue' }).click()
    for (const [i, [x, y]] of tubes.entries()) {
      const b = boxes.find((b) => x >= b.x0 && x <= b.x1 && y >= b.y0 && y <= b.y1)!
      const my = (b.y0 + b.y1) / 2
      const beside: Pt[] = [
        [b.x0 - 2 * px, my],
        [b.x1 + 2 * px, my],
        [b.cx, b.y0 - 2 * px],
      ]
      await tapPhoto(page, size, beside[i % 3])
      await expect(page.getByRole('heading', { name: `${i + 1} of 10 labelled`, exact: true })).toBeVisible()
    }
    await page.getByRole('button', { name: 'Continue' }).click()
    await expect(page.getByRole('heading', { name: '2 of 8 positive', exact: true })).toBeVisible()
  })

test('8: a tap that does nothing says why in a plain sentence read out to screen readers, never moves the photo, and goes once a tap or a key does something', async ({ page }) => {
  const { size, boxes } = await twoRows(page, 360)
  const note = page.getByRole('status')
  const photo = page.locator('.shot svg')
  const heading = (name: string) => expect(page.getByRole('heading', { name, exact: true })).toBeVisible()
  await expect(note).toHaveText('')
  // The first tube's ring off, then on to labelling with nine. Retake, Undo and the button share one line, each
  // a finger wide, on a 360 px phone.
  await tapPhoto(page, size, [boxes[0].cx, boxes[0].cy])
  await heading('9 of 10 tubes')
  // How rings are fixed, in sight beside Zoom in, in two lines as before it said to tap the liquid: no taller.
  const line = page.getByText('Tap liquid to add a ring. Tap a ring to remove it.')
  await expect(line).toBeVisible()
  expect(await line.evaluate((p) => p.getBoundingClientRect().height / parseFloat(getComputedStyle(p).lineHeight))).toBeCloseTo(2, 1)
  const buttons = await Promise.all(['Retake', 'Undo', 'Read 7 samples'].map((name) => page.getByText(name, { exact: true }).locator('xpath=ancestor-or-self::*[contains(@class, "btn")][1]').boundingBox()))
  expect(buttons.every((b) => b!.y === buttons[0]!.y && b!.height === buttons[0]!.height && b!.width >= 64)).toBe(true)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360)
  await page.getByRole('button', { name: 'Read 7 samples' }).click()
  await heading('0 of 9 labelled')
  const where = await photo.boundingBox()
  // With its ring taken off, a tap on that tube is on no ring.
  await tapPhoto(page, size, [boxes[0].cx, boxes[0].cy])
  await expect(note).toHaveText('That spot is on no ring. Tap the middle of a ring, or tap Back to add one there.')
  expect(await photo.boundingBox()).toEqual(where)
  await heading('0 of 9 labelled')
  // A tap that labels clears it.
  await tapPhoto(page, size, [boxes[1].cx, boxes[1].cy])
  await heading('1 of 9 labelled')
  await expect(note).toHaveText('')
  expect(await photo.boundingBox()).toEqual(where)
  // A tap on bare paper, then a ring labelled from the keyboard, clears it too.
  await tapPhoto(page, size, [4, 4])
  await expect(note).toHaveText('That spot is on no ring. Tap the middle of a ring, or tap Back to add one there.')
  expect(await photo.boundingBox()).toEqual(where)
  await tabTo(page, page.getByRole('button', { name: /^Ring \d+: tap to label −$/ }).first())
  await page.keyboard.press('Enter')
  await heading('2 of 9 labelled')
  await expect(note).toHaveText('')
})

test('after Continue and after Back, by a tap or a key, the heading has focus with the new count, the page stays still, and Tab goes on to the rings', async ({ page }) => {
  await page.goto('/app.html')
  await toPhoto(page, 'Focus')
  await page.setViewportSize({ width: 390, height: 560 })
  await page.locator('input[type=file]').setInputFiles(syntheticPhoto('2x5').file)
  await count(page, 10)
  const heading = page.locator('main h1')
  for (const how of ['tap', 'key']) {
    const press = async (name: string) => {
      const button = page.getByRole('button', { name, exact: true })
      if (how === 'key') return tabTo(page, button).then(() => page.keyboard.press('Enter'))
      // Scrolled to the end of the page, as a thumb leaves it after the last tube: moving focus doesn't scroll.
      const y = await page.evaluate(() => (scrollTo(0, document.documentElement.scrollHeight), scrollY))
      expect(y).toBeGreaterThan(0)
      await button.click()
      await expect(heading).toBeFocused()
      expect(await page.evaluate(() => scrollY), `${name}: the page scrolled`).toBe(y)
    }
    await press('Continue')
    await expect(heading).toHaveText('0 of 10 labelled')
    await expect(heading).toBeFocused()
    await tabTo(page, page.getByRole('button', { name: 'Ring 1: tap to label +' }))
    await press('Back')
    await expect(heading).toHaveText('10 tubes')
    await expect(heading).toBeFocused()
    await tabTo(page, page.getByRole('button', { name: 'Ring 1, tap to remove' }))
  }
})

test('a press held still on a ring is a slow tap that takes the ring off, at fit and zoomed in, and opens no menu, callout or selection over the photo', async ({ page }) => {
  await page.goto('/app.html')
  await toPhoto(page, 'Long press')
  await page.setViewportSize({ width: 390, height: 664 })
  const photo = syntheticPhoto()
  await page.locator('input[type=file]').setInputFiles(photo.file)
  await count(page, 10)
  // Each menu the browser asks to open, and whether the page kept it shut.
  await page.evaluate(() => {
    const menus: boolean[] = ((window as unknown as { menus: boolean[] }).menus = [])
    addEventListener('contextmenu', (e) => menus.push(e.defaultPrevented))
  })
  const menus = () => page.evaluate(() => (window as unknown as { menus: boolean[] }).menus)
  const svg = page.locator('.shot svg')
  // No callout where the browser has one (Safari on an iPhone), and no selection of the ring labels.
  expect(await svg.evaluate((el) => [CSS.supports('-webkit-touch-callout', 'none') ? getComputedStyle(el).getPropertyValue('-webkit-touch-callout') : 'none', getComputedStyle(el).userSelect || getComputedStyle(el).webkitUserSelect])).toEqual(['none', 'none'])
  const size = await photoSize(page)
  const k = size[0] / photo.size[0]
  for (const [n, zoomed] of [
    [9, false],
    [8, true],
  ] as const) {
    if (zoomed) await zoomButton(page).click()
    const tube = photo.tubes[n === 9 ? 0 : 1]
    const svgBox = (await svg.boundingBox())!
    const [x, y] = [Math.round(svgBox.x + (tube[0] * k * svgBox.width) / size[0]), Math.round(svgBox.y + (tube[1] * k * svgBox.width) / size[0])]
    // The menu a phone asks for on a held press: this Chromium, without a phone's own long press, doesn't ask.
    const menu = () => svg.dispatchEvent('contextmenu', { clientX: x, clientY: y, bubbles: true, cancelable: true })
    if (browserName(page) === 'chromium') {
      // A finger held a second on the ring and let go where it went down, as the phone's touch input sends it.
      const cdp = await page.context().newCDPSession(page)
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
      await page.waitForTimeout(500)
      await menu()
      await page.waitForTimeout(500)
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    } else {
      // WebKit here can't hold a finger: the menu, then the tap the press ends in.
      await menu()
      await page.mouse.click(x, y)
    }
    await count(page, n)
    expect(await page.evaluate(() => getSelection()?.toString() ?? '')).toBe('')
  }
  expect(await menus()).toEqual([true, true])
})

/** The Zoom in button, and the photo's box while zoomed in. */
const zoomButton = (page: Page) => page.getByRole('button', { name: 'Zoom in' })
const zoomedBox = (page: Page) => page.getByRole('group', { name: 'Photo, zoomed in' })

/**
 * A wide shot: ten liquids 9 x 14 CSS px, 5 px apart, small on a 390 px phone. `between` taps a spot beside tube
 * k, toward its neighbour, that a finger's slip at fit takes as near the neighbour: between two rings. `zoomedOnly`
 * taps one that is between two rings at fit but means tube k zoomed in, where a finger covers half as much of the
 * photo. Each spot is on a whole CSS px of the screen, as a click lands, level with the tube's middle.
 */
async function wideShot(page: Page, field: string) {
  await onPhone(page, field, drawnPhoto(Array.from({ length: 10 }, (_, i) => ({ x: 60 + 14 * i, y: 100, w: 9, h: 14 }))))
  await count(page, 10)
  const [size, boxes, fit] = [await photoSize(page), await foundBoxes(page), await cssPx(page)]
  const [slip, zoom] = [2 * fit, 2] // reader.SLIP_PX at fit, and reader.ZOOM
  /** How much nearer tube k's box than its neighbour's a tap between them at photo x is. */
  const nearer = (k: number, x: number) => (k ? x - boxes[k - 1].x1 - (boxes[k].x0 - x) : boxes[1].x0 - x - (x - boxes[0].x1))
  const beside = async (k: number, spot: (nearer: number) => boolean) => {
    // Zoomed in, the photo's box is first scrolled to put tube k in its middle.
    const [shot, b] = [page.locator('.shot'), boxes[k]]
    const [svg, view] = [(await page.locator('.shot svg').boundingBox())!, (await shot.boundingBox())!]
    await shot.evaluate((el, [dx, dy]) => el.scrollBy(dx, dy), [svg.x + (b.cx * svg.width) / size[0] - view.x - view.width / 2, svg.y + (b.cy * svg.width) / size[0] - view.y - view.height / 2])
    const now = (await page.locator('.shot svg').boundingBox())!
    const s = size[0] / now.width
    // Out from tube k's box toward its neighbour, a CSS px at a time.
    for (let i = 0; i < 30; i++) {
      const x = k ? Math.floor(now.x + b.x0 / s) - i : Math.ceil(now.x + b.x1 / s) + i
      const at = (x - now.x) * s
      if ((k ? at < b.x0 : at > b.x1) && spot(nearer(k, at))) return page.mouse.click(x, Math.round(now.y + b.cy / s))
    }
    throw new Error(`no such spot beside tube ${k + 1}`)
  }
  return {
    between: (k: number) => beside(k, (d) => d < slip),
    zoomedOnly: (k: number) => beside(k, (d) => d >= slip / zoom && d < slip),
  }
}

test('a wide shot of small tubes: beside each tube, a tap a slip takes between two rings at fit says to zoom in, and zoomed in a tap that means the tube only there takes its ring off and labels it', async ({ page }) => {
  const { between, zoomedOnly } = await wideShot(page, 'Wide shot')
  const note = page.getByRole('status')
  const zoom = zoomButton(page)
  await expect(zoom).toHaveAttribute('aria-pressed', 'false')
  // At fit, a tap that a slip takes as near the neighbour: nothing, and Zoom in is offered.
  await between(5)
  await expect(note).toHaveText('That tap was between two rings. Zoom in and tap the middle of one.')
  await count(page, 10)
  await zoom.click()
  await expect(zoom).toHaveAttribute('aria-pressed', 'true')
  await expect(note).toHaveText('That tap was between two rings. Tap the middle of one.')
  // Zoomed in, a spot that is between two rings at fit means the tube: a tap there takes its ring off.
  await zoomedOnly(5)
  await count(page, 9)
  await expect(note).toHaveText('')
  await page.getByRole('button', { name: 'Undo' }).click()
  await count(page, 10)
  // Labelling: at fit each such tap is refused; zoomed in, each labels its own tube, in order.
  await zoom.click()
  await expect(zoom).toHaveAttribute('aria-pressed', 'false')
  await page.getByRole('button', { name: 'Continue' }).click()
  for (const k of [0, 4, 9]) {
    await between(k)
    await expect(note).toHaveText('That tap was between two rings. Zoom in and tap the middle of one.')
  }
  await expect(page.getByRole('heading', { name: '0 of 10 labelled', exact: true })).toBeVisible()
  await zoom.click()
  for (let k = 0; k < 10; k++) {
    await zoomedOnly(k)
    await expect(page.getByRole('heading', { name: `${k + 1} of 10 labelled`, exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: `Ring ${k + 1}, labelled ${['+', '−', '1', '2', '3', '4', '5', '6', '7', '8'][k]}: tap to undo` })).toBeAttached()
  }
  await page.getByRole('button', { name: 'Continue' }).click()
  // The drawn liquids are too bright to read, so the run fails, but with each ring labelled in the order tapped.
  await expect(page.getByRole('heading', { name: 'Photo not read', exact: true })).toBeVisible()
  await expect(page.getByRole('img', { name: '10 rings' })).toHaveText(/^\+\s*−\s*1\?\s*2\?\s*3\?\s*4\?\s*5\?\s*6\?\s*7\?\s*8\?$/)
})

test('zoom stays through Undo, Continue and Back, and a retaken photo opens at fit', async ({ page }) => {
  const { zoomedOnly } = await wideShot(page, 'Zoom state')
  const zoom = zoomButton(page)
  const zoomed = (on: boolean) => expect(zoom).toHaveAttribute('aria-pressed', String(on))
  await zoom.click()
  await zoomed(true)
  await expect(zoomedBox(page)).toBeVisible()
  await zoomedOnly(3)
  await count(page, 9)
  await page.getByRole('button', { name: 'Undo' }).click()
  await count(page, 10)
  await zoomed(true)
  await page.getByRole('button', { name: 'Continue' }).click()
  await expect(page.getByRole('heading', { name: '0 of 10 labelled', exact: true })).toBeVisible()
  await zoomed(true)
  await page.getByRole('button', { name: 'Back' }).click()
  await count(page, 10)
  await zoomed(true)
  await arm(page)
  await page.locator('input[type=file]').setInputFiles(syntheticPhoto().file)
  await expect(page.locator('.shot ellipse')).toHaveCount(10)
  await zoomed(false)
  await expect(zoomedBox(page)).toHaveCount(0)
})

/** Where the heading, the line under it with Zoom in, the actions, the status line and each ring are on screen, and the photo's rings in photo pixels. */
const screenNow = async (page: Page) => ({
  rings: await ellipses(page),
  heading: await page.locator('main h1').textContent(),
  status: await page.getByRole('status').textContent(),
  places: await page.evaluate(() => ['main h1', '.tools', '.actions'].map((s) => document.querySelector(s)!.getBoundingClientRect().toJSON())),
})
const scrolled = (box: Locator) => box.evaluate((el) => [el.scrollLeft, el.scrollTop])

test('scrolling the zoomed photo, by touch, the wheel or keys, rings, unrings and labels nothing, and moves nothing else on the screen', async ({ page }) => {
  await page.goto('/app.html')
  await toPhoto(page, 'Scroll')
  await page.setViewportSize({ width: 390, height: 664 })
  const photo = syntheticPhoto('2x5')
  await page.locator('input[type=file]').setInputFiles(photo.file)
  await count(page, 10)
  const size = await photoSize(page)
  const k = size[0] / photo.size[0]
  await zoomButton(page).click()
  const box = zoomedBox(page)
  for (const stage of ['rings', 'label']) {
    if (stage === 'label') {
      await page.getByRole('button', { name: 'Continue' }).click()
      await expect(page.getByRole('heading', { name: '0 of 10 labelled', exact: true })).toBeFocused()
    }
    const before = await screenNow(page)
    // Finger drags each way, from a ring and from the bare photo, in Chromium as the phone's own touch input sends
    // them. WebKit here can't drag a finger.
    if (browserName(page) === 'chromium') {
      // The wheel over the photo scrolls it, not the page. First: after a finger's drag, Chromium here takes no wheel.
      const b = (await box.boundingBox())!
      await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2)
      const at = await scrolled(box)
      await page.mouse.wheel(80, 80)
      await expect.poll(() => scrolled(box), { message: `${stage}: the wheel doesn't scroll the photo` }).not.toEqual(at)
      expect(await screenNow(page)).toEqual(before)
      const cdp = await page.context().newCDPSession(page)
      const drag = async (x: number, y: number, dx: number, dy: number) => {
        const at = (i: number) => [{ x: Math.round(x + (dx * i) / 10), y: Math.round(y + (dy * i) / 10) }]
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(0) })
        for (let i = 1; i <= 10; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(i) })
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      }
      // With ring 3, mid row, scrolled to the middle of the box: a spot on its line, and one on the tube inside it.
      const start = (on: 'ring' | 'photo') =>
        box.evaluate((el, on) => {
          const [b, ring] = [el.getBoundingClientRect(), el.querySelectorAll('.ring ellipse')[2]]
          const r = ring.getBoundingClientRect()
          el.scrollBy(r.left + r.width / 2 - b.left - b.width / 2, r.top + r.height / 2 - b.top - b.height / 2)
          const n = ring.getBoundingClientRect()
          const [x, y] = [on === 'ring' ? n.left : n.left + n.width / 2, n.top + n.height / 2]
          return { x, y, under: document.elementFromPoint(x, y)!.tagName, at: [el.scrollLeft, el.scrollTop] }
        }, on)
      for (const on of ['ring', 'photo'] as const)
        for (const [dx, dy] of [
          [-120, -50],
          [120, 50],
          [0, -40],
        ]) {
          const { x, y, under, at } = await start(on)
          expect(under).toBe(on === 'ring' ? 'ellipse' : 'svg')
          await drag(x, y, dx, dy)
          await expect.poll(() => scrolled(box), { message: `${stage}: a drag of ${dx}, ${dy} from the ${on} doesn't scroll the photo` }).not.toEqual(at)
          await page.waitForTimeout(300) // a click a drag fired would be on the screen by now
          expect(await screenNow(page), `${stage}: a drag of ${dx}, ${dy} from the ${on}`).toEqual(before)
        }
    }
    // Keys: Tab stops on the photo's box, named, with a ring round it, and the arrow keys and Home and End scroll it.
    await tabTo(page, box)
    expect(await box.evaluate((el) => el.matches(':focus-visible') && getComputedStyle(el).outlineStyle)).toBe('solid')
    for (const key of ['End', 'Home', 'ArrowRight', 'ArrowDown']) {
      const at = await scrolled(box)
      await page.keyboard.press(key)
      await expect.poll(() => scrolled(box), { message: `${stage}: ${key} doesn't scroll the photo` }).not.toEqual(at)
    }
    expect(await screenNow(page)).toEqual(before)
  }
  // A tap still labels: the first tube, wherever the photo is scrolled to.
  await tapPhoto(page, size, [photo.tubes[0][0] * k, photo.tubes[0][1] * k])
  await expect(page.getByRole('heading', { name: '1 of 10 labelled', exact: true })).toBeVisible()
  // The keys still pick rings zoomed in, and the ring picked is scrolled into the box's view.
  await tabTo(page, page.getByRole('button', { name: /^Ring 10: tap to label −$/ }))
  await page.keyboard.press('Enter')
  await expect(page.getByRole('heading', { name: '2 of 10 labelled', exact: true })).toBeVisible()
  const [r, b] = [(await page.getByRole('button', { name: 'Ring 10, labelled −: tap to undo' }).boundingBox())!, (await box.boundingBox())!]
  expect(r.x >= b.x - 1 && r.x + r.width <= b.x + b.width + 1 && r.y >= b.y - 1 && r.y + r.height <= b.y + b.height + 1).toBe(true)
})

for (const versionBar of [false, true])
  test(`at every phone size${versionBar ? ', under the new version bar,' : ''} the Photo screen keeps its heading, Zoom in and actions on screen at fit and zoomed in, and zoomed in the photo scrolls in the space between them`, async ({ page }) => {
  test.setTimeout(180_000)
  await page.goto('/app.html')
  if (versionBar) {
    // A run a newer version saved: from then on the page offers Reload in the bar.
    await expect(page.getByText('No runs yet.')).toBeVisible()
    const newer = { schema: 99, id: 'newer', field: 'Newer', createdAt: Date.now() }
    await storeRaw(page, newer)
    await page.reload()
    await expect(page.getByText('New version ready.')).toBeVisible()
  }
  await toPhoto(page, 'Photo sizes', { fits: !versionBar }) // under the bar, a guide step on an iPhone scrolls
  const photo = syntheticPhoto('2x5')
  await page.locator('input[type=file]').setInputFiles(photo.file)
  await count(page, 10)
  // Labelling, with a tap refused, so the status line under the buttons takes its room too.
  await page.getByRole('button', { name: 'Continue' }).click()
  await tapPhoto(page, await photoSize(page), [4, 4])
  await expect(page.locator('.miss')).not.toHaveText('')
  let textNow = 100
  for (const zoomed of [false, true]) {
    if (zoomed) await zoomButton(page).click()
    for (const { width, height, text = 100 } of sizes) {
      const at = `${zoomed ? 'zoomed in' : 'at fit'}, ${width} x ${height}${text === 100 ? '' : `, text at ${text}%`}`
      await page.setViewportSize({ width, height })
      if (text !== textNow) await page.evaluate((text) => (document.documentElement.style.fontSize = `${text}%`), (textNow = text))
      const got = await page.evaluate(() => {
        scrollTo(0, 0)
        const body = document.querySelector('main.body')!
        body.scrollTop = 0
        const box = (s: string) => document.querySelector(s)!.getBoundingClientRect().toJSON() as DOMRect
        const shot = document.querySelector('.shot')!
        const places = () => ['.bar', 'main h1', '.tools', '.actions', '.actions .btn:not(.ghost)', '.zoom', '.shot'].map(box)
        const first = places()
        shot.scrollTo(shot.scrollWidth, shot.scrollHeight)
        const end = places()
        shot.scrollTo(0, 0)
        return {
          screen: [innerWidth, innerHeight],
          page: [document.documentElement.scrollWidth, document.documentElement.scrollHeight],
          body: body.scrollHeight - body.clientHeight,
          buttons: [...document.querySelectorAll('.actions .btn')].map((b) => b.getBoundingClientRect().toJSON() as DOMRect),
          first,
          end,
          scrolls: [shot.scrollWidth - shot.clientWidth, shot.scrollHeight - shot.clientHeight],
          update: document.querySelector('.update')?.getBoundingClientRect().toJSON() as DOMRect,
        }
      })
      const [w, h] = got.screen
      const [bar, heading, tools, actions, main, zoom, shot] = got.first
      expect(got.page[0], `${at}: the page scrolls sideways`).toBeLessThanOrEqual(w)
      expect(got.buttons.every((b) => b.left >= 0 && b.right <= w + 0.5 && b.bottom <= h + 0.5), `${at}: a button is off the screen`).toBe(true)
      expect(main.top, `${at}: the main button is under the line of actions`).toBeGreaterThanOrEqual(actions.top)
      expect(actions.bottom, `${at}: the actions don't reach the bottom of the screen`).toBeCloseTo(h, 0)
      // On a short screen under the bar, the page at fit, or the screen's middle zoomed in, scrolls far enough to bring Zoom in above the actions.
      const under = tools.bottom - actions.top
      expect(heading.top >= bar.bottom && under <= Math.max(0, zoomed ? got.body : got.page[1] - h) && zoom.right <= w && zoom.height >= 48, `${at}: the heading or Zoom in is off the screen`).toBe(true)
      if (versionBar) expect(got.update.top === 0 && got.update.bottom <= bar.top, `${at}: the new version bar isn't above the screen`).toBe(true)
      if (!zoomed) continue
      expect(got.page[1], `${at}: the page scrolls`).toBeLessThanOrEqual(h)
      expect(got.scrolls[0], `${at}: the zoomed photo doesn't scroll sideways`).toBeGreaterThan(0)
      // The box is between the line with Zoom in and the actions, or, where the screen is too short, 96 px tall and the middle scrolls.
      if (got.body > 0) expect(shot.height, `${at}: the middle scrolls before the photo's box is down to 96 px`).toBeCloseTo(96, 0)
      else expect(shot.top >= tools.bottom && shot.bottom <= actions.top + 0.5, `${at}: the photo's box is under the heading or the actions`).toBe(true)
      expect(got.end, `${at}: scrolling the photo to its end moves the rest of the screen`).toEqual(got.first)
    }
  }
})

/**
 * A camera photo larger than the app keeps: run `seed` drawn at `scale` times its usual size, saved as a JPEG by
 * Chromium's encoder, which halves the colour's resolution as phone cameras do. Its tubes are where the app's copy,
 * 1400 px across, has them.
 */
async function largePhoto(browser: Browser, seed: number, scale: number) {
  const run = makeRun(seed)
  const img = render(run, scale)
  const png = new PNG({ width: img.width, height: img.height })
  png.data = Buffer.from(img.data.buffer)
  const page = await browser.newPage()
  const jpeg = await page.evaluate(async (png) => {
    const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(png), (c) => c.charCodeAt(0))]))
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
    canvas.getContext('2d')!.drawImage(bitmap, 0, 0)
    const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.92 })).arrayBuffer())
    let s = ''
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
    return btoa(s)
  }, PNG.sync.write(png).toString('base64'))
  await page.close()
  const k = 1400 / img.width
  const tubes = run.tubes.map((_, i): Pt => [liquidCentre(run, i).x * scale * k, liquidCentre(run, i).y * scale * k])
  return { file: { name: 'large.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(jpeg, 'base64') }, size: [1400, Math.round(img.height * k)] as Pt, tubes, run }
}

/** The saved photo's file. */
function savedPhoto(page: Page, key: string) {
  return page.evaluate(
    (key) =>
      new Promise<number[]>((done, fail) => {
        const open = indexedDB.open('pathoscan-photos')
        open.onsuccess = () => {
          const get = open.result.transaction('photos').objectStore('photos').get(key)
          get.onsuccess = async () => {
            open.result.close()
            const p = get.result as Blob | { bytes: ArrayBuffer }
            done(Array.from(new Uint8Array(p instanceof Blob ? await p.arrayBuffer() : p.bytes)))
          }
          get.onerror = () => fail(get.error)
        }
      }),
    key,
  )
}

/** Run `seed` as a JPEG in Display P3, as iPhones save photos: drawn by synth.ts, saved by Chromium with its P3 profile. */
async function p3Photo(browser: Browser, seed: number) {
  const img = render(makeRun(seed), 1)
  const page = await browser.newPage()
  const bytes = await page.evaluate(
    async ({ width, height, data }) => {
      const canvas = Object.assign(document.createElement('canvas'), { width, height })
      canvas.getContext('2d', { colorSpace: 'display-p3' })!.putImageData(new ImageData(Uint8ClampedArray.from(data), width, height), 0, 0)
      const blob = await new Promise<Blob>((done) => canvas.toBlob((b) => done(b!), 'image/jpeg', 0.92))
      return Array.from(new Uint8Array(await blob.arrayBuffer()))
    },
    { width: img.width, height: img.height, data: Array.from(img.data) },
  )
  await page.close()
  return Buffer.from(bytes)
}

/** A photo's pixels as a browser decodes it, drawn at its own size. */
async function decoded(browser: Browser, file: Buffer) {
  const page = await browser.newPage()
  const px = await page.evaluate(async (bytes) => {
    const el = new Image()
    el.src = URL.createObjectURL(new Blob([Uint8Array.from(bytes)]))
    await el.decode()
    const canvas = Object.assign(document.createElement('canvas'), { width: el.naturalWidth, height: el.naturalHeight })
    const ctx = canvas.getContext('2d')!
    ctx.drawImage(el, 0, 0)
    return Array.from(ctx.getImageData(0, 0, canvas.width, canvas.height).data)
  }, Array.from(file))
  await page.close()
  return px
}

test('a photo larger than the app keeps is shrunk and read the same in Chromium and in WebKit', async ({ page, browser, baseURL }, { project }) => {
  test.skip(project.name !== 'chromium', 'this one test reads the photo in both engines')
  test.slow() // the guide, twice
  const photo = await largePhoto(browser, 12, 3) // 3000 x 1260 px
  // WebKit's own launch options: the runner otherwise hands it this project's, made for Chromium, which it refuses.
  const other = await webkit.launch({ args: [] })
  try {
    const iphone = await (await other.newContext(devices['iPhone 14'])).newPage()
    const reads = []
    for (const p of [page, iphone]) {
      await p.goto(new URL('/app.html', baseURL).href)
      await toPhoto(p, 'Large photo')
      await readPhoto(p, photo)
      await expect(p.getByRole('heading', { name: /of 8 positive$/ })).toBeVisible()
      const run = (await storedRun(p, runId(p))) as { photoKey: string; read: { tubes: { call: string; p?: number }[] } }
      reads.push({ tubes: run.read.tubes, saved: jpegjs.decode(Buffer.from(await savedPhoto(p, run.photoKey)), { useTArray: true }) })
    }
    const [chromium, safari] = reads
    // The two engines here decode a JPEG with no colour profile to the same pixels, and the shrink is the
    // app's own, so the saved photos match: no level apart on average. Each engine's resampler made them differ.
    expect([safari.saved.width, safari.saved.height]).toEqual([chromium.saved.width, chromium.saved.height])
    let off = 0
    for (let i = 0; i < chromium.saved.data.length; i++) if (i % 4 !== 3) off += Math.abs(chromium.saved.data[i] - safari.saved.data[i])
    expect(off / ((chromium.saved.data.length / 4) * 3), 'mean levels apart per channel').toBe(0)
    // So the same call on every tube, and the same score but for the last bits of the engines' own Math.
    expect(safari.tubes.map((t) => t.call)).toEqual(chromium.tubes.map((t) => t.call))
    chromium.tubes.forEach((t, i) => expect(Math.abs((safari.tubes[i].p ?? 0) - (t.p ?? 0)), `tube ${i}`).toBeLessThan(1e-9))

    // What still differs: the same run as a JPEG in Display P3. Each engine turns it into sRGB its own way, and
    // the two land up to 1 level apart in some pixels.
    const p3 = await p3Photo(browser, 12)
    expect(p3.includes('ICC_PROFILE')).toBe(true)
    const [a, b] = await Promise.all([browser, other].map((engine) => decoded(engine, p3)))
    expect(b.length).toBe(a.length)
    expect(a.reduce((most, v, i) => Math.max(most, Math.abs(v - b[i])), 0), 'most levels apart').toBeLessThanOrEqual(1)
  } finally {
    await other.close()
  }
})

/** A PNG photo, each pixel `at(x, y)` in RGBA. */
function pngPhoto(width: number, height: number, at: (x: number, y: number) => number[]) {
  const png = new PNG({ width, height })
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) png.data.set(at(x, y), (y * width + x) * 4)
  return { name: 'odd.png', mimeType: 'image/png', buffer: PNG.sync.write(png) }
}

test("odd photos keep their colour or are refused, never read blank: a strip 65,536 px long, see-through columns, a canvas that can't be drawn on", async ({ page }) => {
  test.slow() // four photos of 1.1 million pixels and more
  await page.goto('/app.html')
  await toPhoto(page, 'Odd photos')
  const id = runId(page)
  const key = async () => ((await storedRun(page, id)) as { photoKey?: string }).photoKey
  /** Takes the photo, then the saved file's size and mean colour as jpeg-js decodes it. */
  const take = async (file: ReturnType<typeof pngPhoto>) => {
    const before = await key()
    await arm(page)
    await page.locator('input[type=file]').setInputFiles(file)
    await expect.poll(key).not.toBe(before)
    const saved = jpegjs.decode(Buffer.from(await savedPhoto(page, (await key())!)), { useTArray: true })
    const mean = [0, 1, 2].map((c) => saved.data.reduce((s, v, i) => (i % 4 === c ? s + v : s), 0) / (saved.width * saved.height))
    return { size: [saved.width, saved.height], mean }
  }
  const tan = [200, 60, 30]
  // Wider or taller than a canvas side can be: shrunk to 1400 x 1 or 1 x 1400, still tan.
  for (const [w, h] of [
    [65536, 17],
    [17, 65536],
  ]) {
    const got = await take(pngPhoto(w, h, () => [...tan, 255]))
    expect(got.size).toEqual(w > h ? [1400, 1] : [1, 1400])
    got.mean.forEach((v, c) => expect(Math.abs(v - tan[c]), `${w} x ${h}, channel ${c}`).toBeLessThanOrEqual(3))
  }
  // Opaque red columns between transparent ones: red at half alpha, which the saved JPEG shows on black as half red.
  const half = await take(pngPhoto(2800, 2, (x) => (x % 2 ? [0, 0, 0, 0] : [255, 0, 0, 255])))
  expect(Math.abs(half.mean[0] - 128)).toBeLessThanOrEqual(3)
  // A canvas the browser can't back draws nothing and reads as transparent. Then the photo is refused with the
  // Photo screen's own message, and the last one stays.
  await take(pngPhoto(100, 100, () => [...tan, 255]))
  await expect(page.getByText("Couldn't read that photo. Take it again.")).toHaveCount(0)
  const kept = await key()
  await page.evaluate(() => {
    CanvasRenderingContext2D.prototype.getImageData = (_x: number, _y: number, w: number, h: number) => new ImageData(w, h)
  })
  await arm(page)
  await page.locator('input[type=file]').setInputFiles(pngPhoto(100, 100, () => [...tan, 255]))
  await expect(page.getByText("Couldn't read that photo. Take it again.")).toBeVisible()
  expect(await key()).toBe(kept)
})

/**
 * Run 12 drawn 5.5 times its usual size, 5,500 x 2,310 px: 12.7 million pixels, as a phone's camera takes, saved as
 * a JPEG by jpeg-js, so the file is the same on every machine. Made once.
 */
const phonePhoto = (() => {
  let made: { name: string; mimeType: string; buffer: Buffer } | undefined
  return () => {
    if (made) return made
    const img = render(makeRun(12), 5.5)
    return (made = { name: 'phone.jpg', mimeType: 'image/jpeg', buffer: jpegjs.encode({ ...img, data: Buffer.from(img.data.buffer) }, 90).data })
  }
})()

/** SHA-256 of the file build 1d007a2 saved from phonePhoto, in Chromium and in WebKit alike, before the photo was read a strip at a time. */
const PHONE_SAVED = 'f56cda8fbc558e0a7af019593ff6b51198afb0fbf9bdeb42bce364599204fd65'

test('a phone-sized photo is read a little at a time: the count goes up as the screen draws, Back stops it and saves nothing, and the saved file is the one saved before', async ({ page }) => {
  test.slow() // the guide, and a 12.7 million pixel photo read twice
  // The page's own clock, kept before the test's fake clock replaces it.
  await page.addInitScript(() => Object.assign(window, { realNow: performance.now.bind(performance) }))
  await page.goto('/app.html')
  await toPhoto(page, 'Phone photo')
  const id = runId(page)
  const count = page.locator('.camera [aria-hidden]')

  // Back while the photo is read, on a phone slow enough that Back surely comes part way through: each read of the
  // canvas takes 20 ms more. The page counts the reads: none may follow once the guide is back.
  await page.evaluate(() => {
    const read = CanvasRenderingContext2D.prototype.getImageData
    const w = window as unknown as { realNow: () => number; reads: number; slow: boolean }
    Object.assign(w, { reads: 0, slow: true })
    CanvasRenderingContext2D.prototype.getImageData = function (...args: Parameters<typeof read>) {
      w.reads++
      for (const end = w.realNow() + 20; w.slow && w.realNow() < end; );
      return read.apply(this, args)
    }
  })
  await page.locator('input[type=file]').setInputFiles(phonePhoto())
  await expect(count).toHaveText(/^[1-9]\d?%$/) // past the decode, part way through
  await page.getByRole('button', { name: 'Back' }).click()
  await expect(page.getByText(`Step ${steps} of ${steps}`)).toBeVisible()
  await page.evaluate(() => ((window as unknown as { slow: boolean }).slow = false))
  const reads = () => page.evaluate(() => (window as unknown as { reads: number }).reads)
  const stopped = await reads()
  await page.waitForTimeout(1500) // longer than the rest of the photo takes to read here, at full speed
  expect(await reads(), 'the photo was still read after Back').toBe(stopped)
  // No photo saved: the photos' database isn't even made until one is.
  expect(await page.evaluate(async () => (await indexedDB.databases()).map((db) => db.name))).not.toContain('pathoscan-photos')
  expect(await storedRun(page, id)).not.toHaveProperty('photoKey')

  // Read to the end: frames keep coming while the count goes up.
  await arm(page)
  await page.getByRole('button', { name: 'Done' }).click()
  await arm(page)
  await page.evaluate(() => {
    const w = window as unknown as { seen: [number, string][]; seeing: boolean }
    Object.assign(w, { seen: [], seeing: true })
    const frame = () => {
      w.seen.push([performance.now(), document.querySelector('.camera [aria-hidden]')?.textContent ?? ''])
      if (w.seeing) requestAnimationFrame(frame)
    }
    requestAnimationFrame(frame)
  })
  await page.locator('input[type=file]').setInputFiles(phonePhoto())
  await expect(page.getByRole('heading', { name: '10 tubes', exact: true })).toBeVisible()
  const seen = await page.evaluate(() => Object.assign(window as unknown as { seen: [number, string][] }, { seeing: false }).seen)
  const counting = seen.filter(([, text]) => /[1-9]/.test(text))
  expect(new Set(counting.map(([, text]) => text)).size, 'the count went up in steps').toBeGreaterThanOrEqual(3)
  expect(counting.length, 'frames drawn while the count went up').toBeGreaterThanOrEqual(5)

  // The same file as before: the strips change when the page gets a turn, never a pixel.
  const { photoKey } = (await storedRun(page, id)) as { photoKey: string }
  expect(createHash('sha256').update(Buffer.from(await savedPhoto(page, photoKey))).digest('hex')).toBe(PHONE_SAVED)
})

test("a photo that can't be read or shown says so, and a new one is read: a decode or an encode that never ends, and a saved photo that won't show", async ({ page }) => {
  await page.goto('/app.html')
  await toPhoto(page, 'Stuck photo')
  const message = page.getByText("Couldn't read that photo. Take it again.")
  const stuck = async (method: 'decode' | 'toBlob') => {
    await page.evaluate((method) => {
      const w = window as unknown as { stuck: boolean; unstick: () => void }
      const proto = method === 'decode' ? HTMLImageElement.prototype : HTMLCanvasElement.prototype
      const own = Object.getOwnPropertyDescriptor(proto, method)!
      w.stuck = false
      // Never settles, never calls back.
      Object.defineProperty(proto, method, { configurable: true, value: () => ((w.stuck = true), method === 'decode' ? new Promise(() => {}) : undefined) })
      w.unstick = () => Object.defineProperty(proto, method, own)
    }, method)
    await arm(page)
    await page.locator('input[type=file]').setInputFiles(syntheticPhoto().file)
    await expect(message).toHaveCount(0)
    await expect.poll(() => page.evaluate(() => (window as unknown as { stuck: boolean }).stuck)).toBe(true)
    await page.clock.runFor(29_000)
    await expect(page.locator('.camera')).toContainText('Reading…')
    await page.clock.runFor(1_000)
    await expect(message).toBeVisible()
    await page.evaluate(() => (window as unknown as { unstick: () => void }).unstick())
  }
  await stuck('decode')
  await stuck('toBlob')

  // The saved photo fails to show. The screen reads the saved file, then shows it by a second URL for it: that one
  // leads nowhere. The rings can't be drawn, and the screen says so; Retake reads a new photo.
  await page.evaluate(() => {
    const make = URL.createObjectURL
    const made = new WeakSet<Blob>()
    URL.createObjectURL = (blob: Blob) => (made.has(blob) ? 'blob:nowhere' : (made.add(blob), make(blob)))
    Object.assign(window, { unbreak: () => (URL.createObjectURL = make) })
  })
  await arm(page)
  await page.locator('input[type=file]').setInputFiles(syntheticPhoto().file)
  await expect(page.getByRole('heading', { name: /tubes$/ })).toBeVisible()
  await expect(message).toBeVisible()
  await expect(page.locator('.shot svg')).toHaveCount(0)
  await page.evaluate(() => (window as unknown as { unbreak: () => void }).unbreak())
  await arm(page)
  await page.locator('input[type=file]').setInputFiles(syntheticPhoto().file)
  await expect(page.locator('.shot svg')).toBeVisible()
  await expect(page.getByRole('heading', { name: '10 tubes', exact: true })).toBeVisible()
  await expect(message).toHaveCount(0)
})

test("Back stops a photo being read on the tap, though the guide takes a while to come back, and if the step can't be saved the screen still takes a photo", async ({ page }) => {
  await page.goto('/app.html')
  await toPhoto(page, 'Back on the tap')
  const id = runId(page)
  // The next photo's decode waits until the test lets it go.
  const holdDecode = () =>
    page.evaluate(() => {
      const proto = HTMLImageElement.prototype
      const own = proto.decode
      const w = window as unknown as { decoding: boolean; letDecode: () => void }
      w.decoding = false
      proto.decode = function (this: HTMLImageElement) {
        proto.decode = own
        w.decoding = true
        return new Promise<void>((done, fail) => (w.letDecode = () => own.call(this).then(done, fail)))
      }
    })
  const letDecode = () => page.evaluate(() => (window as unknown as { letDecode: () => void }).letDecode())
  const decoding = () => expect.poll(() => page.evaluate(() => (window as unknown as { decoding: boolean }).decoding)).toBe(true)

  // Back's step is saved at once, but reading the run back to show the guide waits: the photo's decode finishes
  // meanwhile, and the photo must still not be read on, nor saved.
  await holdDecode()
  await page.locator('input[type=file]').setInputFiles(syntheticPhoto().file)
  await decoding()
  await page.evaluate(() => {
    const own = IDBObjectStore.prototype.get
    const w = window as unknown as { letGet?: () => void }
    IDBObjectStore.prototype.get = function (this: IDBObjectStore, key: IDBValidKey) {
      const req = own.call(this, key)
      if (this.name !== 'runs' || this.transaction.mode !== 'readonly') return req
      IDBObjectStore.prototype.get = own
      // The read itself is done; idb-keyval hears of it only when the test lets it.
      const held = { result: undefined, error: null } as unknown as IDBRequest & { onsuccess?: () => void; onerror?: () => void }
      req.onsuccess = () => (w.letGet = () => (Object.assign(held, { result: req.result }), held.onsuccess?.()))
      req.onerror = () => (Object.assign(held, { error: req.error }), held.onerror?.())
      return held
    }
  })
  await page.getByRole('button', { name: 'Back' }).click()
  await expect.poll(() => page.evaluate(() => typeof (window as unknown as { letGet?: () => void }).letGet)).toBe('function')
  await letDecode()
  await page.waitForTimeout(1000) // the photo would be read, encoded and saved by now
  await page.evaluate(() => (window as unknown as { letGet: () => void }).letGet())
  await expect(page.getByText(`Step ${steps} of ${steps}`)).toBeVisible()
  expect(await page.evaluate(async () => (await indexedDB.databases()).map((db) => db.name))).not.toContain('pathoscan-photos')
  expect(await storedRun(page, id)).not.toHaveProperty('photoKey')

  // Back again on the photo step, but now the step can't be saved: the reading stops, the screen stays with the
  // save's message and no other, and the next photo is read.
  await arm(page)
  await page.getByRole('button', { name: 'Done' }).click()
  await expect(page.getByRole('heading', { name: 'Take photo', exact: true })).toBeVisible()
  await arm(page)
  await holdDecode()
  await page.locator('input[type=file]').setInputFiles(syntheticPhoto().file)
  await decoding()
  await page.evaluate(() => {
    const own = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (this: IDBObjectStore, ...args: Parameters<typeof own>) {
      if (this.name !== 'runs') return own.apply(this, args)
      IDBObjectStore.prototype.put = own
      throw new DOMException('No room', 'QuotaExceededError')
    }
  })
  await page.getByRole('button', { name: 'Back' }).click()
  await expect(page.getByText("Couldn't save. Try again.")).toBeVisible()
  await letDecode()
  await expect(page.locator('.camera')).toHaveText('Take photo')
  await expect(page.locator('input[type=file]')).toBeEnabled()
  await expect(page.getByText("Couldn't read that photo. Take it again.")).toHaveCount(0)
  await page.locator('input[type=file]').setInputFiles(syntheticPhoto().file)
  await expect(page.getByRole('heading', { name: '10 tubes', exact: true })).toBeVisible()
  await expect(page.locator('.shot svg')).toBeVisible()
})

test('a photo made just as the grower leaves by Runs or the back gesture is not kept, though the page hears of the new address only after it is made', async ({ page }) => {
  // While `holding`, the page hears of a new address only when the test lets it, as late as a browser may tell it.
  // Set up before the app's own listener, so it comes first.
  await page.addInitScript(() => {
    const w = window as unknown as { holding: boolean; held: boolean }
    addEventListener('hashchange', (e) => w.holding && (e.stopImmediatePropagation(), (w.held = true)), { capture: true })
  })
  await page.goto('/app.html')
  await toPhoto(page, 'Left as it was made')
  const id = runId(page)
  for (const leave of ['Runs', 'the back gesture']) {
    await page.evaluate(() => {
      const w = window as unknown as { holding: boolean; held: boolean; made: boolean; letMade: () => void }
      Object.assign(w, { holding: true, held: false, made: false })
      const own = HTMLCanvasElement.prototype.toBlob
      // The JPEG is made at once, and the screen told of it when the test lets it.
      HTMLCanvasElement.prototype.toBlob = function (this: HTMLCanvasElement, done: BlobCallback, ...rest) {
        HTMLCanvasElement.prototype.toBlob = own
        own.call(this, (blob) => Object.assign(w, { made: true, letMade: () => done(blob) }), ...rest)
      }
    })
    await page.locator('input[type=file]').setInputFiles(syntheticPhoto().file)
    await expect.poll(() => page.evaluate(() => (window as unknown as { made: boolean }).made)).toBe(true)
    if (leave === 'Runs') await page.getByRole('link', { name: /Runs/ }).click()
    else await page.goBack()
    await expect.poll(() => page.evaluate(() => (window as unknown as { held: boolean }).held)).toBe(true)
    // The screen, not yet told the grower has left, goes on to save the photo: the store keeps none, and the
    // screen is ready for a photo again.
    await page.evaluate(() => (window as unknown as { letMade: () => void }).letMade())
    await expect(page.locator('.camera')).toHaveText('Take photo')
    await page.evaluate(() => {
      ;(window as unknown as { holding: boolean }).holding = false
      dispatchEvent(new HashChangeEvent('hashchange'))
    })
    const back = page.getByRole('link', { name: /Left as it was made/ })
    await expect(back).toBeVisible()
    expect(await storedRun(page, id), leave).not.toHaveProperty('photoKey')
    expect(await photoKeys(page), leave).toEqual([])
    await back.click()
    await expect(page.getByRole('heading', { name: 'Take photo', exact: true })).toBeVisible()
    await arm(page)
  }
  await page.locator('input[type=file]').setInputFiles(syntheticPhoto().file)
  await expect(page.getByRole('heading', { name: '10 tubes', exact: true })).toBeVisible()
})

test("Back that can't save its step while a photo's decode or encode never ends gives the camera back at once, with only the save's message", async ({ page }) => {
  await page.goto('/app.html')
  await toPhoto(page, 'Back with a stuck photo')
  const id = runId(page)
  for (const method of ['decode', 'toBlob'] as const) {
    await page.evaluate((method) => {
      const w = window as unknown as { stuck: boolean; unstick: () => void }
      const proto = method === 'decode' ? HTMLImageElement.prototype : HTMLCanvasElement.prototype
      const own = Object.getOwnPropertyDescriptor(proto, method)!
      w.stuck = false
      // Never settles, never calls back.
      Object.defineProperty(proto, method, { configurable: true, value: () => ((w.stuck = true), method === 'decode' ? new Promise(() => {}) : undefined) })
      w.unstick = () => Object.defineProperty(proto, method, own)
    }, method)
    await page.locator('input[type=file]').setInputFiles(syntheticPhoto().file)
    await expect.poll(() => page.evaluate(() => (window as unknown as { stuck: boolean }).stuck)).toBe(true)
    await page.evaluate(() => {
      const own = IDBObjectStore.prototype.put
      IDBObjectStore.prototype.put = function (this: IDBObjectStore, ...args: Parameters<typeof own>) {
        if (this.name !== 'runs') return own.apply(this, args)
        IDBObjectStore.prototype.put = own
        throw new DOMException('No room', 'QuotaExceededError')
      }
    })
    await page.getByRole('button', { name: 'Back' }).click()
    await expect(page.getByText("Couldn't save. Try again.")).toBeVisible()
    // Well inside the 30 s a browser gets to finish: the clock is not moved on.
    await expect(page.locator('.camera'), method).toHaveText('Take photo')
    await expect(page.locator('input[type=file]')).toBeEnabled()
    await expect(page.getByText("Couldn't read that photo. Take it again.")).toHaveCount(0)
    await page.evaluate(() => (window as unknown as { unstick: () => void }).unstick())
  }
  expect(await storedRun(page, id)).not.toHaveProperty('photoKey')
  await page.locator('input[type=file]').setInputFiles(syntheticPhoto().file)
  await expect(page.getByRole('heading', { name: '10 tubes', exact: true })).toBeVisible()
})

// Runs near the end: it builds the last app before alarms, then this one, under its project's running preview server.
test('a timer started on the last app before alarms counts down after the update to this one, to zero on time, as it did there, with no alarm', async ({ page }, { project }) => {
  // Two builds, each most of a minute on a busy machine.
  test.setTimeout(400_000)
  const root = fileURLToPath(new URL('..', import.meta.url))
  const dist = join(root, project.metadata.dist)
  const build = (dir: string, id: string) => execSync(`npx vite build --outDir ${dist} --emptyOutDir`, { cwd: dir, env: { ...process.env, APP_BUILD: id }, stdio: 'ignore' })
  // c8341d3: the last phone app before alarms, the one growers have.
  const before = mkdtempSync(join(tmpdir(), 'pathoscan-c8341d3-'))
  let current = false
  try {
    execSync(`git archive c8341d3 | tar -x -C ${before}`, { cwd: root })
    symlinkSync(join(root, 'node_modules'), join(before, 'node_modules'))
    build(before, 'before-alarms')
    await fakePhone(page)
    await page.goto('/app.html')
    await page.evaluate(() => navigator.serviceWorker.ready)
    await page.reload()
    await expect(page.getByText('Build before-alarms')).toBeVisible()
    await newRun(page, 'Before the update')
    await arm(page)
    await page.getByRole('button', { name: 'Done' }).click()
    await expect(page.getByText(`Step 2 of ${steps}`)).toBeVisible()
    await arm(page)
    await startTimer(page)
    await expect(page.getByText(SET)).toBeVisible()
    await page.clock.runFor('02:00')

    build(root, 'with-alarms')
    current = true
    await page.reload() // the browser looks for a new sw.js on navigation
    await expect(page.getByText('New version ready.')).toBeVisible({ timeout: 20_000 })
    await page.getByRole('button', { name: 'Reload' }).click()
    await expect(page.getByText('New version ready.')).toHaveCount(0)
    await expect(page.getByText(`Step 2 of ${steps}`)).toBeVisible()
    expect((await runNow(page)).steps.preheat).not.toHaveProperty('alarm')
    await expectStartedBeforeAlarms(page)
    await page.getByRole('link', { name: '‹ Runs' }).click()
    await expect(page.getByText('Build with-alarms')).toBeVisible()
  } finally {
    rmSync(before, { recursive: true, force: true })
    if (!current) build(root, 'with-alarms')
  }
})

// Runs last: it rebuilds its project's build under that project's running preview server.
test('a new version waits until the grower taps Reload, then takes over in every open tab', async ({ page, context }, { project }) => {
  // The build alone can take most of a minute on a busy machine: three times the usual limit.
  test.slow()
  await page.goto('/app.html')
  await page.evaluate(() => navigator.serviceWorker.ready)
  await page.reload()
  expect(await page.evaluate(() => navigator.serviceWorker.controller !== null)).toBe(true)
  const first = (await page.getByText(/^Build /).textContent())!
  await expect(page.getByText('New version ready.')).toHaveCount(0)
  const other = await context.newPage()
  await other.goto('/app.html')
  await expect(other.getByText(first)).toBeVisible()

  execSync(`npx vite build --outDir ${project.metadata.dist}`, { cwd: fileURLToPath(new URL('..', import.meta.url)), env: { ...process.env, APP_BUILD: 'e2e-next' }, stdio: 'ignore' })
  await page.reload() // the browser looks for a new sw.js on navigation

  await expect(page.getByText('New version ready.')).toBeVisible({ timeout: 20_000 })
  await expect(other.getByText('New version ready.')).toBeVisible({ timeout: 20_000 })
  await expect(page.getByText(first)).toBeVisible() // still the old version
  await page.getByRole('button', { name: 'Reload' }).click()
  await expect(page.getByText('Build e2e-next')).toBeVisible()
  await expect(page.getByText('New version ready.')).toHaveCount(0)

  // The other tab's new version already took over from the first tab; its Reload must still work.
  await other.getByRole('button', { name: 'Reload' }).click()
  await expect(other.getByText('Build e2e-next')).toBeVisible()
})
