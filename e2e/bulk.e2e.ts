import { readFileSync } from 'node:fs'
import { expect, test, type Page } from '@playwright/test'
import { PNG } from 'pngjs'
import { makeRun, photograph, type Img, type Layout } from '../src/lib/synth'

// The bulk reader (bulk.html) on a laptop: photos dropped or picked, labelled, read, compared with a lab's own
// results, exported, and kept through a reload. Synthetic photos only, made here as the field app's tests make them.

test.use({ viewport: { width: 1440, height: 900 }, isMobile: false, hasTouch: false, deviceScaleFactor: 1 })

type Pt = [number, number]
const LABELS = ['+', '−', '1', '2', '3', '4', '5', '6', '7', '8']

/** A synthetic run as a PNG file; `tubes` are the liquid centres in label order. `samples` short of 8 covers the last tubes with paper. */
function photo(name: string, seed: number, layout: Layout = 'row', samples = 8) {
  const shot = photograph(makeRun(seed), layout)
  const img: Img = shot.img
  let tubes = shot.tubes
  if (samples < 8) {
    const px = new Uint32Array(img.data.buffer)
    const x0 = Math.floor((tubes[samples + 1][0] + tubes[samples + 2][0]) / 2)
    for (let y = 0; y < img.height; y++) for (let x = x0; x < img.width; x++) px[y * img.width + x] = px[0]
    tubes = tubes.slice(0, samples + 2)
  }
  const png = new PNG({ width: img.width, height: img.height })
  png.data = Buffer.from(img.data.buffer)
  return { name, buffer: PNG.sync.write(png), mimeType: 'image/png', size: [img.width, img.height] as Pt, tubes }
}
type Photo = ReturnType<typeof photo>

/** Drops files on the page as a file manager would. */
async function drop(page: Page, files: { name: string; buffer: Buffer; mimeType: string }[]) {
  const dt = await page.evaluateHandle(
    (fs) => {
      const dt = new DataTransfer()
      for (const f of fs) dt.items.add(new File([Uint8Array.from(atob(f.b64), (c) => c.charCodeAt(0))], f.name, { type: f.mimeType }))
      return dt
    },
    files.map((f) => ({ name: f.name, mimeType: f.mimeType, b64: f.buffer.toString('base64') })),
  )
  await page.dispatchEvent('.bulk', 'dragover', { dataTransfer: dt })
  await expect(page.getByText('Drop to add these photos')).toBeVisible()
  await page.dispatchEvent('.bulk', 'drop', { dataTransfer: dt })
}

const heading = (page: Page) => page.locator('.panel h2')
/** A click on the photo at a point in its own pixels. */
async function clickPhoto(page: Page, p: Photo, [x, y]: Pt) {
  const svg = page.locator('.shot svg')
  const box = (await svg.boundingBox())!
  await svg.click({ position: { x: (x * box.width) / p.size[0], y: (y * box.height) / p.size[1] } })
}
/** Waits for photo `p` to be on show with its rings found, every tube ringed. */
async function onShow(page: Page, p: Photo) {
  await expect(page.locator('.panel .file')).toHaveText(p.name)
  await expect(heading(page)).toHaveText(p.tubes.length === 10 ? '10 tubes' : `${p.tubes.length} of 10 tubes`)
}
/** Labels photo `p` tube by tube, in `order` (label order by default), and reads it. */
async function labelByHand(page: Page, p: Photo, order = p.tubes.map((_, i) => i)) {
  for (const [k, i] of order.entries()) {
    await clickPhoto(page, p, p.tubes[i])
    await expect(heading(page)).toHaveText(`${k + 1} of ${p.tubes.length} labelled`)
  }
  await page.keyboard.press('Enter')
}
/** The labels drawn on the photo, each with the tube of `p` nearest its ring. */
async function drawnLabels(page: Page, p: Photo) {
  const width = Number((await page.locator('.shot svg').getAttribute('viewBox'))!.split(' ')[2])
  const rings = await page.locator('.shot svg g.ring').evaluateAll((gs) =>
    gs.map((g) => [Number(g.querySelector('ellipse')?.getAttribute('cx')), Number(g.querySelector('ellipse')?.getAttribute('cy')), g.querySelector('text')?.textContent] as const),
  )
  const k = width / p.size[0]
  return rings.map(([x, y, label]) => {
    const d = p.tubes.map(([tx, ty]) => Math.hypot(tx * k - x, ty * k - y))
    return [d.indexOf(Math.min(...d)), label]
  })
}
/** The table's rows for one photo: tube, call, place, why held, your result, comparison. */
const rowsFor = (page: Page, name: string) =>
  page
    .locator('table.readings.all tbody')
    .filter({ has: page.getByRole('button', { name, exact: true }) })
    .locator('tr')

