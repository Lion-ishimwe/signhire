// Appeals: a candidate disputes the marks of one marked attempt, through the
// company's appeal form, while the exam's appeal window is open. Staff see the
// appeal next to the disputed answers and marks, reply with a decision and
// may change marks on the marking page. Guests with report access read only.
// The AI (when the company's switch is on) prepares a hint for staff.
import { Router } from 'express';
import { pool } from '../db.js';
import { audit } from '../audit.js';
import { requireAuth, permsFor } from '../auth.js';
import { APP_URL, L } from '../mailer.js';
import { notifyUser, notifyStaff as notifyTeam } from '../notify.js';
import { DEFAULT_FIELDS, cleanFields, validateSubmission } from '../appeals/form.js';
import { runAppealAi, appealsAiAllowed, disputedQuestions } from '../appeals/ai.js';
import { numberQuestions } from '../questionNumbers.js';

const router = Router();
router.use(requireAuth);

const parse = (v) => (typeof v === 'string' ? JSON.parse(v) : v);
const staff = (req) => req.user.role === 'admin' || req.user.role === 'assessor';

// Which exams this user may see appeals for (admins: all; assessors: their
// scope; guests: exams shared with them, if they may view reports)
async function scopeFor(req) {
  if (req.user.role === 'admin') return { sql: '', params: [] };
  if (req.user.role === 'assessor') {
    return { sql: ' AND ((SELECT restrict_exams FROM users WHERE id = ?) = 0 OR e.id IN (SELECT exam_id FROM assessor_exams WHERE assessor_id = ?))', params: [req.user.id, req.user.id] };
  }
  if (req.user.role === 'guest') {
    const [[u]] = await pool.query('SELECT permissions, guest_view_answers, guest_view_report FROM users WHERE id = ?', [req.user.id]);
    if (!permsFor({ ...req.user, ...u }).view_report) return null;
    return { sql: ' AND e.id IN (SELECT exam_id FROM guest_exams WHERE guest_id = ?)', params: [req.user.id] };
  }
  return null;
}

export async function companyForm(companyId) {
  const [[r]] = await pool.query('SELECT fields, updated_at FROM appeal_forms WHERE company_id = ?', [companyId]);
  return { fields: r ? parse(r.fields) : DEFAULT_FIELDS, is_custom: !!r, updated_at: r?.updated_at || null };
}

// Can this candidate appeal this attempt right now?
export async function appealEligibility(attempt, exam) {
  const [[existing]] = await pool.query('SELECT id, status, decision FROM appeals WHERE attempt_id = ?', [attempt.id]);
  const base = { enabled: !!exam.appeals_enabled, days: exam.appeals_days ?? 7, appeal_id: existing?.id || null, appeal_status: existing?.status || null, appeal_decision: existing?.decision || null };
  if (!exam.appeals_enabled) return { ...base, allowed: false, reason: 'Appeals are not open for this exam' };
  if (attempt.status !== 'marked') return { ...base, allowed: false, reason: 'Appeals for this exam are not open yet.' };
  const from = attempt.marks_approved_at || attempt.submitted_at || attempt.started_at;
  const deadline = from ? new Date(new Date(from).getTime() + (exam.appeals_days ?? 7) * 86400000) : null;
  if (deadline && deadline < new Date()) return { ...base, allowed: false, deadline, reason: `The appeal window closed on ${deadline.toLocaleDateString()}` };
  if (existing) return { ...base, allowed: false, deadline, reason: 'You have already appealed this result' };
  return { ...base, allowed: true, deadline, reason: null };
}

async function notifyStaff(appeal, exam, candidate) {
  await notifyTeam(exam.company_id, 'appeal_new', {
    subject: L(`New appeal: ${exam.code} by ${candidate.name}`, `Nouveau recours : ${exam.code} par ${candidate.name}`),
    body: L(`${candidate.name} has appealed their result for ${exam.code} (${exam.title}).`, `${candidate.name} a déposé un recours contre son résultat pour ${exam.code} (${exam.title}).`),
    link: `/appeals/${appeal.id}`,
    emailBody: (u) => L(`Hello ${u.name},\n\n${candidate.name} has appealed their result for ${exam.code} (${exam.title}).\n\nReview and reply here: ${APP_URL}/appeals/${appeal.id}\n\nSignhire`,
      `Bonjour ${u.name},\n\n${candidate.name} a déposé un recours contre son résultat pour ${exam.code} (${exam.title}).\n\nExaminez-le et répondez ici : ${APP_URL}/appeals/${appeal.id}\n\nSignhire`),
  }, { examId: exam.id });
}

