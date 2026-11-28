// Demo data for the candidate profile and the compare view (used by seedDemo.js):
// applicants who reached the assessment stages are linked to demo candidates
// who have exam results or a submitted interview, and their submitted interviews get a panel scorecard.
// Safe to run again: applicants already linked and interviews already scored are left alone.
import { pool } from './db.js';

export async function linkDemoApplicants(companyId, admin) {
  const [stages] = await pool.query('SELECT id, kind, position, creates_account, name FROM pipeline_stages WHERE company_id = ? ORDER BY position', [companyId]);
  const from = stages.find((s) => s.kind === 'open' && (s.creates_account || /assessment/i.test(s.name)))?.position ?? 3;
  const [applicants] = await pool.query(
    `SELECT a.id FROM applicants a JOIN pipeline_stages ps ON ps.id = a.stage_id
     WHERE a.company_id = ? AND a.candidate_user_id IS NULL AND a.email LIKE 'applicant.%@signhire.demo' AND (ps.kind = 'hired' OR (ps.kind = 'open' AND ps.position >= ?)) ORDER BY a.id`, [companyId, from]);
  const [candidates] = await pool.query(
    `SELECT u.id FROM users u
     WHERE u.company_id = ? AND u.role = 'candidate' AND u.deleted_at IS NULL AND u.email LIKE 'demo.%@signhire.demo'
       AND (EXISTS (SELECT 1 FROM attempts t WHERE t.candidate_id = u.id AND t.status = 'marked')
         OR EXISTS (SELECT 1 FROM interview_invites v WHERE v.user_id = u.id AND v.status IN ('submitted','reviewed')))
       AND NOT EXISTS (SELECT 1 FROM applicants a WHERE a.candidate_user_id = u.id)
     ORDER BY (SELECT COUNT(*) FROM interview_invites v WHERE v.user_id = u.id AND v.status IN ('submitted','reviewed')) DESC, u.id`, [companyId]);
  const n = Math.min(applicants.length, candidates.length);
  for (let i = 0; i < n; i++) await pool.query('UPDATE applicants SET candidate_user_id = ? WHERE id = ?', [candidates[i].id, applicants[i].id]);

  // a panel scorecard for the submitted interviews of linked candidates
  const [invites] = await pool.query(
    `SELECT v.id, v.interview_id FROM interview_invites v JOIN interviews i ON i.id = v.interview_id
     WHERE i.company_id = ? AND v.status IN ('submitted','reviewed') AND v.user_id IN (SELECT candidate_user_id FROM applicants WHERE company_id = ? AND candidate_user_id IS NOT NULL)
       AND NOT EXISTS (SELECT 1 FROM interview_scorecards c WHERE c.invite_id = v.id AND c.source = 'human')`, [companyId, companyId]);
  let scored = 0;
  for (const v of invites) {
    let [comps] = await pool.query('SELECT id FROM interview_competencies WHERE interview_id = ? ORDER BY position, id', [v.interview_id]);
    if (!comps.length) {
      // a demo interview without competencies gets three, so there is something to score
      for (const [k, [name, weight]] of [['Communication', 40], ['Problem solving', 30], ['Motivation', 30]].entries()) {
        await pool.query('INSERT INTO interview_competencies (interview_id, name, weight, position) VALUES (?, ?, ?, ?)', [v.interview_id, name, weight, k]);
      }
      [comps] = await pool.query('SELECT id FROM interview_competencies WHERE interview_id = ? ORDER BY position, id', [v.interview_id]);
    }
    const scores = Object.fromEntries(comps.map((c, k) => [c.id, 2 + ((v.id * 7 + k * 3) % 4)])); // 2 to 5
    const avg = Object.values(scores).reduce((a, b) => a + b, 0) / comps.length;
    await pool.query(
      "INSERT INTO interview_scorecards (interview_id, invite_id, source, reviewer_id, reviewer_name, scores, recommendation) VALUES (?, ?, 'human', ?, ?, ?, ?)",
      [v.interview_id, v.id, admin.id, admin.name || 'Admin', JSON.stringify(scores), avg >= 4.3 ? 'strong_yes' : avg >= 3.5 ? 'yes' : avg >= 2.8 ? 'maybe' : 'no']);
    scored++;
  }
  // an AI match for demo applicants who have none: higher for those who went further
  const [plain] = await pool.query(
    `SELECT a.id, ps.kind, ps.position FROM applicants a LEFT JOIN pipeline_stages ps ON ps.id = a.stage_id
     WHERE a.company_id = ? AND a.ai_score IS NULL AND a.job_id IS NOT NULL AND a.email LIKE 'applicant.%@signhire.demo'`, [companyId]);
  for (const a of plain) {
    const base = a.kind === 'hired' ? 84 : a.kind === 'rejected' ? 38 : 48 + Math.min(6, a.position || 0) * 6;
    const score = Math.max(12, Math.min(97, base + ((a.id * 37) % 17) - 8));
    await pool.query("UPDATE applicants SET ai_score = ?, ai_status = 'ready', ai_scored_at = NOW(), ai_review = ? WHERE id = ?",
      [score, JSON.stringify({ model: 'demo data', summary: 'Demo evaluation. With AI configured, this is where the summary of the CV against the position appears, with strengths and gaps.' }), a.id]);
  }
  return { linked: n, scored, matched: plain.length };
}
