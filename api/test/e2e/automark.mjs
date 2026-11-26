// e2e: automatic AI marking after submission + approval (v3.1)
// An exam with one essay: the attempt is AI-marked by itself once finalized,
// results stay unreleased, the admin approves (AI marks become the marks) or
// overrides; the per-exam switch turns the automation off.
const B = (process.env.API_URL || 'http://localhost:4330') + '/api';
let out = [];
let flushed = false;
const flush = () => { if (!flushed) { flushed = true; console.log(out.join('\n')); } };
process.on('exit', flush);
const ok = (n, c, x = '') => { out.push(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); if (!c) process.exitCode = 1; };
const skip = (n) => { out.push(`SKIP ${n}`); };
const j = async (path, opts = {}, token) => {
  const r = await fetch(B + path, { ...opts, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: opts.body ? JSON.stringify(opts.body) : undefined });
  let d = null; try { d = await r.json(); } catch { /* empty */ }
  return { status: r.status, d };
};
const login = async (email, password) => (await j('/auth/login', { method: 'POST', body: { email, password } })).d;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const S = (await login('super@signhire.local', 'super123')).token;
const A = (await login('admin@exam.local', 'admin123')).token;
let C2 = (await login('candidate2@exam.local', 'Cand2-Pass-1'))?.token;
if (!C2) {
  const first = await login('candidate2@exam.local', 'Temp-Pass1');
  C2 = first?.token;
  if (first?.must_change_password || first?.user?.must_change_password) {
    const ch = await j('/auth/change-password', { method: 'POST', body: { current_password: 'Temp-Pass1', new_password: 'Cand2-Pass-1' } }, C2);
    C2 = ch.d?.token || C2;
  }
}
const companies = (await j('/super/companies', {}, S)).d;
await j(`/super/companies/${companies[0].id}/ai`, { method: 'POST', body: { enabled: true } }, S);
const aiStatus = (await j('/ai/status', {}, A)).d;
if (!aiStatus?.configured) { skip('automatic AI marking: no AI key configured on this server'); process.exit(0); }

// an essay question from the bank + a fresh exam with it
const bankRes = (await j('/bank/questions?type=essay', {}, A)).d;
const essayQ = (Array.isArray(bankRes) ? bankRes : bankRes.questions || []).find((q) => q.type === 'essay' && !q.subs?.length); // a plain essay, not one with sub-questions
ok('an essay question exists in the bank', !!essayQ);
const mkExam = async (code, title) => {
  const ex = (await j('/exams', { method: 'POST', body: { code, title, duration_minutes: 30 } }, A)).d;
  await j(`/exams/${ex.id}/questions`, { method: 'POST', body: { question_id: essayQ.id } }, A);
  const users = (await j('/users', {}, A)).d;
  await j(`/exams/${ex.id}/assignments`, { method: 'POST', body: { candidate_id: users.find((u) => u.email === 'candidate2@exam.local').id } }, A);
  const pub = await j(`/exams/${ex.id}/force-publish`, { method: 'POST' }, A);
  if (pub.status >= 400) await j(`/exams/${ex.id}`, { method: 'PUT', body: { status: 'published' } }, A);
  return ex;
};
const stamp = Date.now().toString().slice(-5);
const exam = await mkExam(`AIM-${stamp}`, 'Auto marking check');
ok('new exams have automatic AI marking on', (await j(`/exams/${exam.id}`, {}, A)).d.ai_auto_mark === 1 || (await j(`/exams/${exam.id}`, {}, A)).d.ai_auto_mark === true);

// candidate answers and submits
const start = await j(`/attempts/start/${exam.id}`, { method: 'POST' }, C2);
ok('candidate starts', !!start.d?.attempt_id, JSON.stringify(start.d));
const aid = start.d.attempt_id;
await j(`/attempts/${aid}/answers/${essayQ.id}`, { method: 'PUT', body: { body: '<p>Normalization organises data into related tables to remove redundancy and update anomalies. First normal form removes repeating groups, second normal form removes partial dependencies on a composite key, and third normal form removes transitive dependencies so that every non key column depends only on the key.</p>' } }, C2);
ok('submit', (await j(`/attempts/${aid}/submit`, { method: 'POST' }, C2)).status === 200);
ok('finalize (grace over)', (await j(`/attempts/${aid}/finalize`, { method: 'POST' }, C2)).status === 200);

