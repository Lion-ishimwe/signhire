// Company-wide exam access rules (Settings → Access). The exam runner only
// reports what it saw; the server applies the rules and disqualifies.
import { pool } from './db.js';
import { endAttempt } from './liveProctor.js';
import { notifyAttempt } from './notify.js';

export const DQ_REASON = {
  tab_switch: 'Left the exam tab',
  multiple_faces: 'Another person was in view',
  face_missing: 'Face not identified too many times',
};
export const DQ_MESSAGE = 'You have been disqualified from this exam';

// Rules as the runner and the settings page see them. Camera-dependent rules
// are reported off when the camera is not mandatory.
export async function examRulesFor(companyId) {
  const [[c]] = await pool.query(
    'SELECT exam_dq_tab_switch, exam_camera_required, exam_dq_multiple_faces, exam_dq_face_missing_limit FROM companies WHERE id = ?', [companyId]
  );
  const camera = c ? c.exam_camera_required !== 0 : true;
  return {
    tab_switch: !!c?.exam_dq_tab_switch,
    camera_required: camera,
    dq_multiple_faces: camera && !!c?.exam_dq_multiple_faces,
    dq_face_missing_limit: camera && c?.exam_dq_face_missing_limit ? Number(c.exam_dq_face_missing_limit) : null,
  };
}

export const dqPayload = (a) => ({ reason: a.disqualify_reason, label: DQ_REASON[a.disqualify_reason] || a.disqualify_reason, at: a.disqualified_at, second_chances: a.second_chances || 0 });

// Only an attempt in progress can be disqualified. The time left is stored so
// a second chance can give it back.
export async function disqualifyAttempt(attempt, reason, detail) {
  const [r] = await pool.query(
    `UPDATE attempts SET status = 'disqualified', disqualified_at = NOW(), disqualify_reason = ?,
       remaining_sec = GREATEST(0, TIMESTAMPDIFF(SECOND, NOW(), ends_at))
     WHERE id = ? AND status = 'in_progress'`, [reason, attempt.id]
  );
  if (!r.affectedRows) return false;
  await pool.query('INSERT INTO violations (attempt_id, type, detail) VALUES (?, ?, ?)', [attempt.id, 'disqualified', String(detail || DQ_REASON[reason]).slice(0, 255)]);
  endAttempt(attempt.id);
  notifyAttempt(attempt.id, 'exam_ended').catch((e) => console.error('notification failed:', e.message));
  return true;
}
