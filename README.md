# PathoScan Field and the tube reader

PathoScan Field is an offline phone web app for the PathoBox, PathoScan's field colour-change LAMP test. A run has 10 tubes: a positive control, a negative control and up to 8 samples. The app guides the grower through the test, takes a photo of the finished tubes, and reads each sample against that run's own two controls. A tube the reader can't call with confidence is held for the grower to read by eye. Saved runs carry spray advice for Sclerotinia on canola and export as a CSV.

It was built by Abdallah Safi for PathoScan Technologies' Riipen Level UP project, "AI Enhancement for PathoBox". It is not made or endorsed by PathoScan. It reads colour. It doesn't diagnose anything.

- Field app: https://riipen-pathoscan.vercel.app/app.html, deployed from `main`
- Demo page: https://riipen-pathoscan.vercel.app, an older page that compares the reader with a fixed hue cut on synthetic runs and public photos

How the reader works and why, with every number and its source, is in [docs/method-notes.md](docs/method-notes.md).

## Run it, test it, build it

Node 22 (22.12 or later) or Node 24. Vitest 5 needs one of those. Keep `.npmrc`, which sets `legacy-peer-deps=true`.

```bash
npm install
npx playwright install chromium webkit   # once: the end-to-end tests drive both, the photo scripts Chromium (check-app-path either)
npm run dev         # http://localhost:5102/app.html (field app), /bulk.html (bulk reader) and / (demo page)
npm run typecheck   # tsc, no output when clean
npm test            # 270 unit tests in 16 files (vitest)
npm run e2e         # 74 end-to-end tests (Playwright) in Chromium and in WebKit: builds, serves on ports 5112 and 5113, drives the field app and the bulk reader, and checks the demo page loads
npm run build       # type-check, then the static site in dist/
npm run preview     # serves dist/ on port 5102
```

