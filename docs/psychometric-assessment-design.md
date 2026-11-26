# Psychometric Assessment — Design Document

**Status:** Approved and built (local commits, not yet deployed) · **Date:** 2026-09-10

> Implementation notes (what differs from or refines the plan below):
> - Router: `api/src/routes/psychometricRoutes.js`, mounted at `/api/psychometric`.
> - Submit responds immediately; the AI narrative and the notifications run in
>   the background. `psychometric_results.narrative_status` tracks it
>   (`pending` → `ready`, or `skipped` when AI is off, `failed` on error, with a
>   "Generate interpretation" button on the report to retry).
> - The narrative is stored as JSON `{overall, dimensions: {id: text}}`.
> - Notifications: a new `notices` table (per-user, with a link) feeds the
>   existing bell, which is now shown to assessors as well as admins. The
>   inviter also gets an email.
> - Rounding: a neutral answer (3 on a 5-point scale) maps to 5.5 and rounds
>   to 6/10, still in the "moderate" band.
> - Structure (dimensions/statements) locks as soon as any invited candidate
>   starts answering; names and descriptions stay editable.

A new, self-contained module that lets an organization administer a
personality / aptitude questionnaire to a candidate, score it automatically,
and produce an interpretive report the moment the candidate submits. It works
"like Central Test": send an assessment, the candidate answers and submits,
the assessor receives a notification and a report.

---

## 1. Goals

- Administer a **questionnaire** (statements answered on an agreement scale),
  entirely separate from the exam engine, under its own nav tab.
- **Superadmin controls availability per company** (on/off), exactly like the
  AI feature toggle.
- **Company supplies the content** — its own dimensions, statements and scale.
  The engine is a neutral host and owns no proprietary instrument.
- On submit: **instant deterministic scoring** followed by an **AI-written
  narrative report**; the assessor is **notified** and can read/export it.

## 2. Non-goals (deliberately excluded)

- No right/wrong answers, no pass/fail, no marks, no proctoring wall, no
  camera/screen gate (personality assessments are not invigilated this way).
- We do **not** ship CTPI-R content or any third-party instrument. CTPI-R is
  proprietary to Central Test; the shared report is a format reference only.
- No re-use of exam tables — a clean, parallel schema.

## 3. Why it is separate from exams

| | Exam | Psychometric assessment |
|---|---|---|
| Item type | MCQ / essay / … | Statement on a Likert scale |
| Correctness | Right/wrong, marks | No right answer |
| Output | Score, pass/fail | Trait profile + narrative |
| Supervision | Camera + screen share | None |
| Marking | Auto + assessor | Deterministic scoring + AI narrative |

Sharing the exam engine would tangle both. This module reuses only the
cross-cutting plumbing: accounts, email, the notification bell, the
superadmin per-company toggle pattern, and the AI layer.

---

## 4. Data model

New tables (all additive; migrations run at API start like every other):

```
psychometric_tests
  id, company_id, title, intro TEXT, scale_points INT (e.g. 5),
  scale_labels JSON (["Strongly disagree",...,"Strongly agree"]),
  status ENUM('draft','published','archived'), created_by, created_at

psychometric_dimensions
  id, test_id, name, description TEXT, cluster VARCHAR (optional grouping),
  position INT

psychometric_items
  id, test_id, dimension_id, prompt TEXT, reverse TINYINT(1) DEFAULT 0,
  position INT

psychometric_invites
  id, test_id, candidate_id, status ENUM('sent','in_progress','submitted'),
  invited_by, invited_at, submitted_at
  UNIQUE(test_id, candidate_id)

psychometric_responses
  id, invite_id, item_id, value TINYINT   -- 1..scale_points
  UNIQUE(invite_id, item_id)

psychometric_results
  id, invite_id, scores JSON,             -- {dimension_id: {raw, score10, pct}}
  narrative MEDIUMTEXT,                    -- AI report (per-dimension + overall)
  model VARCHAR, created_at
```

`ON DELETE CASCADE` down the tree (test → dimensions/items → invites →
responses/results), and `companies.psychometric_enabled TINYINT(1) DEFAULT 0`.

---

## 5. Content authoring (company supplies items)

Because content is client-supplied, authoring must be easy. Two ways:

1. **In-app builder** — create a test, add dimensions, add items under each
   (statement + reverse flag). Fine for small instruments.
2. **Spreadsheet upload (primary)** — the company uploads one file:

   | Column | Meaning |
   |---|---|
   | `dimension` | Trait name (rows with the same value group together) |
   | `dimension_description` | Optional, first row per dimension wins |
   | `statement` | The item text shown to the candidate |
   | `reverse` | `yes`/`1` if agreement should *lower* the score |

   The scale (number of points + labels) is set once on the test. The
   existing CSV/XLSX parsing from the AI attachment work is reused to read it.

> **Reverse scoring** matters: a well-built instrument mixes positively and
> negatively worded statements to counter acquiescence bias. A reverse item's
> value is flipped (`scale_points + 1 - value`) before it contributes.

---

## 6. Superadmin toggle

Identical pattern to the AI switch already shipped:

- `companies.psychometric_enabled` column.
- `POST /super/companies/:id/psychometric { enabled }` (audit-logged).
- A toggle row in the superadmin company-detail panel.
- Every psychometric route is gated: disabled → 403; the nav tab is hidden.

