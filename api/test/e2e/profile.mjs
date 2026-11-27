// The candidate profile (everything one applicant has done: exams, interviews,
// Talent Insights, offers, documents) and the compare view of a position.
import 'dotenv/config';
import { PDFDocument } from 'pdf-lib';
const { pool } = await import('../../src/db.js');

const B = (process.env.API_URL || 'http://localhost:4330') + '/api';
let out = [];
const ok = (n, c, x = '') => { out.push(`${c ? 'PASS' : 'FAIL'} ${n}${x && !c ? ' — ' + (typeof x === 'string' ? x : JSON.stringify(x)).slice(0, 400) : ''}`); if (!c) process.exitCode = 1; };
const skip = (n) => out.push(`SKIP ${n}`);
const j = async (path, opts = {}, token) => {
  const r = await fetch(B + path, { ...opts, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: opts.body ? JSON.stringify(opts.body) : undefined });
  let d = null; try { d = await r.json(); } catch { /* not JSON */ }
  return { status: r.status, d };
};
const login = async (email, password) => (await j('/auth/login', { method: 'POST', body: { email, password } })).d?.token;
const pdf = async () => { const d = await PDFDocument.create(); d.addPage([595, 842]).drawText('Offer', { x: 60, y: 760, size: 16 }); return Buffer.from(await d.save()).toString('base64'); };
const stamp = `${Date.now()}`.slice(-7);
const round = (n) => Math.round(n * 10) / 10;

const S = await login('super@signhire.local', 'super123');
const A = await login('admin@exam.local', 'admin123');
const AS = await login('assessor@exam.local', 'assess123');
const [[co]] = await pool.query("SELECT id, careers_enabled FROM companies WHERE name = 'Acme Assessments Ltd'");
await j(`/super/companies/${co.id}/documents`, { method: 'POST', body: { enabled: true } }, S);
await j(`/super/companies/${co.id}/careers`, { method: 'POST', body: { enabled: true } }, S);

const job = (await j('/careers/jobs', { method: 'POST', body: { title: `Analyst ${stamp}`, description: 'Analyses.' } }, A)).d;
const stages = (await j('/careers/stages', {}, A)).d;
const first = stages.find((s) => s.kind === 'open'), rejected = stages.find((s) => s.kind === 'rejected');
async function applicant(name, { stageId = first.id, userId = null, ai = null } = {}) {
  const email = `${name.toLowerCase().replace(/\W+/g, '.')}.${stamp}@test.invalid`;
  const [r] = await pool.query(
    "INSERT INTO applicants (company_id, job_id, source, name, email, status, applied_at, stage_id, stage_changed_at, consent_at, candidate_user_id, ai_score) VALUES (?, ?, 'job', ?, ?, 'new', NOW(), ?, NOW(), NOW(), ?, ?)",
    [co.id, job.id, name, email, stageId, userId, ai]);
  return { id: r.insertId, name, email };
}

// ---- someone with no candidate account
const nora = await applicant('Nora None', { ai: 71 });
let p = (await j(`/careers/applicants/${nora.id}/assessments`, {}, A)).d;
ok('without an account the profile is empty, not an error', p.has_account === false && p.exams.length === 0 && p.interviews.length === 0 && p.insights.length === 0 && p.offers.length === 0 && p.documents.length === 0
  && p.summary.exam_pct === null && p.summary.interview_pct === null, p);
ok('the profile needs a sign-in', (await j(`/careers/applicants/${nora.id}/assessments`)).status === 401);
ok('an unknown applicant is not found', (await j('/careers/applicants/99999999/assessments', {}, A)).status === 404);

// ---- someone with a candidate account: their exams
const [[cand]] = await pool.query("SELECT id FROM users WHERE email = 'candidate1@exam.local'");
const [attempts] = await pool.query(
  `SELECT t.id, t.status, t.total_score, e.pass_mark,
          (SELECT COALESCE(SUM(q.marks), 0) FROM exam_questions eq JOIN questions q ON q.id = eq.question_id WHERE eq.exam_id = e.id) AS max_score
   FROM attempts t JOIN exams e ON e.id = t.exam_id WHERE t.candidate_id = ? AND e.company_id = ?`, [cand.id, co.id]);
