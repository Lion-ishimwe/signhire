import { Router } from 'express';
import { pool } from '../db.js';
import { examRulesFor, disqualifyAttempt, dqPayload, DQ_REASON, DQ_MESSAGE } from '../examRules.js';
import { audit } from '../audit.js';
import { requireAuth, requireRole } from '../auth.js';
import { finalizeLapsed, finalizeAttempt } from '../scoring.js';
import { putFrames, takeOffers, putAnswer, endAttempt } from '../liveProctor.js';
const viewerIdOf = (v) => String(v || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40);
import { takePending, acknowledge, historyFor } from '../liveMessages.js';
import { publicCodeConfig, gradeRun } from '../codeQuestions.js';
import { appealEligibility } from './appealRoutes.js';
import { feedbackState } from '../surveys/feedback.js';
import { numberQuestions } from '../questionNumbers.js';

const router = Router();
router.use(requireAuth, requireRole('candidate'));

const GRACE_SECONDS = 30;

function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// Unlock an assigned exam with the enrollment key handed out by the assessor.
// The key does NOT grant access by itself: a candidate who was not assigned
// to the exam by an admin or assessor is turned away, key or no key.
router.post('/enroll', async (req, res) => {
  const key = String(req.body?.key || '').trim().toUpperCase();
  const examId = Number(req.body?.exam_id) || null;
  if (!key) return res.status(400).json({ error: 'Enrollment key required' });
  const [[exam]] = await pool.query(
    `SELECT e.* FROM exams e
     JOIN users u ON u.id = ? AND u.company_id = e.company_id
     WHERE e.enrollment_key = ? AND e.status = 'published' AND e.deleted_at IS NULL
       ${examId ? 'AND e.id = ?' : ''}`,
    examId ? [req.user.id, key, examId] : [req.user.id, key]
  );
  if (!exam) return res.status(404).json({ error: 'Invalid enrollment key for this exam' });
  if (exam.closes_at && new Date(exam.closes_at) < new Date()) {
    // The key dies with its window invalidate it permanently
    await pool.query('UPDATE exams SET enrollment_key = NULL WHERE id = ?', [exam.id]);
    return res.status(403).json({ error: 'This exam window has closed the enrollment key is no longer valid' });
  }
  const [r] = await pool.query(
    'UPDATE assignments SET key_unlocked = 1 WHERE exam_id = ? AND candidate_id = ?', [exam.id, req.user.id]
  );
  if (!r.affectedRows) {
    return res.status(403).json({ error: 'You are not assigned to this exam. Ask your assessor or admin to assign you first.' });
  }
  audit(req.user, 'enrolled', `Unlocked ${exam.code} with key`);
  res.status(201).json({ ok: true, exam: { id: exam.id, code: exam.code, title: exam.title, opens_at: exam.opens_at } });
});

// Exams for the candidate: ONLY the published exams they are assigned to by
// an admin/assessor. Unassigned exams are never exposed. If the exam has an
// enrollment key, the candidate must enter it once (`unlocked`) before the
// instructions are revealed or the exam can be started.
// Every published exam assigned to the candidate, with their attempt (if any)
async function loadMyExams(userId) {
  const [rows] = await pool.query(
    `SELECT e.id, e.code, e.title, e.description, e.instructions, e.duration_minutes, e.status AS exam_status,
            e.opens_at, e.closes_at, e.pass_mark, e.results_release,
            (e.enrollment_key IS NOT NULL) AS has_key,
            (e.enrollment_key IS NULL OR a.key_unlocked = 1) AS unlocked,
            t.id AS attempt_id, t.status AS attempt_status, t.total_score, t.auto_score, t.submitted_at,
            (SELECT COUNT(DISTINCT COALESCE(qq.parent_id, qq.id)) FROM exam_questions eq JOIN questions qq ON qq.id = eq.question_id WHERE eq.exam_id = e.id) AS question_count,
            (SELECT COALESCE(SUM(q.marks),0) FROM exam_questions x JOIN questions q ON q.id = x.question_id
             WHERE x.exam_id = e.id) AS max_score,
            NOW() AS server_now
     FROM exams e
     JOIN users u ON u.id = ? AND u.company_id = e.company_id
     JOIN assignments a ON a.exam_id = e.id AND a.candidate_id = u.id
     LEFT JOIN attempts t ON t.exam_id = e.id AND t.candidate_id = u.id
     WHERE e.status = 'published' AND e.deleted_at IS NULL
     ORDER BY e.id DESC`,
    [userId]
  );
  for (const r of rows) if (r.attempt_id) await finalizeLapsed(r.attempt_id);
  return rows.map((r) => ({ ...r, unlocked: !!r.unlocked, instructions: r.unlocked ? r.instructions : null }));
}