// ---------------- Form (company-wide) ----------------
router.get('/form', async (req, res) => {
  if (!req.user.company_id) return res.json({ fields: DEFAULT_FIELDS, is_custom: false });
  res.json(await companyForm(req.user.company_id));
});
router.put('/form', async (req, res) => {
  if (req.user.role !== 'admin') return res.status(403).json({ error: 'Only admins can change the appeal form' });
  const fields = cleanFields(req.body?.fields);
  await pool.query('INSERT INTO appeal_forms (company_id, fields, updated_by) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE fields = VALUES(fields), updated_by = VALUES(updated_by)', [req.user.company_id, JSON.stringify(fields), req.user.id]);
  audit(req.user, 'appeal_form_updated', `Appeal form updated (${fields.length} fields)`);
  res.json({ fields, is_custom: true });
});
router.delete('/form', async (req, res) => {
  if (req.user.role !== 'admin') return res.status(403).json({ error: 'Only admins can change the appeal form' });
  await pool.query('DELETE FROM appeal_forms WHERE company_id = ?', [req.user.company_id]);
  audit(req.user, 'appeal_form_updated', 'Appeal form reset to the default');
  res.json({ fields: DEFAULT_FIELDS, is_custom: false });
});
// Company switch: let the AI prepare hints for appeals
router.get('/settings', async (req, res) => {
  if (!staff(req)) return res.status(403).json({ error: 'Forbidden' });
  const [[c]] = await pool.query('SELECT ai_enabled, appeals_ai FROM companies WHERE id = ?', [req.user.company_id]);
  res.json({ appeals_ai: !!(c?.appeals_ai ?? 1), ai_enabled: !!c?.ai_enabled });
});
router.put('/settings', async (req, res) => {
  if (req.user.role !== 'admin') return res.status(403).json({ error: 'Only admins can change this' });
  await pool.query('UPDATE companies SET appeals_ai = ? WHERE id = ?', [req.body?.appeals_ai ? 1 : 0, req.user.company_id]);
  audit(req.user, 'company_updated', `Appeals AI hints ${req.body?.appeals_ai ? 'enabled' : 'disabled'}`);
  res.json({ ok: true, appeals_ai: !!req.body?.appeals_ai });
});

// ---------------- Candidate ----------------
const my = Router();
router.use('/my', my);
my.use((req, res, next) => (req.user.role === 'candidate' ? next() : res.status(403).json({ error: 'Candidates only' })));

async function ownAttempt(req, res, attemptId) {
  const [[a]] = await pool.query(
    `SELECT t.*, e.code, e.title, e.appeals_enabled, e.appeals_days, e.results_release, e.show_answers, e.company_id AS exam_company_id, e.deleted_at AS exam_deleted
     FROM attempts t JOIN exams e ON e.id = t.exam_id WHERE t.id = ? AND t.candidate_id = ?`, [attemptId, req.user.id]
  );
  if (!a || a.exam_deleted) { res.status(404).json({ error: 'Attempt not found' }); return null; }
  return a;
}

my.get('/', async (req, res) => {
  const [rows] = await pool.query(
    `SELECT a.id, a.exam_id, a.attempt_id, a.status, a.decision, a.created_at, a.answered_at, a.closed_at, e.code, e.title,
            (SELECT COUNT(*) FROM appeal_messages m WHERE m.appeal_id = a.id) AS message_count,
            (SELECT MAX(m.created_at) FROM appeal_messages m WHERE m.appeal_id = a.id AND m.author_role = 'staff') AS last_reply_at
     FROM appeals a JOIN exams e ON e.id = a.exam_id WHERE a.candidate_id = ? ORDER BY a.created_at DESC`, [req.user.id]
  );
  res.json(rows);
});

