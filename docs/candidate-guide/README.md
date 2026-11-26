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

The guide has not been built for Signhire yet: `shots/` and the PDF are not in
the repository, because the previous pictures showed another product. Take the
screenshots listed in `build.mjs` from a local demo database (`npm run seed`)
with the Signhire design, put them in `shots/`, add `logo.jpg` (the Signhire
logo), then run the build. The Help links in the app appear by themselves once
`api/src/assets/candidate-guide.pdf` exists.