router.get('/my-exams', async (req, res) => {
  res.json(await loadMyExams(req.user.id));
});

// Candidate dashboard: what is next, what is done, and results exactly as
// each exam's release rule allows (never more than the result page shows).
router.get('/dashboard', async (req, res) => {
  const exams = await loadMyExams(req.user.id);
  const now = exams[0]?.server_now ? new Date(exams[0].server_now).getTime() : Date.now();
  const releasedOf = (x) => x.results_release !== 'none'
    && (x.attempt_status === 'marked' || (x.attempt_status === 'submitted' && x.results_release === 'immediate'));
  const items = exams.map((x) => {
    const running = ['in_progress', 'grace'].includes(x.attempt_status);
    const completed = ['submitted', 'marked', 'disqualified'].includes(x.attempt_status);
    const opensAt = x.opens_at ? new Date(x.opens_at).getTime() : null;
    const closesAt = x.closes_at ? new Date(x.closes_at).getTime() : null;
    let state = 'open';
    if (running) state = 'running';
    else if (completed) state = 'completed';
    else if (opensAt && opensAt > now) state = 'upcoming';
    else if (closesAt && closesAt < now) state = 'missed';
    const released = completed && releasedOf(x);
    const score = released ? (x.attempt_status === 'marked' ? Number(x.total_score ?? 0) : Number(x.auto_score ?? 0)) : null;
    return {
      id: x.id, code: x.code, title: x.title, description: x.description,
      duration_minutes: x.duration_minutes, question_count: x.question_count, max_score: Number(x.max_score) || 0,
      opens_at: x.opens_at, closes_at: x.closes_at, unlocked: x.unlocked, has_key: !!x.has_key,
      attempt_id: x.attempt_id, attempt_status: x.attempt_status, submitted_at: x.submitted_at,
      state, released, score,
      // 'awaiting' only when results will eventually come; 'none' never publishes
      results: completed ? (released ? 'released' : x.results_release === 'none' ? 'never' : 'awaiting') : null,
    };
  });
  const byTime = (k, asc = true) => (a, b) => {
    const ta = a[k] ? new Date(a[k]).getTime() : Infinity, tb = b[k] ? new Date(b[k]).getTime() : Infinity;
    return asc ? ta - tb : tb - ta;
  };
  const running = items.filter((i) => i.state === 'running');
  const open = items.filter((i) => i.state === 'open').sort(byTime('closes_at'));
  const upcoming = items.filter((i) => i.state === 'upcoming').sort(byTime('opens_at'));
  let upNext = running[0] || open[0] || upcoming[0] || null;
  if (upNext) upNext = { kind: 'exam', ...upNext };

  const [[company]] = await pool.query(
    'SELECT name, contact_email, psychometric_enabled FROM companies WHERE id = ?', [req.user.company_id]
  );
  let talent = { enabled: false, pending: [], reports: [] };
  if (company?.psychometric_enabled) {
    const [inv] = await pool.query(
      `SELECT v.id, v.status, v.invited_at, v.submitted_at, v.share_report, t.title,
              (SELECT COUNT(*) FROM psychometric_items i WHERE i.test_id = t.id) AS item_count,
              (SELECT COUNT(*) FROM psychometric_responses r WHERE r.invite_id = v.id) AS answered
       FROM psychometric_invites v JOIN psychometric_tests t ON t.id = v.test_id
       WHERE v.candidate_id = ? AND t.status <> 'archived' AND t.deleted_at IS NULL ORDER BY v.id DESC`, [req.user.id]
    );
    talent = {
      enabled: true,
      pending: inv.filter((v) => v.status !== 'submitted'),
      reports: inv.filter((v) => v.status === 'submitted' && v.share_report),
      completed: inv.filter((v) => v.status === 'submitted').length,
    };
    if (!upNext && talent.pending[0]) upNext = { kind: 'talent', ...talent.pending[0] };
  }
  const [[me]] = await pool.query('SELECT name, email, candidate_no, photo FROM users WHERE id = ?', [req.user.id]);
  res.json({
    server_now: new Date(now).toISOString(),
    profile: me,
    company: { name: company?.name || null, contact_email: company?.contact_email || null },
    tiles: {
      assigned: items.length,
      completed: items.filter((i) => i.state === 'completed').length,
      awaiting: items.filter((i) => i.results === 'awaiting').length,
      upcoming: open.length + upcoming.length + running.length,
    },
    up_next: upNext,
    exams: items,
    talent,
  });
});

