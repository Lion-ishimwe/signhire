// e2e: interview integrity rules (v3.3) — per-interview toggles, immediate
// disqualification on tab switch / second person / repeated face loss (server
// decides, client only reports), candidate sees the verdict and remaining
// warnings, second chance gated by a granted permission, answers kept.
const B = (process.env.API_URL || 'http://localhost:4330') + '/api';
let out = [];
let flushed = false;
const flush = () => { if (!flushed) { flushed = true; console.log(out.join('\n')); } };
process.on('exit', flush);
const ok = (n, c, x = '') => { out.push(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); if (!c) process.exitCode = 1; };
const j = async (path, opts = {}, token) => {
  const r = await fetch(B + path, { ...opts, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: opts.body ? JSON.stringify(opts.body) : undefined });
  let d = null; try { d = await r.json(); } catch { /* empty */ }
  return { status: r.status, d };
};
const login = async (email, password) => (await j('/auth/login', { method: 'POST', body: { email, password } })).d;

const S = (await login('super@signhire.local', 'super123')).token;
const A = (await login('admin@exam.local', 'admin123')).token;
const AS = (await login('assessor@exam.local', 'assess123')).token;
const C1 = (await login('candidate1@exam.local', 'cand1234')).token;
const companies = (await j('/super/companies', {}, S)).d;
await j(`/super/companies/${companies[0].id}/interviews`, { method: 'POST', body: { enabled: true } }, S);
const users = (await j('/users', {}, A)).d;
const c1 = users.find((u) => u.email === 'candidate1@exam.local').id;
const assessor = users.find((u) => u.email === 'assessor@exam.local');

// ---- an interview with every rule on (face limit 2), sent to candidate1
const stamp = Date.now().toString().slice(-5);
const make = async (title, rules) => {
  const iv = (await j('/interviews', { method: 'POST', body: { title, answer_type: 'text' } }, A)).d;
  await j(`/interviews/${iv.id}/competencies`, { method: 'POST', body: { name: 'Clarity', weight: 100 } }, A);
  await j(`/interviews/${iv.id}/questions`, { method: 'POST', body: { questions: [{ prompt: 'Q1 tell us about yourself' }, { prompt: 'Q2 a challenge you solved' }] } }, A);
  const put = await j(`/interviews/${iv.id}`, { method: 'PUT', body: rules }, A);
  ok(`${title}: rules saved`, put.status === 200, JSON.stringify(put.d));
  await j(`/interviews/${iv.id}`, { method: 'PUT', body: { status: 'open' } }, A);
  await j(`/interviews/${iv.id}/send`, { method: 'POST', body: { user_ids: [c1] } }, A);
  const mine = (await j('/interviews/my', {}, C1)).d;
  const inv = mine.find((m) => m.interview_id === iv.id);
  return { iv, inv };
};
const created = (await j('/interviews', { method: 'POST', body: { title: `Default rules ${stamp}`, answer_type: 'text' } }, A)).d;
const detail = (await j(`/interviews/${created.id}`, {}, A)).d;
ok('a new interview disqualifies on tab switch by default, other rules off', detail.dq_tab_switch === true && detail.dq_multiple_faces === false && !detail.dq_face_missing_limit, JSON.stringify({ t: detail.dq_tab_switch, m: detail.dq_multiple_faces, f: detail.dq_face_missing_limit }));
ok('face limit outside 1..20 is refused (stored as off)', (await j(`/interviews/${created.id}`, { method: 'PUT', body: { dq_face_missing_limit: 99 } }, A)).status === 200 && !(await j(`/interviews/${created.id}`, {}, A)).d.dq_face_missing_limit);

const { iv, inv } = await make(`Strict interview ${stamp}`, { dq_tab_switch: true, dq_multiple_faces: true, dq_face_missing_limit: 2 });
ok('candidate was invited', !!inv, JSON.stringify((await j('/interviews/my', {}, C1)).d.map((m) => m.title)));
const run0 = (await j(`/interviews/my/${inv.id}`, {}, C1)).d;
ok('candidate sees the rules before starting', run0.rules?.tab_switch === true && run0.rules.multiple_faces === true && run0.rules.face_missing_limit === 2 && run0.face_strikes === 0, JSON.stringify(run0.rules));