// What the appeal form for one attempt looks like, and whether it may be filed
my.get('/eligibility/:attemptId', async (req, res) => {
  const a = await ownAttempt(req, res, req.params.attemptId);
  if (!a) return;
  const elig = await appealEligibility(a, { appeals_enabled: a.appeals_enabled, appeals_days: a.appeals_days });
  const { fields } = await companyForm(a.exam_company_id);
  const [questions] = await pool.query(
    `SELECT eq.position, q.id, q.parent_id, q.type, q.prompt, q.marks, ans.score, ans.feedback
     FROM exam_questions eq JOIN questions q ON q.id = eq.question_id
     LEFT JOIN answers ans ON ans.question_id = q.id AND ans.attempt_id = ?
     WHERE eq.exam_id = ? AND q.type <> 'section' ORDER BY eq.position`, [a.id, a.exam_id]
  );
  // Per-question marks and feedback are shown in the form only when the exam
  // shows them to candidates; otherwise they pick questions by wording alone
  const showMarks = a.results_release !== 'none' && !!a.show_answers && a.status === 'marked';
  numberQuestions(questions);
  const qs = questions.map((q) => (showMarks ? q : { position: q.position, q_label: q.q_label, id: q.id, type: q.type, prompt: q.prompt, marks: q.marks }));
  res.json({ ...elig, show_marks: showMarks, exam: { id: a.exam_id, code: a.code, title: a.title }, attempt: { id: a.id, total_score: showMarks || a.results_release !== 'none' ? a.total_score : null }, fields, questions: qs });
});

// Results the candidate can appeal right now (entry point when marks are not
// published on the platform, or the candidate did not notice the button)
my.get('/eligible', async (req, res) => {
  const [rows] = await pool.query(
    `SELECT t.id, t.status, t.marks_approved_at, t.submitted_at, t.started_at, e.code, e.title, e.appeals_enabled, e.appeals_days
     FROM attempts t JOIN exams e ON e.id = t.exam_id
     WHERE t.candidate_id = ? AND t.status = 'marked' AND e.appeals_enabled = 1 AND e.deleted_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM appeals a WHERE a.attempt_id = t.id)
     ORDER BY t.marks_approved_at DESC`, [req.user.id]
  );
  const out = [];
  for (const t of rows) {
    const elig = await appealEligibility(t, { appeals_enabled: t.appeals_enabled, appeals_days: t.appeals_days });
    if (elig.allowed) out.push({ attempt_id: t.id, code: t.code, title: t.title, deadline: elig.deadline });
  }
  res.json(out);
});

my.post('/', async (req, res) => {
  const a = await ownAttempt(req, res, Number(req.body?.attempt_id));
  if (!a) return;
  const elig = await appealEligibility(a, { appeals_enabled: a.appeals_enabled, appeals_days: a.appeals_days });
  if (!elig.allowed) return res.status(elig.appeal_id ? 409 : 403).json({ error: elig.reason, appeal_id: elig.appeal_id });
  const { fields } = await companyForm(a.exam_company_id);
  const [qs] = await pool.query("SELECT q.id FROM exam_questions eq JOIN questions q ON q.id = eq.question_id WHERE eq.exam_id = ? AND q.type <> 'section'", [a.exam_id]);
  let parsed;
  try { parsed = validateSubmission(fields, req.body, new Set(qs.map((q) => q.id))); }
  catch (e) { return res.status(e.status || 400).json({ error: e.message }); }
  const [r] = await pool.query(
    'INSERT INTO appeals (company_id, exam_id, attempt_id, candidate_id, form, answers, question_ids) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [a.exam_company_id, a.exam_id, a.id, req.user.id, JSON.stringify(fields), JSON.stringify(parsed.answers), JSON.stringify(parsed.questionIds)]
  );
  const appeal = { id: r.insertId };
  audit(req.user, 'appeal_filed', `Appeal filed for ${a.code} (attempt #${a.id})`);
  notifyStaff(appeal, { id: a.exam_id, code: a.code, title: a.title, company_id: a.exam_company_id }, { name: req.user.name }).catch(() => {});
  // AI hint for staff, in the background
  appealsAiAllowed(a.exam_company_id).then((okAi) => { if (okAi) runAppealAi(appeal.id, null).catch((e) => console.error('appeal AI hint failed:', e.message)); }).catch(() => {});
  res.status(201).json({ id: appeal.id, status: 'open' });
});