// Start (or resume) an attempt
router.post('/start/:examId', async (req, res) => {
  const examId = req.params.examId;
  const [[assigned]] = await pool.query(
    'SELECT key_unlocked FROM assignments WHERE exam_id = ? AND candidate_id = ?', [examId, req.user.id]
  );
  if (!assigned) return res.status(403).json({ error: 'Not assigned to this exam' });
  const [[exam]] = await pool.query("SELECT * FROM exams WHERE id = ? AND status = 'published' AND deleted_at IS NULL", [examId]);
  if (!exam) return res.status(404).json({ error: 'Exam not available' });
  if (exam.enrollment_key && !assigned.key_unlocked) {
    return res.status(403).json({ error: 'Enter the enrollment key for this exam first' });
  }
  // Resuming an existing attempt bypasses the window checks — its own ends_at
  // governs. This lets a superadmin-restored attempt continue after closes_at.
  const [[existing]] = await pool.query(
    'SELECT * FROM attempts WHERE exam_id = ? AND candidate_id = ?', [examId, req.user.id]
  );
  if (existing) {
    await finalizeLapsed(existing.id);
    return res.json({ attempt_id: existing.id });
  }

  const now = new Date();
  if (exam.opens_at && new Date(exam.opens_at) > now) return res.status(403).json({ error: 'This exam has not opened yet' });
  if (exam.closes_at && new Date(exam.closes_at) < now) return res.status(403).json({ error: 'This exam window has closed' });

  // Fix question (and option) order for this attempt, honouring shuffle
  // settings. Case-study sub-questions travel as one block: shuffling moves
  // whole blocks, never separates siblings from their scenario.
  const [eqs] = await pool.query(
    `SELECT eq.question_id, q.parent_id FROM exam_questions eq
     JOIN questions q ON q.id = eq.question_id
     WHERE eq.exam_id = ? ORDER BY eq.position`,
    [examId]
  );
  if (!eqs.length) return res.status(409).json({ error: 'This exam has no questions yet' });
  let qids = eqs.map((r) => r.question_id);
  if (exam.shuffle_questions) {
    const groups = [];
    const byParent = new Map();
    for (const r of eqs) {
      if (r.parent_id) {
        if (!byParent.has(r.parent_id)) { const g = []; byParent.set(r.parent_id, g); groups.push(g); }
        byParent.get(r.parent_id).push(r.question_id);
      } else {
        groups.push([r.question_id]);
      }
    }
    qids = shuffle(groups).flat();
  }
  const optionOrder = {};
  if (exam.shuffle_options) {
    const [opts] = await pool.query(
      `SELECT o.id, o.question_id FROM question_options o
       JOIN exam_questions eq ON eq.question_id = o.question_id WHERE eq.exam_id = ?
       ORDER BY o.position`,
      [examId]
    );
    for (const qid of qids) {
      const ids = opts.filter((o) => o.question_id === qid).map((o) => o.id);
      if (ids.length) optionOrder[qid] = shuffle(ids);
    }
  }

  // The exam hall closes at closes_at: a candidate who starts late gets the
  // remaining window, not the full duration.
  const [result] = await pool.query(
    `INSERT INTO attempts (exam_id, candidate_id, status, started_at, ends_at, question_order)
     VALUES (?, ?, 'in_progress', NOW(),
       LEAST(DATE_ADD(NOW(), INTERVAL ? MINUTE), COALESCE(?, DATE_ADD(NOW(), INTERVAL ? MINUTE))), ?)`,
    [examId, req.user.id, exam.duration_minutes, exam.closes_at, exam.duration_minutes,
     JSON.stringify({ questions: qids, options: optionOrder })]
  );
  audit(req.user, 'exam_started', `Started ${exam.code}`);
  res.status(201).json({ attempt_id: result.insertId });
});