---

## 7. Candidate flow

1. Assessor assigns a **published** test to a candidate → an invite row is
   created and an **email** is sent (reusing the mailer, links to the portal).
2. Candidate signs in, opens **My assessments**, starts the assessment.
3. Answers statements on the scale. **Responses autosave** per answer (same
   pattern as exam answers) so a dropout resumes cleanly. No timer, no camera.
4. Submits. Submission is final; scoring + report run immediately.

Candidates never see scores or the report unless the company later chooses to
share it (out of scope for v1 — assessor-facing only).

---

## 8. Scoring (deterministic, not AI)

At submit, for each dimension:

```
adjusted(value, reverse) = reverse ? (scale_points + 1 - value) : value
raw      = mean(adjusted values of the dimension's answered items)
score10  = round( (raw - 1) / (scale_points - 1) * 9 + 1 )   // → 1..10
pct      = round( (raw - 1) / (scale_points - 1) * 100 )      // → 0..100
```

This is exact, reproducible arithmetic — defensible and identical every time.
Stored in `psychometric_results.scores`. (Norm-based sten scoring against a
reference population is a **future** option; v1 uses the simple linear scale
above, which needs no norm tables.)

## 9. AI narrative report

After scoring, one AI call turns the numbers into prose:

- **Input:** the test title, and for each dimension its name, description, and
  computed `score10` — **never the raw answers**, so the AI interprets the
  scores, it does not invent them.
- **Output:** a short interpretation per dimension (what a high/mid/low score
  suggests for that trait) plus an overall summary paragraph.
- Runs on the AI layer already built (Opus 5 for quality, since this is a
  one-shot report, not interactive), gated behind the company's AI toggle.
- **Graceful degradation:** if AI is disabled for the company or unconfigured,
  the report still renders with the dimension bars and scores; only the prose
  is omitted (with a note). The assessment never depends on AI to function.
- The house rules already in place apply: clean plain text, no em/en dashes.

## 10. Assessor / admin side

- **Notification** on submit (the existing bell): "Candidate X submitted
  assessment Y."
- **Psychometric tab** lists tests and, per test, the invited candidates with
  status (sent / in progress / submitted).
- Opening a submitted invite shows the **report**: a bar per dimension
  (1–10, coloured by band), the AI interpretation under each, and the overall
  summary. Mirrors the CTPI-R layout (dimension rows with scale bars).
- **PDF export** of the report (reusing the pdfkit setup already used for
  exam exports).

## 11. Navigation & permissions

- New sidebar item **"Psychometric"** for admin and assessor, shown only when
  the company's toggle is on.
- Candidates get **"My assessments"** in their portal when they have an invite.
- Assessor access can be gated by a permission later (like `manage_guests`);
  v1: any admin/assessor of the company.

## 12. API surface (new `/api/psychometric` router)

```
Staff:
  GET    /tests                     list company tests
  POST   /tests                     create test (title, scale)
  GET    /tests/:id                 test with dimensions + items
  PUT    /tests/:id                 edit test / publish / archive
  POST   /tests/:id/upload          import dimensions+items from CSV/XLSX
  POST   /tests/:id/dimensions      add dimension
  POST   /tests/:id/items           add item
  POST   /tests/:id/invite          invite candidate(s)  (emails)
  GET    /tests/:id/invites         invited candidates + status
  GET    /invites/:id/report        computed report (staff)
  GET    /invites/:id/report.pdf    PDF export

Candidate:
  GET    /my                        my assessments (invites)
  GET    /my/:inviteId              items to answer (no scoring info)
  PUT    /my/:inviteId/answer/:itemId   autosave one answer
  POST   /my/:inviteId/submit       finalize → score + report + notify

Superadmin:
  POST   /super/companies/:id/psychometric { enabled }
```

## 13. Report layout (reference: the shared CTPI-R PDF)

- Header: candidate name, assessment title, date.
- One row per dimension: label on the left, a horizontal 1–10 bar with the
  score marked, the numeric score on the right; grouped by cluster if the
  test defines clusters.
- Under each dimension (or in a following section): the AI interpretation.
- Closing: overall summary paragraph.
- Colour bands (e.g. low 1–3, mid 4–7, high 8–10) using the existing theme
  tokens, brand-red accents.

## 14. Build phases

1. **Schema + superadmin toggle** — tables, migrations, per-company switch.
2. **Authoring** — create test, dimensions/items, CSV/XLSX upload, publish.
3. **Candidate runner** — invite email, answer screen, autosave, submit.
4. **Scoring + report** — deterministic scores, AI narrative, results storage.
5. **Assessor views + notification + PDF export.**
6. **Polish + i18n (en/fr) + end-to-end tests**, then local commit.

Each phase is independently testable; all commits stay local until you
approve deployment (same rule as the current batch).

## 15. Decisions (approved 2026-09-10)

1. **Scale:** configurable points per test, default 5.
2. **Who can create tests:** admins only. Assessors can view tests, invite
   candidates and read reports, but cannot create or edit tests.
3. **Candidate visibility:** assessor-only for v1; candidates never see scores.
4. **AI report:** on whenever the company's AI toggle is on, with the graceful
   fallback in §9.
5. **Norms:** simple linear 1–10 for v1 (no norm tables).
