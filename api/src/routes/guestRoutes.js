import { Router } from 'express';
import { pool } from '../db.js';
import { audit } from '../audit.js';
import { requireAuth, requireRole, normalizeGuestPerms } from '../auth.js';
import { validateQuestion, saveOptions } from './bankRoutes.js';
import { listStages } from '../careers/pipeline.js';
import { guestMemberships, visibleCandidates, grantsOf, guestFiles, inScope } from '../careers/guests.js';
import { uploadPath, MIME } from '../uploads.js';
import { numberQuestions } from '../questionNumbers.js';

// Guest portal: read-only, account-based, time-bound, permission-gated.
const router = Router();
router.use(requireAuth, requireRole('guest'));

router.use(async (req, res, next) => {
  const [[u]] = await pool.query(
    'SELECT guest_expires_at, guest_view_answers, guest_view_report, permissions FROM users WHERE id = ?', [req.user.id]
  );
  if (!u) return res.status(401).json({ error: 'Account not found' });
  if (u.guest_expires_at && new Date(u.guest_expires_at) < new Date()) {
    return res.status(403).json({ error: 'This guest account has expired' });
  }
  req.guest = u;
  req.perms = normalizeGuestPerms(u.permissions, u);
  next();
});

// Exams this guest can view, with candidate results
router.get('/exams', async (req, res) => {
  const [rows] = await pool.query(
    `SELECT e.id, e.code, e.title, e.pass_mark,
            g.review, g.can_comment, g.can_edit,
            (SELECT COALESCE(SUM(q.marks),0) FROM exam_questions eq JOIN questions q ON q.id = eq.question_id
             WHERE eq.exam_id = e.id) AS max_score
     FROM guest_exams g JOIN exams e ON e.id = g.exam_id AND e.deleted_at IS NULL
     WHERE g.guest_id = ? ORDER BY e.id DESC`,
    [req.user.id]
  );
  res.json({
    permissions: { ...req.perms, expires_at: req.guest.guest_expires_at },
    exams: rows,
  });
});

async function guestExam(req, res) {
  const [[exam]] = await pool.query(
    `SELECT e.*, g.review AS review_share, g.can_comment, g.can_edit
     FROM guest_exams g JOIN exams e ON e.id = g.exam_id AND e.deleted_at IS NULL
     WHERE g.guest_id = ? AND e.id = ?`,
    [req.user.id, req.params.examId]
  );
  if (!exam) res.status(404).json({ error: 'Exam not accessible' });
  return exam;
}

// ---------------- Exam review (pre-delivery) ----------------
// Full question paper for a review-shared exam, correct answers included —
// that is the point of reviewing.
router.get('/exams/:examId/questions', async (req, res) => {
  const exam = await guestExam(req, res);
  if (!exam) return;
  if (!exam.review_share) return res.status(403).json({ error: 'This exam was not shared for review' });
  const [questions] = await pool.query(
    `SELECT eq.position, q.id, q.parent_id, q.type, q.prompt, q.marks, p.stem_kind AS section_kind, p.prompt AS section_prompt
     FROM exam_questions eq
     JOIN questions q ON q.id = eq.question_id
     LEFT JOIN questions p ON p.id = q.parent_id
     WHERE eq.exam_id = ? ORDER BY eq.position`,
    [exam.id]
  );
  const [options] = await pool.query(
    `SELECT o.id, o.question_id, o.label, o.is_correct FROM question_options o
     JOIN exam_questions eq ON eq.question_id = o.question_id WHERE eq.exam_id = ? ORDER BY o.position`,
    [exam.id]
  );
  const [[{ taken }]] = await pool.query('SELECT COUNT(*) AS taken FROM attempts WHERE exam_id = ?', [exam.id]);
  numberQuestions(questions);
  res.json({
    exam: { id: exam.id, code: exam.code, title: exam.title, status: exam.status, duration_minutes: exam.duration_minutes },
    can_comment: !!exam.can_comment,
    can_edit: !!exam.can_edit && taken === 0,
    locked: taken > 0,
    questions: questions.map((q) => ({ ...q, options: options.filter((o) => o.question_id === q.id) })),
  });
});