// the AI marks it by itself
let row = null;
for (let i = 0; i < 40; i++) {
  await sleep(1500);
  row = (await j('/marking/attempts', {}, A)).d.find((r) => r.id === aid);
  if (row?.ai_marked > 0 || row?.ai_auto_error) break;
}
ok('AI marked the written answer automatically', row?.ai_marked === 1 && row.ai_marked_at, JSON.stringify({ ai_marked: row?.ai_marked, err: row?.ai_auto_error, at: row?.ai_marked_at }));
ok('still "submitted": results not released before approval', row?.status === 'submitted' && row.total_score == null);
const cres = await j(`/attempts/${aid}/result`, {}, C2);
ok('candidate cannot see a released score yet', cres.status !== 200 || cres.d?.total_score == null || cres.d?.released === false, `status ${cres.status}`);

// approve: AI marks become the marks, attempt marked, approval recorded
const detail = (await j(`/marking/attempts/${aid}`, {}, A)).d;
const aiScore = detail.questions.find((q) => q.id === essayQ.id).ai_score;
ok('marking view carries the AI suggestion and no human score yet', aiScore != null && detail.questions.find((q) => q.id === essayQ.id).score == null, `ai ${aiScore}`);
const appr = await j(`/marking/attempts/${aid}/approve-ai`, { method: 'POST' }, A);
ok('admin approves the AI marks', appr.status === 200 && appr.d.total_score === Number(detail.attempt.auto_score || 0) + aiScore, JSON.stringify(appr.d));
row = (await j('/marking/attempts', {}, A)).d.find((r) => r.id === aid);
ok('attempt is marked with the approval recorded', row.status === 'marked' && row.marks_approved_at && row.marks_approved_by_name === 'Alice Admin', JSON.stringify({ s: row.status, by: row.marks_approved_by_name }));
const after = (await j(`/marking/attempts/${aid}`, {}, A)).d.questions.find((q) => q.id === essayQ.id);
ok('AI score copied into the mark, AI feedback kept as feedback', after.score === aiScore && after.feedback === after.ai_feedback);
ok('approving twice is refused', (await j(`/marking/attempts/${aid}/approve-ai`, { method: 'POST' }, A)).status === 409);

// remark: the assessor can still change the mark afterwards
ok('assessor overrides the mark', (await j(`/marking/attempts/${aid}/answers/${essayQ.id}`, { method: 'PUT', body: { score: Math.max(0, aiScore - 1), feedback: 'Reviewed by a person' } }, A)).status === 200);
ok('re-finalize updates the total', (await j(`/marking/attempts/${aid}/finalize`, { method: 'POST' }, A)).d.total_score === Number(detail.attempt.auto_score || 0) + Math.max(0, aiScore - 1));

// per-exam switch off: nothing happens automatically; the bulk approve finds nothing
const exam2 = await mkExam(`AIM2-${stamp}`, 'Auto marking off');
ok('automatic marking can be turned off per exam', (await j(`/exams/${exam2.id}`, { method: 'PUT', body: { ai_auto_mark: false } }, A)).status === 200 && !(await j(`/exams/${exam2.id}`, {}, A)).d.ai_auto_mark);
const s2 = await j(`/attempts/start/${exam2.id}`, { method: 'POST' }, C2);
await j(`/attempts/${s2.d.attempt_id}/answers/${essayQ.id}`, { method: 'PUT', body: { body: '<p>Some answer.</p>' } }, C2);
await j(`/attempts/${s2.d.attempt_id}/submit`, { method: 'POST' }, C2);
await j(`/attempts/${s2.d.attempt_id}/finalize`, { method: 'POST' }, C2);
await sleep(6000);
const row2 = (await j('/marking/attempts', {}, A)).d.find((r) => r.id === s2.d.attempt_id);
ok('with the switch off, no automatic AI marks', row2?.status === 'submitted' && row2.ai_marked === 0 && !row2.ai_marked_at, JSON.stringify({ ai_marked: row2?.ai_marked }));
ok('approve refused when nothing is AI-marked', (await j(`/marking/attempts/${s2.d.attempt_id}/approve-ai`, { method: 'POST' }, A)).status === 409);
const bulk = await j(`/marking/exams/${exam2.id}/approve-ai`, { method: 'POST' }, A);
ok('bulk approve reports 0 for that exam', bulk.status === 200 && bulk.d.approved === 0, JSON.stringify(bulk.d));

// background queue status for the Submissions page
const st = await j('/ai/auto-mark/status', {}, A);
ok('auto-mark status endpoint reports the queue', st.status === 200 && typeof st.d.queued === 'number' && typeof st.d.running === 'number' && typeof st.d.done === 'number' && st.d.done >= 1, JSON.stringify(st.d));