async function loadOwnAttempt(req, res) {
  const [[attempt]] = await pool.query(
    'SELECT * FROM attempts WHERE id = ? AND candidate_id = ?', [req.params.id, req.user.id]
  );
  if (!attempt) {
    res.status(404).json({ error: 'Attempt not found' });
    return null;
  }
  return attempt;
}

// Full attempt state for the exam-taking screen (no correct answers exposed)
router.get('/:id', async (req, res) => {
  await finalizeLapsed(req.params.id);
  const attempt = await loadOwnAttempt(req, res);
  if (!attempt) return;
  const [[exam]] = await pool.query(
    'SELECT id, code, title, instructions, duration_minutes, company_id FROM exams WHERE id = ?', [attempt.exam_id]
  );
  const rules = await examRulesFor(exam.company_id);
  if (attempt.status === 'disqualified') {
    const { question_order, ...pub } = attempt;
    return res.json({ attempt: pub, exam: { id: exam.id, code: exam.code, title: exam.title }, rules, disqualified: dqPayload(attempt) });
  }
  const order = attempt.question_order || { questions: [], options: {} };
  const [qRows] = await pool.query(
    `SELECT q.id, q.parent_id, q.type, q.prompt, q.marks, q.code_config, p.prompt AS section_prompt, p.stem_kind AS section_kind
     FROM exam_questions eq
     JOIN questions q ON q.id = eq.question_id
     LEFT JOIN questions p ON p.id = q.parent_id
     WHERE eq.exam_id = ?`,
    [attempt.exam_id]
  );
  const [oRows] = await pool.query(
    `SELECT o.id, o.question_id, o.position, o.label FROM question_options o
     JOIN exam_questions eq ON eq.question_id = o.question_id WHERE eq.exam_id = ?
     ORDER BY o.position`,
    [attempt.exam_id]
  );
  const byId = Object.fromEntries(qRows.map((q) => [q.id, q]));
  const questions = (order.questions.length ? order.questions : qRows.map((q) => q.id))
    .map((qid, i) => {
      const q = byId[qid];
      if (!q) return null;
      let options = oRows.filter((o) => o.question_id === qid);
      const oo = order.options?.[qid];
      if (oo) options = oo.map((oid) => options.find((o) => o.id === oid)).filter(Boolean);
      // Fill-in-blank options hold accepted answers never send them to the candidate
      if (q.type === 'fib') options = [];
      // Code questions: tests go to the browser, but hidden tests without their expected output
      return { ...q, position: i + 1, options: options.map(({ id, label }) => ({ id, label })), code_config: q.type === 'code' ? publicCodeConfig(q.code_config) : null };
    })
    .filter(Boolean);
  // Q1 (a), Q1 (b) ...: a sub-question is not numbered as a question of its own
  numberQuestions(questions);
  const [answers] = await pool.query(
    'SELECT question_id, body, draft, selected, flagged, code_results FROM answers WHERE attempt_id = ?', [attempt.id]
  );
  const [[{ now }]] = await pool.query('SELECT NOW() AS now');
  const { question_order, ...attemptPublic } = attempt;
  const { company_id, ...examPublic } = exam;
  res.json({ attempt: attemptPublic, exam: examPublic, questions, answers, server_now: now, rules });
});

