import { Router } from 'express';
import { pool } from '../db.js';
import { audit } from '../audit.js';
import { requireAuth, requireRole, requirePerm } from '../auth.js';
import { APP_URL, sendMail, L } from '../mailer.js';

const router = Router();
router.use(requireAuth, requireRole('admin', 'assessor'));

// Assessors see every company exam unless the admin restricted them.
function accessFilter(req) {
  if (req.user.role === 'assessor') {
    return {
      sql: ` AND (
        (SELECT restrict_exams FROM users WHERE id = ?) = 0
        OR e.id IN (SELECT exam_id FROM assessor_exams WHERE assessor_id = ?)
      )`,
      params: [req.user.id, req.user.id],
    };
  }
  return { sql: '', params: [] };
}

// No manual publish: an exam goes live automatically once it is complete
// (a window is set and it has at least one question). The window itself
// then controls when candidates can start and when it closes.
async function maybeActivate(examId) {
  await pool.query(
    `UPDATE exams SET status = 'published'
     WHERE id = ? AND status = 'draft'
       AND opens_at IS NOT NULL AND closes_at IS NOT NULL
       AND EXISTS (SELECT 1 FROM exam_questions eq WHERE eq.exam_id = exams.id)`,
    [examId]
  );
}

async function loadExam(req, res) {
  const f = accessFilter(req);
  const [[exam]] = await pool.query(
    `SELECT e.* FROM exams e WHERE e.id = ? AND e.company_id = ? AND e.deleted_at IS NULL${f.sql}`,
    [req.params.id, req.user.company_id, ...f.params]
  );
  if (!exam) res.status(404).json({ error: 'Exam not found or not accessible' });
  return exam;
}

router.get('/', async (req, res) => {
  const f = accessFilter(req);
  const [rows] = await pool.query(
    `SELECT e.*, (SELECT COUNT(DISTINCT COALESCE(qq.parent_id, qq.id)) FROM exam_questions x2 JOIN questions qq ON qq.id = x2.question_id WHERE x2.exam_id = e.id) AS question_count, COUNT(DISTINCT a.id) AS assigned_count,
            (SELECT COALESCE(SUM(q.marks),0) FROM exam_questions x JOIN questions q ON q.id = x.question_id
             WHERE x.exam_id = e.id) AS max_score
     FROM exams e
     LEFT JOIN exam_questions eq ON eq.exam_id = e.id
     LEFT JOIN assignments a ON a.exam_id = e.id
     WHERE e.company_id = ? AND e.deleted_at IS NULL${f.sql}
     GROUP BY e.id ORDER BY e.id DESC`,
    [req.user.company_id, ...f.params]
  );
  res.json(rows);
});

router.post('/', requirePerm('create_exams'), async (req, res) => {
  const { code, title, description = '', duration_minutes = 60 } = req.body || {};
  if (!code || !title) return res.status(400).json({ error: 'code and title required' });
  try {
    const [result] = await pool.query(
      'INSERT INTO exams (company_id, code, title, description, duration_minutes, created_by) VALUES (?, ?, ?, ?, ?, ?)',
      [req.user.company_id, code, title, description, duration_minutes, req.user.id]
    );
    audit(req.user, 'exam_created', `Created exam ${code} (${title})`);
    res.status(201).json({ id: result.insertId });
  } catch (e) {
    if (e.code === 'ER_DUP_ENTRY') return res.status(409).json({ error: 'Exam code already exists' });
    throw e;
  }
});

router.get('/:id', async (req, res) => {
  const exam = await loadExam(req, res);
  if (!exam) return;
  // A key dies with its window: once closes_at passes, the old key is
  // permanently invalidated a new window needs a freshly generated key.
  if (exam.enrollment_key && exam.closes_at && new Date(exam.closes_at) < new Date()) {
    await pool.query('UPDATE exams SET enrollment_key = NULL WHERE id = ?', [exam.id]);
    exam.enrollment_key = null;
  }
  const [questions] = await pool.query(
    `SELECT eq.position, q.*, t.name AS topic_name, p.prompt AS section_prompt, p.stem_kind AS section_kind
     FROM exam_questions eq JOIN questions q ON q.id = eq.question_id
     LEFT JOIN questions p ON p.id = q.parent_id
     LEFT JOIN topics t ON t.id = q.topic_id
     WHERE eq.exam_id = ? ORDER BY eq.position`,
    [exam.id]
  );
  const [assignments] = await pool.query(
    `SELECT a.id, u.id AS candidate_id, u.name, u.email, u.candidate_no FROM assignments a
     JOIN users u ON u.id = a.candidate_id WHERE a.exam_id = ?`,
    [exam.id]
  );
  res.json({ ...exam, questions, assignments });
});