my.get('/:id', async (req, res) => {
  const [[ap]] = await pool.query(
    `SELECT a.*, e.code, e.title FROM appeals a JOIN exams e ON e.id = a.exam_id WHERE a.id = ? AND a.candidate_id = ?`, [req.params.id, req.user.id]
  );
  if (!ap) return res.status(404).json({ error: 'Appeal not found' });
  const [messages] = await pool.query('SELECT id, author_name, author_role, body, created_at FROM appeal_messages WHERE appeal_id = ? ORDER BY id', [ap.id]);
  const [questions] = await pool.query(
    `SELECT eq.position, q.id, q.parent_id, q.prompt, q.marks FROM exam_questions eq JOIN questions q ON q.id = eq.question_id WHERE eq.exam_id = ? ORDER BY eq.position`, [ap.exam_id]
  );
  numberQuestions(questions);
  const ids = parse(ap.question_ids) || [];
  const lastStaff = [...messages].reverse().find((m) => m.author_role === 'staff');
  const followedUp = lastStaff ? messages.some((m) => m.author_role === 'candidate' && m.id > lastStaff.id) : false;
  res.json({
    id: ap.id, status: ap.status, decision: ap.decision, created_at: ap.created_at, answered_at: ap.answered_at, closed_at: ap.closed_at,
    exam: { id: ap.exam_id, code: ap.code, title: ap.title }, attempt_id: ap.attempt_id,
    form: parse(ap.form), answers: parse(ap.answers), questions: questions.filter((q) => ids.includes(q.id)),
    messages, can_follow_up: ap.status === 'answered' && !followedUp,
  });
});

// One follow-up message after a reply (keeps appeals focused)
my.post('/:id/message', async (req, res) => {
  const [[ap]] = await pool.query('SELECT a.*, e.code, e.title, e.company_id AS exam_company_id FROM appeals a JOIN exams e ON e.id = a.exam_id WHERE a.id = ? AND a.candidate_id = ?', [req.params.id, req.user.id]);
  if (!ap) return res.status(404).json({ error: 'Appeal not found' });
  if (ap.status !== 'answered') return res.status(409).json({ error: ap.status === 'closed' ? 'This appeal is closed' : 'Wait for the reply before adding to your appeal' });
  const [messages] = await pool.query('SELECT id, author_role FROM appeal_messages WHERE appeal_id = ? ORDER BY id', [ap.id]);
  const lastStaff = [...messages].reverse().find((m) => m.author_role === 'staff');
  if (lastStaff && messages.some((m) => m.author_role === 'candidate' && m.id > lastStaff.id)) return res.status(409).json({ error: 'You have already added a follow-up' });
  const body = String(req.body?.body || '').trim().slice(0, 4000);
  if (!body) return res.status(400).json({ error: 'Write your message first' });
  await pool.query("INSERT INTO appeal_messages (appeal_id, author_id, author_name, author_role, body) VALUES (?, ?, ?, 'candidate', ?)", [ap.id, req.user.id, req.user.name, body]);
  await pool.query("UPDATE appeals SET status = 'open' WHERE id = ?", [ap.id]);
  notifyStaff(ap, { id: ap.exam_id, code: ap.code, title: ap.title, company_id: ap.exam_company_id }, { name: req.user.name }).catch(() => {});
  res.status(201).json({ ok: true });
});