// Autosave an answer (body, draft, selected options, flag)
router.put('/:id/answers/:questionId', async (req, res) => {
  await finalizeLapsed(req.params.id);
  const attempt = await loadOwnAttempt(req, res);
  if (!attempt) return;
  if (attempt.status !== 'in_progress') return res.status(409).json({ error: 'Attempt is no longer editable' });
  const { body = null, draft = null, selected = null, flagged = null } = req.body || {};
  await pool.query(
    `INSERT INTO answers (attempt_id, question_id, body, draft, selected, flagged)
     VALUES (?, ?, ?, ?, ?, COALESCE(?, 0))
     ON DUPLICATE KEY UPDATE
       body = COALESCE(VALUES(body), body),
       draft = COALESCE(VALUES(draft), draft),
       selected = COALESCE(VALUES(selected), selected),
       flagged = COALESCE(VALUES(flagged), flagged)`,
    [attempt.id, req.params.questionId, body, draft,
     selected == null ? null : JSON.stringify(selected),
     flagged == null ? null : flagged ? 1 : 0]
  );
  res.json({ ok: true, saved_at: new Date().toISOString() });
});

// Code question: the browser ran the program on every test and sends the
// outputs; the server compares them with the expected outputs (hidden ones
// never leave the server), stores the code + results and the auto mark.
router.post('/:id/code/:questionId', async (req, res) => {
  await finalizeLapsed(req.params.id);
  const attempt = await loadOwnAttempt(req, res);
  if (!attempt) return;
  if (attempt.status !== 'in_progress') return res.status(409).json({ error: 'Attempt is no longer editable' });
  const [[q]] = await pool.query(
    `SELECT q.id, q.type, q.marks, q.code_config FROM questions q
     JOIN exam_questions eq ON eq.question_id = q.id WHERE eq.exam_id = ? AND q.id = ?`,
    [attempt.exam_id, req.params.questionId]
  );
  if (!q || q.type !== 'code') return res.status(404).json({ error: 'Code question not found' });
  const code = String(req.body?.code ?? '').slice(0, 100_000);
  const result = gradeRun(q.code_config, req.body?.outputs, q.marks);
  await pool.query(
    `INSERT INTO answers (attempt_id, question_id, body, code_results, score) VALUES (?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE body = VALUES(body), code_results = VALUES(code_results), score = VALUES(score)`,
    [attempt.id, q.id, code, JSON.stringify(result), result.score]
  );
  res.json(result);
});

// Screen-share status heartbeat the exam player reports every few seconds
// while the candidate works, so the live session view can flag anyone whose
// screen is not being shared.
router.post('/:id/share', async (req, res) => {
  const attempt = await loadOwnAttempt(req, res);
  if (!attempt) return;
  await pool.query(
    'UPDATE attempts SET share_active = ?, share_at = NOW() WHERE id = ?',
    [req.body?.active ? 1 : 0, attempt.id]
  );
  res.json({ ok: true });
});

