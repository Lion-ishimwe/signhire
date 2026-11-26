# Signhire

Secure online assessments, interviews and hiring in one platform: proctored
exams, recorded and live video interviews, psychometric assessments, surveys,
careers pages and reports.

| Folder | What it is |
| --- | --- |
| `web/` | React + Vite single-page app (English and French) |
| `api/` | Node.js + Express API on MySQL |
| `deploy/` | Server files: nginx, systemd units, release, backup and health scripts |
| `docs/` | Brand logo, candidate guide builder, design notes |

## Run it on your PC

Needs Node 22 (20 works) and MySQL 8 or newer.

1. Create an empty database: `CREATE DATABASE signhire CHARACTER SET utf8mb4;`
2. Copy `api/.env.example` to `api/.env` and fill in the database user and
   password and a `JWT_SECRET`. The tables are created automatically when the
   API starts.
3. Start the API (port 4330) and the web app (port 5350):

   ```
   cd api && npm ci && npm run dev
   cd web && npm ci && npm run dev
   ```

4. Open http://localhost:5350.

## The first account

A new Signhire database is empty: no companies, users or exams. Create the
platform owner once, then sign in and add organisations from the Superadmin
screen:

```
cd api
SUPERADMIN_EMAIL=you@company.com SUPERADMIN_PASSWORD='a strong password' npm run create-superadmin
```

The account must choose a new password at first sign-in.

`npm run seed` is different: it fills an empty database with a demo company,
demo users and two demo exams. Use it only for local development and for the
test suites (`npm test -- --seed --start-api`), never on the live server.

After `npm run seed`, `npm run seed:demo` adds a month of invented activity to
that demo company (candidates, results, work waiting, live sessions,
interviews, open positions with applicants), so every block of the dashboard
has something to show. It refuses to run without the demo company or twice.

## Email

Without SMTP settings every email is only stored in the in-app outbox. To send
real email set `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS` and
`SMTP_FROM` in `api/.env` (see `deploy/env.production.example`).

## Documents to sign

A module switched on per organisation by the superadmin. A sender uploads a PDF,
adds the signers with their order (people with the same number sign at the same
time), places each signer's fields on the pages and sends it. Each level is
emailed a private link when the level before it has finished. Someone signed in
to the account with the same email signs straight away; anyone else confirms a
one-time code sent to that address. When everyone has signed, the signed PDF is
produced with a certificate page. Files are kept under `UPLOAD_DIR`
(`documents/` and `documents-signed/`), so that folder must be backed up.
Code: `api/src/documents/`, `api/src/routes/documentRoutes.js`,
`api/src/routes/signRoutes.js`, `web/src/pages/documents/`,
`web/src/pages/public/SignPage.jsx`.

## Brand

Blue `#0055FF`, green `#0AD5A1`, navy `#06042E`, typeface Plus Jakarta Sans.
The design tokens live at the top of `web/src/styles.css`; the logo component
is `web/src/components/Logo.jsx` and the original artwork is
`docs/brand/signhire-logo.png`.

## Candidate guide

The Help page and the guide attached to candidate emails appear once the PDF
has been built with Signhire screenshots: see `docs/candidate-guide/README.md`.
Until then the Help links stay hidden.

## Deployment

See `deploy/README.md`. For a brand-new server skip the "restore from backup"
steps: create the empty database, start the API, then run
`npm run create-superadmin` as above.
