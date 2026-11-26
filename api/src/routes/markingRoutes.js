import { Router } from 'express';
import PDFDocument from 'pdfkit';
import { ZipArchive } from 'archiver';
import { pool } from '../db.js';
import { audit } from '../audit.js';
import { DQ_REASON } from '../examRules.js';

// Fresh read: a grant made after login is not in the viewer's token.
async function canSecondChance(user) {
  if (user.role === 'admin' || user.role === 'superadmin') return true;
  if (user.role !== 'assessor') return false;
  const [[u]] = await pool.query('SELECT permissions FROM users WHERE id = ?', [user.id]);
  return permsFor({ ...user, permissions: u?.permissions }).second_chance_exams === true;
}
import { requireAuth, requireRole, requirePerm, permsFor } from '../auth.js';
import { getFrames, requestWatch, takeAnswer, stopWatch } from '../liveProctor.js';
const viewerIdOf = (v) => String(v || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40);
import { sendMessage, lastMessageMap, sentIn, historyFor, cleanBody } from '../liveMessages.js';
import { numberQuestions } from '../questionNumbers.js';

const router = Router();
// Admins and assessors get everything. Guests may reach ONLY the live-session
// endpoints, and only when their "view_live" permission was explicitly granted
// (checked fresh from the DB so a revoke applies immediately).
router.use(requireAuth, async (req, res, next) => {
  if (req.user.role === 'admin' || req.user.role === 'assessor') return next();
  if (req.user.role === 'guest' && (req.path === '/live' || req.path.startsWith('/live/'))) {
    const [[u]] = await pool.query(
      'SELECT permissions, guest_view_answers, guest_view_report FROM users WHERE id = ?', [req.user.id]
    );
    if (permsFor({ ...req.user, ...u }).view_live === true) return next();
    return res.status(403).json({ error: 'You do not have permission to view live sessions' });
  }
  return res.status(403).json({ error: 'Forbidden' });
});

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
  // Guests only ever see the exams they were invited to
  if (req.user.role === 'guest') {
    return {
      sql: ' AND e.id IN (SELECT exam_id FROM guest_exams WHERE guest_id = ?)',
      params: [req.user.id],
    };
  }
  return { sql: '', params: [] };
}

// Submitted attempts awaiting or done marking
router.get('/attempts', async (req, res) => {
  const f = accessFilter(req);
  const [rows] = await pool.query(
    `SELECT t.id, t.status, t.started_at, t.submitted_at, t.auto_score, t.total_score,
            t.ai_marked_at, t.ai_auto_error, t.marks_approved_at, t.marks_approved_by_name,
            t.disqualified_at, t.disqualify_reason, t.second_chances, t.second_chance_by,
            u.name AS candidate_name, u.email AS candidate_email, u.candidate_no,
            e.code AS exam_code, e.title AS exam_title, e.pass_mark, e.id AS exam_id, e.ai_auto_mark,
            (SELECT COUNT(*) FROM violations v WHERE v.attempt_id = t.id) AS violation_count,
            (SELECT COALESCE(SUM(q.marks), 0) FROM exam_questions eq JOIN questions q ON q.id = eq.question_id
             WHERE eq.exam_id = e.id) AS max_score,
            (SELECT COUNT(*) FROM exam_questions eq JOIN questions q ON q.id = eq.question_id
             WHERE eq.exam_id = e.id AND q.type = 'essay') AS essay_count,
            (SELECT COUNT(*) FROM answers a JOIN questions q ON q.id = a.question_id
             WHERE a.attempt_id = t.id AND q.type = 'essay' AND a.ai_score IS NOT NULL) AS ai_marked,
            (SELECT CAST(COALESCE(SUM(a.ai_score), 0) AS SIGNED) FROM answers a JOIN questions q ON q.id = a.question_id
             WHERE a.attempt_id = t.id AND q.type = 'essay' AND a.ai_score IS NOT NULL) AS ai_total
     FROM attempts t
     JOIN users u ON u.id = t.candidate_id
     JOIN exams e ON e.id = t.exam_id
     WHERE t.status IN ('submitted','marked','disqualified') AND e.company_id = ? AND e.deleted_at IS NULL${f.sql}
     ORDER BY COALESCE(t.submitted_at, t.disqualified_at) DESC`,
    [req.user.company_id, ...f.params]
  );
  const sc = rows.some((r) => r.status === 'disqualified') ? await canSecondChance(req.user) : false;
  res.json(rows.map((r) => (r.status === 'disqualified' ? { ...r, can_second_chance: sc } : r)));
});

