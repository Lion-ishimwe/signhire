// e2e: exam access rules (v3.3) — company-wide toggles in Settings → Access,
// server-side disqualification on tab switch / second person / repeated face
// loss with the snapshot kept as proof, camera-dependent rules switched off
// when the camera is optional, candidate sees the verdict, second chance gated
// by a granted permission, answers and remaining time kept.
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
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

const A = (await login('admin@exam.local', 'admin123')).token;
const AS = (await login('assessor@exam.local', 'assess123')).token;
const C1 = (await login('candidate1@exam.local', 'cand1234')).token;
const users = (await j('/users', {}, A)).d;
const cand1 = users.find((u) => u.email === 'candidate1@exam.local');
const assessor = users.find((u) => u.email === 'assessor@exam.local');
const stamp = Date.now().toString().slice(-5);

// ---- defaults keep today's behaviour: camera mandatory, nothing disqualifies
const def = await j('/company/access', {}, A);
ok('access rules readable; defaults = camera mandatory, no disqualification', def.status === 200 && def.d.exam_camera_required === true && def.d.exam_dq_tab_switch === false && def.d.exam_dq_multiple_faces === false && !def.d.exam_dq_face_missing_limit, JSON.stringify(def.d));
ok('assessors cannot change the rules', (await j('/company/access', { method: 'PUT', body: { exam_dq_tab_switch: true } }, AS)).status === 403);
const strict = await j('/company/access', { method: 'PUT', body: { exam_dq_tab_switch: true, exam_camera_required: true, exam_dq_multiple_faces: true, exam_dq_face_missing_limit: 2 } }, A);
ok('admin saves strict rules', strict.status === 200 && strict.d.effective.tab_switch && strict.d.effective.dq_multiple_faces && strict.d.effective.dq_face_missing_limit === 2, JSON.stringify(strict.d));

// ---- an exam with one objective question for candidate1
const bank = (await j('/bank/questions?type=mcq', {}, A)).d;
const mcq = (Array.isArray(bank) ? bank : bank.questions || []).find((q) => q.type === 'mcq' && q.options?.length >= 2);
const mkExam = async (code) => {
  const exam = (await j('/exams', { method: 'POST', body: { code, title: 'Access rules check', duration_minutes: 30 } }, A)).d;
  await j(`/exams/${exam.id}/questions`, { method: 'POST', body: { question_id: mcq.id } }, A);
  await j(`/exams/${exam.id}/assignments`, { method: 'POST', body: { candidate_id: cand1.id } }, A);
  const pub = await j(`/exams/${exam.id}/force-publish`, { method: 'POST' }, A);
  if (pub.status >= 400) await j(`/exams/${exam.id}`, { method: 'PUT', body: { status: 'published' } }, A);
  const start = await j(`/attempts/start/${exam.id}`, { method: 'POST' }, C1);
  return { exam, aid: start.d?.attempt_id };
};
const { exam, aid } = await mkExam(`DQ-${stamp}`);
ok('candidate starts the exam', !!aid);
const run = (await j(`/attempts/${aid}`, {}, C1)).d;
ok('runner payload carries the rules and the strike count', run.rules?.tab_switch === true && run.rules.camera_required === true && run.rules.dq_face_missing_limit === 2 && run.attempt.face_strikes === 0, JSON.stringify(run.rules));
await j(`/attempts/${aid}/answers/${mcq.id}`, { method: 'PUT', body: { selected: [run.questions[0].options[0].id] } }, C1);

