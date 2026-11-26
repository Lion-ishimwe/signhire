// e2e: bulk AI marking of every submitted attempt of an exam
const B = (process.env.API_URL || 'http://localhost:4330') + '/api';
let out = [];
const ok = (n, c, x = '') => { out.push(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); if (!c) process.exitCode = 1; };
const j = async (path, opts = {}, token) => {
  const r = await fetch(B + path, { ...opts, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: opts.body ? JSON.stringify(opts.body) : undefined });
  let d = null; try { d = await r.json(); } catch {}
  return { status: r.status, d };
};
const login = async (email, password) => (await j('/auth/login', { method: 'POST', body: { email, password } })).d;
const S = (await login('super@signhire.local', 'super123')).token;
const A = (await login('admin@exam.local', 'admin123')).token;
const C1 = (await login('candidate1@exam.local', 'cand1234')).token;

const companies = (await j('/super/companies', {}, S)).d;
await j(`/super/companies/${companies[0].id}/ai`, { method: 'POST', body: { enabled: true } }, S);
const aiStatus = (await j('/ai/status', {}, A)).d;
if (!aiStatus?.configured) { console.log('SKIP bulk AI marking: no AI key configured on this server'); process.exit(0); }

// candidate1 sits INF-201 (mixed paper with essays) and submits
const exams = (await j('/exams', {}, A)).d;
const inf = exams.find((e) => e.code === 'INF-201');
const start = await j(`/attempts/start/${inf.id}`, { method: 'POST' }, C1);
ok('attempt started', !!start.d?.attempt_id, JSON.stringify(start.d));
const aid = start.d.attempt_id;
const att = (await j(`/attempts/${aid}`, {}, C1)).d;
const qs = att.questions || [];
const essays = qs.filter((q) => q.type === 'essay');
ok('paper has essay questions', essays.length > 0, `${essays.length} essays of ${qs.length}`);
for (const q of essays) {
  await j(`/attempts/${aid}/answers/${q.id}`, { method: 'PUT', body: { body: `<p>Normalization organises data into related tables to remove redundancy. Third normal form ensures every non key column depends only on the key. Indexes speed reads but slow writes. (answer to question ${q.id})</p>` } }, C1);
}
for (const q of qs.filter((q) => q.type === 'mcq' && q.options?.length)) {
  await j(`/attempts/${aid}/answers/${q.id}`, { method: 'PUT', body: { selected: [q.options[0].id] } }, C1);
}
ok('submit', (await j(`/attempts/${aid}/submit`, { method: 'POST' }, C1)).status === 200);
ok('finalize', (await j(`/attempts/${aid}/finalize`, { method: 'POST' }, C1)).status === 200);

let list = (await j('/marking/attempts', {}, A)).d;
let row = list.find((r) => r.id === aid);
ok('listed as submitted, no AI marks yet', row?.status === 'submitted' && row.essay_count > 0 && row.ai_marked === 0, JSON.stringify(row));

// bulk run
const st = await j(`/ai/mark-exam/${inf.id}`, {}, A);
ok('no job before start', st.status === 200 && st.d.job === null);
const t0 = Date.now();
const kick = await j(`/ai/mark-exam/${inf.id}`, { method: 'POST' }, A);
ok('bulk job accepted', kick.status === 202 && kick.d.job?.total >= 1 && kick.d.job.status === 'running', JSON.stringify(kick.d));
const again = await j(`/ai/mark-exam/${inf.id}`, { method: 'POST' }, A);
ok('second start while running is a no-op', again.d.already_running === true);
let job = kick.d.job;
for (let i = 0; i < 60 && job.status === 'running'; i++) {
  await new Promise((r) => setTimeout(r, 3000));
  job = (await j(`/ai/mark-exam/${inf.id}`, {}, A)).d.job;
}
if (job.failed === job.total && /credits|not configured|key is invalid|could not reach|fetch failed|ECONN|ETIMEDOUT|AI request failed/i.test(job.errors?.[0]?.error || '')) {
  console.log(`SKIP bulk AI marking: provider unavailable (${job.errors[0].error})`);
  process.exit(0);
}
ok(`job finished (${job.status}) in ${((Date.now() - t0) / 1000).toFixed(0)}s`, job.status === 'done' && job.done === job.total, JSON.stringify(job));
ok('no failures', job.failed === 0, JSON.stringify(job.errors));

list = (await j('/marking/attempts', {}, A)).d;
row = list.find((r) => r.id === aid);
ok('listing shows AI marks + suggested total (numeric)', row.ai_marked === essays.length && typeof row.ai_total === 'number' && row.ai_total > 0, JSON.stringify({ ai_marked: row.ai_marked, ai_total: row.ai_total, auto: row.auto_score }));
ok('still not finalized (assessor must confirm)', row.status === 'submitted' && row.total_score == null);
const detail = (await j(`/marking/attempts/${aid}`, {}, A)).d;
const withAi = (detail.answers || detail.questions || []).filter((a) => a.ai_score != null);
ok('marking screen carries suggestions + feedback', withAi.length === essays.length && withAi.every((a) => a.ai_feedback && !/[—–]/.test(a.ai_feedback)), `${withAi.length}`);
const rerun = await j(`/ai/mark-exam/${inf.id}`, { method: 'POST' }, A);
ok('rerun finds nothing left', rerun.d.job.total === 0 && rerun.d.job.status === 'done');
ok('assessor role also allowed', (await j(`/ai/mark-exam/${inf.id}`, {}, (await login('assessor@exam.local', 'assess123')).token)).status === 200);
ok('candidate forbidden', (await j(`/ai/mark-exam/${inf.id}`, { method: 'POST' }, C1)).status === 403);
console.log(out.join('\n'));