router.get('/exams/:examId/comments', async (req, res) => {
  const exam = await guestExam(req, res);
  if (!exam) return;
  if (!exam.review_share) return res.status(403).json({ error: 'This exam was not shared for review' });
  const [rows] = await pool.query(
    `SELECT c.*, LEFT(q.prompt, 80) AS question_prompt
     FROM exam_comments c LEFT JOIN questions q ON q.id = c.question_id
     WHERE c.exam_id = ? ORDER BY c.id`,
    [exam.id]
  );
  res.json(rows);
});

router.post('/exams/:examId/comments', async (req, res) => {
  const exam = await guestExam(req, res);
  if (!exam) return;
  if (!exam.review_share || !exam.can_comment) {
    return res.status(403).json({ error: 'You are not permitted to comment on this exam' });
  }
  const body = String(req.body?.body || '').trim().slice(0, 2000);
  if (!body) return res.status(400).json({ error: 'Comment text required' });
  await pool.query(
    'INSERT INTO exam_comments (exam_id, question_id, user_id, user_name, role, body) VALUES (?, ?, ?, ?, ?, ?)',
    [exam.id, req.body?.question_id || null, req.user.id, req.user.name || '', 'guest', body]
  );
  res.status(201).json({ ok: true });
});

// A reviewer with edit rights may revise a question's prompt/options/marks —
// only while nobody has attempted the exam.
router.put('/exams/:examId/questions/:qid', async (req, res) => {
  const exam = await guestExam(req, res);
  if (!exam) return;
  if (!exam.review_share || !exam.can_edit) {
    return res.status(403).json({ error: 'You are not permitted to edit this exam' });
  }
  const [[{ taken }]] = await pool.query('SELECT COUNT(*) AS taken FROM attempts WHERE exam_id = ?', [exam.id]);
  if (taken > 0) return res.status(409).json({ error: 'Candidates have attempted this exam — questions are locked' });
  const [[q]] = await pool.query(
    `SELECT q.* FROM exam_questions eq JOIN questions q ON q.id = eq.question_id
     WHERE eq.exam_id = ? AND q.id = ?`,
    [exam.id, req.params.qid]
  );
  if (!q) return res.status(404).json({ error: 'Question not in this exam' });
  const { prompt, options = [], marks } = req.body || {};
  const err = validateQuestion({ type: q.type, prompt, options });
  if (err) return res.status(400).json({ error: err });
  await pool.query(
    'UPDATE questions SET prompt = ?, marks = ?, updated_at = NOW(), updated_by = ? WHERE id = ?',
    [String(prompt).trim(), Number(marks) > 0 ? Number(marks) : q.marks, req.user.id, q.id]
  );
  if (q.type !== 'essay') await saveOptions(q.id, options);
  audit(req.user, 'question_updated', `Guest reviewer edited Q#${q.id} of exam ${exam.code}`);
  res.json({ ok: true });
});

// Marks for one exam (needs view_marks permission)
router.get('/exams/:examId/results', async (req, res) => {
  if (!req.perms.view_marks) return res.status(403).json({ error: 'Not permitted to view marks' });
  const exam = await guestExam(req, res);
  if (!exam) return;
  const [rows] = await pool.query(
    `SELECT t.id AS attempt_id, u.name AS candidate_name, u.candidate_no,
            t.status, t.submitted_at, t.total_score
     FROM attempts t JOIN users u ON u.id = t.candidate_id
     WHERE t.exam_id = ? AND t.status IN ('submitted','marked') ORDER BY u.name`,
    [exam.id]
  );
  const [[{ max_score }]] = await pool.query(
    `SELECT COALESCE(SUM(q.marks),0) AS max_score FROM exam_questions eq
     JOIN questions q ON q.id = eq.question_id WHERE eq.exam_id = ?`,
    [exam.id]
  );
  res.json({ exam: { code: exam.code, title: exam.title, pass_mark: exam.pass_mark }, max_score, results: rows });
});