// ---------------- Staff and guests ----------------
router.get('/', async (req, res) => {
  const scope = await scopeFor(req);
  if (!scope) return res.status(403).json({ error: 'You do not have access to appeals' });
  const where = ['a.company_id = ?', 'e.deleted_at IS NULL'];
  const params = [req.user.company_id];
  if (req.query.exam_id) { where.push('a.exam_id = ?'); params.push(Number(req.query.exam_id)); }
  if (req.query.status && ['open', 'answered', 'closed'].includes(req.query.status)) { where.push('a.status = ?'); params.push(req.query.status); }
  const [rows] = await pool.query(
    `SELECT a.id, a.exam_id, a.attempt_id, a.status, a.decision, a.created_at, a.answered_at, a.closed_at, a.ai_recommendation, a.ai_at, a.ai_error,
            e.code, e.title, u.name AS candidate_name, u.candidate_no, t.total_score,
            (SELECT COUNT(*) FROM appeal_messages m WHERE m.appeal_id = a.id) AS message_count,
            (SELECT COUNT(*) FROM appeal_messages m WHERE m.appeal_id = a.id AND m.author_role = 'candidate') AS candidate_messages
     FROM appeals a JOIN exams e ON e.id = a.exam_id JOIN users u ON u.id = a.candidate_id JOIN attempts t ON t.id = a.attempt_id
     WHERE ${where.join(' AND ')}${scope.sql}
     ORDER BY FIELD(a.status, 'open', 'answered', 'closed'), a.created_at DESC`,
    [...params, ...scope.params]
  );
  res.json(rows);
});

async function loadForStaff(req, res) {
  const scope = await scopeFor(req);
  if (!scope) { res.status(403).json({ error: 'You do not have access to appeals' }); return null; }
  const [[ap]] = await pool.query(
    `SELECT a.*, e.code, e.title, u.name AS candidate_name, u.email AS candidate_email, u.candidate_no, t.total_score, t.status AS attempt_status, t.marks_approved_at,
            (SELECT COALESCE(SUM(q.marks), 0) FROM exam_questions eq JOIN questions q ON q.id = eq.question_id WHERE eq.exam_id = e.id) AS max_score
     FROM appeals a JOIN exams e ON e.id = a.exam_id JOIN users u ON u.id = a.candidate_id JOIN attempts t ON t.id = a.attempt_id
     WHERE a.id = ? AND a.company_id = ? AND e.deleted_at IS NULL${scope.sql}`,
    [req.params.id, req.user.company_id, ...scope.params]
  );
  if (!ap) { res.status(404).json({ error: 'Appeal not found' }); return null; }
  return ap;
}

router.get('/:id', async (req, res) => {
  const ap = await loadForStaff(req, res);
  if (!ap) return;
  const [messages] = await pool.query('SELECT id, author_id, author_name, author_role, body, created_at FROM appeal_messages WHERE appeal_id = ? ORDER BY id', [ap.id]);
  const questions = await disputedQuestions(ap);
  res.json({
    id: ap.id, status: ap.status, decision: ap.decision, created_at: ap.created_at, answered_at: ap.answered_at, closed_at: ap.closed_at,
    exam: { id: ap.exam_id, code: ap.code, title: ap.title },
    candidate: { name: ap.candidate_name, email: ap.candidate_email, candidate_no: ap.candidate_no },
    attempt: { id: ap.attempt_id, total_score: ap.total_score, max_score: ap.max_score, status: ap.attempt_status, marks_approved_at: ap.marks_approved_at },
    form: parse(ap.form), answers: parse(ap.answers), questions, messages,
    ai: { summary: parse(ap.ai_summary), recommendation: ap.ai_recommendation, reply: ap.ai_reply, at: ap.ai_at, error: ap.ai_error, available: await appealsAiAllowed(ap.company_id) },
    can_reply: staff(req),
  });
});

