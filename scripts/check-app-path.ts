// Runs real photos through the field app's own Photo-screen code, in Chromium, or with --webkit in WebKit (the
// engine Safari is built on) to compare the two: the camera file is re-encoded to the saved JPEG, the saved
// JPEG is decoded and ringed, hand-placed points stand in for the grower's taps
// (scripts/grower.ts: tapping off rings on no tube, tapping each tube with no ring of its own, then tapping
// every tube in label order, each tap one a finger can surely make, zoomed in where none at fit is; `zoomed`
// counts those taps), and the run is read. Each sample is also
// read from a ring added by a tap on its point, as if the finder had missed that tube.
// Each photo is also turned 180 degrees at full size, pixel for pixel with no re-encode, as if taken from
// the other side, and run again with the same taps at the turned points. Per label the calls should match:
// a borderline tube may go to held, but no tube may go from positive to negative or back.
//   npx tsx scripts/check-app-path.ts <manifest.json> [overlay-dir] [--webkit] > <out.json>
// The manifest is a list of photos:
//   [{ "id": "kit17", "photo": "path/to/camera.jpg", "order": ["+", "-", "1", ..., "8"],
//      "tubes": { "+": [x, y], "-": [x, y], "1": [x, y], ... } }]   // a point on each tube's liquid
// `order` names the tubes in the order of the app's labels: +, −, then samples 1 to 8, or fewer. Points are in
// the app's image frame: the photo upright as the browser shows it, longest side 1400.
// The JSON goes to standard output. Real photos are a lab's data: keep the manifest, overlays and output
// outside this repo.
import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { chromium, webkit } from '@playwright/test'
import { createServer } from 'vite'
import { LABELS, MIN_TUBES } from '../src/app/reader'

interface Entry {
  id: string
  photo: string
  order: string[]
  tubes: Record<string, [number, number]>
}

const [manifestPath, overlayDir] = process.argv.slice(2).filter((a) => a !== '--webkit')
if (!manifestPath) throw new Error('usage: check-app-path.ts <manifest.json> [overlay-dir] [--webkit] > <out.json>')
const entries: Entry[] = JSON.parse(readFileSync(manifestPath, 'utf8'))
for (const e of entries)
  if (e.order.length < MIN_TUBES || e.order.length > LABELS.length) throw new Error(`${e.id}: a run has ${MIN_TUBES} to ${LABELS.length} tubes, not ${e.order.length}`)

