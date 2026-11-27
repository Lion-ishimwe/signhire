import { pool } from './db.js';
import { endAttempt } from './liveProctor.js';
import { scoreFromResults } from './codeQuestions.js';
import { queueAutoAiMark } from './autoMark.js';
import { inviteFeedback } from './surveys/feedback.js';
import { notifyAttempt } from './notify.js';

// Auto-score one answer against its question. Returns null for essay (manual marking).
export function scoreAnswer(question, options, answer) {
  if (question.type === 'essay') return null;
  // Code: the mark is the share of tests passed in the candidate's last run
  if (question.type === 'code') return scoreFromResults(answer?.code_results, question.marks);
  const selected = Array.isArray(answer?.selected) ? answer.selected.map(Number) : [];
  const correct = options.filter((o) => o.is_correct).map((o) => o.id);

  if (question.type === 'fib') {
    const given = (answer?.body || '').trim().toLowerCase();
    if (!given) return 0;
    const accepted = options.filter((o) => o.is_correct).map((o) => o.label.trim().toLowerCase());
    return accepted.includes(given) ? question.marks : 0;
  }
  if (question.type === 'mcq' || question.type === 'truefalse') {
    return selected.length === 1 && correct.includes(selected[0]) ? question.marks : 0;
  }
  if (question.type === 'multi') {
    if (correct.length === 0) return 0;
    const hits = selected.filter((id) => correct.includes(id)).length;
    const misses = selected.length - hits;
    const fraction = Math.max(0, (hits - misses) / correct.length);
    return Math.round(fraction * question.marks);
  }
  return 0;
}

// Finalize an attempt: auto-score objective answers; if the exam has no essay
// questions, the attempt is fully marked immediately.
export async function finalizeAttempt(attemptId) {
  const [[attempt]] = await pool.query('SELECT * FROM attempts WHERE id = ?', [attemptId]);
  if (!attempt || !['grace', 'in_progress'].includes(attempt.status)) return;

  const [questions] = await pool.query(
    `SELECT q.* FROM exam_questions eq JOIN questions q ON q.id = eq.question_id
     WHERE eq.exam_id = ?`,
    [attempt.exam_id]
  );
  const [allOptions] = await pool.query(
    `SELECT o.* FROM question_options o
     JOIN exam_questions eq ON eq.question_id = o.question_id
     WHERE eq.exam_id = ?`,
    [attempt.exam_id]
  );
  const [answers] = await pool.query('SELECT * FROM answers WHERE attempt_id = ?', [attemptId]);
  const answerByQ = Object.fromEntries(answers.map((a) => [a.question_id, a]));

  let autoTotal = 0;
  let hasEssay = false;
  for (const q of questions) {
    if (q.type === 'essay') { hasEssay = true; continue; }
    const opts = allOptions.filter((o) => o.question_id === q.id);
    const score = scoreAnswer(q, opts, answerByQ[q.id]);
    autoTotal += score;
    await pool.query(
      `INSERT INTO answers (attempt_id, question_id, score) VALUES (?, ?, ?)
       ON DUPLICATE KEY UPDATE score = VALUES(score)`,
      [attemptId, q.id, score]
    );
  }

  if (hasEssay) {
    await pool.query(
      `UPDATE attempts SET status = 'submitted', auto_score = ?,
         submitted_at = COALESCE(submitted_at, NOW()) WHERE id = ?`,
      [autoTotal, attemptId]
    );
    // Written answers: the AI proposes marks right away (if the exam and company allow it)
    queueAutoAiMark(attemptId);
    notifyAttempt(attemptId, 'submission_ready').catch((e) => console.error('notification failed:', e.message));
    inviteFeedback(attemptId).catch((e) => console.error('feedback invite failed:', e.message));
  } else {
    inviteFeedback(attemptId).catch((e) => console.error('feedback invite failed:', e.message));
    await pool.query(
      `UPDATE attempts SET status = 'marked', auto_score = ?, total_score = ?,
         submitted_at = COALESCE(submitted_at, NOW()) WHERE id = ?`,
      [autoTotal, autoTotal, attemptId]
    );
  }
}

// Lazily finalize attempts whose grace period or time limit has lapsed.
// Time-up attempts get a 60-second saving buffer before the force submit,
// so late autosaves (e.g. after a connection drop) still land.
export async function finalizeLapsed(attemptId) {
  const [rows] = await pool.query(
    `SELECT id FROM attempts
     WHERE id = ? AND (
       (status = 'grace' AND grace_ends_at <= NOW())
       OR (status = 'in_progress' AND ends_at <= DATE_SUB(NOW(), INTERVAL 60 SECOND))
     )`,
    [attemptId]
  );
  for (const r of rows) await finalizeAttempt(r.id);
}

// Server-side sweep across ALL attempts. finalizeLapsed only fires when the
// candidate's browser calls in — someone who never got past the camera gate
// (or lost their machine) would stay "in progress" on the live wall and in
// the pending counts forever. Runs at boot and every minute. Only ends_at is
// checked (it is capped at the exam close on creation) — so an attempt a
// superadmin restored with extra time is not instantly re-finalized.
export async function finalizeAllLapsed() {
  const [rows] = await pool.query(
    `SELECT a.id FROM attempts a
     WHERE (a.status = 'grace' AND a.grace_ends_at <= NOW())
        OR (a.status = 'in_progress' AND a.ends_at <= DATE_SUB(NOW(), INTERVAL 60 SECOND))`
  );
  for (const r of rows) {
    await finalizeAttempt(r.id);
    endAttempt(r.id); // drop any lingering proctoring frames from the live wall
  }
  return rows.length;
}