router.post('/:id/reply', async (req, res) => {
  if (!staff(req)) return res.status(403).json({ error: 'Only admins and assessors can reply to appeals' });
  const ap = await loadForStaff(req, res);
  if (!ap) return;
  const body = String(req.body?.body || '').trim().slice(0, 8000);
  if (!body) return res.status(400).json({ error: 'Write the reply first' });
  const decision = ['upheld', 'partly', 'rejected'].includes(req.body?.decision) ? req.body.decision : ap.decision;
  const close = !!req.body?.close;
  await pool.query("INSERT INTO appeal_messages (appeal_id, author_id, author_name, author_role, body) VALUES (?, ?, ?, 'staff', ?)", [ap.id, req.user.id, req.user.name, body]);
  await pool.query(
    `UPDATE appeals SET status = ?, decision = ?, answered_at = COALESCE(answered_at, NOW()), closed_at = ${close ? 'NOW()' : 'NULL'}, closed_by = ${close ? '?' : 'NULL'} WHERE id = ?`,
    close ? [ 'closed', decision, req.user.id, ap.id] : ['answered', decision, ap.id]
  );
  audit(req.user, 'appeal_replied', `Replied to appeal #${ap.id} (${ap.code}, ${ap.candidate_name})${decision ? `: ${decision}` : ''}${close ? ', closed' : ''}`);
  const outcome = { upheld: 'Your appeal was upheld.', partly: 'Your appeal was partly upheld.', rejected: 'Your appeal was not upheld.' }[decision] || '';
  const outcomeFr = { upheld: 'Votre recours a été accepté.', partly: 'Votre recours a été partiellement accepté.', rejected: "Votre recours n'a pas été accepté." }[decision] || '';
  notifyUser(ap.candidate_id, 'appeal_reply', {
    subject: L(`Reply to your appeal: ${ap.code}`, `Réponse à votre recours : ${ap.code}`), body: L(outcome || 'You have a reply to your appeal.', outcomeFr || 'Vous avez reçu une réponse à votre recours.'), link: `/my/appeals/${ap.id}`, companyId: ap.company_id,
    emailBody: L(`Hello ${ap.candidate_name},\n\n${outcome ? outcome + '\n\n' : ''}${req.user.name} wrote:\n\n${body}\n\nSee the full appeal here: ${APP_URL}/my/appeals/${ap.id}\n\nSignhire`,
      `Bonjour ${ap.candidate_name},\n\n${outcomeFr ? outcomeFr + '\n\n' : ''}${req.user.name} a écrit :\n\n${body}\n\nConsultez le recours complet ici : ${APP_URL}/my/appeals/${ap.id}\n\nSignhire`),
  }).catch(() => {});
  res.json({ ok: true, status: close ? 'closed' : 'answered', decision });
});

router.post('/:id/close', async (req, res) => {
  if (!staff(req)) return res.status(403).json({ error: 'Only admins and assessors can close appeals' });
  const ap = await loadForStaff(req, res);
  if (!ap) return;
  const decision = ['upheld', 'partly', 'rejected'].includes(req.body?.decision) ? req.body.decision : ap.decision;
  await pool.query("UPDATE appeals SET status = 'closed', decision = ?, closed_at = NOW(), closed_by = ? WHERE id = ?", [decision, req.user.id, ap.id]);
  audit(req.user, 'appeal_closed', `Closed appeal #${ap.id} (${ap.code}, ${ap.candidate_name})`);
  res.json({ ok: true });
});
router.post('/:id/reopen', async (req, res) => {
  if (!staff(req)) return res.status(403).json({ error: 'Only admins and assessors can reopen appeals' });
  const ap = await loadForStaff(req, res);
  if (!ap) return;
  await pool.query("UPDATE appeals SET status = 'open', closed_at = NULL, closed_by = NULL WHERE id = ?", [ap.id]);
  res.json({ ok: true });
});
// Prepare (or refresh) the AI hint on demand
router.post('/:id/ai', async (req, res) => {
  if (!staff(req)) return res.status(403).json({ error: 'Only admins and assessors can use the AI hint' });
  const ap = await loadForStaff(req, res);
  if (!ap) return;
  if (!(await appealsAiAllowed(ap.company_id))) return res.status(403).json({ error: 'AI hints for appeals are switched off for this organisation' });
  try {
    const r = await runAppealAi(ap.id, req.user);
    if (!r) return res.status(503).json({ error: 'The AI hint could not be prepared (budget reached or AI unavailable)' });
    res.json(r);
  } catch (e) { res.status(502).json({ error: e.message }); }
});

export default router;