const chris = await applicant('Chris Linked', { userId: cand.id });
p = (await j(`/careers/applicants/${chris.id}/assessments`, {}, A)).d;
ok('every exam attempt of the candidate is listed', p.has_account === true && p.exams.length === attempts.length, { got: p.exams.length, want: attempts.length });
const wrong = p.exams.filter((e) => {
  const t = attempts.find((x) => x.id === e.id);
  const want = t.status === 'marked' && t.total_score != null && Number(t.max_score) > 0 ? round((Number(t.total_score) / Number(t.max_score)) * 100) : null;
  return e.pct !== want || e.passed !== (want == null ? null : want >= Number(t.pass_mark || 0));
});
ok('a marked exam shows its percentage and whether it passed; others show none', wrong.length === 0, wrong);
const marked = p.exams.filter((e) => e.pct != null);
ok('the summary averages the marked exams', p.summary.exams_total === attempts.length && p.summary.exams_done === marked.length
  && p.summary.exam_pct === (marked.length ? round(marked.reduce((a, e) => a + e.pct, 0) / marked.length) : null) && p.summary.exams_passed === marked.filter((e) => e.passed).length, p.summary);

// ---- interviews: the panel score is the reviewers' average on each competency, weighted
const [[iv]] = await pool.query(
  `SELECT v.id, v.user_id, v.interview_id FROM interview_invites v JOIN interviews i ON i.id = v.interview_id
   WHERE i.company_id = ? AND i.deleted_at IS NULL AND EXISTS (SELECT 1 FROM interview_competencies c WHERE c.interview_id = i.id) ORDER BY v.id DESC LIMIT 1`, [co.id]);
if (!iv) skip('interview scores on the profile (no interview invitation in this database)');
else {
  const [comps] = await pool.query('SELECT id, weight FROM interview_competencies WHERE interview_id = ? ORDER BY position, id', [iv.interview_id]);
  await pool.query("DELETE FROM interview_scorecards WHERE invite_id = ? AND reviewer_name IN ('Profile A', 'Profile B')", [iv.id]);
  const [others] = await pool.query("SELECT COUNT(*) AS n FROM interview_scorecards WHERE invite_id = ? AND source = 'human'", [iv.id]);
  if (others[0].n > 0) skip('interview scores on the profile (the invitation already has reviews)');
  else {
    const a1 = Object.fromEntries(comps.map((c) => [c.id, 5])), a2 = Object.fromEntries(comps.map((c, k) => [c.id, k === 0 ? 1 : 3]));
    for (const [name, scores, rec] of [['Profile A', a1, 'strong_yes'], ['Profile B', a2, 'maybe']]) {
      await pool.query("INSERT INTO interview_scorecards (interview_id, invite_id, source, reviewer_name, scores, recommendation) VALUES (?, ?, 'human', ?, ?, ?)", [iv.interview_id, iv.id, name, JSON.stringify(scores), rec]);
    }
    const w = (c) => (Number(c.weight) > 0 ? Number(c.weight) : 0), sumW = comps.reduce((s, c) => s + w(c), 0);
    const avg = (c, k) => (5 + (k === 0 ? 1 : 3)) / 2;
    const score = sumW > 0 ? comps.reduce((s, c, k) => s + w(c) * avg(c, k), 0) / sumW : comps.reduce((s, c, k) => s + avg(c, k), 0) / comps.length;
    const ivy = await applicant('Ivy Interviewed', { userId: iv.user_id });
    const q = (await j(`/careers/applicants/${ivy.id}/assessments`, {}, A)).d;
    const row = q.interviews.find((x) => x.id === iv.id);
    ok('the interview shows the panel score and each recommendation', row?.reviews === 2 && row.score === round(score) && row.pct === Math.round((round(score) / 5) * 100)
      && row.recommendations.map((r) => r.recommendation).sort().join() === 'maybe,strong_yes', { row, want: round(score) });
    ok('the summary carries the interview score', q.summary.interviews_total === q.interviews.length && q.summary.interview_pct != null && q.summary.recommendations.includes('strong_yes'), q.summary);
    const detail = (await j(`/careers/applicants/${ivy.id}`, {}, A)).d;
    ok('the applicant window lists the interviews too', detail.interviews.some((x) => x.id === iv.id), detail.interviews);
    await pool.query("DELETE FROM interview_scorecards WHERE invite_id = ? AND reviewer_name IN ('Profile A', 'Profile B')", [iv.id]);
    await pool.query('DELETE FROM applicants WHERE id = ?', [ivy.id]);
  }
}