// ---- face strikes: warning, then disqualified; the snapshots are kept
const f1 = await j(`/attempts/${aid}/violations`, { method: 'POST', body: { type: 'face_missing', detail: 'Face not identified (none)', snapshot: PNG, snapshot_camera: PNG } }, C1);
ok('first face loss = warning 1 of 2', f1.status === 201 && f1.d.face_strikes === 1 && f1.d.face_missing_limit === 2 && f1.d.disqualified === null, JSON.stringify(f1.d));
ok('focus loss never disqualifies', (await j(`/attempts/${aid}/violations`, { method: 'POST', body: { type: 'focus_lost', detail: 'popup' } }, C1)).d.disqualified === null);
const f2 = await j(`/attempts/${aid}/violations`, { method: 'POST', body: { type: 'face_missing', detail: 'Face not identified (none)', snapshot: PNG, snapshot_camera: PNG } }, C1);
ok('second face loss disqualifies immediately', f2.d?.disqualified?.reason === 'face_missing', JSON.stringify(f2.d));
const dqRun = await j(`/attempts/${aid}`, {}, C1);
ok('runner GET returns the disqualification instead of the questions', dqRun.status === 200 && dqRun.d.disqualified?.reason === 'face_missing' && !dqRun.d.questions, JSON.stringify(dqRun.d).slice(0, 160));
ok('answers are refused once disqualified', (await j(`/attempts/${aid}/answers/${mcq.id}`, { method: 'PUT', body: { selected: [] } }, C1)).status === 409);
ok('submit is refused once disqualified', (await j(`/attempts/${aid}/submit`, { method: 'POST' }, C1)).status === 409);
ok('heartbeat is refused with the reason', (await j(`/attempts/${aid}/frames`, { method: 'POST', body: {} }, C1)).d?.disqualified?.reason === 'face_missing');
const res0 = await j(`/attempts/${aid}/result`, {}, C1);
ok('result page explains the disqualification, no appeal', res0.d.status === 'disqualified' && /disqualification/.test(res0.d.message) && res0.d.appeal?.allowed === false, JSON.stringify(res0.d).slice(0, 160));
ok('result page carries the attempt receipt (status, times, duration, release rule)', res0.d.summary && res0.d.summary.status === 'disqualified' && res0.d.summary.started_at && res0.d.summary.completed_at && typeof res0.d.summary.duration_sec === 'number' && ['immediate', 'after_marking', 'none'].includes(res0.d.summary.release) && res0.d.summary.attempt_no === 1, JSON.stringify(res0.d.summary));
ok('my exams lists it as disqualified', (await j('/attempts/my-exams', {}, C1)).d.find((x) => x.id === exam.id)?.attempt_status === 'disqualified');

// ---- staff: submissions list + the proof + second chance permission
const subs = (await j('/marking/attempts', {}, A)).d;
const row = subs.find((s) => s.id === aid);
ok('submissions list shows the disqualified attempt with its reason', row && row.status === 'disqualified' && row.disqualify_reason === 'face_missing', JSON.stringify(row && { s: row.status, r: row.disqualify_reason }));
const detail = (await j(`/marking/attempts/${aid}`, {}, A)).d;
const viols = detail.violations || [];
ok('the violations carry the snapshots and the disqualification entry', viols.some((v) => v.type === 'face_missing' && (v.snapshot || v.snapshot_camera)) && viols.some((v) => v.type === 'disqualified'), JSON.stringify(viols.map((v) => v.type)));
await j(`/users/${assessor.id}/permissions`, { method: 'PUT', body: { permissions: { ...(assessor.permissions || {}), second_chance_exams: false } } }, A);
ok('assessor without the grant is refused', (await j(`/marking/attempts/${aid}/second-chance`, { method: 'POST', body: {} }, AS)).status === 403);
await j(`/users/${assessor.id}/permissions`, { method: 'PUT', body: { permissions: { ...(assessor.permissions || {}), second_chance_exams: true } } }, A);
const sc = await j(`/marking/attempts/${aid}/second-chance`, { method: 'POST', body: { note: 'battery died, confirmed' } }, AS);
ok('granted assessor gives a second chance; the clock is extended', sc.status === 200 && sc.d.status === 'in_progress' && new Date(sc.d.ends_at).getTime() > Date.now() + 4 * 60e3, JSON.stringify(sc.d));
ok('second chance twice is refused', (await j(`/marking/attempts/${aid}/second-chance`, { method: 'POST', body: {} }, AS)).status === 409);
const back = (await j(`/attempts/${aid}`, {}, C1)).d;
ok('candidate is back with the answer kept and strikes reset', !back.disqualified && back.attempt.status === 'in_progress' && back.attempt.face_strikes === 0 && back.answers.some((a) => Array.isArray(a.selected) && a.selected.length === 1), JSON.stringify({ s: back.attempt?.status, k: back.attempt?.face_strikes }));