// Log a violation. `snapshot` is the shared-screen frame; `snapshot_camera`
// is the webcam frame at the same moment — the only camera imagery that is
// ever persisted.
router.post('/:id/violations', async (req, res) => {
  const attempt = await loadOwnAttempt(req, res);
  if (!attempt) return;
  const { type = 'other', detail = '', snapshot = null, snapshot_camera = null } = req.body || {};
  const img = (v) => (typeof v === 'string' && v.startsWith('data:image/') ? v.slice(0, 4_000_000) : null);
  const vtype = ['tab_switch', 'fullscreen_exit', 'copy_attempt', 'focus_lost', 'camera_off', 'multiple_faces', 'face_missing'].includes(type) ? type : 'other';
  await pool.query(
    'INSERT INTO violations (attempt_id, type, detail, snapshot, snapshot_camera) VALUES (?, ?, ?, ?, ?)',
    [attempt.id, vtype, String(detail).slice(0, 255), img(snapshot), img(snapshot_camera)]
  );
  // Company access rules: the server decides, the runner only reports (the snapshot above is the proof)
  const [[ex]] = await pool.query('SELECT company_id FROM exams WHERE id = ?', [attempt.exam_id]);
  const rules = await examRulesFor(ex.company_id);
  let strikes = attempt.face_strikes || 0, dq = null;
  if (attempt.status === 'in_progress') {
    if (vtype === 'tab_switch' && rules.tab_switch) dq = 'tab_switch';
    else if (vtype === 'multiple_faces' && rules.dq_multiple_faces) dq = 'multiple_faces';
    else if (vtype === 'face_missing' && rules.dq_face_missing_limit) {
      strikes += 1;
      await pool.query('UPDATE attempts SET face_strikes = ? WHERE id = ?', [strikes, attempt.id]);
      if (strikes >= rules.dq_face_missing_limit) dq = 'face_missing';
    }
    if (dq) await disqualifyAttempt(attempt, dq, dq === 'face_missing' ? `${DQ_REASON.face_missing} (${strikes} of ${rules.dq_face_missing_limit})` : DQ_REASON[dq]);
  }
  const [[{ count }]] = await pool.query('SELECT COUNT(*) AS count FROM violations WHERE attempt_id = ?', [attempt.id]);
  res.status(201).json({ ok: true, violation_count: count, face_strikes: strikes, face_missing_limit: rules.dq_face_missing_limit, disqualified: dq ? { reason: dq, label: DQ_REASON[dq] } : null });
});

// Live-proctoring heartbeat: the exam player posts the latest camera and
// screen frames every few seconds. Frames live in memory only and are never
// written to the database. The response piggybacks a pending live-watch SDP
// offer so the candidate's browser can start a P2P stream without polling a
// separate endpoint.
router.post('/:id/frames', async (req, res) => {
  const attempt = await loadOwnAttempt(req, res);
  if (!attempt) return;
  if (!['in_progress', 'grace'].includes(attempt.status)) {
    endAttempt(attempt.id);
    return res.status(409).json({ error: attempt.status === 'disqualified' ? DQ_MESSAGE : 'Attempt is not active', ...(attempt.status === 'disqualified' ? { disqualified: dqPayload(attempt) } : {}) });
  }
  const img = (v) => (typeof v === 'string' && v.startsWith('data:image/') && v.length <= 400_000 ? v : null);
  putFrames(attempt.id, { camera: img(req.body?.camera), screen: img(req.body?.screen) });
  // ends_at rides along so a live time extension reaches the candidate's
  // countdown within one heartbeat (~6s); so do staff messages (pop-ups).
  const messages = await takePending('exam', attempt.exam_id, attempt.id);
  // Pending live-watch offers (wall tiles, spotlights): one per viewer
  res.json({ ok: true, watch_offers: takeOffers(attempt.id), ends_at: attempt.ends_at, messages });
});