The service worker exists only in a build, so test offline behaviour with `npm run build` and `npm run preview`, or with `npm run e2e`. The end-to-end tests run twice: in Chromium set up as a Pixel 7 (412 by 839, touch), and in WebKit set up as an iPhone 14 in Safari (390 by 664, the part of the screen Safari's bars leave), some at other sizes. Each browser has its own build and port, and the tests run one at a time, since WebKit on Windows stalls beside Chromium. The two laptop tests run in Chromium only, and so does the test that reads one large photo in both engines, as it opens WebKit itself. The bulk reader's thirteen tests run in both, at 1,440 by 900. The camera, share sheet, install offer and location are stand-ins there. A full run takes about 13 minutes.

## How a run goes through the app

The app is one page, `app.html`, with hash routes: `#/` (Runs), `#/new` (New run) and `#/run/<id>` (`src/app/App.tsx`).

1. Runs (`src/app/Runs.tsx`) lists saved runs, newest first, with field, test, date and result. It shows the build at the bottom ("Build" and the commit's first seven characters) and offers to install the app.
2. New run (`NewRun.tsx`): the test (Sclerotinia on canola, the default, or Another PathoBox test), the field name, notes and, if the grower taps Add location, the phone's location.
3. Guide (`Guide.tsx`, steps in `assays/sclerotinia.ts`): nine steps, each with a drawing. Three have timers (20, 30 and 5 minutes). Two are not yet confirmed by PathoScan: step 1, how to pick the eight field samples, is a proposal, and the 5-minute cooling time in step 9 is a reminder interval chosen until PathoScan gives one (comments in `assays/sclerotinia.ts`). A timer is stored as its start time, so it survives a reload. Another PathoBox test (`assays/other.ts`) has no guide and goes straight to the photo.
4. Photo (`Photo.tsx`, `Shot.tsx`, `reader.ts`, `camera.ts`). Take photo asks for the rear camera. The app saves the photo once as a JPEG no more than 1,400 pixels on its long side and reads only that file. While it reads a photo, the button counts up and the page keeps moving. The app keeps a photo only if, at the moment it would point the run at it, the grower is still on that run's Photo screen: Back not tapped, and the address still the run's. So once Back, Runs, the phone's back gesture or a typed address has taken the grower away, no photo is kept. A photo kept a moment before stays, as after any save. Leaving also stops the reading: Back on the tap, the others as the screen goes. A Back that can't save its step leaves the Photo screen ready for a new photo at once. Once a photo is kept, the saved file loads, which is quick, and the button says "Reading…" with no count. A photo the browser can't decode or save within 30 seconds, or a saved photo that won't show, gets "Couldn't read that photo. Take it again.", and Retake reads a new one. The finder rings each tube it sees. The grower taps a stray ring to remove it and taps a tube with no ring to add one. A box the finder drew over two tubes comes off like any other, and a tap on each tube rings it. The app keeps the finder's boxes after their rings come off, and each box owns the taps inside it. There a tap means the box's ring if it is on, or a ring added inside the box whose disc holds the tap. If neither, a fixing tap adds a ring there, and a labelling tap does nothing and says why. So a tap on liquid the finder saw never takes off or labels another tube's ring, even one drawn over it. A tap in two boxes does nothing. Off every box, a tap on a ring's disc or within its drawn ring means that ring, or nothing if two rings are about as near, and a tap on bare photo adds a ring there. So the area that answers for a ring is its box or disc, plus the part of its drawn ring outside every box. A box's corners poke a little past its drawn ring, and a tap there still means that ring. Undo takes back the last tap or key exactly, and is how a ring taken off comes back as it was. With 3 to 9 rings the button says how many samples it will read ("Read 6 samples"). Then the grower taps the tubes in the order on the paper: +, −, then 1 to 8. A labelling tap means what a tap there means while fixing, so it labels a ring only from that ring's area. Tapping a labelled tube again undoes it and every label after it. "About as near" means within a finger's slip, 2 CSS px on screen. Zoom in, beside the line under the count, shows the photo twice as large in a box that scrolls both ways by finger, wheel or arrow keys, and Tab stops on it. A scroll is never a tap. A press held still and let go is a slow tap, and a long press opens no browser menu or selection over the photo. Zoomed in, the screen is one screen tall, less the new version bar when that shows, and the count, the line, the buttons and the message under them stay where they are while the photo scrolls. On a phone on its side the screen is too short for all of them and a photo box 96 px tall, so the middle of the screen scrolls as well, and the count and the line move with it. Zoomed in, a finger and a slip cover half as much of the photo, so a tap can pick one of two rings too close to tell apart at fit. The rule is the same at both sizes, because each tap tells it how many photo pixels a CSS pixel was. A ring added zoomed in is the same size on the photo as one added at fit. At fit, a tap refused as between two rings or on two tubes says to zoom in. Zoom stays as it is through Undo, Continue and Back, and a new photo opens at fit. After Continue or Back the heading takes focus, so a screen reader reads the new count and Tab goes on to the rings. The tap handling is in `src/app/reader.ts` (`tubeAt`, `fixTap`, `labelTap`, `tapInOrder`) and `Photo.tsx`.
5. Continue reads the tubes (`readTubes` in `reader.ts`, which calls the reader in `src/lib`) and saves the read with the rings in label order.
6. Result (`Result.tsx`, rules in `run.ts`): "2 of 8 positive" over the advice, or why there is none. A refused run says Invalid run or Photo not read with the reader's reason, and offers Retake photo when the reason asks for a new photo. Each held tube has Yellow and Pink buttons. A tap never changes a call the reader made, and on a refused run taps are only notes.
7. Runs then shows Treat, Don't treat, No advice, Invalid run or Photo not read. While held tubes could still change the advice, or on a test with no spray rule until every held tube is called, a read run shows how many are left ("Call 2 held tubes").
8. Export (`csv.ts`) makes the CSV described below. A phone that can share files gets the share sheet, anything else a download.

To add a test, add a file in `src/app/assays/` and list it in `assays/index.ts`. A test's spray rule, if PathoScan has given one, sits in that file. Never change or reuse a test's or a step's `id`: saved runs refer to them.

## The bulk reader (`bulk.html`)

A page for a laptop that reads a folder of tube photos with the field app's reader, so a lab can check the reader against its own records. Nothing links to it from the field app, and the service worker doesn't cover it. The photos stay in the browser: the page has no server and sends nothing.

1. Drop photos or a folder on the page, or pick them. Files that aren't photos are left out, and folders are opened all the way down. Each photo keeps its path inside what was added, and the queue is in name order.
2. One photo at a time, the page keeps each photo as the field app keeps a camera's (`camera.ts`: no more than 1,400 pixels on its long side, one JPEG) and finds its tubes on that kept file (`findRings`). A person checks the rings and clicks the tubes in the order on the paper, +, −, then the samples, with the field app's own click rules (`fixTap`, `labelTap` in `reader.ts`). The rings step says plainly that a click on a ring takes it off and a click on a tube with no ring adds one, and to press Rings are right (Enter) before clicking + and −. A ring taken off by mistake comes back with Undo, which says what it will do ("Undo: put the ring back"). More than ten rings are counted as rings, with how many are too many. Picking a photo in the list, the one on show or another, by mouse or keyboard, takes the keys to its step's heading, so Enter goes on as the step says. Runs of both controls and 1 to 8 samples are read, as in the app. Read this photo reads it with `readTubes`, the app's own call. So a reading here is the one a grower would get from the same photo in the same browser. Browsers decode a JPEG a little differently, and the page says so: on 300 synthetic photos, 3 of 2,360 samples were called in Chromium and held in Firefox, or the other way.
3. Samples filled in from the last photo. Labelling always starts the same way: the person clicks the + tube, then the − tube. Then the page takes the photo labelled last and works out which of its label orders, as it was or turned round (half a turn, as a rack turned round on the bench), puts + and − on exactly the two tubes clicked. The rings must be as many as on that photo, and each tube must sit clearly nearest one place of its layout, tubes placed by the tip of their liquid (no close calls). If exactly one order fits, its sample numbers are filled in and drawn on the photo, the page says so in one line with a Clear and label by hand button, and the person reads the photo as any other, with Read this photo or Enter. If none fits, or both do, or the count differs, or a tube is a close call, the person clicks the samples by hand, and the page says why none were filled in. While samples are filled in, a click on a tube changes nothing; Clear and label by hand takes the samples off and keeps + and −. No key fills in labels. The limit: if samples change places while the controls stay put, the page cannot know. So the lab's sample numbers must follow the rack's order, + and − first, and a photo whose samples sit in another order must be labelled by hand. The reader's control check stands behind the controls: controls the wrong way round fail the run. The table and the CSV say which photos had their samples filled in. Keys: Enter, Backspace (undo), Esc (back to the rings), C (clear labels), Z (zoom), S or → (skip), ←. A ring is also a button, so Tab and Enter can click one.
4. Photos open in the background while a person labels, one at a time, read in strips with pauses as the field app reads one, with a count and Stop. Measured on December 3, 2026, through Playwright on a 6-core Linux machine, with 300 synthetic JPEGs (220 of 4,500 by 1,890 pixels in a row, 80 of 1,500 by 2,520 in two rows, every seventh rack turned round): in Chromium the first photo was ready in 1.0 second and all 300 opened in 2.9 minutes, with no task holding the page up longer than 100 ms, and in Firefox all opened in 3.2 minutes. Labelled as a person would, clicking + and − on every photo and the samples by hand where none were filled in, all 300 got the right labels in both: 213 with samples filled in as on the last photo, 84 filled in turned round, 3 by hand (each the first of a new layout), and none filled in wrong. Labelling kept pace with opening: a median 0.6 seconds a photo in Chromium, 0.9 in Firefox. The Readings view drew its first rows in 0.3 seconds and all 3,000 in 1.5 seconds (0.4 and 1.8 in Firefox), a step at a time. The machine was running another project's tests at the same time, so these are slower than on a quiet machine. Nothing times this in the tests.
5. Readings: one row per tube, photo by photo, with a small picture of each tube: the call and the reader's own words for it (Why), the gap between the controls in degrees of hue (rounded down; the reader needs 20), and Valid run, Invalid run or Photo not read with the reader's reason. Why holds one number per sample, the one its call came from and the field app's held reason states: how like the positive control (Positive at 80% or more) or the negative control (Negative at 80% or more) it is, or, held, where it sits between them. So no number beside a call is on the other side of a cut-off from it. Percentages are rounded, so a sample just under a cut-off can show the cut-off's number and still be held, and the page says so. The count of samples says how many were held for a person to read. A lab's results can be picked per tube or loaded from CSV files (below). Then a summary: their positives called Negative, their negatives called Positive, agreements, held tubes (not compared) and tubes in runs that weren't valid, with the differences listed first, their positives called Negative at the top. Controls are never compared. Download the table makes a CSV of every row, and Print, or save as PDF prints it. Every table has fixed columns, shares of the paper in print, each wide enough for its longest word. A long file name, note or reason wraps inside its own column, and so do long names in the summary and the import report, so nothing on the screen or the paper grows wider than the page. Each row names the reader version, the build and the browser that read its photo, saved with the reading.
6. Their results file, as the lab needs to make it. The page loads the lab's own results file and nothing else: a table downloaded from this page (it has a `Reader call` column) is refused, with a message saying so. The file is a CSV, split on commas, semicolons or tabs, whose first line names its columns, in any order, case aside: `File` (or `File name`, `Photo`), `Tube` and `Result` (or `Lab result`, `Your result`). Other columns are left alone. A field with a comma, a quote or a line break in it must be in double quotes, with its own quotes doubled (`""`). A quote anywhere else, or one never closed, refuses the whole file with the line it is on, and nothing from that file is used. A file with no such first line, or with two columns that could be the same one, is refused too, and the page says why. Each later line is one tube:
   - File: the photo's file name, or its path in the folder added. A path must agree with the photo's path on every folder both give, at least one, and an extension must be the photo's own: `run2/a.png` never matches `run1/a.png`, and `a.jpg` never matches `a.png`. A bare file name matches only when one photo here has that name. A name with no extension, with folders or without (Windows hides extensions), matches the one photo with that name less its extension. Where the photo has folders the line didn't give, or no extension was given, the line is listed as matched without its folder or extension. Where two photos fit a line, it matches neither, and the report names them. Case doesn't count, as on Windows and macOS.
   - Tube: +, −, POS, NEG, or 1 to 8 (S3, Sample 3 and the like work). Sample numbers follow the rack's order.
   - Result: Positive or Negative (POS and NEG, + and −, Detected and Not detected, Yellow and Pink work too).

   After each file the page shows an import report of every line loaded, by what became of it, the first few of each kind with the line number the file has (blank lines counted), and all of them in Download the import report (CSV): compared; compared but matched without its folder or extension (a count, as it is normal); a control, kept but never compared; photo not read (yet, left out, or couldn't be opened); no such tube in that run (sample 8 for a run of one sample); a conflict, where lines give one tube different results, through any spelling of the photo's name, and none of them is used (explained by how many lines and the first three line numbers); replaced by a result picked on the page; matches no photo, with why; and lines that can't be read, with why. Lines compared, matched without a folder or extension, or for a control are counted, not listed one by one: they are as they should be. The printed page has the report too, with every other line. Files loaded later are added to those before. A result picked in the table replaces every line for its tube, and "—" over a file's result means none.
7. Saving. IndexedDB, one database of the page's own (`pathoscan-bulk-reader`, with stores for items, photos and results), apart from the field app's. Browsers don't sync IndexedDB. One tab at a time: the page holds a Web Lock (`pathoscan-bulk`) while it is open. A second tab says the page is open elsewhere and does nothing else, and a browser without Web Locks is told the page can't keep work safe there and doesn't start. Every change is one transaction, made one at a time, and shows on the page only once it is saved. A write the browser refuses (a full disk, say), a kept photo it won't give back, or the lock lost to another tab that took it by force, stops the page for good: it takes no more changes, says in plain words what happened, which change wasn't saved and the browser's own reason, and offers one button, Reload the page. After the reload the page shows exactly what is stored; photos whose addition wasn't saved can be added again. A page that can't open its storage says so and doesn't start. A photo whose kept copy has gone from storage, or is there but can no longer be drawn, goes back to wait for its file, its labels and reading with it, and says so; adding it again opens it. Photos, labels, readings and results survive a reload. A photo the page hadn't opened when it closed waits for the same photos or folder to be added again, and only those are opened. Start over removes everything. The code is `src/bulk/`: `model.ts` (rows, comparison, the results file and its report, samples filled in), `batch.ts` (the queue and saving), `start.ts` (one tab at a time), `work.ts` (opening and reading in the browser), `Bulk.tsx`, `Label.tsx`, `Table.tsx` and `Pick.tsx` (the page).

## How the reader makes a call

In short (details and numbers in [docs/method-notes.md](docs/method-notes.md)):

1. It finds the liquid in each ring and takes its median colour, divided by the white of the paper right around the tube, as a hue.
2. It places each sample on a scale from the negative control (0) to the positive control (1).
3. A curve fit on synthetic runs turns that place into a score. Positive at 80% or more, negative at 20% or less, held in between. A tube is called only when every colour the photo's light allows gives the same answer.
4. Checks come first. Controls that don't separate make an Invalid run. A control the photo can't show (no colour, or clipped by the camera) makes it Photo not read. A sample with too few clear pixels, glare, too little colour, clipping or an odd size is held with its reason.
5. Spray advice: Sclerotinia on canola, treat at 2 positives of 8 samples. Other tests and other sample counts get no advice.

The reader code is `src/lib/find.ts` (finding and measuring), `src/lib/color.ts` (colour maths) and `src/lib/readers.ts` (the calls). The model is two numbers and two cutoffs in `data/eval.json`. `src/app/reader.ts` connects the reader to the Photo screen.

## What stays on the phone

The app has no server, account or analytics. Its one request of its own fetches `app-version.json`, the build number, and sends nothing. Runs, photos and locations stay in the browser's storage on the phone until the grower taps Export. Clearing the browser's data for the site deletes every run, and there is no backup. The app asks the browser to keep its storage when a run starts. Safari can delete a website's data after seven days of use without a visit to the site, so on an iPhone Runs says to install the app to the home screen first (`src/app/install.ts`).

Storage is IndexedDB (`src/app/store.ts`): the `pathoscan-field` database for runs and `pathoscan-photos` for photos. A photo is stored as its bytes and type, because WebKit refuses a Blob in IndexedDB in a private tab. A run (`Run` in `src/app/run.ts`, run schema 6) keeps the test, field, notes, location if added, the guide's progress, the photo's key, the rings in label order, the reader's full read with every score and reason, the grower's taps, the spray rule it was read under, its outcome, the app and reader versions, and the build that read the photo. Runs read before schema 6 have no build. A run saved under an older schema is upgraded when it is opened. A build whose schema is older than a run's leaves that run alone and offers Reload (`newer` in `store.ts`). Builds on the same schema can both write to a run. What keeps two tabs from undoing each other's work is that every change is one transaction that touches only its own field, and a change made from a screen showing an earlier photo of the run (an older `take`) is refused.

The CSV (`src/app/csv.ts`) has one row per tube. Each row repeats the field name, test, date, time, result, positives, samples and treat-at number, then gives the tube's label, the reader's call, the grower's call, the final call, the notes, the reader's warnings and hold reason, the latitude, longitude and accuracy if a location was added, the app version, the build, the reader version and the run's ID. The date and time are when the run was created, in the exporting phone's time zone, not when the photo was taken or read. It holds no photo. It does hold the field name, the notes and the location.

## Offline, deploys and updates

- Offline. The service worker covers `/app.html` only (`vite.config.ts`, registered in `src/app/main.tsx`), so the demo page stays a plain web page. On the first visit with signal it stores what `app.html` loads, 24 files as of December 2, 2026: the page, code, styles, fonts, icons and the guide's drawings. After that the app opens, guides, reads and exports with no signal.
- Deploys. The site is static (Vite, React, TypeScript). It is the Vercel project `riipen-pathoscan`, and a push to `main` on GitHub deploys it with `npm run build` into `dist/` (`vercel.json`). `vercel.json` also sends `X-Robots-Tag: noindex, nofollow` and caches hashed assets for a year.
- The build number is the commit's first seven characters (`VERCEL_GIT_COMMIT_SHA` on Vercel, else `git rev-parse`, in `vite.config.ts`). Runs shows it, each read run stores it, and the CSV's Build column carries it.
- How a new build reaches a phone (`src/app/update.ts`). The phone looks for a new version when the app opens or comes back into view. A new one downloads in the background and waits under "New version ready. Reload" until the grower taps Reload. Nothing switches on its own, because an open screen may still need files only the old version stored.

## Scoring the reader

| Command | What it does | What it prints or writes |
|---|---|---|
| `npm run eval` | Refits the curve and the fixed cut on 600 synthetic runs, scores 2,000 others, sweeps light, exposure and pH | A `fit` line and a `test` line, then rewrites `data/eval.json` |
| `npm run eval:real` | Scores both readers on the public SARS-CoV-2 photos in `public/real/` | Rewrites `data/real-eval.json` and prints two JSON lines of totals |
| `npx tsx scripts/lamp-sweep.ts` | Synthetic runs through the app's own photo path in Chromium under lamps and exposure changes (below). The full table takes about an hour | A table on the screen. `--json` saves every read |
| `npx tsx scripts/check-app-path.ts <manifest.json> > out.json` | Real photos through the app's own photo path in Chromium, or in WebKit with `--webkit`, upright and turned 180 degrees, with taps at points you give. Points are in the app's frame: the photo upright, shrunk to 1,400 pixels on its long side | A line per photo on the screen, the reads as JSON |
| `npx tsx scripts/read-runs.ts <manifest.json> > out.json` | A batch of PNG or JPEG photos with named tubes and control groups, read without the app's photo path. Points are in the photo's own pixels as jpeg-js or pngjs decode it: not shrunk, and with no EXIF rotation | The reads as JSON |
| `npm run measure -- <photo>` | One PNG or JPEG photo: what the finder and each reader see. Hand-placed spots are in the photo's own pixels | A table on the screen |

Both `eval` commands rewrite their result files. If only the date and the run time change, the numbers reproduced, and `git checkout -- data/eval.json data/real-eval.json` puts the files back. `scripts/grower.ts` is the grower's taps for `check-app-path.ts` and `lamp-sweep.ts`: it calls the Photo screen's own tap functions, so the scripts tap as the app does. A tap counts only if every point within 2 CSS px of it does the same. Where no such tap works at fit, the grower zooms in, where 2 CSS px is half as much of the photo, and the output counts the taps made zoomed in. A photo that needs a tap finer than a finger even zoomed in fails, saying why. The check works from distances over the whole 2 px disc, not from sample points, so it never passes a tap a slip would change. It can refuse a tap that no slip changes, so a photo the scripts fail may still be one a grower could tap. `lamp-sweep.ts --root` taps with the root's own grower. The manifest format is at the top of each script. Keep manifests, photos and output for anyone's private photos outside this repo.

PathoScan's own photos have also been read with `check-app-path.ts` and `read-runs.ts`. Those photos and results stay in the project's private reports, not in this repo.

### Held-out synthetic runs (`npm run eval`, `data/eval.json`)

2,000 runs, 16,000 samples, fit on 600 other runs. The fixed cut (23.5°) is the best single cut on the camera's hue for the training runs. The reader's curve has w0 = −3.64 and w1 = 7.74, and it holds scores from 20% to 80%.

| | Wrong | Held | Right among calls made |
|---|---|---|---|
| Fixed cut | 1,249 | 0 | 92.2% |
| Reader | 256 | 7,630 (48%) | 96.9% |

412 positives never changed colour enough to see. The fixed cut calls all 412 negative. The reader calls 222 of them negative and holds the other 190. No colour reader gets them right. The fixed cut's other losses are mostly the orange middle: it calls 639 of 917 orange positives negative, where the reader holds 835 and gets none wrong. The reader's other 34 errors are negatives turned orange by an acidic extract.

In the sweeps, light colour barely moves the fixed cut. A pH shift shared by the whole run breaks it: at −0.3 it makes 87 wrong calls per 320 samples against 26 with no shift, while the reader stays at 7. Exposure is where the reader holds most. At 0 stops and below it holds 40 of 320 samples. From +0.5 stops the camera clips the paper, so it holds every sample and asks for a retake with less light. At +2 stops the finder also misses 93 of 400 tubes.

### Public photos (`npm run eval:real`, `data/real-eval.json`)

26 of the 27 photos of colorimetric RT-LAMP plates for SARS-CoV-2 (credits below). The fair comparison covers the 664 sample wells whose assay has both controls on the same plate. Only 26 of them are positive, and the chemistry differs from the PathoBox's, so this is a check on real photos, not a benchmark.

| | Wrong | Held |
|---|---|---|
| Fixed cut learned on synthetic runs | 303 | 0 |
| Fixed cut, best for these wells picked with hindsight (50°) | 17 | 0 |
| Reader, nothing retuned | 0 | 664 |
| The paper's own hue calls (on the 438 of these wells it reports) | 7 | 0 |

The reader holds every well because the white behind these plates is clipped: 873 of the 996 wells read take their white, or part of their range, from clipped light, and a colour read against a clipped white has no bound. A fixed cut doesn't travel: on these plates the negatives read orange, not pink. The finder, run on the same photos, finds 910 of the 996 wells read. The page decodes photos with the browser and the script with jpeg-js, so one photo's counts on the page can differ a little from Node's. The totals are Node's.

### Light and exposure (`npx tsx scripts/lamp-sweep.ts --seeds 0-299,569,732`)

Synthetic runs with seeds 0 to 299, plus 569 and 732, each as a row of ten and as two rows of five, go through the field app's own photo path in Chromium: the saved JPEG, the rings, the grower's taps, then the read. Each is read in even light at its own exposure, then changed: a 3000, 2400 or 10000 K lamp at the left, right or top, fading to daylight at the far side; a plain shade, 15% darker at one side; a 10000 or 2400 K light over the whole scene; the whole photo 1 stop darker, or 0.5, 1 or 1.5 stops brighter; and every lamp, shade and whole-scene light again 0.5 and 1 stop brighter. A lamp lights the scene before the camera clips, as a real one does. Last, the photo is darkened after the camera clipped it, as a phone's tone curve or an edit can: by 0.1 and 0.3 stop at the run's own exposure and at each brighter step, and by 0.1 stop under every lamp, shade and whole-scene light 0.5 and 1 stop brighter. That moves the clipped light from 255 down to about 247 or 233.

The table was measured on December 1, 2026, on 50,132 photos, with the grower's taps following the Photo screen's tap rule as it is now. The two paragraphs that compare this reader with earlier ones were measured on November 20, 2026, with that day's taps, and have not been rerun.

| | Samples | Wrong | Held | Turned wrong from held in even light |
|---|---|---|---|---|
| Even light | 4,832 | 80 | 42.5% | |
| Darker or brighter | 19,312 | 162 | 68.5% | 32 |
| Lamp | 43,456 | 734 | 40.5% | 17 |
| Shade | 14,496 | 253 | 39.0% | 13 |
| Whole-scene light | 9,664 | 141 | 49.0% | 0 |
| Lamp, brighter | 86,936 | 521 | 78.8% | 0 |
| Shade, brighter | 28,944 | 192 | 77.7% | 0 |
| Whole-scene light, brighter | 19,328 | 89 | 85.4% | 0 |
| Darkened after clipping | 9,664 | 172 | 32.0% | 12 |
| Brighter, darkened | 28,936 | 207 | 76.9% | 2 |
| Lamp, brighter, darkened | 86,920 | 1,071 | 58.2% | 38 |
| Shade, brighter, darkened | 28,984 | 341 | 61.6% | 4 |
| Whole-scene light, brighter, darkened | 19,328 | 262 | 53.7% | 19 |

No change calls a tube wrong that even light read right. Of the 137 that turn wrong from held, 133 are positives whose colour never changed enough to see. Their even-light photo is over-exposed and clipped, so it held them as too bright or failed the run. A darker photo, or a lamp that dims the clipped side, reads them as the negatives they look like.

The other 4 are weak orange positives called negative, each held in even light near the edge of the band: three under a 10000 K light over the whole scene, one under a 2400 K lamp, all half a stop or a stop brighter and then darkened 0.1 stop. In the three, the paper's blue had only just clipped, and once darkened that thin layer of clipped light doesn't stand out from the paper just below it. In the fourth, the JPEG smeared the lowered red pile over more values than the reader allows for. Either way the reader misses the clipping, and it is enough to move those tubes out of the band.

Measured on November 20: on the jobs both were run on, without whole-scene light or the half-stop mixed steps, the reader before this check turned 1,114 tubes wrong from held, 1,052 of them in darkened photos, and the release before that 1,742. This one turns 78, 16 of them darkened. Against the reader before, 58 tubes are newly wrong, and against the release 98, all positives whose colour never changed. Those readers held them for reasons that had nothing to do with their colour. No colour reader can get those tubes right.

The price is in over-exposed photos. In even light, runs at their own exposure or darker hold 10.6% of samples (10.8% before this check). From just over 0 to +0.5 stops they hold 60.2% (68.6% before), and past +0.5 stops every sample, with a request to retake with less light. The release before both held about 9% at every exposure, and got 126 tubes wrong in even light where this reader gets 80. The 2° margin stays: at 1°, two weak positives turned wrong under a lamp. In the December 1 table 32 photos went unread, none of them in even light. In each, the script could not find a finger-sized tap that passed its check for taking off a ring it had to remove, so it stopped there. Its check can turn down a tap that would have worked. The November 20 run left 82 unread. In both, the grower could not zoom in. Rerun on seeds 0 to 9 with zoom, 3 of their 4 unread photos read, each with one tap zoomed in, and no call changed on a photo both runs read.

## Map of the repo

```
app.html                 the field app's page
bulk.html                the bulk reader's page (src/bulk/), for a laptop
src/app/                 the field app
  App.tsx, main.tsx        routes, and the service worker's registration
  Runs, NewRun, Guide, Photo, Shot, Result (.tsx)   the screens
  reader.ts                the Photo screen's steps without the screen: rings, taps, labels, read
  run.ts                   a run's shape (store version 6), the spray rule's tally, outcome labels, READER_VERSION
  store.ts                 IndexedDB: runs and photos, one change per transaction, stale tabs refused
  csv.ts                   the CSV and its export
  camera.ts                the saved JPEG
  update.ts, install.ts    new versions and Reload, and the install offer
  timer.ts, ui.tsx, visible.ts   guide timers, shared bits, refresh on coming back into view
  assays/                  one file per test: Sclerotinia on canola (guide, drawings, spray rule) and Another PathoBox test
src/bulk/                the bulk reader: model.ts (rows, comparison, results file, samples filled in), batch.ts (queue, saving), start.ts, work.ts, the page
src/lib/                 the reader, shared by the app, the bulk reader, the demo page and the scripts
  find.ts                  finds the liquid and measures each tube against the paper
  readers.ts               the calls: control checks, score, cutoffs, hold reasons, and the fixed cut
  color.ts                 colour maths
  photo.ts                 decodes a photo in the browser at no more than 1,400 pixels
  synth.ts, rng.ts         synthetic runs with known answers
  evaluate.ts              scores readers on synthetic runs and fits the curve
  real.ts, realData.ts     the public photos and their labels
data/eval.json           the model (params) and the synthetic scores
data/real-eval.json      the scores on the public photos
data/real/labels.json    each public well's role and truth, with its source
data/case-study.json     the demo page's case-study chart
scripts/                 eval, eval-real, lamp-sweep, check-app-path, grower (shared taps), read-runs, batch,
                         measure-photo, case-study-check, thumbs, io (Node image files)
e2e/app.e2e.ts           the end-to-end tests of the field app and the demo page
e2e/bulk.e2e.ts          the end-to-end tests of the bulk reader
e2e/live-store-8ea660e.js  an old build's store, to test that an old tab can't overwrite newer runs
index.html, src/*.tsx, src/components/   the demo page
public/                  the app's manifest and icons, the public photos and their thumbnails
vite.config.ts           the build, the service worker's file list, the build number
vercel.json              deploy settings and headers
```

Unit tests sit next to the code they test (`*.test.ts`), plus `src/page.test.ts` for the demo page's numbers.

## Known limits

- The app can't tell two liquids apart unless the finder boxed them separately. A ring on a small tube is drawn at least a label's size, reaching about 9 CSS px from its middle, so liquid the finder missed that close to it sits inside that ring, and a tap there means the ringed tube, while fixing and while labelling. Tap the part of the missed tube outside that ring to ring it. Two tubes inside one box are one place to the app: once the box's ring is off, a ring added on one can reach over the other, and a tap there means that ring at both stages. Tap the part of the other tube clear of the new ring to ring it too, or Undo.
- Where two of the finder's boxes overlap, a tap is refused, and it stays refused after one box's ring is taken off, since the app still knows a tube was found there. A ring that lies wholly inside another found box can't be picked by any tap. The message says so, and the way out is a new photo with the tubes apart. In the lamp sweep's 1,660 synthetic photos, eight had overlapping boxes and four had one box inside another.
- Zoom in makes a small spot larger under the finger, but never changes what a spot means. Liquid inside another tube's drawn ring, a spot in two boxes, and a ring wholly inside another box are no easier to pick zoomed in, since a drawn ring is the same size on the photo at both sizes. The one thing that shrinks is the outer half of a ring's line, which is 3 CSS px wide at either size: a tap there that means the ring at fit can mean nothing zoomed in. Zoom has one step, twice the fit size.
- Two taps on one tube give it two rings, as the app can't tell one tube from two. The count then shows one ring too many: past ten the button stays off, and on a short run it says one sample more than the paper has. Undo, or a tap on the extra ring, takes it off.
- A guide step takes the screen's height below the "New version ready" bar when that shows. A step taller than that scrolls on its own above its buttons, so they never cover it, and Tab then stops on it so keys can scroll it. In the end-to-end tests every step fits with no scrolling at 375 and 390 wide, at each 10 or 20 px of height from 660 to 940, and at 375 by 667, 390 by 664, 360 by 740 and 430 by 932, without the bar. Shorter screens, a phone on its side, larger text and the bar scroll some steps: at 375 by 540, a little shorter than an SE in Safari, eight of the nine. These sizes are browsers on Windows set up as phones, not real phones.
- The app shrinks each photo in its own code, so Chromium and WebKit no longer read different pixels from the same JPEG, as they did until December 1. Measured that day in Playwright's Chromium and WebKit on Windows: a synthetic JPEG with no colour profile, 3,000 by 1,260 with its colour stored at half resolution as phones save it, gave the same saved photo and the same calls in both. The end-to-end tests check that on every run. A photo in Display P3 still decodes a level apart in some pixels: up to 1 level, on a synthetic Display P3 JPEG the end-to-end test makes. That can move a score a little. A real iPhone decodes with Apple's own code, which these tests can't run. See [weakness 5 in the method notes](docs/method-notes.md#10-known-weaknesses-and-what-would-fix-each).
- The reader's own weaknesses, each with what would fix it, are in the method notes: a positive whose colour barely changed can be called negative, a weak control still sets the scale, an acidic extract can turn a negative orange, clipping a phone tone-maps can hide, a very warm light (about 1,800 K) can make confident wrong calls, and many tubes are held.
- Clearing the browser's data deletes every run. There is no backup and no sync.

## What is not validated

- No canola call has been scored against anyone's reading. PathoScan's marks on its photos are needed for that.
- Nothing has run on a real phone: not the camera, the phone's own photo processing, the share sheet or the home-screen install. Safari itself, Firefox and Samsung Internet are untested. The end-to-end tests run in desktop Chromium and WebKit on Windows, set up as phones. Whether Safari on a real iPhone leaves the page the heights these tests use is unchecked.
- The bulk reader has been tried only on synthetic photos, in Chromium, Firefox and WebKit on Linux. Safari itself, and PathoScan's own photos, are untested. Its filling in of samples has been tried on racks in one row (controls at the ends, side by side in the middle, + alone in the middle of seven or nine) and in two rows of five, upright or turned round; other rack layouts are untried. It cannot see samples that changed places while the controls stayed put.
- Two guide instructions are provisional: how to pick the eight field samples (step 1) and the 5-minute cooling time (step 9).
- The curve and cutoffs come from synthetic runs. See [section 9 of the method notes](docs/method-notes.md#9-how-the-model-was-fit-and-what-that-means-for-trust).

## The demo page and its data

The demo page at `/` (`index.html`, `src/App.tsx`, `src/components/`) came first. It plays one synthetic run with a weak positive control, then shows a chart of PathoScan's published greenhouse case-study photo, a lab where light, exposure and pH change a synthetic run, the eval above as unit charts, and the public photos, where a visitor can also try a photo of their own. The page calls the reader "Tube Reader" and the fixed cut "Fixed cut". Its numbers come from `data/eval.json`, `data/real-eval.json` and `data/case-study.json`, and `src/page.test.ts` checks its captions against them. The synthetic runs' assumptions are listed in [section 9 of the method notes](docs/method-notes.md#9-how-the-model-was-fit-and-what-that-means-for-trust). The page has no service worker.

The public photos are 27 photos of colorimetric RT-LAMP plates for SARS-CoV-2 from Bokelmann, Nickel, Maricic, Pääbo, Meyer, Borte and Riesenberg, "Point-of-care bulk testing for SARS-CoV-2 by combining hybridization capture with improved colorimetric LAMP", *Nature Communications* 12, 1467 (2021), [doi:10.1038/s41467-021-21627-0](https://doi.org/10.1038/s41467-021-21627-0). They are on Zenodo, [record 4476336](https://zenodo.org/records/4476336), under CC0. `public/real/` holds copies shrunk to 1,400 pixels. One, Supp. Fig. 2, was taken before incubation and is shown but not scored. These plates use SYBR Green I added after the reaction, not phenol red, so they test the same reading problem on real images, not the PathoBox chemistry.

The labels in `data/real/labels.json` were made by hand from the paper's figure legends, Supplementary Tables 3 and 4 and the Source Data, with each well placed by code and checked on overlays. Truth is the paper's RT-qPCR result, the sample set's known status, or the control's role, never the colour. The file records the basis for every well, the wells left out and why, and the problems found in the source data.

`scripts/case-study-check.ts` measures PathoScan's published case-study photo for the chart. The photo is not in this repo: the script takes a copy you extract from the public PDF named at its top, and writes only the numbers to `data/case-study.json`.