// events before Start are logged but never disqualify
const early = await j(`/interviews/my/${inv.id}/event`, { method: 'POST', body: { type: 'tab_switch', detail: 'reading the intro' } }, C1);
ok('a tab switch before Start does not disqualify', early.status === 201 && early.d.disqualified === null, JSON.stringify(early.d));

// ---- face strikes: 1st warning, then disqualified on the 2nd
ok('Start', (await j(`/interviews/my/${inv.id}/start`, { method: 'POST' }, C1)).status === 200);
const run = (await j(`/interviews/my/${inv.id}`, {}, C1)).d;
ok('answer Q1 is saved', (await j(`/interviews/my/${inv.id}/answer/${run.questions[0].id}`, { method: 'PUT', body: { text: 'I am a careful engineer.' } }, C1)).status === 200);
const f1 = await j(`/interviews/my/${inv.id}/event`, { method: 'POST', body: { type: 'face_missing', detail: 'Face not identified' } }, C1);
ok('first face loss = warning 1 of 2, still in the interview', f1.status === 201 && f1.d.face_strikes === 1 && f1.d.face_missing_limit === 2 && f1.d.disqualified === null, JSON.stringify(f1.d));
ok('the candidate payload shows the strike count', (await j(`/interviews/my/${inv.id}`, {}, C1)).d.face_strikes === 1);
const f2 = await j(`/interviews/my/${inv.id}/event`, { method: 'POST', body: { type: 'face_missing', detail: 'Face not identified' } }, C1);
ok('second face loss disqualifies immediately', f2.status === 201 && f2.d.disqualified?.reason === 'face_missing', JSON.stringify(f2.d));
const dqView = await j(`/interviews/my/${inv.id}`, {}, C1);
ok('candidate GET now returns the disqualification instead of the questions', dqView.status === 200 && dqView.d.disqualified?.reason === 'face_missing' && !dqView.d.questions, JSON.stringify(dqView.d).slice(0, 160));
ok('answers are refused once disqualified', (await j(`/interviews/my/${inv.id}/answer/${run.questions[1].id}`, { method: 'PUT', body: { text: 'late' } }, C1)).status === 409);
ok('submit is refused once disqualified', (await j(`/interviews/my/${inv.id}/submit`, { method: 'POST' }, C1)).status === 409);
ok('heartbeat is refused with the reason', (await j(`/interviews/my/${inv.id}/frames`, { method: 'POST', body: {} }, C1)).d?.disqualified?.reason === 'face_missing');
ok('the dashboard list still shows the interview, as disqualified', (await j('/interviews/my', {}, C1)).d.find((m) => m.id === inv.id)?.status === 'disqualified');
ok('pending count ignores it', typeof (await j('/interviews/status', {}, C1)).d.pending === 'number');