// Live tracking
router.get('/live', async (req, res) => {
  const f = accessFilter(req);
  const [rows] = await pool.query(
    `SELECT t.id, t.status, t.started_at, t.ends_at,
            u.name AS candidate_name, u.candidate_no, e.code AS exam_code, e.id AS exam_id,
            (t.share_active = 1 AND t.share_at > DATE_SUB(NOW(), INTERVAL 30 SECOND)) AS sharing,
            (SELECT MAX(a.updated_at) FROM answers a WHERE a.attempt_id = t.id) AS last_activity,
            (SELECT COUNT(*) FROM violations v WHERE v.attempt_id = t.id) AS violation_count,
            (SELECT v.type FROM violations v WHERE v.attempt_id = t.id ORDER BY v.occurred_at DESC LIMIT 1) AS last_violation,
            (SELECT MAX(v.occurred_at) FROM violations v WHERE v.attempt_id = t.id) AS last_violation_at
     FROM attempts t
     JOIN users u ON u.id = t.candidate_id
     JOIN exams e ON e.id = t.exam_id
     WHERE t.status IN ('in_progress','grace') AND e.company_id = ? AND e.deleted_at IS NULL${f.sql}
     ORDER BY t.started_at DESC`,
    [req.user.company_id, ...f.params]
  );
  // Attach the latest in-memory camera/screen frames — the proctoring wall.
  // Frames are ephemeral; a candidate with no fresh frames shows as stale.
  const lastMsg = await lastMessageMap('exam', rows.map((r) => r.id));
  res.json(rows.map((r) => {
    const fr = getFrames(r.id);
    return { ...r, camera: fr?.camera || null, screen_frame: fr?.screen || null, frames_at: fr?.updatedAt || null, last_message: lastMsg[r.id] || null };
  }));
});

// ---- Live messages to candidates (admins and assessors; guests only watch) ----
const canMessage = (req, res) => {
  if (req.user.role === 'admin' || req.user.role === 'assessor') return true;
  res.status(403).json({ error: 'Only admins and assessors can message candidates' });
  return false;
};
const sender = (req) => ({ id: req.user.id, name: req.user.name });

// Everyone sitting the exam right now (optionally also later starters)
router.post('/live/message', async (req, res) => {
  if (!canMessage(req, res)) return;
  const examId = Number(req.body?.exam_id);
  const body = cleanBody(req.body?.body);
  if (!examId || !body) return res.status(400).json({ error: 'exam_id and body are required' });
  const f = accessFilter(req);
  const [[exam]] = await pool.query(`SELECT e.id FROM exams e WHERE e.id = ? AND e.company_id = ? AND e.deleted_at IS NULL${f.sql}`, [examId, req.user.company_id, ...f.params]);
  if (!exam) return res.status(404).json({ error: 'Exam not found' });
  const [sitting] = await pool.query(`SELECT id FROM attempts WHERE exam_id = ? AND status IN ('in_progress','grace')`, [examId]);
  const r = await sendMessage({ companyId: req.user.company_id, kind: 'exam', contextId: examId, includeLate: !!req.body?.include_late, body, sender: sender(req), recipients: sitting.map((a) => a.id) });
  audit(req, 'live_message', { exam_id: examId, recipients: r.recipients, to_all: true });
  res.status(201).json(r);
});
// One candidate
router.post('/live/:attemptId/message', async (req, res) => {
  if (!canMessage(req, res)) return;
  const attempt = await loadLiveAttempt(req, res);
  if (!attempt) return;
  const body = cleanBody(req.body?.body);
  if (!body) return res.status(400).json({ error: 'body is required' });
  const [[a]] = await pool.query('SELECT exam_id FROM attempts WHERE id = ?', [attempt.id]);
  const r = await sendMessage({ companyId: req.user.company_id, kind: 'exam', contextId: a.exam_id, targetId: attempt.id, body, sender: sender(req), recipients: [attempt.id] });
  audit(req, 'live_message', { attempt_id: attempt.id, recipients: 1 });
  res.status(201).json(r);
});
// Sent messages for one exam with receipt counts
router.get('/live/messages', async (req, res) => {
  const examId = Number(req.query.exam_id);
  if (!examId) return res.status(400).json({ error: 'exam_id is required' });
  res.json(await sentIn('exam', examId, req.user.company_id));
});