// One candidate's answers (needs view_answers permission)
router.get('/attempts/:attemptId', async (req, res) => {
  if (!req.perms.view_answers) return res.status(403).json({ error: 'Not permitted to view answers' });
  const [[attempt]] = await pool.query(
    `SELECT t.*, u.name AS candidate_name, u.candidate_no, e.code AS exam_code, e.title AS exam_title
     FROM attempts t
     JOIN users u ON u.id = t.candidate_id
     JOIN exams e ON e.id = t.exam_id AND e.deleted_at IS NULL
     JOIN guest_exams g ON g.exam_id = e.id AND g.guest_id = ?
     WHERE t.id = ?`,
    [req.user.id, req.params.attemptId]
  );
  if (!attempt) return res.status(404).json({ error: 'Not accessible' });
  const [questions] = await pool.query(
    `SELECT eq.position, q.id, q.parent_id, q.type, q.prompt, q.marks, p.stem_kind AS section_kind, p.prompt AS section_prompt,
            a.body, a.selected, a.score, a.feedback
     FROM exam_questions eq
     JOIN questions q ON q.id = eq.question_id
     LEFT JOIN questions p ON p.id = q.parent_id
     LEFT JOIN answers a ON a.question_id = q.id AND a.attempt_id = ?
     WHERE eq.exam_id = ? ORDER BY eq.position`,
    [attempt.id, attempt.exam_id]
  );
  const [options] = await pool.query(
    `SELECT o.id, o.question_id, o.label, o.is_correct FROM question_options o
     JOIN exam_questions eq ON eq.question_id = o.question_id WHERE eq.exam_id = ? ORDER BY o.position`,
    [attempt.exam_id]
  );
  numberQuestions(questions);
  res.json({
    can_comment: !!req.perms.comment,
    attempt: {
      id: attempt.id, candidate_name: attempt.candidate_name, candidate_no: attempt.candidate_no,
      exam_code: attempt.exam_code, exam_title: attempt.exam_title,
      status: attempt.status, submitted_at: attempt.submitted_at, total_score: attempt.total_score,
      overall_feedback: attempt.overall_feedback || null,
      reviewer_notes: attempt.reviewer_notes || null,
    },
    questions: questions.map((q) => ({ ...q, options: options.filter((o) => o.question_id === q.id) })),
  });
});

// Guest leaves an internal note on an attempt (needs comment permission).
// Internal notes are visible to guests, assessors and admins - never to the
// candidate.
router.put('/attempts/:attemptId/notes', async (req, res) => {
  if (!req.perms.comment) return res.status(403).json({ error: 'Not permitted to comment' });
  const [[attempt]] = await pool.query(
    `SELECT t.id FROM attempts t
     JOIN exams e ON e.id = t.exam_id AND e.deleted_at IS NULL
     JOIN guest_exams g ON g.exam_id = e.id AND g.guest_id = ?
     WHERE t.id = ?`,
    [req.user.id, req.params.attemptId]
  );
  if (!attempt) return res.status(404).json({ error: 'Not accessible' });
  await pool.query('UPDATE attempts SET reviewer_notes = ? WHERE id = ?',
    [String(req.body?.notes ?? '').slice(0, 4000) || null, attempt.id]);
  res.json({ ok: true });
});

// Exam report (needs view_report permission)
router.get('/exams/:examId/report', async (req, res) => {
  if (!req.guest.guest_view_report) return res.status(403).json({ error: 'Not permitted to view reports' });
  const exam = await guestExam(req, res);
  if (!exam) return;
  const [attempts] = await pool.query(
    `SELECT t.total_score FROM attempts t WHERE t.exam_id = ? AND t.status = 'marked'`, [exam.id]
  );
  const [[{ max_score }]] = await pool.query(
    `SELECT COALESCE(SUM(q.marks),0) AS max_score FROM exam_questions eq
     JOIN questions q ON q.id = eq.question_id WHERE eq.exam_id = ?`,
    [exam.id]
  );
  const percents = attempts.map((a) => (max_score ? (a.total_score / max_score) * 100 : 0));
  const buckets = [0, 0, 0, 0, 0];
  for (const p of percents) buckets[Math.min(4, Math.floor(p / 20))]++;
  res.json({
    exam: { code: exam.code, title: exam.title, pass_mark: exam.pass_mark },
    max_score,
    marked: percents.length,
    avg_percent: percents.length ? Math.round(percents.reduce((s, p) => s + p, 0) / percents.length) : null,
    pass_rate: percents.length
      ? Math.round((percents.filter((p) => p >= exam.pass_mark).length / percents.length) * 100) : null,
    distribution: buckets,
  });
});