// Staff messages: OK pressed (ok: true) or closed by itself (ok: false)
router.post('/:id/messages/:messageId/ack', async (req, res) => {
  const attempt = await loadOwnAttempt(req, res);
  if (!attempt) return;
  const found = await acknowledge(attempt.id, Number(req.params.messageId), req.body?.ok !== false);
  if (!found) return res.status(404).json({ error: 'Message not found' });
  res.json({ ok: true });
});
// Everything staff sent this candidate during the attempt (the bell history)
router.get('/:id/messages', async (req, res) => {
  const attempt = await loadOwnAttempt(req, res);
  if (!attempt) return;
  res.json(await historyFor('exam', attempt.id));
});

// Candidate answers a live-watch offer (WebRTC SDP answer, relayed in memory).
// { viewer_id, sdp } or { viewer_id, busy: true } when the candidate already
// serves as many viewers as it can (the tile then falls back to stills).
router.post('/:id/rtc-answer', async (req, res) => {
  const attempt = await loadOwnAttempt(req, res);
  if (!attempt) return;
  const viewerId = viewerIdOf(req.body?.viewer_id);
  if (!viewerId) return res.status(400).json({ error: 'viewer_id required' });
  if (req.body?.busy === true) { putAnswer(attempt.id, viewerId, null, true); return res.json({ ok: true }); }
  const sdp = req.body?.sdp;
  if (typeof sdp !== 'string' || !sdp.length || sdp.length > 200_000) {
    return res.status(400).json({ error: 'sdp required' });
  }
  putAnswer(attempt.id, viewerId, sdp);
  res.json({ ok: true });
});

// Submit enters 60s grace period
router.post('/:id/submit', async (req, res) => {
  const attempt = await loadOwnAttempt(req, res);
  if (!attempt) return;
  if (attempt.status !== 'in_progress') return res.status(409).json({ error: 'Already submitted' });
  await pool.query(
    `UPDATE attempts SET status = 'grace', submitted_at = NOW(),
       grace_ends_at = DATE_ADD(NOW(), INTERVAL ? SECOND) WHERE id = ?`,
    [GRACE_SECONDS, attempt.id]
  );
  endAttempt(attempt.id); // monitoring stops the moment they submit
  res.json({ ok: true, grace_seconds: GRACE_SECONDS });
});

// Undo within the grace period
router.post('/:id/undo', async (req, res) => {
  const attempt = await loadOwnAttempt(req, res);
  if (!attempt) return;
  const [result] = await pool.query(
    `UPDATE attempts SET status = 'in_progress', submitted_at = NULL, grace_ends_at = NULL
     WHERE id = ? AND status = 'grace' AND grace_ends_at > NOW()`,
    [attempt.id]
  );
  if (result.affectedRows === 0) return res.status(409).json({ error: 'Grace period has ended submission is final' });
  res.json({ ok: true });
});

// Skip the grace period and finalize now
router.post('/:id/finalize', async (req, res) => {
  const attempt = await loadOwnAttempt(req, res);
  if (!attempt) return;
  if (attempt.status !== 'grace') return res.status(409).json({ error: 'Attempt is not awaiting finalization' });
  await finalizeAttempt(attempt.id);
  endAttempt(attempt.id);
  res.json({ ok: true });
});

// Result / coaching report honours the exam's results_release policy
// The candidate's receipt: when the attempt started and ended, how long it
// took, whether the clock submitted it, and what happens with the results.
function attemptSummary(attempt, exam) {
  const started = attempt.started_at ? new Date(attempt.started_at) : null;
  const ended = attempt.submitted_at ? new Date(attempt.submitted_at) : attempt.disqualified_at ? new Date(attempt.disqualified_at) : null;
  const ends = attempt.ends_at ? new Date(attempt.ends_at) : null;
  return {
    id: attempt.id,
    status: attempt.status,
    started_at: attempt.started_at,
    completed_at: ended,
    duration_sec: started && ended ? Math.max(0, Math.round((ended - started) / 1000)) : null,
    auto_submitted: !!(attempt.status !== 'disqualified' && ended && ends && ended >= ends),
    attempt_no: 1 + (attempt.second_chances || 0),
    reopened: !!attempt.reopened_at,
    release: exam.results_release, // immediate | after_marking | none
  };
}