// Verify the attempt is live and belongs to this company / assessor scope
async function loadLiveAttempt(req, res) {
  const f = accessFilter(req);
  const [[attempt]] = await pool.query(
    `SELECT t.id FROM attempts t
     JOIN exams e ON e.id = t.exam_id
     WHERE t.id = ? AND t.status IN ('in_progress','grace') AND e.company_id = ? AND e.deleted_at IS NULL${f.sql}`,
    [req.params.attemptId, req.user.company_id, ...f.params]
  );
  if (!attempt) res.status(404).json({ error: 'Candidate is not in a live session' });
  return attempt;
}

// Live wall tiles and spotlight (P2P WebRTC, relayed by TURN when needed, nothing recorded):
// 1. A viewer POSTs an SDP offer with its viewer_id and mode ('tile' = camera
//    only, small; 'full' = camera + screen) → held in memory for the candidate.
// 2. The candidate's next frames heartbeat picks every pending offer up and
//    posts back an answer per viewer (or "busy" when it serves too many).
// 3. The viewer polls GET /answer?viewer_id= until it arrives, then video
//    flows browser-to-browser. DELETE ?viewer_id= closes that mailbox only.
router.post('/live/:attemptId/watch', async (req, res) => {
  const attempt = await loadLiveAttempt(req, res);
  if (!attempt) return;
  const sdp = req.body?.sdp;
  const viewerId = viewerIdOf(req.body?.viewer_id);
  if (!viewerId) return res.status(400).json({ error: 'viewer_id required' });
  if (typeof sdp !== 'string' || !sdp.length || sdp.length > 200_000) {
    return res.status(400).json({ error: 'sdp required' });
  }
  requestWatch(attempt.id, viewerId, sdp, req.body?.mode === 'tile' ? 'tile' : 'full');
  res.json({ ok: true });
});

router.get('/live/:attemptId/answer', async (req, res) => {
  const attempt = await loadLiveAttempt(req, res);
  if (!attempt) return;
  const viewerId = viewerIdOf(req.query.viewer_id);
  if (!viewerId) return res.status(400).json({ error: 'viewer_id required' });
  res.json(takeAnswer(attempt.id, viewerId) || { sdp: null, busy: false });
});

router.delete('/live/:attemptId/watch', async (req, res) => {
  const attempt = await loadLiveAttempt(req, res);
  if (!attempt) return;
  stopWatch(attempt.id, viewerIdOf(req.query.viewer_id) || null);
  res.json({ ok: true });
});

async function loadAttempt(req, res) {
  const f = accessFilter(req);
  const [[attempt]] = await pool.query(
    `SELECT t.*, u.name AS candidate_name, u.email AS candidate_email, u.candidate_no,
            e.code AS exam_code, e.title AS exam_title, e.pass_mark, e.company_id
     FROM attempts t JOIN users u ON u.id = t.candidate_id JOIN exams e ON e.id = t.exam_id
     WHERE t.id = ? AND e.company_id = ? AND e.deleted_at IS NULL${f.sql}`,
    [req.params.id, req.user.company_id, ...f.params]
  );
  if (!attempt) res.status(404).json({ error: 'Attempt not found' });
  return attempt;
}

// One attempt with questions, answers, violations (incl. snapshots) for marking
router.get('/attempts/:id', requirePerm('view_answers'), async (req, res) => {
  const attempt = await loadAttempt(req, res);
  if (!attempt) return;
  const [questions] = await pool.query(
    `SELECT eq.position, q.id, q.parent_id, q.type, q.prompt, q.marks, tp.name AS topic_name,
            p.prompt AS section_prompt, p.stem_kind AS section_kind,
            a.body, a.selected, a.score, a.feedback, a.ai_score, a.ai_feedback, a.code_results, q.code_config
     FROM exam_questions eq
     JOIN questions q ON q.id = eq.question_id
     LEFT JOIN topics tp ON tp.id = q.topic_id
     LEFT JOIN questions p ON p.id = q.parent_id
     LEFT JOIN answers a ON a.question_id = q.id AND a.attempt_id = ?
     WHERE eq.exam_id = ? ORDER BY eq.position`,
    [attempt.id, attempt.exam_id]
  );
  const [options] = await pool.query(
    `SELECT o.id, o.question_id, o.label, o.is_correct FROM question_options o
     JOIN exam_questions eq ON eq.question_id = o.question_id
     WHERE eq.exam_id = ? ORDER BY o.position`,
    [attempt.exam_id]
  );
  const [violations] = await pool.query(
    'SELECT id, type, detail, snapshot, snapshot_camera, occurred_at FROM violations WHERE attempt_id = ? ORDER BY occurred_at',
    [attempt.id]
  );
  numberQuestions(questions);
  res.json({
    attempt,
    questions: questions.map((q) => ({ ...q, options: options.filter((o) => o.question_id === q.id) })),
    violations,
    messages: await historyFor('exam', attempt.id),
  });
});

