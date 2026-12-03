# Method notes: how the tube reader makes a call

These notes are for a scientist who wants to know why the reader calls a tube as it does, and for a developer who has to change it. They describe reader version 3 (`READER_VERSION` in `src/app/run.ts`), the reader in the field app at `/app.html`. Every number below is quoted from the file named beside it. The sweep commands below use `','` for an empty list, which works in Bash and in Windows PowerShell. If you change one of those numbers, or the model in `data/eval.json`, bump `READER_VERSION`: every saved run records it.

## In short

The reader finds each tube's liquid, measures its colour against the white paper right around it, and places that colour on a scale between the run's own negative control (0) and positive control (1). A curve fit on synthetic runs turns that place into a score. A tube is called positive at a score of 80% or more and negative at 20% or less, and only when every colour the photo allows gives the same answer. Everything else is held for the grower to read by eye. When the controls fail, the run is an Invalid run. When the photo is at fault, it is Photo not read. No call is made on either.

Three things are separate here. The model, the curve and its two cutoffs, was fit on synthetic runs only. The measurement code was changed during development where it failed on PathoScan's photos: on the public case-study photo, liquid is now told from paper against the white map instead of against the paper beside the tube (commit 7302290, with a regression test in `src/lib/lib.test.ts`), and on PathoScan's private photos the finder learned to drop dark regions at the frame edge and to keep a gently curved row as one row (commit 855ba05). No number was fit or tuned on PathoScan's private photos. The reader was then checked on PathoScan's kit and field photos, and those results are in the project's private reports, not here. No canola call has yet been scored against anyone's reading.

## 1. The photo

The camera's file is decoded by the browser, upright as its orientation tag says, and shrunk by the app's own code to no more than 1,400 pixels on its long side (`MAX_SIDE`, `loadImage` and `shrink` in `src/lib/photo.ts`). The browser draws the photo at its own size a tile at most 4,096 pixels on a side at a time, a plain copy of its pixels, so no canvas holds a whole phone photo. A canvas the browser can't back would read as blank, so each tile first checks the canvas holds a pixel, and the Photo screen shows its error if not. Each pixel of the shrunk photo is the mean of the photo pixels it covers, a pixel it covers in part weighted by that part. Colour is weighted by alpha too, so a see-through pixel adds no colour. A photo already 1,400 pixels or smaller comes out as it went in. The weights are whole numbers, so the sums are exact and the result is the same in every browser. The photo is read in strips of about 262,000 pixels, and every 40 ms the page gets a turn: its next frame, or 100 ms if it draws none, then any tap. So a phone photo doesn't freeze the screen, and Back stops the reading at once. A hidden page draws no frames, so there the photo goes on being read, as often as the browser runs a hidden page's timers. Where the strips start and when the turns come never change a sum, so the saved photo is byte for byte the one the app saved before it took turns: an end-to-end test checks this on a 12.7 million pixel photo in both browsers.

The mean is of the stored 8-bit values, not of linear light. Nothing the reader was fit or tuned on was shrunk: the synthetic eval and the lamp sweep draw their photos at reading size. The browsers' own resamplers, which every real-photo check before December 1 went through, also average stored values. Exactness doesn't need stored values: a fixed-point mean in linear light would be exact too. The choice does matter near a cutoff. The reader turns the shrunk pixels to linear light and then picks which pixels are liquid (`src/lib/find.ts`), so how a pixel on the tube's edge mixes can move the mask, and with it the hue, a little.

The shrunk photo is saved once as a JPEG at quality 0.9 (`encodePhoto`, `src/app/camera.ts`). The reader only ever reads that saved JPEG, so opening a run again gives the same pixels and the same answer.

## 2. Finding the liquid

`findRegions` in `src/lib/find.ts`:

