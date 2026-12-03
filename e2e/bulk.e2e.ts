import { readFileSync, writeFileSync } from 'node:fs'
import { expect, test, type Page } from '@playwright/test'
import { PNG } from 'pngjs'
import { makeRun, photograph, type Layout } from '../src/lib/synth'

// The bulk reader (bulk.html) on a laptop: photos dropped or picked, labelled, read, compared with a lab's own
// results, exported, and kept through a reload. Synthetic photos only, made here as the field app's tests make them.

test.use({ viewport: { width: 1440, height: 900 }, isMobile: false, hasTouch: false, deviceScaleFactor: 1 })

type Pt = [number, number]
const LABELS = ['+', '−', '1', '2', '3', '4', '5', '6', '7', '8']

interface Shape {
  layout?: Layout
  /** The rack from left to right (two rows: the top row first): its labels, + and − and samples 1 up. Tubes past it are covered with paper. */
  rack?: string[]
  /** The same rack turned round on the bench: the tubes in reverse order along the same places. */
  turned?: boolean
  /** The samples made yellow; every other sample pink. */
  yellow?: string[]
}

/** A synthetic run as a PNG file; `tubes` are the liquid centres in label order (+, −, 1 up). */
function photo(name: string, seed: number, { layout = 'row', rack = LABELS, turned = false, yellow }: Shape = {}) {
  const spec = makeRun(seed)
  const byLabel = new Map(LABELS.map((l, i) => [l, spec.tubes[i]]))
  if (yellow) for (const l of LABELS.slice(2)) Object.assign(byLabel.get(l)!, yellow.includes(l) ? { truth: 'pos', kind: 'yellow', t: 0.95 } : { truth: 'neg', kind: 'clear-neg', t: 0.03 })
  const places = [...(turned ? [...rack].reverse() : rack), ...LABELS.filter((l) => !rack.includes(l))]
  spec.tubes = places.map((l) => byLabel.get(l)!)
  const { img, tubes: at } = photograph(spec, layout)
  if (rack.length < LABELS.length) {
    const px = new Uint32Array(img.data.buffer)
    const x0 = Math.floor((at[rack.length - 1][0] + at[rack.length][0]) / 2)
    for (let y = 0; y < img.height; y++) for (let x = x0; x < img.width; x++) px[y * img.width + x] = px[0]
  }
  const png = new PNG({ width: img.width, height: img.height })
  png.data = Buffer.from(img.data.buffer)
  const tubes = LABELS.slice(0, rack.length).map((l) => at[places.indexOf(l)])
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
  await expect(page.locator('.shot svg')).toBeVisible()
}
/** The build the server serves, as the page's CSV names it. */
const servedBuild = async (page: Page) => ((await (await page.request.get('/app-version.json')).json()) as { build: string }).build
const READER_VERSION = readFileSync(new URL('../src/app/run.ts', import.meta.url), 'utf8').match(/READER_VERSION = '([^']+)'/)![1]
/** Labels photo `p` tube by tube, in `order` (label order by default), after `done` labels already given, and reads it. */
async function labelByHand(page: Page, p: Photo, order = p.tubes.map((_, i) => i), done = 0) {
  for (const [k, i] of order.entries()) {
    await clickPhoto(page, p, p.tubes[i])
    await expect(heading(page)).toHaveText(`${done + k + 1} of ${p.tubes.length} labelled`)
  }
  await page.keyboard.press('Enter')
}
/** The labels drawn on the photo, each with the tube of `p` nearest its ring, in label order. */
async function drawnLabels(page: Page, p: Photo) {
  const width = Number((await page.locator('.shot svg').getAttribute('viewBox'))!.split(' ')[2])
  const rings = await page.locator('.shot svg g.ring').evaluateAll((gs) =>
    gs.map((g) => [Number(g.querySelector('ellipse')?.getAttribute('cx')), Number(g.querySelector('ellipse')?.getAttribute('cy')), g.querySelector('text')?.textContent] as const),
  )
  const k = width / p.size[0]
  return rings.map(([x, y, label]) => {
    const d = p.tubes.map(([tx, ty]) => Math.hypot(tx * k - x, ty * k - y))
    return [d.indexOf(Math.min(...d)), label] as [number, string]
  }).sort((x, y) => x[0] - y[0])
}
/** The table's rows for one photo: tube, picture, call, why, your result, comparison. */
const rowsFor = (page: Page, name: string) =>
  page
    .locator('table.readings.all tbody')
    .filter({ has: page.getByRole('button', { name, exact: true }) })
    .locator('tr')