// Score and/or comment one answer. Essay answers get a manual score; for
// auto-scored questions the assessor can attach a comment without touching
// the score.
router.put('/attempts/:id/answers/:questionId', requirePerm('comment_marks'), async (req, res) => {
  const attempt = await loadAttempt(req, res);
  if (!attempt) return;
  let { score = null, feedback = null } = req.body || {};
  if (score == null && feedback == null) return res.status(400).json({ error: 'score or feedback required' });
  if (score != null) {
    // A score can never exceed the question's marks (or go below zero)
    const [[q]] = await pool.query('SELECT marks FROM questions WHERE id = ?', [req.params.questionId]);
    if (!q) return res.status(404).json({ error: 'Question not found' });
    score = Math.max(0, Math.min(Number(score) || 0, q.marks));
  }
  await pool.query(
    `INSERT INTO answers (attempt_id, question_id, score, feedback) VALUES (?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE
       score = COALESCE(VALUES(score), score),
       feedback = COALESCE(VALUES(feedback), feedback)`,
    [attempt.id, req.params.questionId, score, feedback]
  );
  res.json({ ok: true });
});

// Overall comment on a candidate's exam - visible to the candidate once
// results are released.
router.put('/attempts/:id/feedback', requirePerm('comment_marks'), async (req, res) => {
  const attempt = await loadAttempt(req, res);
  if (!attempt) return;
  await pool.query('UPDATE attempts SET overall_feedback = ? WHERE id = ?',
    [String(req.body?.feedback ?? '').slice(0, 4000) || null, attempt.id]);
  res.json({ ok: true });
});

// Internal reviewer notes - shared by staff and guests, never shown to the
// candidate.
router.put('/attempts/:id/notes', async (req, res) => {
  const attempt = await loadAttempt(req, res);
  if (!attempt) return;
  await pool.query('UPDATE attempts SET reviewer_notes = ? WHERE id = ?',
    [String(req.body?.notes ?? '').slice(0, 4000) || null, attempt.id]);
  res.json({ ok: true });
});

// Finish marking: total = auto + manual scores - counting only questions
// that are currently part of the exam.
router.post('/attempts/:id/finalize', async (req, res) => {
  const attempt = await loadAttempt(req, res);
  if (!attempt) return;
  const [[{ total }]] = await pool.query(
    `SELECT COALESCE(SUM(a.score), 0) AS total
     FROM answers a
     JOIN exam_questions eq ON eq.question_id = a.question_id AND eq.exam_id = ?
     WHERE a.attempt_id = ?`,
    [attempt.exam_id, attempt.id]
  );
  await pool.query(
    "UPDATE attempts SET status = 'marked', total_score = ?, marks_approved_at = NOW(), marks_approved_by = ?, marks_approved_by_name = ? WHERE id = ?",
    [total, req.user.id, req.user.name || null, attempt.id]
  );
  audit(req.user, 'marking_finalized', `Finalized ${attempt.exam_code} for ${attempt.candidate_name}: ${total} marks`);
  res.json({ ok: true, total_score: Number(total) }); // SUM() comes back as a string from MySQL
});