1. The paper's white. Light is rarely even, so the white is worked out per area. Over a grid of points an eighth of the photo's long side apart, the white at each point is the per-channel median of the brightest third of the pixels in a box a quarter of the long side across, blended between the four nearest points. A second pass takes each box against that first estimate pixel by pixel, so the white follows a lamp's gradient instead of running cool beside it. An area too dark to hold paper takes the whole photo's white. This is "the white map".
2. Liquid pixels. The finder works on a copy no more than 480 pixels on its long side (`WORK`). Each pixel is divided by the white map where it sits. It counts as liquid when it is bright enough (0.22 or more in its strongest channel), coloured enough (saturation 0.22 or more) and warm (`isLiquid`). Warm means red is the strongest channel, which is any HSV hue from −60° (pink) to 60°, or green is the strongest with red close behind, up to 80° (yellow). A pixel whose strongest channel is blue never counts. The code also tests a pink with blue above green against a −75° limit, but with red the strongest that test always passes, so −60° is the real edge.
3. The table. Pixels under a fifth of the paper's light that connect to the photo's edge are table, not paper (`DARK`). A region with the frame or the table along one side isn't a tube on paper and is dropped.
4. Joining and cleaning. Pieces that nearly touch, as when glare or a bubble splits a tube, are joined. Regions under 12% of the median region's size are dropped.
5. Reading order. Regions are sorted into rows, then left to right (`readingOrder`). The app shows them as rings for the grower to fix and label. A tap on a ring takes it off and a tap on no ring adds one, so a stray ring comes off and a missed tube gets a ring. A box over two tubes comes off like any other and each tube gets its own ring. Undo takes back the last change. The finder's boxes stay known after their rings come off, and each owns the taps inside it: there a tap means the box's ring if it is on, or a ring added inside the box whose disc holds the tap, and otherwise a fixing tap adds a ring and a labelling tap means nothing. A tap in two boxes means nothing. Off every box, a tap on a ring's disc or within its drawn ring means that ring, unless another ring is about as near, within a finger's slip of 2 CSS px. The grower can zoom the photo to twice its size. There the slip and the drawn ring's line cover half as much of the photo. The rule is the same, as each tap carries how many photo pixels a CSS pixel was. So a ring answers for its box or disc, plus its drawn ring where that is outside every box; a box's corners poke a little past the drawn ring. A labelling tap means what a tap there means while fixing, so a label goes only to a ring from that area. The app can't tell two liquids apart unless the finder boxed them separately (README, Known limits). Roles come only from the order the grower taps, never from where a tube sits.

## 3. Measuring the colour

`measure` in `src/lib/find.ts` gives each ring its features:

- The liquid's colour. Each pixel in the ring is taken against the white map where it sits, and the same liquid test as the finder decides which pixels are liquid. The colour is the per-channel median of those pixels as shares of the white, capped at 1.2.
- The paper right around the tube. The map is smooth and can be off at one tube, so the reader looks at a band of paper around the ring, from a quarter to 1.2 times half the ring's short side out. Pixels in the band that are pale (at least 0.45 of the paper's light) and neutral (their colour spread under 12% of their brightness) count as paper. With at least 20 such pixels in the sample the reader takes, their median share of the map corrects the white for this tube. With fewer, the map alone gives the white. The band only corrects the white. It never decides which pixels are liquid, because a tube can tint the paper beside it with its own colour.
- The hue. The corrected colour is converted to CIELAB (D65) and its hue angle taken: `atan2(b, a)` in degrees (`labHue`, `src/lib/color.ts`). Pink sits low, yellow high.
- The hue range. The white is only known so well, so each tube also gets the range of hues it could have: under the paper on each side of it (left, right, above, below, for each side with at least 8 of the sampled paper pixels), under the band's paper as one white for the whole tube, and, with paper on fewer than two sides, under the whole photo's white. In even light these agree. The reader then widens the range to at least 2° either side of the hue (`QC.hueFloor`, `src/lib/readers.ts`), about how much photos of the same tubes differ under a lamp, in shade or at another exposure.
- Clear pixels: how many liquid pixels the ring has. Glare: pixels inside a ring the grower added by a tap that fail the liquid test (glare, a bubble, a reflection). Size: the box of a ring the finder drew.
- Clipping. A camera records all light past its top as one value, and a phone's tone curve may lower that value below 255 but keeps those pixels together. So per channel, the photo's clip level is a value of 228 or more (`PILE_FLOOR`) where pixels pile up: at least 4 times the count just below (`RISE`), counted 2 values either way for the JPEG's smear (`SPREAD`), with under a twentieth as many pixels above it, and at least 1 pixel in 10,000. With no such pile the level is 255. A set of pixels is clipped when a quarter of it (`CLIP_SHARE`) sits on the level or one above, in any channel. Every set a colour or a white comes from goes through that test: the liquid, the paper band, each side used for the range, the white map at the tube, and the whole photo's white where the range uses it. A clipped tube has no colour to read. This is a heuristic, checked on synthetic photos and the public real photos, not a measured limit for phone JPEGs.

## 4. The scale between the two controls

`readCalibrated` in `src/lib/readers.ts`. Each sample's place on the scale is

    s = (sample hue − negative control hue) / (positive control hue − negative control hue)