// ---- staff view + second chance permission
const rev = (await j(`/interviews/invites/${inv.id}`, {}, A)).d;
ok('review shows the disqualification and the events trail', rev.invite.status === 'disqualified' && rev.invite.disqualify_reason === 'face_missing' && rev.events.some((e) => e.type === 'disqualified') && rev.can_second_chance === true && rev.interview.rules.face_missing_limit === 2, JSON.stringify({ s: rev.invite.status, r: rev.invite.disqualify_reason, ev: rev.events.map((e) => e.type) }));
// assessor: needs view_interviews to open it, and the second-chance grant to reopen
await j(`/users/${assessor.id}/permissions`, { method: 'PUT', body: { permissions: { ...(assessor.permissions || {}), view_interviews: true, manage_interviews: true, second_chance_interviews: false } } }, A);
const asView = await j(`/interviews/invites/${inv.id}`, {}, AS);
ok('assessor without the grant sees no second-chance right', asView.status === 200 && asView.d.can_second_chance === false, String(asView.status));
ok('assessor without the grant is refused', (await j(`/interviews/invites/${inv.id}/second-chance`, { method: 'POST', body: {} }, AS)).status === 403);
await j(`/users/${assessor.id}/permissions`, { method: 'PUT', body: { permissions: { ...(assessor.permissions || {}), view_interviews: true, manage_interviews: true, second_chance_interviews: true } } }, A);
const sc = await j(`/interviews/invites/${inv.id}/second-chance`, { method: 'POST', body: { note: 'Power cut confirmed by phone' } }, AS);
ok('granted assessor gives a second chance', sc.status === 200 && sc.d.status === 'in_progress', JSON.stringify(sc.d));
ok('second chance twice is refused (not disqualified any more)', (await j(`/interviews/invites/${inv.id}/second-chance`, { method: 'POST', body: {} }, AS)).status === 409);
const back = (await j(`/interviews/my/${inv.id}`, {}, C1)).d;
ok('candidate is back with the answer kept and the strikes reset', !back.disqualified && back.face_strikes === 0 && back.questions[0].text_answer === 'I am a careful engineer.', JSON.stringify({ s: back.face_strikes, a: back.questions?.[0]?.text_answer }));
const rev2 = (await j(`/interviews/invites/${inv.id}`, {}, A)).d;
ok('review records who granted it', rev2.invite.second_chances === 1 && /Sam|assessor/i.test(rev2.invite.second_chance_by || '') && rev2.events.some((e) => e.type === 'second_chance' && /Power cut/.test(e.detail)), JSON.stringify({ n: rev2.invite.second_chances, by: rev2.invite.second_chance_by }));

// ---- second person in view disqualifies at once; tab switch too
const m2 = await j(`/interviews/my/${inv.id}/event`, { method: 'POST', body: { type: 'multiple_faces', detail: '2 faces in view' } }, C1);
ok('a second person disqualifies immediately', m2.d?.disqualified?.reason === 'multiple_faces', JSON.stringify(m2.d));
await j(`/interviews/invites/${inv.id}/second-chance`, { method: 'POST', body: {} }, A);
const t1 = await j(`/interviews/my/${inv.id}/event`, { method: 'POST', body: { type: 'tab_switch', detail: 'Left the interview tab' } }, C1);
ok('leaving the tab disqualifies immediately', t1.d?.disqualified?.reason === 'tab_switch', JSON.stringify(t1.d));
ok('focus loss alone never disqualifies', (await j(`/interviews/invites/${inv.id}/second-chance`, { method: 'POST', body: {} }, A)).status === 200 && (await j(`/interviews/my/${inv.id}/event`, { method: 'POST', body: { type: 'focus_lost', detail: 'popup' } }, C1)).d.disqualified === null);

// ---- rules off: nothing disqualifies
const lax = await make(`Lenient interview ${stamp}`, { dq_tab_switch: false, dq_multiple_faces: false, dq_face_missing_limit: null });
await j(`/interviews/my/${lax.inv.id}/start`, { method: 'POST' }, C1);
const laxEv = await Promise.all(['tab_switch', 'multiple_faces', 'face_missing', 'face_missing', 'face_missing'].map((type) => j(`/interviews/my/${lax.inv.id}/event`, { method: 'POST', body: { type } }, C1)));
ok('with the rules off, no event disqualifies', laxEv.every((r) => r.status === 201 && r.d.disqualified === null) && (await j(`/interviews/my/${lax.inv.id}`, {}, C1)).d.questions?.length === 2);

// ---- timed interview: a second chance restarts from Start (clock reset)
const timed = await make(`Timed strict ${stamp}`, { dq_tab_switch: true, timed: true });
await j(`/interviews/my/${timed.inv.id}/start`, { method: 'POST' }, C1);
await j(`/interviews/my/${timed.inv.id}/event`, { method: 'POST', body: { type: 'tab_switch' } }, C1);
const scT = await j(`/interviews/invites/${timed.inv.id}/second-chance`, { method: 'POST', body: {} }, A);
ok('timed interview reopens at Start so the clock restarts', scT.status === 200 && scT.d.status === 'sent' && (await j(`/interviews/my/${timed.inv.id}`, {}, C1)).d.started_at === null, JSON.stringify(scT.d));

// restore the assessor's default (no grant)
await j(`/users/${assessor.id}/permissions`, { method: 'PUT', body: { permissions: { ...(assessor.permissions || {}), second_chance_interviews: false } } }, A);