// ---- Approving automatic AI marks ----
// Every written answer the AI marked and no person has scored yet takes the
// AI's score and feedback; then the attempt is finalized like a manual one.
// Scores a person already entered are kept. Returns null when nothing is
// approvable (no AI marks, or not every written answer has one).
async function approveAiMarks(attempt, user) {
  const [[c]] = await pool.query(
    `SELECT (SELECT COUNT(*) FROM exam_questions eq JOIN questions q ON q.id = eq.question_id WHERE eq.exam_id = ? AND q.type = 'essay') AS essays,
            (SELECT COUNT(*) FROM answers a JOIN questions q ON q.id = a.question_id JOIN exam_questions eq ON eq.question_id = q.id AND eq.exam_id = ?
              WHERE a.attempt_id = ? AND q.type = 'essay' AND a.ai_score IS NOT NULL) AS ai_marked`,
    [attempt.exam_id, attempt.exam_id, attempt.id]
  );
  if (!c.essays || c.ai_marked < c.essays) return null;
  await pool.query(
    `UPDATE answers a JOIN questions q ON q.id = a.question_id
     SET a.score = COALESCE(a.score, a.ai_score), a.feedback = COALESCE(NULLIF(a.feedback, ''), a.ai_feedback)
     WHERE a.attempt_id = ? AND q.type = 'essay' AND a.ai_score IS NOT NULL`,
    [attempt.id]
  );
  const [[{ total }]] = await pool.query(
    `SELECT COALESCE(SUM(a.score), 0) AS total FROM answers a
     JOIN exam_questions eq ON eq.question_id = a.question_id AND eq.exam_id = ? WHERE a.attempt_id = ?`,
    [attempt.exam_id, attempt.id]
  );
  await pool.query(
    "UPDATE attempts SET status = 'marked', total_score = ?, marks_approved_at = NOW(), marks_approved_by = ?, marks_approved_by_name = ? WHERE id = ?",
    [total, user.id, user.name || null, attempt.id]
  );
  audit(user, 'marks_approved', `Approved AI marks for ${attempt.exam_code} (${attempt.candidate_name}): ${total} marks`);
  return Number(total);
}

// Second chance after a disqualification (dead battery, lost connection, a
// wrongful detection): admins, and assessors granted second_chance_exams.
// Answers are kept; the time that was left is given back (at least 5 minutes).
router.post('/attempts/:id/second-chance', async (req, res) => {
  if (!(await canSecondChance(req.user))) return res.status(403).json({ error: 'You are not allowed to give second chances' });
  const attempt = await loadAttempt(req, res);
  if (!attempt) return;
  if (attempt.status !== 'disqualified') return res.status(409).json({ error: 'This candidate is not disqualified' });
  await pool.query(
    `UPDATE attempts SET status = 'in_progress', disqualified_at = NULL, face_strikes = 0, second_chances = second_chances + 1,
       second_chance_by = ?, second_chance_at = NOW(), reopened_at = NOW(), reopened_by = ?,
       ends_at = DATE_ADD(NOW(), INTERVAL GREATEST(COALESCE(remaining_sec, 0), 300) SECOND)
     WHERE id = ?`, [req.user.name || req.user.email, req.user.id, attempt.id]
  );
  const note = String(req.body?.note || '').trim().slice(0, 180);
  await pool.query('INSERT INTO violations (attempt_id, type, detail) VALUES (?, ?, ?)', [attempt.id, 'second_chance', `Second chance granted by ${req.user.name || req.user.email}${note ? ': ' + note : ''}`]);
  audit(req.user, 'exam_second_chance', `Second chance for ${attempt.candidate_name || attempt.candidate_email} on ${attempt.exam_code} (was disqualified: ${DQ_REASON[attempt.disqualify_reason] || attempt.disqualify_reason})`);
  const [[row]] = await pool.query('SELECT ends_at FROM attempts WHERE id = ?', [attempt.id]);
  res.json({ ok: true, status: 'in_progress', ends_at: row.ends_at });
});

router.post('/attempts/:id/approve-ai', async (req, res) => {
  if (req.user.role === 'guest') return res.status(403).json({ error: 'Guests cannot approve marks' });
  const attempt = await loadAttempt(req, res);
  if (!attempt) return;
  if (attempt.status === 'marked') return res.status(409).json({ error: 'This attempt is already marked' });
  const total = await approveAiMarks(attempt, req.user);
  if (total == null) return res.status(409).json({ error: 'The AI has not marked every written answer of this attempt yet' });
  res.json({ ok: true, total_score: total });
});

// Approve every AI-marked, still unmarked attempt of one exam in one go
router.post('/exams/:examId/approve-ai', async (req, res) => {
  if (req.user.role === 'guest') return res.status(403).json({ error: 'Guests cannot approve marks' });
  const f = accessFilter(req);
  const [rows] = await pool.query(
    `SELECT t.*, e.code AS exam_code, u.name AS candidate_name FROM attempts t
     JOIN exams e ON e.id = t.exam_id JOIN users u ON u.id = t.candidate_id
     WHERE t.exam_id = ? AND t.status = 'submitted' AND e.company_id = ? AND e.deleted_at IS NULL${f.sql}`,
    [req.params.examId, req.user.company_id, ...f.params]
  );
  let approved = 0;
  for (const t of rows) if ((await approveAiMarks(t, req.user)) != null) approved++;
  res.json({ ok: true, approved, considered: rows.length });
});