const server = await createServer({ root: resolve(import.meta.dirname, '..'), logLevel: 'error', server: { port: 5132, strictPort: false } })
await server.listen()
const browser = await (process.argv.includes('--webkit') ? webkit : chromium).launch()
try {
  const page = await browser.newPage()
  await page.addInitScript('globalThis.__name = (f) => f') // tsx names functions with a helper the page lacks
  await page.route('**/__check/photo/*', (route) => route.fulfill({ path: entries[Number(route.request().url().split('/').pop())].photo }))
  await page.goto(new URL('/app.html', server.resolvedUrls!.local[0]).href)

  const photos = []
  for (const [k, e] of entries.entries()) {
    const out = await page.evaluate(
      async ({ k, e, draw }) => {
        // The app's own modules, as Vite serves them to the page.
        const load = (path: string) => import(/* @vite-ignore */ path)
        const reader: typeof import('../src/app/reader') = await load('/src/app/reader.ts')
        const { encodePhoto }: typeof import('../src/app/camera') = await load('/src/app/camera.ts')
        const { loadImage }: typeof import('../src/lib/photo') = await load('/src/lib/photo.ts')
        const taps: typeof import('./grower') = await load('/scripts/grower.ts')
        const names = e.order
        const camera = await (await fetch(`/__check/photo/${k}`)).blob()

        // A canvas and its file, as both engines have them: WebKit here has no OffscreenCanvas.
        const canvas = (width: number, height: number) => Object.assign(document.createElement('canvas'), { width, height })
        const save = (c: HTMLCanvasElement, type: string, quality?: number) =>
          new Promise<Blob>((done, fail) => c.toBlob((b) => (b ? done(b) : fail(new Error(`Couldn't save a ${type}`))), type, quality))

        // The same scene from the other side: the camera's pixels at full size, upright as the app shows them, in
        // reverse order, which is a half turn, kept as a PNG so nothing is lost before the app's own encode.
        const el = new Image()
        el.src = URL.createObjectURL(camera)
        await el.decode()
        const c = canvas(el.naturalWidth, el.naturalHeight)
        const ctx = c.getContext('2d')!
        ctx.drawImage(el, 0, 0)
        URL.revokeObjectURL(el.src)
        const px = ctx.getImageData(0, 0, c.width, c.height)
        new Uint32Array(px.data.buffer).reverse()
        ctx.putImageData(px, 0, 0)
        const turned = await save(c, 'image/png')

        const run = async (file: Blob, flip: boolean) => {
          const img = await loadImage(await encodePhoto(file)) // the saved file, as the Photo screen reads it
          const pt = (n: string): [number, number] => {
            const [x, y] = e.tubes[n]
            return flip ? [img.width - 1 - x, img.height - 1 - y] : [x, y]
          }
          const pts = names.map(pt)
          const grower = taps.grower(reader, img.width)
          const found = reader.findRings(img)
          const fixed = grower.fixRings(found, pts)
          if ('error' in fixed) return { error: fixed.error, found: found.length, removed: fixed.removed, added: fixed.added, zoomed: grower.zoomed }
          const { tubes, removed, added } = fixed
          // Labelled and read as Continue reads them: the rings in label order, the roles from that order.
          const labelled = (ts: typeof tubes, seen = found) => {
            const order = grower.label(ts, pts, seen)
            return typeof order === 'string' ? order : { order, read: reader.readTubes(img, order.map((k) => ts[k]), reader.ROLES.slice(0, order.length)) }
          }
          const done = labelled(tubes)
          // The taps that needed the photo zoomed in, fixing and labelling.
          const zoomed = grower.zoomed
          if (typeof done === 'string') return { error: done, found: found.length, removed, added, zoomed }
          const { order, read } = done
          // Each sample's tube as if the finder had missed it, so with no box for it, ringed by a tap on its point:
          // the call a placed ring gives.
          const readded = (j: number) => {
            const seen = found.filter((f) => f !== tubes[order[j]])
            const missed = reader.fixTap(tubes.filter((_, k) => k !== order[j]), seen, ...pts[j], img.width, img.width / taps.PHONE_PX)
            const again = typeof missed === 'string' ? missed : labelled(missed, seen)
            return typeof again === 'string' ? undefined : again.read.tubes[j].call
          }
          let overlay: string | undefined
          if (draw) {
            const oc = canvas(img.width, img.height)
            const o = oc.getContext('2d')!
            o.putImageData(new ImageData(new Uint8ClampedArray(img.data), img.width, img.height), 0, 0)
            o.lineWidth = 3
            o.font = `bold ${Math.round(img.width / 40)}px sans-serif`
            order.forEach((k, j) => {
              const r = tubes[k]
              o.strokeStyle = read.tubes[j].call === 'held' ? '#c00' : '#00f'
              o.strokeRect(r.x0, r.y0, r.x1 - r.x0, r.y1 - r.y0)
              o.fillStyle = o.strokeStyle
              o.fillText(`${reader.LABELS[j]}${{ pos: '+', neg: '-', held: '?' }[read.tubes[j].call]}`, r.x0, r.y0 - 6)
            })
            const b = await save(oc, 'image/jpeg', 0.85)
            overlay = btoa(Array.from(new Uint8Array(await b.arrayBuffer()), (x) => String.fromCharCode(x)).join(''))
          }
          return {
            size: [img.width, img.height],
            found: found.length,
            removed,
            added,
            zoomed,
            status: read.status,
            flags: read.flags,
            held: read.tubes.filter((t, j) => reader.ROLES[j] === 'sample' && t.call === 'held').length,
            tubes: read.tubes.map((t, j) => ({
              label: reader.LABELS[j],
              ring: order[j] + 1,
              placed: tubes[order[j]].r !== undefined,
              call: t.call,
              s: t.s,
              p: t.p,
              reason: t.reason,
              readded: reader.ROLES[j] === 'sample' ? readded(j) : undefined,
            })),
            overlay,
          }
        }
        return { upright: await run(camera, false), turned: await run(turned, true) }
      },
      { k, e, draw: Boolean(overlayDir) },
    )
    for (const side of ['upright', 'turned'] as const) {
      const o = out[side] as { overlay?: string }
      if (overlayDir && o.overlay) writeFileSync(join(overlayDir, `${e.id}-${side}.jpg`), Buffer.from(o.overlay, 'base64'))
      delete o.overlay
    }
    // Per label, the upright call then the turned one. Held on one side only is a borderline tube; positive on
    // one side and negative on the other is a wrong read.
    const [up, turned] = [out.upright, out.turned].map((o) => ('tubes' in o ? o.tubes! : null))
    const calls = up && turned ? Object.fromEntries(up.map((t, j) => [t.label, `${t.call} ${turned[j].call}`])) : null
    const posNeg = calls && Object.keys(calls).filter((l) => ['pos neg', 'neg pos'].includes(calls[l]))
    photos.push({ id: e.id, photo: e.photo, calls, posNeg, ...out })
    const same = calls && Object.values(calls).every((c) => c.split(' ')[0] === c.split(' ')[1])
    const zoomed = [out.upright, out.turned].map((o) => o.zoomed).join(' and ')
    console.error(`${e.id}: ${'error' in out.upright ? out.upright.error : `${out.upright.held} held`}${zoomed === '0 and 0' ? '' : `, ${zoomed} taps zoomed in`}, turned ${!calls ? 'not read' : posNeg!.length ? `POS-NEG CHANGE ${posNeg}` : same ? 'same' : 'same but for held'}`)
  }
  process.stdout.write(JSON.stringify({ photos }, null, 1) + '\n')
} finally {
  await browser.close()
  await server.close()
}