router.put('/:id', requirePerm('edit_exams'), async (req, res) => {
  const exam = await loadExam(req, res);
  if (!exam) return;
  const allowed = ['title', 'description', 'instructions', 'duration_minutes', 'status',
    'opens_at', 'closes_at', 'pass_mark', 'shuffle_questions', 'shuffle_options',
    'results_release', 'show_answers', 'ai_auto_mark', 'appeals_enabled', 'appeals_days', 'feedback_survey_id'];
  const sets = [];
  const params = [];
  const body = req.body || {};
  for (const key of allowed) {
    if (key in body) {
      sets.push(`${key} = ?`);
      params.push(body[key] === '' ? null : body[key]);
    }
  }
  if (!sets.length) return res.status(400).json({ error: 'Nothing to update' });

  // Window-driven lifecycle: when both window ends are set, the duration is
  // always the span between them the window is the single source of truth.
  const opens = 'opens_at' in body ? (body.opens_at || null) : exam.opens_at;
  const closes = 'closes_at' in body ? (body.closes_at || null) : exam.closes_at;
  if (opens && closes) {
    const mins = Math.round((new Date(closes) - new Date(opens)) / 60000);
    if (mins <= 0) return res.status(400).json({ error: 'Window closes must be after window opens' });
    sets.push('duration_minutes = ?');
    params.push(mins);
  }
  // No manual close/reopen: closure is governed by closes_at. Saving settings
  // on a legacy manually-closed exam brings it back under window control.
  if (exam.status === 'closed' && !('status' in body)) {
    sets.push("status = 'published'");
  }

  params.push(exam.id);
  await pool.query(`UPDATE exams SET ${sets.join(', ')} WHERE id = ?`, params);
  await maybeActivate(exam.id);
  // A survey used as exam feedback is the organisation's evaluation: candidates
  // answer it once and never see it again, whatever its own setting said.
  if (body.feedback_survey_id) await pool.query('UPDATE surveys SET keep_visible = 0 WHERE id = ?', [body.feedback_survey_id]);

  // Live retiming: when the window or duration changes while candidates are
  // mid-exam, their clocks follow the new timing (their countdown updates on
  // the next heartbeat). Attempts restored via Rescue keep their granted time.
  let retimed = 0;
  if ('duration_minutes' in body || 'opens_at' in body || 'closes_at' in body) {
    const [[fresh]] = await pool.query('SELECT duration_minutes, closes_at FROM exams WHERE id = ?', [exam.id]);
    const [r] = await pool.query(
      `UPDATE attempts SET ends_at = LEAST(
         DATE_ADD(started_at, INTERVAL ? MINUTE),
         COALESCE(?, DATE_ADD(started_at, INTERVAL ? MINUTE)))
       WHERE exam_id = ? AND status = 'in_progress' AND reopened_at IS NULL`,
      [fresh.duration_minutes, fresh.closes_at, fresh.duration_minutes, exam.id]
    );
    retimed = r.affectedRows;
  }
  audit(req.user, 'exam_updated',
    `Updated settings of ${exam.code}${retimed ? ` (retimed ${retimed} active attempt(s))` : ''}`);
  res.json({ ok: true, retimed });
});

// --- Enrollment key ---
function makeKey() {
  // Readable format, no ambiguous characters: e.g. K7XP-4M9D
  const chars = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  const part = (n) => Array.from({ length: n }, () => chars[Math.floor(Math.random() * chars.length)]).join('');
  return `${part(4)}-${part(4)}`;
}

router.post('/:id/enrollment-key', async (req, res) => {
  const exam = await loadExam(req, res);
  if (!exam) return;
  const key = makeKey();
  await pool.query('UPDATE exams SET enrollment_key = ? WHERE id = ?', [key, exam.id]);
  audit(req.user, 'key_generated', `Generated enrollment key for ${exam.code}`);
  res.json({ enrollment_key: key });
});