so the negative control sits at 0 and the positive control at 1. The controls set the scale and get no score themselves. Reading against the run's own controls means a shift that moves the whole run, such as a master-mix lot or the light, moves the scale with it.

The reader can take several controls of each kind, as the public photos have. In the app there is always one positive and one negative control, from the grower's first two taps.

## 5. The curve and the two cutoffs

A logistic curve turns `s` into a score. Every saved read keeps it, and a held tube's reason shows it ("Between the controls (56%)"):

    score = 1 / (1 + exp(−(w0 + w1 × s)))

with `w0 = −3.638` and `w1 = 7.737` (`params.model` in `data/eval.json`). A sample the colour of the negative control scores about 3%, one the colour of the positive control about 98%, one halfway about 56%.

The cutoffs are `params.band` in `data/eval.json`: 0.8 and 0.2. A score of 80% sits at `s` = 0.65, about 0.65 of the way from the negative control to the positive. A score of 20% sits at `s` = 0.29. The cutoffs were chosen, not fit, and sit evenly either side of 50%.

The score is a model score, not the chance that a field has disease. The curve was fit to the synthetic runs' mix of tubes (section 9), so its percentages describe those runs, not real canola runs.

## 6. Called or held

A sample is called only when every end of its own hue range, read against every end of both controls' ranges, gives the same answer:

- Positive when the lowest score any of those combinations gives is 80% or more.
- Negative when the highest is 20% or less.
- Held otherwise. If the tube's own score is between 20% and 80% the reason is "Between the controls (NN%). Read by eye." If its score is outside that band but the range crosses a cutoff, the reason is that the photo can't pin its colour down closer than a span of scores, and the run gets a note to retake it in even light.

The grower then taps each held sample Yellow or Pink on the Result screen. A tap fills in a held tube only. It never changes a call the reader made.

## 7. Every check and hold reason

Run checks come first, in this order. The first that fails refuses the run: every sample is held with that reason and none is called.

| Check | Number | Reason the app shows (ends) | The run is |
|---|---|---|---|
| No measured positive control, or no measured negative control | | "Retake the photo with both controls in clear view." | Photo not read |
| A control is clipped | | "Too bright at the positive (or negative) control. Retake with less light." | Photo not read |
| Several negative controls disagree | the spread of their hues is at least half of (strongest positive control hue − lowest negative control hue) | "one may be contaminated. This run is invalid, so don't use its results." | Invalid run |
| Positive control not yellower than the negative | | "The positive control should be yellow and the negative pink. This run is invalid, so don't use its results." | Invalid run |
| Controls too close | under 20° of Lab hue apart (`QC.minControlGap`) | "This run is invalid. Rerun with fresh reagents." | Invalid run |

A control ring with no liquid colour is left out, and the run is refused only when no positive or no negative control is left with a colour. In the app there is one of each, so no colour in either control's ring refuses the run. The negative-control check can't fire in the app, which has one negative control. Both apply to the public photos, which can have several controls.