test('photos dropped on the page are labelled, their samples filled in from the last photo after + and −, read, compared with a results file, exported and kept through a reload', async ({ page }) => {
  test.slow()
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  // Nothing leaves the page: every request, to its own site too, only fetches, with no body, and names no photo or result.
  const requests: { method: string; url: string; body: Buffer | null }[] = []
  page.on('request', (r) => requests.push({ method: r.method(), url: r.url(), body: r.postDataBuffer() }))
  const sockets: string[] = []
  page.on('websocket', (w) => sockets.push(w.url()))
  await page.goto('/bulk.html')
  await expect(page.getByText('Your photos stay on this computer. Nothing is uploaded or sent anywhere.')).toBeVisible()

  const a = photo('IMG_1.png', 0)
  const b = photo('IMG_2.png', 1)
  const c = photo('IMG_3.png', 2)
  const e = photo('IMG_2b.png', 1, { turned: true })
  const d = photo('IMG_10.png', 0, { layout: '2x5' })
  await drop(page, [d, c, a, e, b])
  await expect(page.getByText('Added 5 photos.')).toBeVisible()
  // In name order, numbers as numbers.
  await expect(page.locator('.queue .name')).toHaveText(['IMG_1.png', 'IMG_2.png', 'IMG_2b.png', 'IMG_3.png', 'IMG_10.png'])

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

  // The second photo has the same layout. Once + and − are clicked, the samples are filled in from the last
  // photo, drawn on this one, and Enter reads it as it reads any photo labelled in full.
  await onShow(page, b)
  await page.keyboard.press('Enter')
  await clickPhoto(page, b, b.tubes[0])
  await expect(page.locator('.filled')).toHaveCount(0)
  await clickPhoto(page, b, b.tubes[1])
  await expect(heading(page)).toHaveText('10 of 10 labelled')
  await expect(page.locator('.filled')).toHaveText(/^Samples 1 to 8 filled in as on IMG_1\.png\. Check them\./)
  expect(await drawnLabels(page, b)).toEqual(b.tubes.map((_, i) => [i, LABELS[i]]))
  // A click on a tube now changes nothing, and says how to change the labels.
  await clickPhoto(page, b, b.tubes[4])
  await expect(page.locator('.miss')).toHaveText('To change a label, press Clear and label by hand.')
  expect(await drawnLabels(page, b)).toEqual(b.tubes.map((_, i) => [i, LABELS[i]]))
  await page.keyboard.press('Enter')

  // The third is the same rack turned round: + at the other end, and its samples filled in turned round.
  await onShow(page, e)
  await page.keyboard.press('Enter')
  await clickPhoto(page, e, e.tubes[0])
  await clickPhoto(page, e, e.tubes[1])
  await expect(page.locator('.filled')).toHaveText(/^Samples 1 to 8 filled in as on IMG_2\.png, turned round\./)
  expect(await drawnLabels(page, e)).toEqual(e.tubes.map((_, i) => [i, LABELS[i]]))
  await page.getByRole('button', { name: /Read this photo/ }).click()

  // The fourth photo: + and − clicked where neither way round of the last photo has them (here the wrong
  // way round), so the samples are clicked by hand, and the reader refuses the run.
  await onShow(page, c)
  await page.keyboard.press('Enter')
  await clickPhoto(page, c, c.tubes[1])
  await clickPhoto(page, c, c.tubes[0])
  await expect(page.locator('.filled')).toHaveCount(0)
  await expect(page.getByText("Samples not filled in: + and − aren't where the last photo had them, as it was or turned round.")).toBeVisible()
  await labelByHand(page, c, [2, 3, 4, 5, 6, 7, 8, 9], 2)

  // The fifth sits in two rows: nothing is filled in, and the page says why.
  await onShow(page, d)
  await page.keyboard.press('Enter')
  await clickPhoto(page, d, d.tubes[0])
  await clickPhoto(page, d, d.tubes[1])
  await expect(page.getByText('Samples not filled in: the tubes sit differently from the last photo.')).toBeVisible()
  await labelByHand(page, d, [2, 3, 4, 5, 6, 7, 8, 9], 2)
  await expect(page.getByText('Every photo is labelled.')).toBeVisible()

  // The table: one row per tube, photo by photo, each with its tube's picture.
  await page.getByRole('button', { name: /^Readings/ }).click()
  await expect(page.getByRole('heading', { name: '5 photos read' })).toBeVisible()
  // Held counts every held sample of a valid run, with a result of the lab's or not.
  const heldInValid = await page.locator('table.readings.all tbody:not(.failed) td.call.held').count()
  expect(heldInValid).toBeGreaterThan(0)
  await expect(page.locator('.summary .lead')).toHaveText(`4 valid runs, 1 invalid run. 40 samples, ${heldInValid} of them held for a person to read.`)
  await expect(page.locator('table.readings.all tbody tr')).toHaveCount(50)
  await expect(page.locator('table.readings.all thead th')).toHaveText(['Photo', 'Run', 'Gap between controls', 'Tube', 'Picture', "Reader's call", 'Why', 'Your result', 'Comparison'])
  const first = rowsFor(page, 'IMG_1.png')
  await expect(first.locator('td.tube')).toHaveText(LABELS)
  await expect(first.locator('td.call')).toHaveText(['Positive', 'Negative', 'Negative', 'Positive', 'Negative', 'Held', 'Positive', 'Negative', 'Negative', 'Negative'])
  await expect(first.first().locator('td.run strong')).toHaveText('Valid run')
  await expect(first.first()).toContainText(/\d+°/)
  // One number per tube, the reader's own, beside its call.
  await expect(first.nth(5).locator('td.why')).toHaveText(/^Between the controls \(\d+%\)\. Read by eye\.$/)
  await expect(first.nth(3).locator('td.why')).toHaveText(/^\d+% like the positive control\.$/)
  await expect(first.nth(2).locator('td.why')).toHaveText(/^\d+% like the negative control\.$/)
  // The photo's name spans its ten rows, as the run and gap do.
  const spans = await first.first().evaluate((tr: HTMLTableRowElement) => [...tr.cells].slice(0, 3).map((c) => Math.round(c.getBoundingClientRect().height)))
  expect(new Set(spans).size).toBe(1)
  await expect(first.nth(0).locator('td.why')).toHaveText('Positive control. Sets the yellow end of the scale.')
  for (const img of await page.locator('table.readings.all img').all()) await expect(img).toHaveAttribute('src', /^data:image\/jpeg;base64,/)
  await expect.poll(() => first.first().locator('img').evaluate((e: HTMLImageElement) => e.naturalWidth)).toBeGreaterThan(0)
  const second = rowsFor(page, 'IMG_2.png')
  await expect(second.first()).toContainText('Labels: Samples as on the last photo, + and − clicked.')
  const turned = rowsFor(page, 'IMG_2b.png')
  await expect(turned.first()).toContainText('Labels: Samples as on the last photo turned round, + and − clicked.')
  await expect(turned.first().locator('td.run strong')).toHaveText('Valid run')
  const bad = rowsFor(page, 'IMG_3.png')
  await expect(bad.first().locator('td.run')).toContainText('Invalid run')
  await expect(bad.first().locator('td.run')).toContainText('wrong way round')
  await expect(bad.locator('td.call')).toHaveText(['Positive', 'Negative', ...Array(8).fill('Held')])

  // Their results: one of their positives the reader called Negative, one of their negatives it called
  // Positive, a held tube, an agreement, a tube in the invalid run, a control (never compared), a photo
  // that isn't here, two lines that can't be used, a tube given two results, and a name with no extension.
  const csv = [
    'photo,tube,Lab result',
    'IMG_2.png,+,Positive',
    'IMG_1.png,2,Negative',
    'IMG_1.png,4,Positive',
    'IMG_1.PNG,3,Negative',
    'IMG_1,S1,Positive',
    'IMG_3.png,3,Positive',
    'IMG_1.png,9,Positive',
    'IMG_9.png,2,Negative',
    'IMG_1.png,3,maybe',
    'IMG_2.png,5,Positive',
    'IMG_2.png,5,Negative',
  ].join('\r\n')
  await page.locator('input[accept*=".csv"]').setInputFiles({ name: 'ours.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) })
  // The import report: every line, by what became of it.
  const report = page.getByRole('status', { name: 'Import report' })
  await expect(report.getByRole('heading')).toHaveText('Your results: 11 lines loaded from ours.csv')
  await expect(report.locator('> ul > li > strong')).toHaveText([
    'Conflict, not used: 2',
    'Matches no photo: 1',
    "Line can't be read: 2",
    'A control, not compared: 1',
    'Compared: 4',
    'Compared, matched without its folder or extension: 1',
  ])
  // A line matched by name is normal: in the colour of those compared, a count with no list.
  const byName = report.locator('> ul > li').last()
  await expect(byName).not.toHaveClass('warn')
  const ink = (li: typeof byName) => li.locator('> strong').evaluate((e) => getComputedStyle(e).color)
  expect(await ink(byName)).toBe(await ink(report.locator('> ul > li').nth(4)))
  expect(await ink(byName)).not.toBe(await ink(report.locator('> ul > li').first()))
  await expect(byName.locator('li')).toHaveCount(0)
  await expect(report.locator('> ul > li').nth(3).locator('li')).toHaveCount(0) // a control's line, counted too
  await expect(report).toContainText('line 11: IMG_2.png, 5, Positive. 2 lines give this tube different results (lines 11, 12). None is used.')
  await expect(report).toContainText('line 9: IMG_9.png, 2, Negative. No photo here has this name.')
  await expect(report).toContainText(`line 8: IMG_1.png, 9, Positive. "9" isn't a tube: +, −, or 1 to 8.`)
  const reported = page.waitForEvent('download')
  await report.getByRole('button', { name: 'Download the import report (CSV)' }).click()
  const reportText = readFileSync((await (await reported).path())!, 'utf8')
  expect(reportText.slice(1).trimEnd().split('\r\n')).toHaveLength(12)
  expect(reportText).toContain('ours.csv,12,IMG_2.png,5,Negative,"Conflict, not used","2 lines give this tube different results (lines 11, 12). None is used.",IMG_2.png\r\n')
  await expect(rowsFor(page, 'IMG_2.png').nth(6).locator('td.verdict')).toHaveText('Your results differ: see the import report')
  const tally = page.locator('.tally dd')
  await expect(tally).toHaveText(['1', '1', '1', '1', '1'])
  // The differences first, their positive called Negative at the very top.
  await expect(page.getByRole('heading', { name: 'Check these first: 2 differences, 1 of them your positive called Negative' })).toBeVisible()
  const diffs = page.locator('table.diffs tbody tr')
  await expect(diffs).toHaveCount(2)
  await expect(diffs.nth(0)).toHaveClass('missed')
  await expect(diffs.nth(0)).toContainText('IMG_1.png')
  await expect(diffs.nth(0).locator('td.tube')).toHaveText('1')
  await expect(diffs.nth(0).locator('td.why')).toHaveText(/^\d+% like the negative control\.$/)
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
  expect(head).toBe('File,Tube,Reader call,Why,Gap between controls (degrees),Run,Run notes,Your result,Comparison,Labels given,Reader version,Build,Browser')
  expect(lines).toHaveLength(50)
  expect(lines[0]).toMatch(/^IMG_1\.png,POS,Positive,Positive control\. Sets the yellow end of the scale\.,\d+(\.\d)?,Valid run,/)
  // Each row names what read its photo: the reader version, the build served, and the browser.
  const browser = page.context().browser()!.browserType().name() === 'chromium' ? 'Chrome' : 'Safari'
  expect(lines[2]).toMatch(/^IMG_1\.png,1,Negative,\d+% like the negative control\.,[\d.]+,Valid run,[^,]*,Positive,"Their positive, called Negative",Tube by tube,/)
  const by = lines[2].split(',').slice(-3)
  expect(by.slice(0, 2)).toEqual([READER_VERSION, await servedBuild(page)])
  expect(by[2]).toMatch(new RegExp(`^(Headless )?${browser} \\d`))
  expect(lines[5]).toMatch(/^IMG_1\.png,4,Held,Between the controls \(\d+%\)\. Read by eye\.,/)
  expect(lines[10]).toContain(',"Samples as on the last photo, + and − clicked",')
  expect(lines[20]).toContain(',"Samples as on the last photo turned round, + and − clicked",')
  expect(lines[30]).toContain('Invalid run')

  // That table can't be loaded back as results, nor can a file with a quote left open; neither changes a thing.
  const results = page.locator('input[accept*=".csv"]')
  await results.setInputFiles({ name: 'readings.csv', mimeType: 'text/csv', buffer: Buffer.from(text) })
  await expect(page.getByRole('alert')).toHaveText(/^Not loaded: readings\.csv is a table downloaded from this page \(it has a "Reader call" column\)\./)
  await results.setInputFiles({ name: 'broken.csv', mimeType: 'text/csv', buffer: Buffer.from('File,Tube,Result,Notes\nIMG_1.png,1,Negative,"left open\nIMG_1.png,2,Positive,\n') })
  await expect(page.getByRole('alert')).toHaveText(/^Not loaded: broken\.csv, line 2, has a quote that is never closed\./)
  await expect(report.getByRole('heading')).toHaveText('Your results: 11 lines loaded from ours.csv')
  await expect(tally).toHaveText(['1', '1', '1', '1', '1'])

  // Printing: every control is left off the page, each result shows as a word, and the import report is there
  // with every line that wasn't used, but the controls', which are counted.
  await page.evaluate(() => (window.print = () => void ((window as unknown as { printed: boolean }).printed = true)))
  await page.getByRole('button', { name: 'Print, or save as PDF' }).click()
  expect(await page.evaluate(() => (window as unknown as { printed: boolean }).printed)).toBe(true)
  await page.emulateMedia({ media: 'print' })
  await expect(page.locator('table.readings select').first()).toBeHidden()
  await expect(page.getByRole('button', { name: 'Load your results (CSV)' })).toBeHidden()
  await expect(page.getByRole('button', { name: 'Download the import report (CSV)' })).toBeHidden()
  await expect(first.nth(2).locator('.printonly')).toHaveText('Positive')
  await expect(report.getByRole('heading')).toBeVisible()
  await expect(report.locator('> ul > li > strong').first()).toHaveText('Conflict, not used: 2')
  const unused = report.locator('ul ul li')
  await expect(unused).toHaveCount(6) // the line matched by name is now replaced by the result picked; the control's is counted only
  for (const li of await unused.all()) await expect(li).toBeVisible()
  await expect(unused.filter({ hasText: 'IMG_9.png' })).toContainText('No photo here has this name.')
  await page.emulateMedia({ media: 'screen' })

  // A reload keeps it all.
  await page.reload()
  await expect(page.getByRole('button', { name: /^Label photos/ })).toContainText('0 to label')
  await page.getByRole('button', { name: /^Readings/ }).click()
  await expect(page.locator('table.readings.all tbody tr')).toHaveCount(50)
  await expect(page.locator('.tally dd')).toHaveText(['1', '1', '1', '1', '1'])
  await expect(page.getByRole('status', { name: 'Import report' }).getByRole('heading')).toHaveText('Your results: 11 lines loaded from ours.csv')
  await expect(page.locator('table.diffs tbody tr').first()).toHaveClass('missed')

  // A photo opened from the table can be labelled again; its reading leaves the table until then.
  await page.getByRole('button', { name: 'IMG_3.png', exact: true }).first().click()
  await expect(page.locator('.panel .file')).toHaveText('IMG_3.png')
  await expect(page.locator('.panel .calls')).toContainText('wrong way round')
  await page.getByRole('button', { name: 'Label this photo again' }).click()
  await expect(heading(page)).toHaveText('10 tubes')
  await page.keyboard.press('Enter')
  // The last photo labelled was in two rows: nothing is filled in here.
  await labelByHand(page, c)
  await page.getByRole('button', { name: /^Readings/ }).click()
  await expect(rowsFor(page, 'IMG_3.png').first().locator('td.run strong')).toHaveText('Valid run')
  await expect(page.locator('.summary .lead')).toHaveText(/^5 valid runs, 0 invalid runs\. 40 samples, \d+ of them held for a person to read\.$/)

  // blob: and data: are the page's own photos and pictures, never sent anywhere. Every other request only
  // fetches the page's own files: no body, and nothing of a photo's name or a result in its address.
  const sent = requests.filter((r) => /^https?:/.test(r.url))
  expect(sent.length).toBeGreaterThan(0)
  for (const r of sent) {
    expect(r.method, r.url).toBe('GET')
    expect(r.body, r.url).toBeNull()
    expect(decodeURIComponent(r.url), r.url).not.toMatch(/IMG_|ours|Positive|Negative|readings|broken/i)
  }
  expect(sockets).toEqual([])
  expect(errors).toEqual([])
})

test("photos and a folder picked from disk: a file that isn't a photo is left out, one that won't open says so, a short run reads its samples, and Stop holds the rest", async ({ page }, testInfo) => {
  test.slow()
  await page.goto('/bulk.html')
  await expect(page.getByRole('heading', { name: 'Drop photos or a folder of photos here' })).toBeVisible()
  const short = photo('short.png', 4, { rack: LABELS.slice(0, 8) })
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

  // A result for a tube the run doesn't have is in the import report, not lost.
  await page.locator('input[accept*=".csv"]').setInputFiles({ name: 'short.csv', mimeType: 'text/csv', buffer: Buffer.from('File,Tube,Your result\nshort.png,8,Positive\nshort.png,6,Negative\n') })
  const report = page.getByRole('status', { name: 'Import report' })
  await expect(report.locator('> ul > li > strong')).toHaveText(['No such tube in that run: 1', 'Compared: 1'])
  await expect(report).toContainText("line 2: short.png, 8, Positive. That photo's run has 6 samples.")
  // A file without the headings is refused, and says why.
  await page.locator('input[accept*=".csv"]').setInputFiles({ name: 'bare.csv', mimeType: 'text/csv', buffer: Buffer.from('short.png,1,Positive\n') })
  await expect(page.getByText('Not loaded: The first line of bare.csv must name its columns: File, Tube and Result.')).toBeVisible()
})

test('nothing on a photo can be done before it is on the screen', async ({ page }) => {
  // The kept photos are read from storage only when the test lets them.
  await page.addInitScript(() => {
    const w = window as unknown as { hold: boolean; held: (() => void)[] }
    ;[w.hold, w.held] = [false, []]
    const get = IDBObjectStore.prototype.get
    IDBObjectStore.prototype.get = function (this: IDBObjectStore, key: IDBValidKey | IDBKeyRange) {
      const req = get.call(this, key)
      if (w.hold && this.name === 'photos') {
        let on: ((e: Event) => void) | null = null
        Object.defineProperty(req, 'onsuccess', { set: (f) => (on = f), get: () => on })
        req.addEventListener('success', (e) => w.held.push(() => on?.call(req, e)))
      }
      return req
    }
  })
  await page.goto('/bulk.html')
  const [a, b] = [photo('IMG_1.png', 0), photo('IMG_2.png', 1)]
  await page.locator('input[type=file][multiple]').first().setInputFiles([a, b])
  await onShow(page, a)
  await page.keyboard.press('Enter')
  await page.evaluate(() => ((window as unknown as { hold: boolean }).hold = true))
  await labelByHand(page, a)

  // IMG_2 on show, its photo not yet out of storage: Enter, then again after a pause, does nothing.
  await expect(page.locator('.panel .file')).toHaveText('IMG_2.png')
  await expect(page.locator('.stage')).toHaveText('Opening…')
  await page.keyboard.press('Enter')
  await page.waitForTimeout(800)
  await page.keyboard.press('Enter')
  await page.keyboard.press('Enter')
  await expect(heading(page)).toHaveText('10 tubes')
  await expect(page.getByRole('button', { name: /Rings are right/ })).toBeDisabled()
  await expect(page.locator('.queue li').filter({ hasText: 'IMG_2.png' })).toContainText('To label')

  // The photo on the screen: + and − pressed from the keyboard (a ring is a button), the samples are filled in,
  // and only then does Enter read it.
  await page.evaluate(() => (window as unknown as { held: (() => void)[] }).held.forEach((f) => f()))
  await onShow(page, b)
  await page.keyboard.press('Enter')
  await page.keyboard.press('Enter')
  await expect(heading(page)).toHaveText('0 of 10 labelled')
  const ring = async (k: number) => {
    const at = await page.locator('.shot svg g.ring ellipse').evaluateAll((es) => es.map((e) => Number(e.getAttribute('cx'))))
    const width = Number((await page.locator('.shot svg').getAttribute('viewBox'))!.split(' ')[2])
    const x = (b.tubes[k][0] * width) / b.size[0]
    return at.indexOf(at.reduce((m, c) => (Math.abs(c - x) < Math.abs(m - x) ? c : m)))
  }
  await page.getByRole('button', { name: `Ring ${(await ring(0)) + 1}: press to label +` }).press('Enter')
  await page.getByRole('button', { name: `Ring ${(await ring(1)) + 1}: press to label −` }).press('Enter')
  await expect(heading(page)).toHaveText('10 of 10 labelled')
  await page.getByRole('button', { name: /Read this photo/ }).press('Enter')
  await expect(page.locator('.queue li').filter({ hasText: 'IMG_2.png' })).not.toContainText('To label')
})

test("the samples are filled in from the last photo only where + and − fit it exactly one way round: a rack turned round, controls at the ends, side by side in the middle, two rows, a control in the middle", async ({ page }) => {
  test.slow()
  // The review's rack: + in the middle, so it sits in the same place turned round or not; only − tells them apart.
  const seven = { rack: ['1', '2', '−', '+', '3', '4', '5'], yellow: ['2', '5'] }
  const cases: [string, Shape][] = [
    ['seven', seven],
    ['ends', {}],
    ['middle', { rack: ['1', '2', '3', '+', '−', '4', '5', '6', '7', '8'] }],
    ['rows', { layout: '2x5' }],
    ['odd', { rack: ['−', '1', '2', '3', '+', '4', '5', '6', '7'] }],
  ]
  // Each rack upright, then turned round; the review's rack upright again after that.
  const photos = cases.flatMap(([name, shape], k) => [
    photo(`${k}${name}_a.png`, 20 + k, shape),
    photo(`${k}${name}_b.png`, 30 + k, { ...shape, turned: true }),
    ...(name === 'seven' ? [photo(`${k}${name}_c.png`, 42, shape)] : []),
  ])
  await page.goto('/bulk.html')
  await page.locator('input[type=file][multiple]').first().setInputFiles(photos)
  const controls = async (p: Photo) => {
    await onShow(page, p)
    await page.keyboard.press('Enter')
    await clickPhoto(page, p, p.tubes[0])
    await clickPhoto(page, p, p.tubes[1])
  }
  const truth = (p: Photo) => p.tubes.map((_, i) => [i, LABELS[i]])
  const filled = async (p: Photo, from: string, turned: boolean) => {
    await controls(p)
    await expect(page.locator('.filled')).toHaveText(new RegExp(`^Samples 1 to ${p.tubes.length - 2} filled in as on ${from.replace('.', '\\.')}${turned ? ', turned round' : ''}\\.`))
    expect(await drawnLabels(page, p)).toEqual(truth(p))
  }
  const byHand = async (p: Photo, why: string) => {
    await controls(p)
    await expect(page.locator('.panel')).toContainText(`Samples not filled in: ${why}`)
    await labelByHand(page, p, p.tubes.map((_, i) => i).slice(2), 2)
  }
  const [s7a, s7b, s7c, ea, eb, ma, mb, ra, rb, oa, ob] = photos
  const first = await page.locator('.queue .name').first().textContent()
  expect(first).toBe(s7a.name)

  // The review's rack: labelled by hand, then turned round (+ where it was, − on its other side), then upright.
  await controls(s7a)
  await expect(page.locator('.filled')).toHaveCount(0)
  await labelByHand(page, s7a, [2, 3, 4, 5, 6], 2)
  await filled(s7b, s7a.name, true)
  await page.keyboard.press('Enter')
  await filled(s7c, s7b.name, true)
  await page.keyboard.press('Enter')
  // Controls at the ends, ten tubes: a different count, so by hand; then turned round, filled in. Clear and
  // label by hand takes the samples off and leaves + and −.
  await byHand(ea, 'this photo has 10 rings and the last one had 7.')
  await filled(eb, ea.name, true)
  await page.getByRole('button', { name: 'Clear and label by hand' }).click()
  await expect(heading(page)).toHaveText('2 of 10 labelled')
  await expect(page.locator('.filled')).toHaveCount(0)
  await labelByHand(page, eb, [2, 3, 4, 5, 6, 7, 8, 9], 2)
  // Controls side by side in the middle: the same places as the last rack, but + and − not where it had them.
  await byHand(ma, "+ and − aren't where the last photo had them, as it was or turned round.")
  await filled(mb, ma.name, true)
  await page.keyboard.press('Enter')
  // Two rows of five, and a row of nine with + in the middle.
  await byHand(ra, 'the tubes sit differently from the last photo.')
  await filled(rb, ra.name, true)
  await page.keyboard.press('Enter')
  await byHand(oa, 'this photo has 9 rings and the last one had 10.')
  await filled(ob, oa.name, true)
  await page.keyboard.press('Enter')
  await expect(page.getByText('Every photo is labelled.')).toBeVisible()

  // The review's samples 2 and 5 are yellow: read Positive on every photo of that rack, whichever way round.
  await page.getByRole('button', { name: /^Readings/ }).click()
  await expect(page.getByRole('heading', { name: '11 photos read' })).toBeVisible()
  for (const p of [s7a, s7b, s7c]) {
    const rows = rowsFor(page, p.name)
    await expect(rows.first().locator('td.run strong')).toHaveText('Valid run')
    await expect(rows.locator('td.call')).toHaveText(['Positive', 'Negative', 'Negative', 'Positive', 'Negative', 'Negative', 'Positive'])
  }
  await expect(rowsFor(page, eb.name).first()).not.toContainText('Labels:')
})

test('the file pickers open from the keyboard', async ({ page }) => {
  await page.goto('/bulk.html')
  const opens = async (name: string, folder: boolean) => {
    const chosen = page.waitForEvent('filechooser')
    await page.getByRole('button', { name, exact: true }).focus()
    await page.keyboard.press('Enter')
    const chooser = await chosen
    expect(chooser.isMultiple()).toBe(!folder)
    expect(await chooser.element().getAttribute('webkitdirectory')).toBe(folder ? '' : null)
    return chooser
  }
  await opens('Choose photos', false)
  await opens('Choose a folder', true)
  await (await opens('Choose photos', false)).setFiles([photo('IMG_1.png', 0)])
  await page.getByRole('button', { name: /^Readings/ }).click()
  const chosen = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: 'Load your results (CSV)' }).focus()
  await page.keyboard.press('Enter')
  expect(await (await chosen).element().getAttribute('accept')).toContain('.csv')
})