router.delete('/:id/enrollment-key', async (req, res) => {
  const exam = await loadExam(req, res);
  if (!exam) return;
  await pool.query('UPDATE exams SET enrollment_key = NULL WHERE id = ?', [exam.id]);
  res.json({ ok: true });
});

// Force publish: publish now and open the window immediately
router.post('/:id/force-publish', async (req, res) => {
  const exam = await loadExam(req, res);
  if (!exam) return;
  await pool.query(
    "UPDATE exams SET status = 'published', opens_at = NOW() WHERE id = ?", [exam.id]
  );
  res.json({ ok: true });
});

// Soft delete: the exam disappears from the deleter's view but stays in the
// database. Assessor deletions are visible to admins + superadmins; admin
// deletions to superadmins only. A superadmin can restore it.
router.delete('/:id', requirePerm('delete_exams'), async (req, res) => {
  const exam = await loadExam(req, res);
  if (!exam) return;
  // Superadmin deletions are permanent (cascades questions links, attempts,
  // assignments, …); company-level deletions are soft and restorable.
  if (req.user.role === 'superadmin') {
    await pool.query('DELETE FROM exams WHERE id = ?', [exam.id]);
    audit(req.user, 'exam_deleted', `Permanently deleted exam ${exam.code} (${exam.title})`);
    return res.json({ ok: true });
  }
  await pool.query(
    'UPDATE exams SET deleted_at = NOW(), deleted_by = ?, deleted_by_name = ?, deleted_by_role = ? WHERE id = ?',
    [req.user.id, req.user.name || req.user.email, req.user.role, exam.id]
  );
  audit(req.user, 'exam_deleted', `Deleted exam ${exam.code} (${exam.title})`);
  res.json({ ok: true });
});

// --- Exam questions (from the item bank) ---
router.post('/:id/questions', requirePerm('edit_exams'), async (req, res) => {
  const exam = await loadExam(req, res);
  if (!exam) return;
  // Once anyone has attempted the exam, its question list is locked —
  // changing it would corrupt existing scores.
  const [[{ taken }]] = await pool.query(
    'SELECT COUNT(*) AS taken FROM attempts WHERE exam_id = ?', [exam.id]
  );
  if (taken > 0) return res.status(409).json({ error: 'Candidates have already attempted this exam — the question list is locked' });
  const { question_id } = req.body || {};
  if (!question_id) return res.status(400).json({ error: 'question_id required' });
  const [[q]] = await pool.query(
    'SELECT id, type, company_id FROM questions WHERE id = ?', [question_id]
  );
  if (!q || q.company_id !== req.user.company_id) {
    return res.status(404).json({ error: 'Question not found' });
  }
  // Adding a case study adds its sub-questions (the individually-marked
  // items), kept together in order.
  let ids = [q.id];
  if (q.type === 'section') {
    const [kids] = await pool.query('SELECT id FROM questions WHERE parent_id = ? ORDER BY id', [q.id]);
    if (!kids.length) return res.status(400).json({ error: 'This case study has no sub-questions yet' });
    ids = kids.map((k) => k.id);
  }
  const [[{ next_pos }]] = await pool.query(
    'SELECT COALESCE(MAX(position), 0) + 1 AS next_pos FROM exam_questions WHERE exam_id = ?', [exam.id]
  );
  try {
    let pos = next_pos;
    for (const id of ids) {
      await pool.query(
        'INSERT INTO exam_questions (exam_id, question_id, position) VALUES (?, ?, ?)',
        [exam.id, id, pos++]
      );
    }
  } catch (e) {
    if (e.code === 'ER_DUP_ENTRY') return res.status(409).json({ error: 'Question already in exam' });
    throw e;
  }
  await maybeActivate(exam.id);
  res.status(201).json({ ok: true });
});