// ---------------- Client positions (careers add-on) ----------------
// A guest linked to a client follows the positions that were shared with the
// client's guests, and sees the candidates from the position's visibility stage
// onwards, with the details this guest was granted.
router.get('/positions', async (req, res) => {
  const out = [];
  for (const m of await guestMemberships(req.user.id)) {
    const [allJobs] = await pool.query(
      `SELECT j.id, j.title, j.department, j.location, j.employment_type, j.status, j.closes_at, j.created_at, j.guest_from_stage_id
       FROM jobs j WHERE j.client_id = ? AND j.deleted_at IS NULL AND j.guest_from_stage_id IS NOT NULL AND j.status <> 'draft'
       ORDER BY FIELD(j.status, 'published', 'closed'), j.created_at DESC`, [m.client_id]);
    // a guest may follow every position of the client, or only the ones chosen for them
    const jobs = allJobs.filter((jb) => inScope(m, jb.id));
    const stages = jobs.length ? await listStages(m.company_id) : [];
    const positions = [];
    for (const jb of jobs) {
      const cands = await visibleCandidates(jb, m.grants, stages);
      positions.push({ ...jb, from_stage: stages.find((x) => x.id === jb.guest_from_stage_id)?.name || null, candidate_count: cands.length, hired_count: cands.filter((c) => c.hired).length });
    }
    out.push({ client_id: m.client_id, client_name: m.client_name, industry: m.industry, location: m.location, grants: m.grants, positions });
  }
  res.json({ clients: out });
});

async function sharedJob(userId, jobId) {
  const [[job]] = await pool.query(
    `SELECT j.*, c.name AS client_name FROM jobs j JOIN clients c ON c.id = j.client_id JOIN client_guests g ON g.client_id = j.client_id AND g.user_id = ?
     WHERE j.id = ? AND j.deleted_at IS NULL AND c.deleted_at IS NULL AND j.guest_from_stage_id IS NOT NULL AND j.status <> 'draft'`, [userId, jobId]);
  if (!job) return null;
  const [[g]] = await pool.query('SELECT * FROM client_guests WHERE client_id = ? AND user_id = ?', [job.client_id, userId]);
  if (!inScope(g, job.id)) return null; // not one of the positions chosen for this guest
  return { job, grants: grantsOf(g) };
}

router.get('/positions/:jobId', async (req, res) => {
  const sh = await sharedJob(req.user.id, req.params.jobId);
  if (!sh) return res.status(404).json({ error: 'This position is not shared with you' });
  const stages = await listStages(sh.job.company_id);
  const from = stages.find((x) => x.id === sh.job.guest_from_stage_id);
  const { company_id, created_by, deleted_at, updated_at, ...job } = sh.job;
  res.json({
    job: { ...job, from_stage: from?.name || null },
    grants: sh.grants,
    stages: sh.grants.see_stages && from ? stages.filter((x) => x.position >= from.position && x.kind !== 'rejected').map((x) => ({ id: x.id, name: x.name, kind: x.kind })) : [],
    candidates: await visibleCandidates(sh.job, sh.grants, stages),
  });
});