test('a second tab says the page is open elsewhere and does nothing; a browser without Web Locks is refused', async ({ page, context }) => {
  await page.goto('/bulk.html')
  await expect(page.getByRole('heading', { name: 'Drop photos or a folder of photos here' })).toBeVisible()
  const other = await context.newPage()
  await other.goto('/bulk.html')
  await expect(other.getByRole('alert')).toHaveText(/^The bulk reader is already open in another tab or window of this browser\./)
  await expect(other.getByRole('button')).toHaveCount(0)
  // The first tab goes on working; once it closes, a reload of the other starts.
  await page.locator('input[type=file][multiple]').first().setInputFiles([photo('IMG_1.png', 0)])
  await expect(page.getByText('Added 1 photo.')).toBeVisible()
  await page.close()
  // The browser lets go of a closed tab's lock a moment later, sooner or later by how busy it is.
  await expect(async () => {
    await other.reload()
    await expect(other.locator('.queue .name')).toHaveText(['IMG_1.png'], { timeout: 1000 })
  }).toPass({ timeout: 15_000 })

  // A tab that takes the lock by force (and lets it go) stops this one, which then saves nothing; a reload
  // of the other then works on what is stored.
  const thief = await context.newPage()
  await thief.goto('/bulk.html')
  await expect(thief.getByRole('alert')).toHaveText(/^The bulk reader is already open in another tab/)
  await thief.evaluate(() => navigator.locks.request('pathoscan-bulk', { steal: true }, () => {}))
  const stopped = other.getByRole('alert')
  await expect(stopped).toHaveText(/^Another tab took over the bulk reader\. This page has stopped, so nothing more is saved from it\./)
  await expect(stopped).toContainText('(The browser said: AbortError')
  await expect(other.getByRole('button')).toHaveText(['Reload the page'])
  await thief.reload()
  await expect(thief.locator('.queue .name')).toHaveText(['IMG_1.png'])
  await other.getByRole('button', { name: 'Reload the page' }).click()
  await expect(other.getByRole('alert')).toHaveText(/^The bulk reader is already open in another tab/)

  const old = await context.newPage()
  await old.addInitScript(() => Object.defineProperty(Navigator.prototype, 'locks', { get: () => undefined }))
  await old.goto('/bulk.html')
  await expect(old.getByRole('alert')).toHaveText(/^This browser can't make sure only one tab works on the bulk reader at a time/)
})

test("a write the browser refuses stops the page: it says what wasn't saved and why, takes nothing more, and a reload shows what is stored", async ({ page }) => {
  // Every write fails as a full disk would make it, while the test says so.
  await page.addInitScript(() => {
    const put = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (this: IDBObjectStore, ...args: Parameters<IDBObjectStore['put']>) {
      if ((window as unknown as { full?: boolean }).full) throw new DOMException('The quota has been exceeded.', 'QuotaExceededError')
      return put.apply(this, args)
    }
  })
  const full = (on: boolean) => page.evaluate((on) => ((window as unknown as { full?: boolean }).full = on), on)
  const stopped = page.getByRole('alert')
  const reload = async () => {
    await expect(page.getByRole('button')).toHaveText(['Reload the page'])
    await page.getByRole('button', { name: 'Reload the page' }).click()
    await expect(page.getByRole('button', { name: 'Reload the page' })).toHaveCount(0)
  }
  await page.goto('/bulk.html')
  const [a, b] = [photo('IMG_1.png', 0), photo('IMG_2.png', 1)]
  await page.locator('input[type=file][multiple]').first().setInputFiles([a])
  await onShow(page, a)

  // Labels that can't be saved: the page stops, says so with the browser's reason, and offers only a reload.
  await full(true)
  await page.keyboard.press('Enter')
  await labelByHand(page, a)
  await expect(stopped).toContainText("Couldn't save the labels of IMG_1.png, so the page has stopped: nothing more is saved until it is reloaded.")
  await expect(stopped).toContainText('(The browser said: QuotaExceededError: The quota has been exceeded.)')
  // The browser would take writes again; the page still takes nothing, and a reload shows what is stored.
  await full(false)
  await reload()
  await expect(page.locator('.queue li')).toHaveCount(1)
  await expect(page.locator('.queue li').first()).toContainText('To label')

  // Photos added that can't be saved: after a reload they aren't there, and can be added again.
  await full(true)
  await page.locator('input[type=file][multiple]').first().setInputFiles([b])
  await expect(stopped).toContainText("Couldn't save the photos added, so the page has stopped")
  await reload()
  await expect(page.locator('.queue .name')).toHaveText(['IMG_1.png'])
  await page.locator('input[type=file][multiple]').first().setInputFiles([b])
  await expect(page.getByText('Added 1 photo.')).toBeVisible()
  await expect(page.locator('.queue li').filter({ hasText: 'IMG_2.png' })).toContainText('To label')

  // Results that can't be saved: after a reload there are none.
  await page.getByRole('button', { name: /^Readings/ }).click()
  await full(true)
  await page.locator('input[accept*=".csv"]').setInputFiles({ name: 'ours.csv', mimeType: 'text/csv', buffer: Buffer.from('File,Tube,Result\nIMG_1.png,1,Positive\n') })
  await expect(stopped).toContainText("Couldn't save your results from ours.csv, so the page has stopped")
  await reload()
  await page.getByRole('button', { name: /^Readings/ }).click()
  await expect(page.getByRole('heading', { name: 'No photos read yet' })).toBeVisible()
  await expect(page.getByRole('status', { name: 'Import report' })).toHaveCount(0)
})

test("a kept copy the browser can't draw is never shown or labelled: its photo waits to be added again, and the rest stay", async ({ page }, testInfo) => {
  await page.goto('/bulk.html')
  const [a, b] = [photo('IMG_1.png', 0), photo('IMG_2.png', 1)]
  // Files on disk, so the photo added again is the same file as before, date and all.
  const [fileA, fileB] = [a, b].map((p) => {
    const at = testInfo.outputPath(p.name)
    writeFileSync(at, p.buffer)
    return at
  })
  const row = (name: string) => page.locator('.queue li').filter({ hasText: name })
  await page.locator('input[type=file][multiple]').first().setInputFiles([fileA, fileB])
  await onShow(page, a)
  await expect(row('IMG_2.png')).toContainText('To label')
  // IMG_1's kept copy is damaged in the browser's storage, as a disk fault would leave it.
  await page.evaluate(
    () =>
      new Promise<void>((ok, fail) => {
        const open = indexedDB.open('pathoscan-bulk-reader')
        open.onerror = () => fail(open.error)
        open.onsuccess = () => {
          const t = open.result.transaction('photos', 'readwrite')
          const store = t.objectStore('photos')
          const keys = store.getAllKeys()
          keys.onsuccess = () => store.put({ type: 'image/jpeg', bytes: new Uint8Array([1, 2, 3]).buffer }, keys.result.find((k) => String(k).startsWith('IMG_1.png'))!)
          t.oncomplete = () => (open.result.close(), ok())
          t.onerror = () => fail(t.error)
        }
      }),
  )
  await page.reload()

  // The damaged photo is never on show with a way to label it: the page says its copy is lost and moves to the next.
  await expect(row('IMG_1.png')).toContainText('Kept copy lost: add it again')
  await expect(page.locator('.alert.lost')).toContainText("1 photo's kept copy is missing from this browser's storage or can't be opened, with its labels and reading.")
  await onShow(page, b)
  await expect(row('IMG_2.png')).toContainText('To label')
  // Picked from the list, it shows why and nothing to click.
  await row('IMG_1.png').getByRole('button').click()
  await expect(page.locator('.stage .wait')).toContainText("This photo's kept copy is missing from the browser's storage or can't be opened")
  await expect(page.locator('.shot')).toHaveCount(0)
  await expect(page.getByRole('button', { name: /Rings are right/ })).toHaveCount(0)
  await page.keyboard.press('Enter')
  await expect(row('IMG_1.png')).toContainText('Kept copy lost: add it again')

  // Added again, it opens as any photo.
  await page.locator('input[type=file][multiple]').first().setInputFiles([fileA])
  await expect(page.locator('.queue li')).toHaveCount(2)
  await expect(row('IMG_1.png')).toContainText('To label')
  await expect(page.locator('.alert.lost')).toHaveCount(0)
  await row('IMG_1.png').getByRole('button').click()
  await onShow(page, a)
})

test('the rings step says what a click does and what to press; Undo says what it undoes and puts back a ring taken off; extra rings say how many and what to do', async ({ page }) => {
  await page.goto('/bulk.html')
  const a = photo('IMG_1.png', 0)
  await page.locator('input[type=file][multiple]').first().setInputFiles([a])
  await onShow(page, a)
  const note = page.locator('.panel .note').first()
  await expect(note).toHaveText('A click on a ring takes it off; a click on a tube with no ring adds one. When every tube has one ring, press Rings are right (Enter), then click + and −.')
  await expect(page.getByRole('button', { name: /^Undo/ })).toBeDisabled()
  // A click meant for + takes the ring off: the page says so, and Undo, named for what it does, puts it back.
  await clickPhoto(page, a, a.tubes[0])
  await expect(heading(page)).toHaveText('9 of 10 tubes')
  await expect(page.getByRole('status').filter({ hasText: 'A ring was taken off.' })).toHaveText('A ring was taken off. Undo (Backspace) puts it back.')
  await page.getByRole('button', { name: /^Undo: put the ring back/ }).click()
  await expect(heading(page)).toHaveText('10 tubes')
  await expect(page.getByText('A ring was taken off.')).toHaveCount(0)
  // Rings added off the tubes: the heading counts rings and says how many are too many, and the step what to do.
  for (const [fx, fy] of [[0.03, 0.05], [0.97, 0.05], [0.03, 0.95], [0.97, 0.95]]) await clickPhoto(page, a, [a.size[0] * fx, a.size[1] * fy])
  await expect(heading(page)).toHaveText('14 rings: 4 too many')
  await expect(note).toHaveText("A click on a ring takes it off; a click on a tube with no ring adds one. Too many rings: a run has at most 10 tubes. Click each ring that isn't on a tube to remove it.")
  await expect(page.getByRole('button', { name: /^Undo: take off the ring added/ })).toBeEnabled()
  await expect(page.getByRole('button', { name: /Rings are right/ })).toBeDisabled()
})

test('Enter goes on to the labels for a photo picked from the list, with no click on the photo first', async ({ page }) => {
  await page.goto('/bulk.html')
  const [a, b] = [photo('IMG_1.png', 0), photo('IMG_2.png', 1)]
  await page.locator('input[type=file][multiple]').first().setInputFiles([a, b])
  await onShow(page, a)
  const pick = (name: string) => page.locator('.queue li').filter({ hasText: name }).getByRole('button')
  await expect(pick('IMG_2.png')).toContainText('To label')
  // The photo on show, picked from the list.
  await pick('IMG_1.png').click()
  await page.keyboard.press('Enter')
  await expect(heading(page)).toHaveText('0 of 10 labelled')
  // Another photo picked from the list.
  await pick('IMG_2.png').click()
  await onShow(page, b)
  await page.keyboard.press('Enter')
  await expect(heading(page)).toHaveText('0 of 10 labelled')
})

test('photos named alike are shown whole in the list, so each can be told apart', async ({ page }) => {
  await page.goto('/bulk.html')
  const names = ['IMG_20250101_101010001.png', 'IMG_20250101_101010002.png', 'IMG_20250101_101010003 (1).png']
  await page.locator('input[type=file][multiple]').first().setInputFiles(names.map((name, k) => photo(name, k)))
  const shown = page.locator('.queue .name')
  await expect(shown).toHaveText(names)
  for (const name of await shown.all()) expect(await name.evaluate((e) => e.scrollWidth <= e.clientWidth && e.scrollHeight <= e.clientHeight), (await name.textContent()) ?? '').toBe(true)
  await expect(shown.first()).toHaveAttribute('title', names[0])
})

test('printed on Letter or A4, either way round, a held reason has room and no column heading runs into the next', async ({ page }) => {
  await page.goto('/bulk.html')
  const a = photo('IMG_1.png', 0)
  await page.locator('input[type=file][multiple]').first().setInputFiles([a])
  await onShow(page, a)
  await page.keyboard.press('Enter')
  await labelByHand(page, a)
  await page.getByRole('button', { name: /^Readings/ }).click()
  const held = rowsFor(page, 'IMG_1.png').nth(5).locator('td.why')
  await expect(held).toHaveText(/^Between the controls \(\d+%\)\. Read by eye\.$/)
  await page.emulateMedia({ media: 'print' })
  // The width each paper leaves inside half-inch margins, in CSS pixels (96 an inch).
  for (const [paper, inches] of [['Letter portrait', 7.5], ['Letter landscape', 10], ['A4 portrait', 7.27], ['A4 landscape', 10.69]] as const) {
    const width = Math.floor(inches * 96)
    await page.setViewportSize({ width, height: 1000 })
    // The reason in a few lines, never a word to a line.
    const lines = await held.evaluate((e) => {
      const r = document.createRange()
      r.selectNodeContents(e)
      return new Set([...r.getClientRects()].map((x) => Math.round(x.top))).size
    })
    expect(lines, paper).toBeLessThanOrEqual(3)
    // Every heading inside its own column, and the table inside the paper.
    for (const th of await page.locator('table.readings.all thead th').all()) expect(await th.evaluate((e) => e.scrollWidth <= e.clientWidth), `${paper}: ${await th.textContent()}`).toBe(true)
    expect(await page.locator('table.readings.all').evaluate((e) => e.getBoundingClientRect().right), paper).toBeLessThanOrEqual(width)
  }
  await page.emulateMedia({ media: 'screen' })
})