test('photos dropped on the page are labelled, offered the last layout to check, read, compared with a results file, exported and kept through a reload', async ({ page }) => {
  test.slow()
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto('/bulk.html')
  await expect(page.getByText('Your photos stay on this computer. Nothing is uploaded or sent anywhere.')).toBeVisible()
  // Nothing leaves the page: every request it makes over the network is to the page's own site.
  const requests: string[] = []
  page.on('request', (r) => requests.push(r.url()))

  const a = photo('IMG_1.png', 0)
  const b = photo('IMG_2.png', 1)
  const c = photo('IMG_3.png', 2)
  const d = photo('IMG_10.png', 0, '2x5')
  await drop(page, [d, c, a, b])
  await expect(page.getByText('Added 4 photos.')).toBeVisible()
  // In name order, numbers as numbers.
  await expect(page.locator('.queue .name')).toHaveText(['IMG_1.png', 'IMG_2.png', 'IMG_3.png', 'IMG_10.png'])

  // The first photo: the rings, then the tubes clicked in the order on the paper. A ring clicked comes off,
  // and Backspace puts it back.
  await onShow(page, a)
  await clickPhoto(page, a, a.tubes[3])
  await expect(heading(page)).toHaveText('9 of 10 tubes')
  await expect(page.getByRole('button', { name: /Rings are right/ })).toBeEnabled() // a short run may be meant
  await page.keyboard.press('Backspace')
  await expect(heading(page)).toHaveText('10 tubes')
  await page.keyboard.press('Enter')
  await expect(page.getByText('Click the tubes in the order on the paper: +, −, then 1 to 8.')).toBeVisible()
  await expect(page.locator('.offer')).toHaveCount(0)
  // A click that labels a tube, and a second click on it that takes that label off.
  await clickPhoto(page, a, a.tubes[0])
  await expect(heading(page)).toHaveText('1 of 10 labelled')
  await clickPhoto(page, a, a.tubes[0])
  await expect(heading(page)).toHaveText('0 of 10 labelled')
  // Backspace takes off the last label; Esc goes back to the rings, and the labels start again.
  await clickPhoto(page, a, a.tubes[0])
  await clickPhoto(page, a, a.tubes[1])
  await expect(heading(page)).toHaveText('2 of 10 labelled')
  await page.keyboard.press('Backspace')
  await expect(heading(page)).toHaveText('1 of 10 labelled')
  await page.keyboard.press('Escape')
  await expect(heading(page)).toHaveText('10 tubes')
  await page.keyboard.press('Enter')
  await expect(heading(page)).toHaveText('0 of 10 labelled')
  await labelByHand(page, a)

  // The second photo has the same layout: its labels are offered, drawn on the photo, + and − shown large, and
  // can't be taken for a moment, so a double Enter never accepts labels nobody saw.
  await onShow(page, b)
  await page.keyboard.press('Enter')
  await expect(page.locator('.offer')).toContainText('Labelled like the last photo (IMG_1.png)')
  await expect(page.locator('.offer figcaption')).toHaveText(['+ positive control', '− negative control'])
  expect(await drawnLabels(page, b)).toEqual(b.tubes.map((_, i) => [i, LABELS[i]]))
  const read = page.getByRole('button', { name: /Labels are right: read/ })
  await expect(read).toBeDisabled()
  await page.keyboard.press('Enter')
  await expect(page.locator('.panel .file')).toHaveText('IMG_2.png')
  await expect(read).toBeEnabled()
  // Nor does Enter held down: only a fresh press.
  await page.evaluate(() => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', repeat: true, bubbles: true })))
  await expect(page.locator('.panel .file')).toHaveText('IMG_2.png')
  await page.keyboard.press('Enter')

  // The third photo: the offer is cleared and the controls given the wrong way round. The reader refuses the run.
  await onShow(page, c)
  await page.keyboard.press('Enter')
  await expect(page.locator('.offer')).toBeVisible()
  await page.keyboard.press('c')
  await expect(heading(page)).toHaveText('0 of 10 labelled')
  await expect(page.locator('.offer')).toHaveCount(0)
  await labelByHand(page, c, [1, 0, 2, 3, 4, 5, 6, 7, 8, 9])

  // The fourth sits in two rows: nothing is offered, and the page says why.
  await onShow(page, d)
  await page.keyboard.press('Enter')
  await expect(page.getByText('Not labelled like the last photo: The tubes sit differently from the last photo.')).toBeVisible()
  await labelByHand(page, d)
  await expect(page.getByText('Every photo is labelled.')).toBeVisible()

  // The table: one row per tube, photo by photo, each with its tube's picture.
  await page.getByRole('button', { name: /^Readings/ }).click()
  await expect(page.getByRole('heading', { name: '4 photos read' })).toBeVisible()
  await expect(page.getByText('3 valid runs, 1 invalid run. 32 samples.')).toBeVisible()
  await expect(page.locator('table.readings.all tbody tr')).toHaveCount(40)
  const first = rowsFor(page, 'IMG_1.png')
  await expect(first.locator('td.tube')).toHaveText(LABELS)
  await expect(first.locator('td.call')).toHaveText(['Positive', 'Negative', 'Negative', 'Positive', 'Negative', 'Held', 'Positive', 'Negative', 'Negative', 'Negative'])
  await expect(first.first().locator('td.run strong')).toHaveText('Valid run')
  await expect(first.first()).toContainText(/\d+°/)
  await expect(first.nth(5).locator('td.why')).toHaveText(/^Between the controls \(\d+%\)\. Read by eye\.$/)
  await expect(first.nth(3).locator('td.place')).toHaveText(/^\d+%$/)
  await expect(first.nth(0).locator('td.place')).toHaveText('Positive control')
  for (const img of await page.locator('table.readings.all img').all()) await expect(img).toHaveAttribute('src', /^data:image\/jpeg;base64,/)
  await expect.poll(() => first.first().locator('img').evaluate((e: HTMLImageElement) => e.naturalWidth)).toBeGreaterThan(0)
  const second = rowsFor(page, 'IMG_2.png')
  await expect(second.first()).toContainText('Labelled like the photo before, checked.')
  const bad = rowsFor(page, 'IMG_3.png')
  await expect(bad.first().locator('td.run')).toContainText('Invalid run')
  await expect(bad.first().locator('td.run')).toContainText('wrong way round')
  await expect(bad.locator('td.call')).toHaveText(['Positive', 'Negative', ...Array(8).fill('Held')])

  // Their results: one of their positives the reader called Negative, one of their negatives it called
  // Positive, a held tube, an agreement, a tube in the invalid run, a control (never compared), a photo
  // that isn't here, and two lines that can't be used. Names match by path, name or name less its extension.
  const csv = [
    'photo,tube,result',
    'IMG_2.png,+,Positive',
    'IMG_1.png,2,Negative',
    'IMG_1.png,4,Positive',
    'IMG_1.PNG,3,Negative',
    'IMG_1,S1,Positive',
    'IMG_3.png,3,Positive',
    'IMG_1.png,9,Positive',
    'IMG_9.png,2,Negative',
    'IMG_1.png,3,maybe',
  ].join('\r\n')
  await page.locator('input[accept*=".csv"]').setInputFiles({ name: 'ours.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) })
  await expect(page.getByText('Loaded 7 results from ours.csv.')).toBeVisible()
  await expect(page.getByText(`2 lines not used: line 8, "9" isn't a tube label (+, −, or 1 to 8); line 10, "maybe" isn't Positive or Negative`)).toBeVisible()
  await expect(page.getByText(/^1 result of yours doesn't match a photo here: IMG_9\.png \(2\)/)).toBeVisible()
  const tally = page.locator('.tally dd')
  await expect(tally).toHaveText(['1', '1', '1', '1', '1'])
  // The differences first, their positive called Negative at the very top.
  await expect(page.getByRole('heading', { name: 'Check these first: 2 differences, 1 of them your positive called Negative' })).toBeVisible()
  const diffs = page.locator('table.diffs tbody tr')
  await expect(diffs).toHaveCount(2)
  await expect(diffs.nth(0)).toHaveClass('missed')
  await expect(diffs.nth(0)).toContainText('IMG_1.png')
  await expect(diffs.nth(0).locator('td.tube')).toHaveText('1')
  await expect(diffs.nth(1)).toHaveClass('differ')
  await expect(diffs.nth(1).locator('td.tube')).toHaveText('2')
  await expect(first.nth(2).locator('td.verdict')).toHaveText('Their positive, called Negative')
  await expect(first.nth(5).locator('td.verdict')).toHaveText('Held')
  await expect(first.nth(0).locator('td.verdict')).toHaveText('')
  await expect(bad.nth(4).locator('td.verdict')).toHaveText('Run not valid')

  // A result picked in the table counts at once, and replaces the file's for that tube.
  await first.nth(2).locator('select').selectOption('neg')
  await expect(first.nth(2).locator('td.verdict')).toHaveText('Agree')
  await expect(tally).toHaveText(['0', '1', '2', '1', '1'])
  await first.nth(2).locator('select').selectOption('pos')
  await expect(tally).toHaveText(['1', '1', '1', '1', '1'])

  // The CSV.
  const downloaded = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Download the table (CSV)' }).click()
  const file = await downloaded
  expect(file.suggestedFilename()).toMatch(/^pathoscan-readings-\d{4}-\d\d-\d\d\.csv$/)
  const text = readFileSync((await file.path())!, 'utf8')
  const [head, ...lines] = text.slice(1).trimEnd().split('\r\n')
  expect(head).toBe('File,Tube,Place between controls (%),Reader call,Why held,Gap between controls (degrees),Run,Run notes,Your result,Comparison,Labels given,Reader version,Build')
  expect(lines).toHaveLength(40)
  expect(lines[0]).toMatch(/^IMG_1\.png,POS,,Positive,,\d+(\.\d)?,Valid run,/)
  expect(lines[2]).toMatch(/^IMG_1\.png,1,-?\d+,Negative,,[\d.]+,Valid run,[^,]*,Positive,"Their positive, called Negative",Tube by tube,\d+,\w+$/)
  expect(lines[5]).toMatch(/^IMG_1\.png,4,\d+,Held,Between the controls \(\d+%\)\. Read by eye\.,/)
  expect(lines[10]).toContain("As the last photo's, checked")
  expect(lines[20]).toContain('Invalid run')

  // Printing: every control is left off the page, and each result shows as a word.
  await page.evaluate(() => (window.print = () => void ((window as unknown as { printed: boolean }).printed = true)))
  await page.getByRole('button', { name: 'Print, or save as PDF' }).click()
  expect(await page.evaluate(() => (window as unknown as { printed: boolean }).printed)).toBe(true)
  await page.emulateMedia({ media: 'print' })
  await expect(page.locator('table.readings select').first()).toBeHidden()
  await expect(page.getByRole('button', { name: 'Load your results (CSV)' })).toBeHidden()
  await expect(first.nth(2).locator('.printonly')).toHaveText('Positive')
  await page.emulateMedia({ media: 'screen' })

  // A reload keeps it all.
  await page.reload()
  await expect(page.getByRole('button', { name: /^Label photos/ })).toContainText('0 to label')
  await page.getByRole('button', { name: /^Readings/ }).click()
  await expect(page.locator('table.readings.all tbody tr')).toHaveCount(40)
  await expect(page.locator('.tally dd')).toHaveText(['1', '1', '1', '1', '1'])
  await expect(page.locator('table.diffs tbody tr').first()).toHaveClass('missed')

  // A photo opened from the table can be labelled again; its reading leaves the table until then.
  await page.getByRole('button', { name: 'IMG_3.png', exact: true }).first().click()
  await expect(page.locator('.panel .file')).toHaveText('IMG_3.png')
  await expect(page.locator('.panel .calls')).toContainText('wrong way round')
  await page.getByRole('button', { name: 'Label this photo again' }).click()
  await expect(heading(page)).toHaveText('10 tubes')
  await page.keyboard.press('Enter')
  // The last photo labelled was in two rows: nothing offered here.
  await expect(page.locator('.offer')).toHaveCount(0)
  await labelByHand(page, c)
  await page.getByRole('button', { name: /^Readings/ }).click()
  await expect(rowsFor(page, 'IMG_3.png').first().locator('td.run strong')).toHaveText('Valid run')
  await expect(page.getByText('4 valid runs, 0 invalid runs. 32 samples.')).toBeVisible()

  // blob: and data: are the page's own photos and pictures, never sent anywhere.
  expect(requests.filter((u) => /^https?:/.test(u) && new URL(u).origin !== new URL(page.url()).origin)).toEqual([])
  expect(errors).toEqual([])
})

test("photos and a folder picked from disk: a file that isn't a photo is left out, one that won't open says so, a short run reads its samples, and Stop holds the rest", async ({ page }, testInfo) => {
  test.slow()
  await page.goto('/bulk.html')
  await expect(page.getByRole('heading', { name: 'Drop photos or a folder of photos here' })).toBeVisible()
  const short = photo('short.png', 4, 'row', 6)
  const broken = { name: 'broken.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('not really a photo') }
  const notes = { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('a note') }
  await page.locator('input[type=file][multiple]').first().setInputFiles([short, broken, notes])
  await expect(page.getByText("Added 2 photos. 1 file that isn't a photo left out.")).toBeVisible()
  await expect(page.locator('.queue li').filter({ hasText: 'broken.jpg' })).toContainText("Couldn't open")

  // Six samples: the page says so, and reads them.
  await onShow(page, short)
  await expect(page.getByText('A full kit has 8 samples. This photo will be read as 6 samples.')).toBeVisible()
  await page.keyboard.press('Enter')
  await expect(page.getByText('Click the tubes in the order on the paper: +, −, then 1 to 6.')).toBeVisible()
  await labelByHand(page, short)

  // A folder: its photos keep their place in it. Stop holds those not yet opened, Go on opens them.
  const dir = testInfo.outputPath('rack')
  const { mkdirSync, writeFileSync } = await import('node:fs')
  mkdirSync(`${dir}/day 2`, { recursive: true })
  for (let k = 0; k < 6; k++) writeFileSync(`${dir}/day 2/run_${k + 1}.png`, photo('', 10 + k).buffer)
  await page.locator('input[type=file]:not([multiple])').first().setInputFiles(dir)
  await expect(page.getByText('Added 6 photos.')).toBeVisible()
  await page.getByRole('button', { name: 'Stop' }).click()
  await expect(page.getByRole('button', { name: 'Go on' })).toBeVisible()
  await expect(page.locator('.queue li').filter({ hasText: 'Waiting to open' }).first()).toBeVisible()
  const waiting = await page.locator('.queue li').filter({ hasText: 'Waiting to open' }).count()
  expect(waiting).toBeGreaterThan(0)
  await page.getByRole('button', { name: 'Go on' }).click()
  await expect(page.locator('.queue li').filter({ hasText: 'To label' })).toHaveCount(6)
  await expect(page.locator('.queue .name').last()).toHaveAttribute('title', 'rack/day 2/run_6.png')

  // Read already: the table has the short run's eight rows.
  await page.getByRole('button', { name: /^Readings/ }).click()
  await expect(rowsFor(page, 'short.png').locator('td.tube')).toHaveText(LABELS.slice(0, 8))
  await expect(page.getByText(/2 photos still being opened|6 photos still to label/)).toBeVisible()
  await expect(page.getByText(/1 photo that couldn't be opened \(broken\.jpg\)/)).toBeVisible()
})