// A file of a visible candidate: the CV under the CVs grant, or any file the
// staff shared with the client's guests (one by one, per candidate or all at once)
async function guestFile(req, res, key) {
  const [[a]] = await pool.query('SELECT a.id, a.job_id, a.cv_path, a.files FROM applicants a WHERE a.id = ?', [req.params.id]);
  if (!a) return res.status(404).json({ error: 'Not found' });
  const sh = a.job_id ? await sharedJob(req.user.id, a.job_id) : null;
  if (!sh) return res.status(404).json({ error: 'Not found' });
  const stages = await listStages(sh.job.company_id);
  const cand = (await visibleCandidates(sh.job, sh.grants, stages)).find((c) => c.id === a.id);
  if (!cand) return res.status(404).json({ error: 'Not found' });
  const f = cand.files.find((x) => x.key === key);
  if (!f) return res.status(403).json({ error: key === 'cv' ? 'CVs are not shared with you' : 'This file is not shared with you' });
  let path = a.cv_path;
  if (key !== 'cv') { let files = []; try { files = JSON.parse(a.files || '[]'); } catch { /* none */ } path = files.find((x) => x.key === key)?.path; }
  if (!path) return res.status(404).json({ error: 'Not found' });
  res.setHeader('Content-Type', MIME[f.ext] || 'application/octet-stream');
  res.setHeader('Content-Disposition', `attachment; filename="${String(f.name || 'file').replace(/"/g, '')}"`);
  res.sendFile(uploadPath(path), (err) => { if (err && !res.headersSent) res.status(404).json({ error: 'The file is missing on the server' }); });
}
// Talent pool people the staff shared with the guest's clients, with the shared files only
router.get('/talent', async (req, res) => {
  const out = [];
  for (const m of await guestMemberships(req.user.id)) {
    const [rows] = await pool.query(
      `SELECT a.id, a.name, a.email, a.phone, a.applied_at, a.cv_name, a.cv_size, a.cv_ext, a.files, GROUP_CONCAT(s.file_key) AS shared_keys, MIN(s.shared_at) AS shared_at
       FROM talent_shares s JOIN applicants a ON a.id = s.applicant_id WHERE s.client_id = ? AND a.job_id IS NULL GROUP BY a.id ORDER BY a.name`, [m.client_id]);
    const people = rows.map((r) => ({
      id: r.id, name: r.name, joined_at: r.applied_at, shared_at: r.shared_at,
      email: m.grants.see_contacts ? r.email : null, phone: m.grants.see_contacts ? r.phone : null,
      files: guestFiles(r, { see_cvs: false }, new Set(String(r.shared_keys || '').split(','))),
    }));
    out.push({ client_id: m.client_id, client_name: m.client_name, people });
  }
  res.json({ clients: out });
});
router.get('/talent/:id/files/:key', async (req, res) => {
  const key = String(req.params.key).slice(0, 60);
  const [[a]] = await pool.query(
    `SELECT a.id, a.cv_path, a.cv_name, a.cv_ext, a.files FROM applicants a JOIN talent_shares s ON s.applicant_id = a.id
     JOIN client_guests g ON g.client_id = s.client_id AND g.user_id = ? WHERE a.id = ? AND a.job_id IS NULL AND s.file_key = ? LIMIT 1`, [req.user.id, req.params.id, key]);
  if (!a) return res.status(404).json({ error: 'Not found' });
  let path = a.cv_path, name = a.cv_name, ext = a.cv_ext;
  if (key !== 'cv') { let files = []; try { files = JSON.parse(a.files || '[]'); } catch { /* none */ } const x = files.find((y) => y.key === key); path = x?.path; name = x?.name; ext = x?.ext; }
  if (!path) return res.status(404).json({ error: 'Not found' });
  res.setHeader('Content-Type', MIME[ext] || 'application/octet-stream');
  res.setHeader('Content-Disposition', `attachment; filename="${String(name || 'file').replace(/"/g, '')}"`);
  res.sendFile(uploadPath(path), (err) => { if (err && !res.headersSent) res.status(404).json({ error: 'The file is missing on the server' }); });
});
router.get('/applicants/:id/cv', (req, res) => guestFile(req, res, 'cv'));
router.get('/applicants/:id/files/:key', (req, res) => guestFile(req, res, String(req.params.key).slice(0, 60)));

export default router;