What decides between the two outcomes is one rule in `src/app/run.ts` (`outcomeLabel`, `saysRetake`): a refused run is Photo not read when its reason asks for a retake (or says it can't find a control, as runs saved by an older build do), and Invalid run otherwise. A Photo not read run offers Retake photo, which goes back to the photo step of the same run and keeps the guide's progress. On either kind, the grower's taps are kept as notes and count for nothing.

Then each sample, in this order. The first that applies holds it:

| Check | Number (`src/lib/readers.ts`) | Reason |
|---|---|---|
| No liquid colour in the ring | | "No liquid colour found." |
| Clipped | quarter of a set on the clip level | "Too bright here. Retake with less light." |
| Too few clear pixels | under 25 (`QC.minClear`) | "Too few clear pixels (glare, a bubble or low volume)." |
| Mostly glare (rings the grower added) | glare over 1.5 times the clear pixels | "Mostly glare or reflection." |
| Much bigger than the others (rings the finder drew, with 3 or more drawn) | box over 3 times the median box (`QC.maxAreaShare`) | "Much bigger than the other tubes, so it may take in paper or table. Read by eye." |
| Too pale | colour strength (Lab chroma) under 30% of the controls' mean (`QC.minChromaShare`) | "Too pale to read against the controls." |
| Between the cutoffs | score between 20% and 80% | "Between the controls (NN%). Read by eye." |
| The photo's light leaves doubt | the range crosses a cutoff | "This photo can't pin its colour down closer than NN% to NN% like the positive control. Read by eye." |
| Light added on top (experimental, this branch only, a tube the rows above would call) | an even layer of light over the line between the controls of 0.12 of the paper's white or more (`addedLight`, `QC.maxAddedLight`) | "Light on this tube (a flash, lamp or window) may change its colour. Read by eye." |

Warnings that let the run be read:

- A control with under 25 clear pixels: "A control has very few clear pixels, so the scale itself is uncertain."
- A sample more than 15% past the positive control (`s` over 1.15, `QC.weakControlS`): "The positive control is weaker than N samples. Check it before trusting the run."
- Samples held only for the light: a note asking for a retake in even light, not too bright, with paper in view around each tube.
- Samples held for light added on top (experimental): a note asking for a retake with the flash off and no lamp or window shining on the tubes.
- With several positive controls, one less than halfway from the mean negative control hue to the strongest positive control hue: "One positive control barely changed colour." Not reachable in the app.

## 8. The spray rule

Spray advice comes from the test picked on New run (`src/app/assays/`). Sclerotinia on canola has PathoScan's rule: treat at 2 positives of 8 samples (`rule` in `src/app/assays/sclerotinia.ts`). The rule applies only to a valid run with exactly 8 samples (`treatAtFor`, `src/app/run.ts`).

Positives count the reader's positive calls plus the grower's Yellow taps on held tubes (`tally`, `src/app/run.ts`). The run is Treat once that count reaches 2, and Don't treat once even every untapped held tube turning Yellow couldn't reach 2. In between, the run waits on the grower, and Runs shows how many held tubes are left to call ("Call 2 held tubes"). A run keeps the rule it was read under, so a later change to the rule doesn't change saved runs.

Another PathoBox test, or a Sclerotinia run with fewer than 8 samples, gets no spray advice. It shows "No advice" once every held tube is called. An Invalid run or Photo not read gets no advice either.

## 9. How the model was fit, and what that means for trust

`npm run eval` (`scripts/eval.ts`, with `src/lib/evaluate.ts` and `src/lib/synth.ts`) does the fit and the scoring. `data/eval.json` holds the result, generated on November 20, 2026.

- The runs are drawn pixel by pixel by `src/lib/synth.ts`: a positive control, a negative control and 8 samples on white paper, from a model of phenol red's pink and yellow forms. Fill height, glare, bubbles, paper tint, shade, noise, the light's colour (2,700 to 6,500 K) and exposure (−1 to +1 stop) vary run to run, and so does a pH shift that moves the whole run, controls included, up to 0.2 of the way toward pink or yellow. 40% of samples are truly positive. Of the positives, 79% turn yellow, 14.5% orange, and the rest never change enough to see. 8% of negatives turn orange from an acidic extract. Half the runs are typical and a tenth each are one of five hard cases: a weak positive control, an acidic extract, glare, a bubble, low volume (`setup` in `data/eval.json`). These are assumptions, not measurements.
- The curve was fit by logistic regression on `s` (`fitLogistic`, `src/lib/evaluate.ts`) over 600 training runs, seeds 1 to 600. Of their 4,800 samples, it used the 2,792 that the checks in section 7 let through (the `fit` line `npm run eval` prints).
- It was scored on 2,000 other runs, seeds 100001 to 102000, 16,000 samples. The reader got 256 wrong and held 7,634 (48%). Of the samples it called, 96.9% were right. A single fixed cut on the camera's hue (23.5°, `params.cut`), the best one for the training runs, got 1,249 wrong.
- The check thresholds in sections 3 and 7 were set by hand and checked on the synthetic runs and the public SARS-CoV-2 photos (`npm run eval:real`).
- The eval reads the drawn image directly. The app's own photo path (the shrink, the saved JPEG, the grower's taps) is covered by `scripts/lamp-sweep.ts` on synthetic runs and `scripts/check-app-path.ts` on real photos. The lamp sweep's photos are at reading size, so the shrink leaves them as they are.

What that means: the curve and cutoffs are only as right as the synthetic runs are like real ones. No number was fit to PathoScan's photos. That keeps the private checks honest, but it also means the percentages have never been fit to a real canola tube. The held share on real runs could be higher or lower than on the synthetic ones. Treat the score as a ranking between the two controls, and the cutoffs as a starting point to refit once marked canola runs exist.

## 10. Known weaknesses, and what would fix each