router.get('/:id/result', async (req, res) => {
  await finalizeLapsed(req.params.id);
  const attempt = await loadOwnAttempt(req, res);
  if (!attempt) return;
  const [[exam]] = await pool.query('SELECT * FROM exams WHERE id = ?', [attempt.exam_id]);
  const released =
    exam.results_release !== 'none' &&
    (attempt.status === 'marked' ||
      (attempt.status === 'submitted' && exam.results_release === 'immediate'));
  if (attempt.status === 'disqualified') {
    return res.json({ released: false, status: 'disqualified', exam: { code: exam.code, title: exam.title }, summary: attemptSummary(attempt, exam), disqualified: dqPayload(attempt), message: `This exam ended with a disqualification: ${DQ_REASON[attempt.disqualify_reason] || attempt.disqualify_reason}.`, appeal: { allowed: false }, feedback: { pending: false } });
  }
  if (!released) {
    return res.json({
      released: false,
      status: attempt.status,
      exam: { code: exam.code, title: exam.title },
      summary: attemptSummary(attempt, exam),
      // Never reveal the marking progress when the exam does not publish results
      message: exam.results_release === 'none'
        ? 'Your submission has been received. The results of this exam are communicated by the organisation.'
        : attempt.status === 'submitted'
          ? 'Your exam is being marked. Results will be released once marking is complete.'
          : 'Results are not available yet.',
      // An appeal does not need the marks to be published here: candidates may
      // have received them another way, so the appeal entry point stays available
      appeal: await appealEligibility(attempt, exam),
      feedback: await feedbackState(attempt, exam),
    });
  }
  const [questions] = await pool.query(
    `SELECT q.id, q.parent_id, q.type, q.prompt, q.marks, q.feedback AS question_feedback,
            t.name AS topic_name, p.prompt AS section_prompt, p.stem_kind AS section_kind,
            a.body, a.selected, a.score, a.feedback AS marker_feedback
     FROM exam_questions eq
     JOIN questions q ON q.id = eq.question_id
     LEFT JOIN topics t ON t.id = q.topic_id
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
  numberQuestions(questions);
  const maxScore = questions.reduce((s, q) => s + q.marks, 0);
  const gotScore = attempt.status === 'marked'
    ? attempt.total_score
    : questions.reduce((s, q) => s + (q.score ?? 0), 0);
  const topics = {};
  for (const q of questions) {
    const key = q.topic_name || 'General';
    topics[key] = topics[key] || { topic: key, score: 0, max: 0, pending: false };
    topics[key].max += q.marks;
    if (q.score != null) topics[key].score += q.score;
    else if (q.type === 'essay' && attempt.status !== 'marked') topics[key].pending = true;
  }
  res.json({
    released: true,
    summary: attemptSummary(attempt, exam),
    appeal: await appealEligibility(attempt, exam), // whether an appeal can be filed from this result
    feedback_survey_id: exam.feedback_survey_id || null,
    feedback: await feedbackState(attempt, exam), // pending feedback form, if any (answered forms are not shown again)
    show_answers: !!exam.show_answers,
    status: attempt.status,
    exam: { code: exam.code, title: exam.title, pass_mark: exam.pass_mark },
    score: gotScore,
    max_score: maxScore,
    percent: maxScore ? Math.round((gotScore / maxScore) * 100) : 0,
    passed: maxScore ? (gotScore / maxScore) * 100 >= exam.pass_mark : null,
    pending_marking: attempt.status !== 'marked',
    overall_feedback: attempt.overall_feedback || null,
    submitted_at: attempt.submitted_at,
    topics: Object.values(topics),
    // Per-question detail only when the exam allows candidates to see answers
    questions: exam.show_answers
      ? questions.map((q) => ({
          ...q,
          selected: q.selected || null,
          options: options.filter((o) => o.question_id === q.id),
        }))
      : [],
  });
});

export default router;