// ---- a second person, then a tab switch, each disqualify at once (with snapshots as proof)
const m = await j(`/attempts/${aid}/violations`, { method: 'POST', body: { type: 'multiple_faces', detail: '2 faces in view', snapshot: PNG, snapshot_camera: PNG } }, C1);
ok('a second person disqualifies immediately', m.d?.disqualified?.reason === 'multiple_faces', JSON.stringify(m.d));
await j(`/marking/attempts/${aid}/second-chance`, { method: 'POST', body: {} }, A);
const tsw = await j(`/attempts/${aid}/violations`, { method: 'POST', body: { type: 'tab_switch', detail: 'Window or tab lost focus', snapshot: PNG, snapshot_camera: PNG } }, C1);
ok('leaving the tab disqualifies immediately', tsw.d?.disqualified?.reason === 'tab_switch', JSON.stringify(tsw.d));
const detail2 = (await j(`/marking/attempts/${aid}`, {}, A)).d;
ok('the tab-switch snapshot is stored as proof', (detail2.violations || []).some((v) => v.type === 'tab_switch' && v.snapshot), JSON.stringify((detail2.violations || []).map((v) => [v.type, !!v.snapshot])));

// ---- camera optional switches the two camera rules off, even if ticked
const lax = await j('/company/access', { method: 'PUT', body: { exam_dq_tab_switch: true, exam_camera_required: false, exam_dq_multiple_faces: true, exam_dq_face_missing_limit: 2 } }, A);
ok('camera optional forces the camera-dependent rules off', lax.status === 200 && lax.d.exam_camera_required === false && lax.d.effective.dq_multiple_faces === false && lax.d.effective.dq_face_missing_limit === null, JSON.stringify(lax.d.effective));
const e2 = await mkExam(`DQ2-${stamp}`);
const r2 = (await j(`/attempts/${e2.aid}`, {}, C1)).d;
ok('runner is told the camera is optional', r2.rules.camera_required === false && !r2.rules.dq_multiple_faces);
ok('with the camera optional a second person does not disqualify', (await j(`/attempts/${e2.aid}/violations`, { method: 'POST', body: { type: 'multiple_faces', detail: '2 faces' } }, C1)).d.disqualified === null);
ok('…but the tab rule still applies', (await j(`/attempts/${e2.aid}/violations`, { method: 'POST', body: { type: 'tab_switch', detail: 'left' } }, C1)).d.disqualified?.reason === 'tab_switch');

// ---- everything off: a tab switch is only a violation
await j('/company/access', { method: 'PUT', body: { exam_dq_tab_switch: false, exam_camera_required: true, exam_dq_multiple_faces: false, exam_dq_face_missing_limit: null } }, A);
const e3 = await mkExam(`DQ3-${stamp}`);
const v3 = await j(`/attempts/${e3.aid}/violations`, { method: 'POST', body: { type: 'tab_switch', detail: 'left' } }, C1);
ok('with the rules off a tab switch is recorded but does not disqualify', v3.status === 201 && v3.d.disqualified === null && v3.d.violation_count === 1, JSON.stringify(v3.d));
ok('live wall still lists that candidate', ((await j('/marking/live', {}, A)).d || []).some((r) => r.id === e3.aid));

// restore the assessor's default (no grant)
await j(`/users/${assessor.id}/permissions`, { method: 'PUT', body: { permissions: { ...(assessor.permissions || {}), second_chance_exams: false } } }, A);