router.delete('/:id/questions/:qid', requirePerm('edit_exams'), async (req, res) => {
  const exam = await loadExam(req, res);
  if (!exam) return;
  // Once anyone has attempted the exam, its question list is locked —
  // changing it would corrupt existing scores.
  const [[{ taken }]] = await pool.query(
    'SELECT COUNT(*) AS taken FROM attempts WHERE exam_id = ?', [exam.id]
  );
  if (taken > 0) return res.status(409).json({ error: 'Candidates have already attempted this exam — the question list is locked' });
  // ?whole=1: a question with sub-questions leaves the exam with all its parts
  const [[q]] = await pool.query('SELECT parent_id FROM questions WHERE id = ?', [req.params.qid]);
  if (req.query.whole && q?.parent_id) {
    await pool.query(
      `DELETE eq FROM exam_questions eq JOIN questions s ON s.id = eq.question_id
       WHERE eq.exam_id = ? AND s.parent_id = ?`, [exam.id, q.parent_id]
    );
  } else {
    await pool.query('DELETE FROM exam_questions WHERE exam_id = ? AND question_id = ?', [exam.id, req.params.qid]);
  }
  const [rows] = await pool.query('SELECT id FROM exam_questions WHERE exam_id = ? ORDER BY position', [exam.id]);
  let pos = 1;
  for (const r of rows) await pool.query('UPDATE exam_questions SET position = ? WHERE id = ?', [pos++, r.id]);
  res.json({ ok: true });
});

router.post('/:id/questions/:qid/move', async (req, res) => {
  const exam = await loadExam(req, res);
  if (!exam) return;
  const { direction } = req.body || {};
  const [rows] = await pool.query(
    `SELECT eq.id, eq.question_id, eq.position, q.parent_id FROM exam_questions eq
     JOIN questions q ON q.id = eq.question_id WHERE eq.exam_id = ? ORDER BY eq.position`, [exam.id]
  );
  // The sub-questions of one question travel together: rows that follow each
  // other and share a parent are one block, and blocks change places.
  const blocks = [];
  for (const r of rows) {
    const last = blocks[blocks.length - 1];
    if (last && r.parent_id && last[0].parent_id === r.parent_id) last.push(r);
    else blocks.push([r]);
  }
  const idx = blocks.findIndex((b) => b.some((r) => r.question_id === Number(req.params.qid)));
  const swap = direction === 'up' ? idx - 1 : idx + 1;
  if (idx === -1 || swap < 0 || swap >= blocks.length) return res.json({ ok: true });
  [blocks[idx], blocks[swap]] = [blocks[swap], blocks[idx]];
  let pos = 1;
  for (const r of blocks.flat()) {
    if (r.position !== pos) await pool.query('UPDATE exam_questions SET position = ? WHERE id = ?', [pos, r.id]);
    pos += 1;
  }
  res.json({ ok: true });
});

// --- Assignments ---
router.post('/:id/assignments', async (req, res) => {
  const exam = await loadExam(req, res);
  if (!exam) return;
  const { candidate_id } = req.body || {};
  if (!candidate_id) return res.status(400).json({ error: 'candidate_id required' });
  const [[cand]] = await pool.query(
    "SELECT id, email, name FROM users WHERE id = ? AND company_id = ? AND role = 'candidate'",
    [candidate_id, req.user.company_id]
  );
  if (!cand) return res.status(404).json({ error: 'Candidate not found' });
  try {
    await pool.query('INSERT INTO assignments (exam_id, candidate_id) VALUES (?, ?)', [exam.id, cand.id]);
    const { sendMail } = await import('../mailer.js');
    await sendMail({
      companyId: req.user.company_id, to: cand.email,
      subject: L(`New exam assigned — ${exam.code}`, `Nouvel examen attribué : ${exam.code}`),
      body: L(`Hello ${cand.name || ''},\n\nYou have been assigned the exam "${exam.title}" (${exam.code}).\nDuration: ${exam.duration_minutes} minutes.\n\nLog in to see it: ${APP_URL}/login`,
        `Bonjour ${cand.name || ''},\n\nL'examen « ${exam.title} » (${exam.code}) vous a été attribué.\nDurée : ${exam.duration_minutes} minutes.\n\nConnectez-vous pour le consulter : ${APP_URL}/login`),
    });
  } catch (e) {
    if (e.code !== 'ER_DUP_ENTRY') throw e;
  }
  res.status(201).json({ ok: true });
});

router.delete('/:id/assignments/:candidateId', async (req, res) => {
  const exam = await loadExam(req, res);
  if (!exam) return;
  await pool.query('DELETE FROM assignments WHERE exam_id = ? AND candidate_id = ?', [exam.id, req.params.candidateId]);
  res.json({ ok: true });
});

