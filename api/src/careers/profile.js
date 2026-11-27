// One candidate, everything in one place: what a person with a candidate
// account has done in exams, interviews and Talent Insights. Used by the
// candidate profile and by the compare view of a position.
import { pool } from '../db.js';
import { weightedScore, parseJson } from '../interviews/scoring.js';

const round = (n) => Math.round(n * 10) / 10;
const mean = (list) => (list.length ? round(list.reduce((a, b) => a + b, 0) / list.length) : null);

// userIds -> Map(userId -> { exams, interviews, insights })
export async function assessmentsFor(companyId, userIds) {
  const out = new Map(userIds.map((id) => [id, { exams: [], interviews: [], insights: [] }]));
  if (!userIds.length) return out;

  const [attempts] = await pool.query(
    `SELECT t.id, t.candidate_id, t.status, t.started_at, t.submitted_at, t.total_score, e.id AS exam_id, e.code AS exam_code, e.title AS exam_title, e.pass_mark,
            (SELECT COALESCE(SUM(q.marks), 0) FROM exam_questions eq JOIN questions q ON q.id = eq.question_id WHERE eq.exam_id = e.id) AS max_score
     FROM attempts t JOIN exams e ON e.id = t.exam_id WHERE t.candidate_id IN (?) AND e.company_id = ? ORDER BY t.started_at DESC`, [userIds, companyId]);
  for (const t of attempts) {
    const { candidate_id, ...row } = t;
    const max = Number(row.max_score) || 0, score = row.total_score == null ? null : Number(row.total_score);
    // a result counts once the attempt is marked (auto-marked exams are marked on submission)
    const pct = row.status === 'marked' && score != null && max > 0 ? round((score / max) * 100) : null;
    out.get(candidate_id).exams.push({ ...row, total_score: score, max_score: max, pct, passed: pct == null ? null : pct >= Number(row.pass_mark || 0) });
  }

  const [invites] = await pool.query(
    `SELECT v.id, v.user_id, v.status, v.submitted_at, v.scheduled_at, i.id AS interview_id, i.title, i.mode
     FROM interview_invites v JOIN interviews i ON i.id = v.interview_id
     WHERE v.user_id IN (?) AND i.company_id = ? AND i.deleted_at IS NULL ORDER BY v.id DESC`, [userIds, companyId]);
  if (invites.length) {
    const interviewIds = [...new Set(invites.map((v) => v.interview_id))];
    const [comps] = await pool.query('SELECT id, interview_id, name, weight FROM interview_competencies WHERE interview_id IN (?) ORDER BY position, id', [interviewIds]);
    const [cards] = await pool.query('SELECT invite_id, source, scores, recommendation, reviewer_name FROM interview_scorecards WHERE invite_id IN (?)', [invites.map((v) => v.id)]);
    for (const v of invites) {
      const { user_id, ...row } = v;
      const mine = comps.filter((c) => c.interview_id === v.interview_id).map((c) => ({ ...c, weight: c.weight == null ? null : Number(c.weight) }));
      const list = cards.filter((c) => c.invite_id === v.id).map((c) => ({ ...c, scores: parseJson(c.scores) || {} }));
      const human = list.filter((c) => c.source === 'human');
      // the panel's score: the average of the reviewers on each competency, then weighted
      const avg = {};
      for (const c of mine) {
        const vals = human.map((s) => Number(s.scores[c.id] ?? s.scores[String(c.id)])).filter((x) => Number.isFinite(x) && x > 0);
        if (vals.length) avg[c.id] = vals.reduce((a, b) => a + b, 0) / vals.length;
      }
      const panel = weightedScore(mine, avg);
      const ai = list.find((c) => c.source === 'ai');
      out.get(user_id).interviews.push({
        ...row, reviews: human.length, score: panel.score, pct: panel.pct, ai_pct: ai ? weightedScore(mine, ai.scores).pct : null,
        recommendations: human.filter((c) => c.recommendation).map((c) => ({ by: c.reviewer_name, recommendation: c.recommendation })),
      });
    }
  }

  const [insights] = await pool.query(
    `SELECT v.id, v.candidate_id, v.status, v.invited_at, v.submitted_at, t.id AS test_id, t.title, r.id AS result_id
     FROM psychometric_invites v JOIN psychometric_tests t ON t.id = v.test_id LEFT JOIN psychometric_results r ON r.invite_id = v.id
     WHERE v.candidate_id IN (?) AND t.company_id = ? AND t.deleted_at IS NULL ORDER BY v.id DESC`, [userIds, companyId]);
  for (const v of insights) {
    const { candidate_id, result_id, ...row } = v;
    out.get(candidate_id).insights.push({ ...row, has_report: !!result_id });
  }
  return out;
}

// The figures shown side by side when comparing the candidates of a position
export function summarise(a) {
  const exams = a.exams.filter((e) => e.pct != null), interviews = a.interviews.filter((v) => v.pct != null);
  return {
    exam_pct: mean(exams.map((e) => e.pct)), exams_done: exams.length, exams_total: a.exams.length,
    exams_passed: exams.filter((e) => e.passed).length,
    interview_pct: mean(interviews.map((v) => v.pct)), interviews_done: interviews.length, interviews_total: a.interviews.length,
    recommendations: a.interviews.flatMap((v) => v.recommendations.map((r) => r.recommendation)),
    insights_done: a.insights.filter((v) => v.status === 'submitted').length, insights_total: a.insights.length,
  };
}

// Documents addressed to this person that are not offers (contracts, forms...)
export async function documentsFor(companyId, email) {
  const [rows] = await pool.query(
    `SELECT d.id, d.title, d.status, d.sent_at, d.completed_at, s.status AS signer_status, s.signed_at
     FROM sign_signers s JOIN sign_documents d ON d.id = s.document_id
     WHERE s.email = ? AND d.company_id = ? AND d.deleted_at IS NULL AND d.is_template = 0 AND d.status <> 'draft'
       AND NOT EXISTS (SELECT 1 FROM offers o WHERE o.document_id = d.id)
     ORDER BY d.id DESC LIMIT 30`, [String(email).toLowerCase(), companyId]);
  return rows;
}
