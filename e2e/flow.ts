// The steps of a run that more than one test file takes: a synthetic photo, the guide, the rings and the labels.

import { expect, type Page } from '@playwright/test'
import { PNG } from 'pngjs'
import { darken as darkenBy, makeRun, photograph, type Conditions, type Img, type Lamp, type Layout } from '../src/lib/synth'

export type Pt = [number, number]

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
export function syntheticPhoto(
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

/** A finger's tap on the photo, at a point in its pixels, scrolled into view first as a grower would. */
export async function tapPhoto(page: Page, size: Pt, [x, y]: Pt) {
  const svg = page.locator('.shot svg')
  const box = (await svg.boundingBox())!
  // Playwright fails the click if anything else, such as a ring's button, would take the tap at that point.
  await svg.click({ position: { x: (x * box.width) / size[0], y: (y * box.height) / size[1] } })
}

/** Taps every tube in label order and goes on to the result, unless `save` is false: then it stops just before. */
export async function label(page: Page, photo: ReturnType<typeof syntheticPhoto>, save = true) {
  await page.getByRole('button', { name: 'Continue' }).click()
  await expect(page.getByText('Tap the tubes in order: +, −, then 1 to 8.')).toBeVisible()
  for (const [i, tube] of photo.tubes.entries()) {
    await tapPhoto(page, photo.size, tube)
    await expect(page.getByRole('heading', { name: `${i + 1} of 10 labelled`, exact: true })).toBeVisible()
  }
  if (save) await page.getByRole('button', { name: 'Continue' }).click()
}

/** Steps in the Sclerotinia guide. */
export const steps = 9

/** A new run, on its first guide step, with a fake clock on the page (in step with real time until arm moves it). */
export async function newRun(page: Page, field: string) {
  await page.clock.install()
  await page.getByRole('link', { name: 'New run', exact: true }).click()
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
export const arm = (page: Page) => expect.poll(async () => (await page.clock.runFor(1100), page.locator('[data-arming]').count())).toBe(0)

/** The guide steps on screen now, and the screen after Start timer on a timer step, checked by `check`. Ends on the Photo screen. */
export async function walkGuide(page: Page, check: (at: string) => Promise<void>) {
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
 * Takes a photo for the run on the Photo screen, taps a ring onto each tube the finder missed, as a grower
 * would, and labels them: the read result. With `save` false it stops before the last Continue, which saves the read.
 */
export async function readPhoto(page: Page, photo: ReturnType<typeof syntheticPhoto>, save = true) {
  await page.locator('input[type=file]').setInputFiles(photo.file)
  await expect(page.getByRole('heading', { name: /tubes$/ })).toBeVisible()
  // The rings are drawn once the photo has loaded, which in WebKit can be after the heading shows.
  await expect(page.locator('.shot svg')).toBeVisible()
  const rings = await page.locator('.shot ellipse').evaluateAll((els) => els.map((e) => [Number(e.getAttribute('cx')), Number(e.getAttribute('cy'))]))
  for (const tube of photo.tubes) if (!rings.some(([x, y]) => Math.hypot(x - tube[0], y - tube[1]) < 30)) await tapPhoto(page, photo.size, tube)
  await expect(page.getByRole('heading', { name: '10 tubes', exact: true })).toBeVisible()
  await label(page, photo, save)
}