// ---------------- Guest review shares ----------------
// Share an exam with a guest for pre-delivery review: they see the questions
// (with correct answers) and, per the granted flags, comment or edit.

router.get('/:id/reviewers', requirePerm('edit_exams'), async (req, res) => {
  const exam = await loadExam(req, res);
  if (!exam) return;
  const [rows] = await pool.query(
    `SELECT u.id, u.name, u.email, u.guest_expires_at, g.can_comment, g.can_edit
     FROM guest_exams g JOIN users u ON u.id = g.guest_id
     WHERE g.exam_id = ? AND g.review = 1 AND u.deleted_at IS NULL
     ORDER BY u.name`,
    [exam.id]
  );
  res.json(rows);
});

router.post('/:id/reviewers', requirePerm('edit_exams'), async (req, res) => {
  const exam = await loadExam(req, res);
  if (!exam) return;
  const { guest_id, can_comment = true, can_edit = false } = req.body || {};
  const [[guest]] = await pool.query(
    "SELECT id, name, email FROM users WHERE id = ? AND role = 'guest' AND company_id = ? AND deleted_at IS NULL",
    [guest_id, req.user.company_id]
  );
  if (!guest) return res.status(404).json({ error: 'Guest account not found' });
  await pool.query(
    `INSERT INTO guest_exams (guest_id, exam_id, review, can_comment, can_edit)
     VALUES (?, ?, 1, ?, ?)
     ON DUPLICATE KEY UPDATE review = 1, can_comment = VALUES(can_comment), can_edit = VALUES(can_edit)`,
    [guest.id, exam.id, can_comment ? 1 : 0, can_edit ? 1 : 0]
  );
  await sendMail({
    companyId: req.user.company_id,
    to: guest.email,
    subject: L(`Exam review requested - ${exam.code}`, `Relecture d'examen demandée - ${exam.code}`),
    body: L(`Hello ${guest.name || ''},\n\nYou have been invited to review the exam ${exam.code} (${exam.title}).\n\nSign in to the guest portal to read the questions${can_comment ? ' and leave comments' : ''}${can_edit ? ', with permission to edit them' : ''}:\n${APP_URL}/guest`,
      `Bonjour ${guest.name || ''},\n\nNous vous invitons à relire l'examen ${exam.code} (${exam.title}).\n\nConnectez-vous au portail invité pour lire les questions${can_comment ? ' et laisser des commentaires' : ''}${can_edit ? ', avec la permission de les modifier' : ''} :\n${APP_URL}/guest`),
  });
  audit(req.user, 'exam_shared', `Shared ${exam.code} with guest ${guest.email} for review (comment: ${can_comment ? 'yes' : 'no'}, edit: ${can_edit ? 'yes' : 'no'})`);
  res.status(201).json({ ok: true });
});

router.delete('/:id/reviewers/:guestId', requirePerm('edit_exams'), async (req, res) => {
  const exam = await loadExam(req, res);
  if (!exam) return;
  await pool.query('DELETE FROM guest_exams WHERE exam_id = ? AND guest_id = ?', [exam.id, req.params.guestId]);
  audit(req.user, 'exam_shared', `Removed guest #${req.params.guestId} from review of ${exam.code}`);
  res.json({ ok: true });
});

// Review comment thread — staff read and reply here; guests via /guest routes
router.get('/:id/comments', async (req, res) => {
  const exam = await loadExam(req, res);
  if (!exam) return;
  const [rows] = await pool.query(
    `SELECT c.*, LEFT(q.prompt, 80) AS question_prompt
     FROM exam_comments c LEFT JOIN questions q ON q.id = c.question_id
     WHERE c.exam_id = ? ORDER BY c.id`,
    [exam.id]
  );
  res.json(rows);
});

router.post('/:id/comments', async (req, res) => {
  const exam = await loadExam(req, res);
  if (!exam) return;
  const body = String(req.body?.body || '').trim().slice(0, 2000);
  if (!body) return res.status(400).json({ error: 'Comment text required' });
  await pool.query(
    'INSERT INTO exam_comments (exam_id, question_id, user_id, user_name, role, body) VALUES (?, ?, ?, ?, ?, ?)',
    [exam.id, req.body?.question_id || null, req.user.id, req.user.name || '', req.user.role, body]
  );
  res.status(201).json({ ok: true });
});

export default router;