1. A positive whose colour barely changed can be called negative. It sits next to the negative control, so no check or cutoff can catch it. This is 222 of the 256 synthetic errors, and the reader held 190 more like them (`test.byKind.unchanged` in `data/eval.json`). No colour reader can get these right. Only more marked real runs would show how common they are.
2. A weak positive control, or a negative control gone partly orange, still sets the scale. The only checks on the controls' colour are the 20° gap and their order. A shrunken scale can call a faintly orange negative positive or push a weak positive toward negative, and the app only warns once a sample reads more than 15% past the positive control. Fix: a minimum colour for the positive control, set from failed-control runs.
3. Some quality checks skip the controls. Glare, size and paleness are checked on samples only, and a control with few clear pixels only raises a warning. Fix: apply the sample checks to the controls. It is a small change in `readCalibrated`.
4. Phenol red reads acidity, not DNA. An acidic plant extract can turn a negative orange, which is the other 34 synthetic errors. Fix: a photo of the tubes before heating, to compare each tube with its own start colour. Untested.
5. Browsers decode a photo a little differently. Until December 1 the browser's canvas shrank each photo, and Chromium and WebKit (the engine Safari is built on) shrink differently, so a tube near the 20% cutoff could be held in one and negative in the other. The app now shrinks in its own code (section 1). Measured on December 1 in Playwright's Chromium and WebKit on Windows: both decode a JPEG with no colour profile to the same pixels, and given the same pixels both save the same JPEG, so the saved photo, every call and every score are the same, but for the last digits of the engines' own maths. An end-to-end test checks this on a large synthetic photo. A photo in Display P3 still decodes apart in some pixels, since the two engines convert it to sRGB a little differently: up to 1 level on a synthetic Display P3 JPEG the end-to-end test makes. That can move a score a little. What a real phone does is unmeasured: Safari on an iPhone decodes and converts colour with Apple's own code, not the code in Playwright's WebKit, and the camera's processing and the way the phone hands the photo to the page come before the app. Fix: read the same photos in the app on an iPhone and an Android phone and compare the saved files.
6. Clipping can hide. The clip check is a heuristic. A tone curve that takes more than about a third of a stop off the highlights moves the clip level below 228, where the reader doesn't look. The level is one per photo, so a phone that tone-maps parts of the photo differently can hide clipping in some of them. A thin layer of clipped light, or one the JPEG smears widely, may not stand out. Then a tube read against that white can be called wrong with confidence. Synthetic run seed 3, as a row one stop brighter and then darkened 0.4 stop, has its acidic negative called positive at 97% with nothing held for it (`npx tsx scripts/lamp-sweep.ts --seeds 3 --lamps ',' --ev 1 --casts ',' --mixed ',' --darken 0.4 --darken-mixed ','`). Evenly lit paper with nothing brighter can also look like a pile, and then the reader holds tubes it could have read. Fix: none in code yet. Shade and even light avoid it.
7. A very warm light over the whole scene breaks the white. On synthetic seeds 0 to 99, each as a row and as two rows of five, read through the app's photo path once in even light and once under an 1,800 K cast (400 photos), the cast made 39 wrong calls. 23 of them are tubes that even light called right or held: 13 clean negatives and 4 acidic negatives called positive, 4 orange and 2 yellow positives called negative. The rest were already wrong in even light (`npx tsx scripts/lamp-sweep.ts --seeds 0-99 --lamps ',' --ev ',' --casts 1800 --mixed ',' --darken ',' --darken-mixed ','`). Fix: none in code yet. Retake in daylight or under a white lamp.
8. Many tubes are held: 48% on the synthetic runs, which are half hard cases on purpose. A hold costs a look by eye. Fix: refit the curve and cutoffs on marked real runs, and move the cutoffs once PathoScan says which costs a grower more, a missed positive or a false alarm.
9. A tube with no paper visible beside it is read against the white map alone, which is smoothed over an eighth of the photo, and its range takes in the whole photo's white. Under a lamp it is held more often. Fix: keep paper in view around each tube, which the Photo screen asks for.
10. The reader can't see some setup errors. It can't tell which test a photo shows, so a different test left on Sclerotinia on canola gets Sclerotinia advice. A sample tapped as a control goes unnoticed unless its colour makes the run invalid. A tube left unringed makes the run read one sample short. The app does show "Read 7 samples" and says a full kit has 8. A wrong volume doesn't show.
11. An end photo can't say when a tube changed colour, so it can't tell a late, non-specific change from a real one. Colour isn't severity either: LAMP saturates, so how yellow a tube ends says little about how much target it started with. Fix: frames over time from the box, which the app doesn't have.