// Download all submissions of one exam as a ZIP of PDFs
router.get('/exams/:examId/export-pdfs', async (req, res) => {
  const f = accessFilter(req);
  const [[exam]] = await pool.query(
    `SELECT e.* FROM exams e WHERE e.id = ? AND e.company_id = ? AND e.deleted_at IS NULL${f.sql}`,
    [req.params.examId, req.user.company_id, ...f.params]
  );
  if (!exam) return res.status(404).json({ error: 'Exam not found' });
  const [attempts] = await pool.query(
    `SELECT t.*, u.name AS candidate_name, u.email, u.candidate_no
     FROM attempts t JOIN users u ON u.id = t.candidate_id
     WHERE t.exam_id = ? AND t.status IN ('submitted','marked') ORDER BY u.name`,
    [exam.id]
  );
  const [questions] = await pool.query(
    `SELECT eq.position, q.id, q.type, q.prompt, q.marks
     FROM exam_questions eq JOIN questions q ON q.id = eq.question_id
     WHERE eq.exam_id = ? ORDER BY eq.position`,
    [exam.id]
  );
  const [options] = await pool.query(
    `SELECT o.id, o.question_id, o.label, o.is_correct FROM question_options o
     JOIN exam_questions eq ON eq.question_id = o.question_id WHERE eq.exam_id = ?`,
    [exam.id]
  );

  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename="${exam.code}-submissions.zip"`);
  const archive = new ZipArchive({});
  archive.pipe(res);

  for (const t of attempts) {
    const [answers] = await pool.query('SELECT * FROM answers WHERE attempt_id = ?', [t.id]);
    const [violations] = await pool.query(
      'SELECT type, detail, occurred_at FROM violations WHERE attempt_id = ? ORDER BY occurred_at', [t.id]
    );
    const byQ = Object.fromEntries(answers.map((a) => [a.question_id, a]));
    const doc = new PDFDocument({ margin: 50 });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    const done = new Promise((resolve) => doc.on('end', resolve));

    doc.fontSize(18).text(`${exam.code} - ${exam.title}`);
    doc.moveDown(0.3);
    doc.fontSize(11).fillColor('#444')
      .text(`Candidate: ${t.candidate_name} (${t.candidate_no || ''}) Â· ${t.email}`)
      .text(`Submitted: ${t.submitted_at ? new Date(t.submitted_at).toLocaleString() : ''} Â· Status: ${t.status}`)
      .text(`Score: ${t.total_score != null ? t.total_score : 'pending'} Â· Violations: ${violations.length}`);
    doc.moveDown();

    for (const q of questions) {
      const a = byQ[q.id];
      doc.fillColor('#000').fontSize(12).text(`Q${q.position}. ${q.prompt}  [${q.marks} marks]`);
      doc.moveDown(0.2);
      const opts = options.filter((o) => o.question_id === q.id);
      if (q.type === 'essay' || q.type === 'fib') {
        const raw = (a?.body || '(no answer)').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
        doc.fontSize(11).fillColor('#222').text(raw || '(no answer)', { indent: 16 });
      } else {
        const sel = Array.isArray(a?.selected) ? a.selected : [];
        for (const o of opts) {
          const mark = sel.includes(o.id) ? '[x]' : '[ ]';
          doc.fontSize(11).fillColor(o.is_correct ? '#0a7d4d' : '#222')
            .text(`${mark} ${o.label}${o.is_correct ? '  (correct)' : ''}`, { indent: 16 });
        }
      }
      doc.fontSize(11).fillColor('#555').text(`Score: ${a?.score != null ? a.score : 'not scored'} / ${q.marks}`, { indent: 16 });
      if (a?.feedback) doc.fillColor('#7a5c00').text(`Feedback: ${a.feedback}`, { indent: 16 });
      doc.moveDown(0.6);
    }
    if (violations.length) {
      doc.addPage().fontSize(14).fillColor('#b00').text('Violations');
      doc.moveDown(0.3);
      for (const v of violations) {
        doc.fontSize(11).fillColor('#222')
          .text(`${new Date(v.occurred_at).toLocaleString()} - ${v.type}: ${v.detail || ''}`);
      }
    }
    doc.end();
    await done;
    const safe = (t.candidate_name || 'candidate').replace(/[^\w\- ]+/g, '').trim() || `attempt-${t.id}`;
    archive.append(Buffer.concat(chunks), { name: `${safe} (${t.candidate_no || t.id}).pdf` });
  }
  archive.finalize();
});

export default router;
