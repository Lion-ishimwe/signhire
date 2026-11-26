// e2e: one-device sessions (#2), live retiming (#3), guest expiry (#5)
const B = (process.env.API_URL || 'http://localhost:4330') + '/api';
let out = [];
const ok = (n, c, x = '') => { out.push(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); if (!c) process.exitCode = 1; };
const j = async (path, opts = {}, token) => {
  const r = await fetch(B + path, {
    ...opts,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  let d = null; try { d = await r.json(); } catch {}
  return { status: r.status, d };
};
const login = async (email, password) =>
  (await j('/auth/login', { method: 'POST', body: { email, password } })).d;

const A = (await login('admin@exam.local', 'admin123')).token;

// ---- #2 one device at a time ----
const devA = (await login('candidate1@exam.local', 'cand1234')).token;
const okA = await j('/attempts/enroll', { method: 'POST', body: {} }, devA);
ok('device A works after login', okA.status !== 401, `status ${okA.status}`);
const devB = (await login('candidate1@exam.local', 'cand1234')).token;
const kicked = await j('/attempts/enroll', { method: 'POST', body: {} }, devA);
ok('device A kicked after device B login', kicked.status === 401 && kicked.d?.error?.includes('another device'), JSON.stringify(kicked.d));
const okB = await j('/attempts/enroll', { method: 'POST', body: {} }, devB);
ok('device B (newest) still works', okB.status !== 401, `status ${okB.status}`);
// admin unaffected by the rule
const adminStill = await j('/exams', {}, A);
ok('admin sessions unaffected', adminStill.status === 200);

// ---- #3 live retiming ----
const exams = (await j('/exams', {}, A)).d;
const inf = exams.find((e) => e.code === 'INF-201');
const start = await j(`/attempts/start/${inf.id}`, { method: 'POST' }, devB);
ok('attempt started on INF-201', !!start.d?.attempt_id, JSON.stringify(start.d));
const aid = start.d.attempt_id;
const before = (await j(`/attempts/${aid}`, {}, devB)).d;
const endsBefore = new Date(before.attempt.ends_at).getTime();
const upd = await j(`/exams/${inf.id}`, { method: 'PUT', body: { duration_minutes: 240 } }, A);
ok('exam retimed', upd.status === 200 && upd.d.retimed >= 1, JSON.stringify(upd.d));
const frames = await j(`/attempts/${aid}/frames`, { method: 'POST', body: {} }, devB);
const endsAfter = new Date(frames.d?.ends_at).getTime();
ok('heartbeat carries new ends_at', !!frames.d?.ends_at);
ok('candidate clock extended', endsAfter - endsBefore > 60 * 60 * 1000, `+${Math.round((endsAfter - endsBefore) / 60000)} min`);

// ---- #5 guest expiry ----
const g = await j('/users', { method: 'POST', body: { name: 'Exp Guest', email: 'exp-guest@test.invalid', role: 'guest', guest_hours: 24 } }, A);
ok('guest created with 1 day', g.status === 201);
const list1 = (await j('/users', {}, A)).d;
const gu = list1.find((u) => u.email === 'exp-guest@test.invalid');
const hrs = (new Date(gu.guest_expires_at) - Date.now()) / 3600000;
ok('expiry ≈ 24h', hrs > 22 && hrs < 26, `${hrs.toFixed(1)}h`);
const ext = await j(`/users/${gu.id}/guest-expiry`, { method: 'POST', body: { days: 7 } }, A);
ok('expiry extended', ext.status === 200);
const gu2 = ((await j('/users', {}, A)).d).find((u) => u.id === gu.id);
const hrs2 = (new Date(gu2.guest_expires_at) - Date.now()) / 3600000;
ok('expiry ≈ 7 days', hrs2 > 165 && hrs2 < 171, `${(hrs2 / 24).toFixed(1)}d`);
const bad = await j(`/users/${gu.id}/guest-expiry`, { method: 'POST', body: { days: 9999 } }, A);
ok('unreasonable days rejected', bad.status === 400);
await j(`/users/${gu.id}`, { method: 'DELETE' }, A);

// ---- candidate guide: public PDF, attached to the account email of a new candidate ----
{
  const g = await fetch(B + '/help/candidate-guide.pdf');
  const buf = Buffer.from(await g.arrayBuffer());
  ok('candidate guide is served publicly as a PDF', g.status === 200 && /application\/pdf/.test(g.headers.get('content-type') || '') && buf.subarray(0, 5).toString() === '%PDF-' && buf.length > 100000, `${g.status} ${g.headers.get('content-type')} ${buf.length}`);
  ok('it opens in the browser by default and downloads on request', /^inline/.test(g.headers.get('content-disposition') || '') && /^attachment/.test((await fetch(B + '/help/candidate-guide.pdf?download=1')).headers.get('content-disposition') || ''));
  const stamp = Date.now().toString().slice(-6);
  const cmail = `guide-cand-${stamp}@test.invalid`, amail = `guide-assessor-${stamp}@test.invalid`;
  const c = await j('/users', { method: 'POST', body: { name: 'Guide Candidate', email: cmail, role: 'candidate' } }, A);
  const a = await j('/users', { method: 'POST', body: { name: 'Guide Assessor', email: amail, role: 'assessor' } }, A);
  const box = (await j('/company/outbox', {}, A)).d || [];
  const cm = box.find((m) => m.to_email === cmail), am = box.find((m) => m.to_email === amail);
  ok('the account email of a new candidate announces the attached guide and links to it', !!cm && /Candidate Guide is attached/.test(cm.body) && /\/api\/help\/candidate-guide\.pdf/.test(cm.body) && /Temporary password/.test(cm.body), cm ? cm.body.slice(-160) : 'no mail');
  ok('staff account emails do not mention the candidate guide', !!am && !/Candidate Guide/.test(am.body));
  await j(`/users/${c.d.id}`, { method: 'DELETE' }, A);
  await j(`/users/${a.d.id}`, { method: 'DELETE' }, A);
}

// ---- staff dashboard: needs attention, today, the period; hiring pipeline only with Careers on ----
{
  const o = await j('/reports/overview?days=7', {}, A);
  ok('dashboard overview answers for staff', o.status === 200 && o.d.days === 7 && /^\d{4}-\d{2}-\d{2}$/.test(o.d.today), JSON.stringify(o.d).slice(0, 160));
  const at = o.d.attention || {};
  ok('it counts the work waiting', ['marking', 'appeals', 'flagged', 'ended'].every((k) => Number.isInteger(at[k]?.n)), JSON.stringify(at));
  ok('it lists live sessions, the schedule, results and activity', Array.isArray(o.d.live) && Array.isArray(o.d.schedule) && Array.isArray(o.d.outcomes) && Array.isArray(o.d.activity?.started) && Array.isArray(o.d.activity?.completed));
  const st = await j('/careers/status', {}, A);
  ok('the hiring pipeline is there only when Careers is switched on', st.d?.enabled ? !!o.d.funnel && Array.isArray(o.d.funnel.steps) : o.d.funnel === null, JSON.stringify({ enabled: st.d?.enabled, funnel: !!o.d.funnel }));
  ok('an unknown period falls back to 30 days', (await j('/reports/overview?days=999', {}, A)).d.days === 30);
  ok('candidates cannot read the staff dashboard', (await j('/reports/overview', {}, devB)).status === 403);
  const r = await j('/reports/overview?from=2026-01-01&to=2026-01-31', {}, A);
  ok('a date range is taken as given', r.d.from === '2026-01-01' && r.d.to === '2026-01-31' && r.d.days === 31, JSON.stringify({ from: r.d.from, to: r.d.to, days: r.d.days }));
  ok('a reversed or oversized range falls back to the last 30 days', (await j('/reports/overview?from=2026-02-01&to=2026-01-01', {}, A)).d.days === 30 && (await j('/reports/overview?from=2020-01-01&to=2026-01-01', {}, A)).d.days === 30);
  const k = o.d.kpis || {};
  ok('it gives the headline figures', Number.isInteger(k.active_assessments?.n) && Number.isInteger(k.pending_submissions?.n) && Number.isInteger(k.active_candidates?.n) && Number.isInteger(k.active_candidates?.prev), JSON.stringify(k));
  ok('it gives recent activity, the week ahead, performance and demographics', Array.isArray(o.d.recent) && Array.isArray(o.d.upcoming) && Number.isInteger(o.d.performance?.completed) && Array.isArray(o.d.performance?.daily) && Array.isArray(o.d.demographics?.gender) && Array.isArray(o.d.demographics?.ages));
}

// ---- start page: the public "Contact us" form ----
{
  const msg = { name: 'Test Visitor', email: 'visitor@test.invalid', organization: 'Test Org', message: 'We would like to assess forty candidates next month.' };
  ok('a contact message is accepted without signing in', (await j('/public/contact', { method: 'POST', body: msg })).status === 201);
  ok('a contact message needs a valid email', (await j('/public/contact', { method: 'POST', body: { ...msg, email: 'not-an-email' } })).status === 400);
  ok('a contact message needs some text', (await j('/public/contact', { method: 'POST', body: { ...msg, message: 'hi' } })).status === 400);
  ok('a filled-in hidden field is answered but not sent', (await j('/public/contact', { method: 'POST', body: { ...msg, website: 'http://spam.invalid' } })).status === 201);
}

console.log(out.join('\n'));
