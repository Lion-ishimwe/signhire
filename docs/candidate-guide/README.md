# Candidate Guide

The PDF that explains Signhire to candidates: signing in, the first sign-in,
the dashboard, exams with camera and screen sharing, submitting, results,
interviews (self-recorded and live), the candidate card and troubleshooting.
Signhire branding, English. No contact number is printed: candidates are
sent to the organisation that invited them.

## Where it is used

- Attached to the account email of every new candidate (`api/src/routes/userRoutes.js`,
  `api/src/careers/candidates.js`, through `api/src/guide.js`).
- Served publicly at `/api/help/candidate-guide.pdf` (`?download=1` to download).
- Shown inside the app on the **Help** page (`web/src/pages/Help.jsx`), in the
  candidate menu, and linked from the candidate dashboard.

All three read one file: `api/src/assets/candidate-guide.pdf`.

## Rebuilding it

```
node docs/candidate-guide/build.mjs
```

The text and the positions of the numbered markers are in
`build.mjs`. The pictures are in `shots/`: screenshots of a 1280 x 800 browser
window taken at 1.5x from **local demo data only** (a fictional candidate and
illustrated people in place of the webcam), never from production. To refresh a
picture, replace the PNG of the same name; if the layout of that screen moved,
adjust the marker boxes of that figure in `build.mjs` (CSS pixels of the
1280-wide window). The two browser prompts (allow the camera, share the entire
screen) are drawings, because a browser's own windows cannot be screenshotted.

Commit the rebuilt PDF together with the changed pictures, then deploy: the
email attachment, the public link and the Help page all pick up the new file.

## Status in Signhire

The guide is built: 19 pages, with the Signhire logo (`logo.png`, cropped from
`docs/brand/signhire-logo.png`), the Signhire colours and 20 screenshots of the
current design in `shots/`. The Help links in the app appear by themselves
because `api/src/assets/candidate-guide.pdf` exists.

The screenshots were taken by `capture.mjs` (usage at the top of that file). It
needs a throwaway database freshly seeded with `npm run seed`, the API and the
web app running against it, Chrome or Edge, and `puppeteer-core` installed in
the folder you run it from. It signs in with the seed's demo accounts, takes
the SQL-101 quiz, creates two interviews and writes every PNG plus, per screen,
a list of element positions to copy into `crop` and `marks` in `build.mjs`.
In the browser of that script only, the camera, microphone and shared screen
are drawings and the on-device face check is answered by a stub (a drawing is
not a face); the app itself is not changed. Run its `help` stage after a first
build, because the Help page shows the PDF, then build once more. To keep it
away from a running demo, point it at its own API and web app with the
`APP_URL` and `API_URL` environment variables.