// ---- offers and other documents on the profile
const tplId = (await j('/documents', { method: 'POST', body: { file: await pdf(), file_name: 'Offer.pdf', template: true } }, A)).d.id;
await j(`/documents/${tplId}`, { method: 'PUT', body: { signers: [{ name: '', email: '', role: 'Candidate', level: 1 }], fields: [{ signer: 0, type: 'signature', page: 1, x: 0.1, y: 0.8, w: 0.3, h: 0.06 }] } }, A);
const offer = (await j(`/careers/applicants/${chris.id}/offers`, { method: 'POST', body: { template_id: tplId, salary: 'RWF 800,000' } }, A)).d;
await j(`/documents/${offer.document_id}/send`, { method: 'POST' }, A);
const other = (await j('/documents', { method: 'POST', body: { file: await pdf(), file_name: 'NDA.pdf' } }, A)).d.id;
await j(`/documents/${other}`, { method: 'PUT', body: { signers: [{ name: chris.name, email: chris.email, level: 1 }], fields: [{ signer: 0, type: 'signature', page: 1, x: 0.1, y: 0.8, w: 0.3, h: 0.06 }] } }, A);
const draftOnly = (await j(`/careers/applicants/${chris.id}/assessments`, {}, A)).d;
await j(`/documents/${other}/send`, { method: 'POST' }, A);
p = (await j(`/careers/applicants/${chris.id}/assessments`, {}, A)).d;
ok('the offer is on the profile', p.offers.length === 1 && p.offers[0].status === 'sent' && p.offers[0].salary === 'RWF 800,000', p.offers);
ok('other documents sent to the candidate are listed, without the offer and without drafts', draftOnly.documents.length === 0 && p.documents.length === 1 && p.documents[0].id === other && p.documents[0].status === 'sent', { before: draftOnly.documents, after: p.documents });

// ---- compare
const dana = await applicant('Dana Dropped', { stageId: rejected.id });
const cmp = await j(`/careers/jobs/${job.id}/compare`, {}, A);
const row = (id) => cmp.d.rows.find((r) => r.id === id);
ok('compare lists every applicant of the position, by name', cmp.status === 200 && cmp.d.job.id === job.id && cmp.d.rows.length === 3 && cmp.d.rows.map((r) => r.name).join() === 'Chris Linked,Dana Dropped,Nora None', cmp.d.rows?.map((r) => r.name));
ok('each row carries the stage, the AI match and the account', row(nora.id).ai_score === 71 && row(nora.id).has_account === false && row(nora.id).stage_name === first.name && row(dana.id).stage_kind === 'rejected' && row(chris.id).has_account === true, cmp.d.rows);
ok('each row carries the same figures as the profile, and the offer', row(chris.id).exam_pct === p.summary.exam_pct && row(chris.id).exams_total === attempts.length && row(chris.id).offer_status === 'sent' && row(nora.id).offer_status === null && row(nora.id).exam_pct === null, row(chris.id));
ok('compare never exposes the account id', cmp.d.rows.every((r) => !('user_id' in r) && !('candidate_user_id' in r)));
ok('an unknown position is not found', (await j('/careers/jobs/99999999/compare', {}, A)).status === 404);
const [[asr]] = await pool.query("SELECT id, permissions FROM users WHERE email = 'assessor@exam.local'");
const perms = typeof asr.permissions === 'string' ? JSON.parse(asr.permissions || '{}') : (asr.permissions || {});
await pool.query('UPDATE users SET permissions = ? WHERE id = ?', [JSON.stringify({ ...perms, manage_careers: false }), asr.id]);
ok('without Careers access there is no profile and no compare', (await j(`/careers/applicants/${chris.id}/assessments`, {}, AS)).status === 403 && (await j(`/careers/jobs/${job.id}/compare`, {}, AS)).status === 403);
await pool.query('UPDATE users SET permissions = ? WHERE id = ?', [asr.permissions == null ? null : (typeof asr.permissions === 'string' ? asr.permissions : JSON.stringify(asr.permissions)), asr.id]);

// tidy up: the seeded candidate is not left linked to a test applicant
for (const d of [offer.document_id, other]) { await j(`/documents/${d}/cancel`, { method: 'POST' }, A); await j(`/documents/${d}`, { method: 'DELETE' }, A); }
await pool.query('DELETE FROM applicants WHERE id IN (?)', [[nora.id, chris.id, dana.id]]);
if (!co.careers_enabled) await j(`/super/companies/${co.id}/careers`, { method: 'POST', body: { enabled: false } }, S);
console.log(out.join('\n'));
await pool.end();
