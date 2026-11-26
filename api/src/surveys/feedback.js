// Exam feedback: when an exam has a feedback survey attached, every candidate
// is invited to it the moment their attempt is finalized. One way only:
// candidates answer once, staff see the charts, nobody replies. No email is
// sent; the form shows up on the candidate's result page and in My surveys.
import { pool } from '../db.js';

export async function inviteFeedback(attemptId) {
  const [[row]] = await pool.query(
    `SELECT t.candidate_id, e.feedback_survey_id, s.status, s.is_template, s.deleted_at
     FROM attempts t JOIN exams e ON e.id = t.exam_id
     LEFT JOIN surveys s ON s.id = e.feedback_survey_id
     WHERE t.id = ?`, [attemptId]
  );
  if (!row?.feedback_survey_id || row.is_template || row.deleted_at || row.status === 'archived') return false;
  // Feedback is the organisation's evaluation: once answered it disappears from the candidate's portal
  await pool.query('UPDATE surveys SET keep_visible = 0 WHERE id = ? AND keep_visible = 1', [row.feedback_survey_id]);
  try {
    await pool.query('INSERT INTO survey_invites (survey_id, user_id, invited_by) VALUES (?, ?, NULL)', [row.feedback_survey_id, row.candidate_id]);
  } catch (e) { if (e.code === 'ER_DUP_ENTRY') return false; throw e; }
  if (row.status === 'draft') await pool.query("UPDATE surveys SET status = 'open', sent_at = COALESCE(sent_at, NOW()) WHERE id = ?", [row.feedback_survey_id]);
  return true;
}

// Is this candidate's feedback form for the attempt still waiting to be answered?
export async function feedbackState(attempt, exam) {
  if (!exam?.feedback_survey_id) return { pending: false, invite_id: null };
  const [[v]] = await pool.query(
    `SELECT v.id, v.status, s.status AS survey_status, s.closes_at FROM survey_invites v JOIN surveys s ON s.id = v.survey_id
     WHERE v.survey_id = ? AND v.user_id = ? AND s.deleted_at IS NULL`, [exam.feedback_survey_id, attempt.candidate_id]
  );
  const open = v && v.survey_status === 'open' && (!v.closes_at || new Date(v.closes_at) > new Date());
  return { pending: !!(v && v.status !== 'submitted' && open), invite_id: v?.status !== 'submitted' ? v?.id || null : null };
}
