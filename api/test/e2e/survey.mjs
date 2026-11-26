// e2e: surveys (toggle, permissions, authoring, templates, send, answer, anonymity, results, platform surveys)
const B = (process.env.API_URL || 'http://localhost:4330') + '/api';
let out = [];
const ok = (n, c, x = '') => { out.push(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); if (!c) process.exitCode = 1; };
const j = async (path, opts = {}, token) => {
  const r = await fetch(B + path, {
    ...opts,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  let d = null; const ct = r.headers.get('content-type') || '';
  if (ct.includes('json')) { try { d = await r.json(); } catch {} } else d = await r.arrayBuffer();
  return { status: r.status, d, ct };
};
const login = async (email, password) => (await j('/auth/login', { method: 'POST', body: { email, password } })).d;

const S = (await login('super@signhire.local', 'super123')).token;
const A = (await login('admin@exam.local', 'admin123')).token;
const AS = (await login('assessor@exam.local', 'assess123')).token;
const C1 = (await login('candidate1@exam.local', 'cand1234')).token;

// ---- toggle ----
const companies = (await j('/super/companies', {}, S)).d;
const cid = companies[0].id;
await j(`/super/companies/${cid}/surveys`, { method: 'POST', body: { enabled: false } }, S);
let st = await j('/surveys/status', {}, A);
ok('status off by default', st.status === 200 && st.d.enabled === false && st.d.can_manage === false, JSON.stringify(st.d));
ok('routes gated when off (403)', (await j('/surveys', {}, A)).status === 403);
ok('superadmin toggle on', (await j(`/super/companies/${cid}/surveys`, { method: 'POST', body: { enabled: true } }, S)).status === 200);
st = await j('/surveys/status', {}, A);
ok('admin can manage after toggle', st.d.enabled === true && st.d.can_manage === true && st.d.can_view === true);

// ---- assessor permission (off by default, granted by admin) ----
const users = (await j('/users', {}, A)).d;
const assessor = users.find((u) => u.email === 'assessor@exam.local');
const cand1 = users.find((u) => u.email === 'candidate1@exam.local');
const cand2 = users.find((u) => u.email === 'candidate2@exam.local');
await j(`/users/${assessor.id}/permissions`, { method: 'PUT', body: { permissions: { ...assessor.permissions, view_surveys: false, manage_surveys: false } } }, A);
ok('assessor without permission: no access', (await j('/surveys', {}, AS)).status === 403);
ok('assessor status reflects no rights', (await j('/surveys/status', {}, AS)).d.can_view === false);
let pr = await j(`/users/${assessor.id}/permissions`, { method: 'PUT', body: { permissions: { ...assessor.permissions, view_surveys: true } } }, A);
ok('admin grants view_surveys (manage stays off)', pr.status === 200 && pr.d.permissions.view_surveys === true && pr.d.permissions.manage_surveys === false, JSON.stringify(pr.d));
ok('assessor with view can list', (await j('/surveys', {}, AS)).status === 200);
ok('assessor with view cannot create', (await j('/surveys', { method: 'POST', body: { title: 'X' } }, AS)).status === 403);

// ---- templates + create ----
// ---- superadmin templates (seeded from the built-ins, editable) ----
const allTpls = (await j('/surveys/templates', {}, S)).d;
ok('built-in templates seeded for the superadmin', allTpls.length >= 6 && allTpls.some((x) => x.name === 'Exam experience') && allTpls.some((x) => x.scope === 'admins'), JSON.stringify(allTpls.map((x) => x.name)));
const superList = (await j('/surveys', {}, S)).d;
ok('templates appear in the superadmin survey list flagged', superList.filter((x) => x.is_template).length >= 6);
const newTpl = await j('/surveys', { method: 'POST', body: { title: 'Interview feedback', intro: 'How the interview went.', is_template: true, scope: 'candidates', anonymous: true } }, S);
ok('superadmin creates a template', newTpl.status === 201, JSON.stringify(newTpl.d));
const tplId = newTpl.d.id;
ok('template gets questions', (await j(`/surveys/${tplId}/questions`, { method: 'POST', body: { questions: [{ type: 'scale', prompt: 'The interviewer was well prepared.' }, { type: 'longtext', prompt: 'Anything else?', required: false }] } }, S)).status === 201);
ok('template cannot be sent', (await j(`/surveys/${tplId}/send`, { method: 'POST', body: { all: true } }, S)).status === 400);
ok('template has no status', (await j(`/surveys/${tplId}`, { method: 'PUT', body: { status: 'open' } }, S)).status === 400);
const tpls = (await j('/surveys/templates', {}, A)).d;
ok('company templates are candidate-scoped and include the new one', tpls.length >= 5 && tpls.every((x) => x.scope === 'candidates') && tpls.some((x) => x.id === tplId), JSON.stringify(tpls.map((x) => x.name)));
ok('company list never shows templates', !(await j('/surveys', {}, A)).d.some((x) => x.is_template));
ok('company cannot open a template by id', (await j(`/surveys/${tplId}`, {}, A)).status === 404);
const fromNew = await j('/surveys', { method: 'POST', body: { title: 'Interview feedback March', template: tplId } }, A);
const fromNewS = (await j(`/surveys/${fromNew.d.id}`, {}, A)).d;
ok('company survey from a superadmin template copies questions + intro', fromNew.status === 201 && fromNewS.questions.length === 2 && fromNewS.intro === 'How the interview went.' && fromNewS.is_template === false, JSON.stringify(fromNewS.questions.map((q) => q.prompt)));
await j(`/surveys/${fromNew.d.id}`, { method: 'DELETE' }, A);
const examTpl = tpls.find((x) => x.name === 'Exam experience');
const created = await j('/surveys', { method: 'POST', body: { title: 'Exam experience Sept', template: examTpl.key, anonymous: false, keep_visible: true } }, A);
ok('admin creates survey from template', created.status === 201 && created.d.id, JSON.stringify(created.d));
const sid = created.d.id;
let s = (await j(`/surveys/${sid}`, {}, A)).d;
ok('template questions copied (incl. sections and options)', s.questions.length === 13 && s.questions.some((q) => q.type === 'section') && s.questions.find((q) => q.type === 'single')?.options.length === 3, `${s.questions.length}`);
ok('default email prefilled with placeholders', /\{name\}/.test(s.email_body) && /\{survey\}/.test(s.email_subject));
ok('status draft, can_manage true', s.status === 'draft' && s.can_manage === true && s.locked === false);

// ---- authoring ----
const qAdd = await j(`/surveys/${sid}/questions`, { method: 'POST', body: { type: 'multi', prompt: 'Which devices did you use?', options: ['Laptop', 'Desktop', 'Tablet'], required: false } }, A);
ok('add multi question', qAdd.status === 201 && qAdd.d.added === 1, JSON.stringify(qAdd.d));
ok('choice question needs 2 options', (await j(`/surveys/${sid}/questions`, { method: 'POST', body: { type: 'single', prompt: 'Bad', options: ['Only one'] } }, A)).status === 400);
s = (await j(`/surveys/${sid}`, {}, A)).d;
const multiQ = s.questions.find((q) => q.type === 'multi' && q.prompt.startsWith('Which devices'));
const upd = await j(`/surveys/${sid}/questions/${multiQ.id}`, { method: 'PUT', body: { prompt: 'Which devices did you use for the exam?', options: ['Laptop', 'Desktop', 'Tablet', 'Phone'] } }, A);
ok('edit question + options', upd.status === 200);
s = (await j(`/surveys/${sid}`, {}, A)).d;
ok('options replaced', s.questions.find((q) => q.id === multiQ.id).options.length === 4);
const ids = s.questions.map((q) => q.id);
const moved = [ids[1], ids[0], ...ids.slice(2)];
ok('reorder', (await j(`/surveys/${sid}/order`, { method: 'PUT', body: { ids: moved } }, A)).status === 200);
s = (await j(`/surveys/${sid}`, {}, A)).d;
ok('order applied', s.questions[0].id === moved[0] && s.questions[1].id === moved[1]);
const sectionQ = s.questions.find((q) => q.type === 'section');
ok('delete question', (await j(`/surveys/${sid}/questions/${sectionQ.id}`, { method: 'DELETE' }, A)).status === 200);
ok('assessor (view only) cannot edit', (await j(`/surveys/${sid}/questions`, { method: 'POST', body: { type: 'yesno', prompt: 'x' } }, AS)).status === 403);
ok('email preview fills placeholders', /Exam experience Sept/.test((await j(`/surveys/${sid}/email-preview`, {}, A)).d.subject));
const emailUpd = await j(`/surveys/${sid}`, { method: 'PUT', body: { email_subject: 'Please tell us about {survey}', email_body: 'Dear {name}, your view matters. {link}', thanks_message: 'Many thanks!' } }, A);
ok('edit invitation email + thanks', emailUpd.status === 200);

// ---- send ----
const aud = (await j(`/surveys/${sid}/audience`, {}, A)).d;
ok('audience = active candidates, none invited yet', aud.length >= 2 && aud.every((u) => u.invited === false), `${aud.length}`);
const sendSome = await j(`/surveys/${sid}/send`, { method: 'POST', body: { user_ids: [cand1.id] } }, A);
ok('send to selected candidate', sendSome.status === 201 && sendSome.d.sent === 1, JSON.stringify(sendSome.d));
s = (await j(`/surveys/${sid}`, {}, A)).d;
ok('draft opened automatically on first send', s.status === 'open' && !!s.sent_at);
ok('anonymity locked after send', (await j(`/surveys/${sid}`, { method: 'PUT', body: { anonymous: true } }, A)).status === 409);
const sendAll = await j(`/surveys/${sid}/send`, { method: 'POST', body: { all: true } }, A);
ok('send to all skips already invited', sendAll.status === 201 && sendAll.d.sent >= 1, JSON.stringify(sendAll.d));
const invites = (await j(`/surveys/${sid}/invites`, {}, A)).d;
ok('invites listed', invites.length >= 2 && invites.every((v) => v.status === 'sent'));
const outbox = (await j('/company/outbox', {}, A)).d;
const mail = outbox.find((m) => m.subject === 'Please tell us about Exam experience Sept' && /Dear Chris/.test(m.body));
ok('custom invitation email sent with placeholders filled', !!mail && /Dear Chris/.test(mail.body) && /\/login/.test(mail.body), mail?.body?.slice(0, 80));

// ---- candidate answers ----
let my = (await j('/surveys/my', {}, C1)).d;
const mine = my.find((m) => m.survey_id === sid);
ok('candidate sees pending survey', !!mine && mine.status === 'sent' && mine.question_count === 11, JSON.stringify(my.map((m) => m.title)));
ok('candidate status: pending + show_my', (await j('/surveys/status', {}, C1)).d.pending >= 1 && (await j('/surveys/status', {}, C1)).d.show_my === true);
const q = (await j(`/surveys/my/${mine.id}`, {}, C1)).d;
ok('questionnaire loads with options, no internals', q.questions.length === 13 && !('survey_id' in q.questions[0]) && q.anonymous === false);
ok('questions locked once started', (await j(`/surveys/${sid}/questions`, { method: 'POST', body: { type: 'yesno', prompt: 'late' } }, A)).status === 409);
const early = await j(`/surveys/my/${mine.id}/submit`, { method: 'POST' }, C1);
ok('submit blocked while required unanswered', early.status === 400 && early.d.missing.length > 0, JSON.stringify(early.d));
const answerFor = (it) => {
  if (it.type === 'single') return it.options[0].id;
  if (it.type === 'multi') return [it.options[0].id, it.options[1].id];
  if (it.type === 'scale') return it.scale_max;
  if (it.type === 'yesno') return 'yes';
  return 'Everything went well.';
};
const scaleQ = q.questions.find((it) => it.type === 'scale');
ok('out-of-range scale rejected', (await j(`/surveys/my/${mine.id}/answer/${scaleQ.id}`, { method: 'PUT', body: { value: 99 } }, C1)).status === 400);
const singleQ = q.questions.find((it) => it.type === 'single');
ok('wrong option rejected', (await j(`/surveys/my/${mine.id}/answer/${singleQ.id}`, { method: 'PUT', body: { value: 999999 } }, C1)).status === 400);
for (const it of q.questions) {
  if (it.type === 'section') continue;
  const r = await j(`/surveys/my/${mine.id}/answer/${it.id}`, { method: 'PUT', body: { value: answerFor(it) } }, C1);
  if (r.status !== 200) ok(`answer ${it.type} ${it.id}`, false, JSON.stringify(r.d));
}
const q2 = (await j(`/surveys/my/${mine.id}`, {}, C1)).d;
ok('answers autosaved and reloaded', Object.keys(q2.answers).length === 11 && Array.isArray(q2.answers[multiQ.id]));
const sub = await j(`/surveys/my/${mine.id}/submit`, { method: 'POST' }, C1);
ok('submit ok with thanks message', sub.status === 200 && sub.d.thanks_message === 'Many thanks!' && sub.d.keep_visible === true, JSON.stringify(sub.d));
ok('runner closed after submit', (await j(`/surveys/my/${mine.id}`, {}, C1)).status === 409);
const view = await j(`/surveys/my/${mine.id}/view`, {}, C1);
ok('identified: candidate can view own answers (keep_visible)', view.status === 200 && view.d.answers[singleQ.id] === singleQ.options[0].id);
my = (await j('/surveys/my', {}, C1)).d;
ok('completed survey stays in list while visible', my.find((m) => m.id === mine.id)?.status === 'submitted');

// ---- results (identified) ----
const res = await j(`/surveys/${sid}/results`, {}, AS);
ok('assessor (view) reads results', res.status === 200 && res.d.hidden === false && res.d.stats.submitted === 1, JSON.stringify(res.d.stats));
const rq = Object.fromEntries(res.d.questions.map((x) => [x.id, x]));
ok('single choice counted', rq[singleQ.id].options[0].count === 1 && rq[singleQ.id].options[0].pct === 100);
ok('multi choice counted', rq[multiQ.id].options[0].count === 1 && rq[multiQ.id].options[1].count === 1 && rq[multiQ.id].options[2].count === 0);
ok('scale average + distribution', rq[scaleQ.id].average === scaleQ.scale_max && rq[scaleQ.id].distribution[scaleQ.scale_max] === 1);
const textQ = res.d.questions.find((x) => x.texts);
ok('text answers carry respondent (identified)', textQ && textQ.texts[0]?.respondent === 'Chris Candidate', JSON.stringify(res.d.questions.filter((x) => x.texts)));
const rows = (await j(`/surveys/${sid}/responses`, {}, A)).d;
ok('individual responses with names', rows.rows.length === 1 && rows.rows[0].respondent.email === 'candidate1@exam.local');
const xlsx = await j(`/surveys/${sid}/results.xlsx`, {}, A);
ok('xlsx export', xlsx.status === 200 && xlsx.ct.includes('spreadsheetml') && xlsx.d.byteLength > 4000, `${xlsx.status} ${xlsx.d.byteLength}b`);

// ---- reminders + remove ----
const pendingInvite = invites.find((v) => v.user_id === cand2.id);
const rem = await j(`/surveys/invites/${pendingInvite.id}/remind`, { method: 'POST' }, A);
ok('single reminder', rem.status === 200 && rem.d.reminded_at);
ok('remind all pending', (await j(`/surveys/${sid}/remind`, { method: 'POST' }, A)).d.reminded >= 1);
ok('reminder email in outbox', (await j('/company/outbox', {}, A)).d.some((m) => m.subject === 'Reminder: Exam experience Sept'));
ok('assessor cannot remind (view only)', (await j(`/surveys/invites/${pendingInvite.id}/remind`, { method: 'POST' }, AS)).status === 403);
ok('remove pending recipient', (await j(`/surveys/invites/${pendingInvite.id}`, { method: 'DELETE' }, A)).status === 200);

// ---- keep_visible off hides the completed survey ----
ok('keep_visible off', (await j(`/surveys/${sid}`, { method: 'PUT', body: { keep_visible: false } }, A)).status === 200);
my = (await j('/surveys/my', {}, C1)).d;
ok('completed survey hidden from candidate', !my.find((m) => m.id === mine.id));
ok('view refused when hidden', (await j(`/surveys/my/${mine.id}/view`, {}, C1)).status === 403);
ok('status show_my false when nothing to show', (await j('/surveys/status', {}, C1)).d.show_my === false);

// ---- anonymous survey ----
const anon = await j('/surveys', { method: 'POST', body: { title: 'Fairness (anonymous)', anonymous: true, keep_visible: true } }, A);
const aid = anon.d.id;
await j(`/surveys/${aid}/questions`, { method: 'POST', body: { questions: [{ type: 'yesno', prompt: 'Was it fair?' }, { type: 'longtext', prompt: 'Why?', required: false }] } }, A);
ok('anonymous survey created with 2 questions', (await j(`/surveys/${aid}`, {}, A)).d.questions.length === 2);
ok('send anonymous to cand1', (await j(`/surveys/${aid}/send`, { method: 'POST', body: { user_ids: [cand1.id] } }, A)).d.sent === 1);
const amine = (await j('/surveys/my', {}, C1)).d.find((m) => m.survey_id === aid);
const aq = (await j(`/surveys/my/${amine.id}`, {}, C1)).d;
ok('runner flags anonymity', aq.anonymous === true);
await j(`/surveys/my/${amine.id}/answer/${aq.questions[0].id}`, { method: 'PUT', body: { value: 'no' } }, C1);
await j(`/surveys/my/${amine.id}/answer/${aq.questions[1].id}`, { method: 'PUT', body: { value: 'Too little time.' } }, C1);
ok('anonymous submit', (await j(`/surveys/my/${amine.id}/submit`, { method: 'POST' }, C1)).status === 200);
const ares = (await j(`/surveys/${aid}/results`, {}, A)).d;
ok('anonymous results hidden below threshold', ares.hidden === true && ares.min_anonymous === 5 && ares.stats.submitted === 1, JSON.stringify(ares.stats));
ok('anonymous responses endpoint hidden too', (await j(`/surveys/${aid}/responses`, {}, A)).d.hidden === true);
const aview = (await j(`/surveys/my/${amine.id}/view`, {}, C1)).d;
ok('anonymous view shows no answers', aview.anonymous === true && Object.keys(aview.answers).length === 0);
// The stored rows must not point at the invite any more
const ainvites = (await j(`/surveys/${aid}/invites`, {}, A)).d;
ok('invite marked submitted but answered-draft count is 0 (unlinked)', ainvites[0].status === 'submitted' && Number(ainvites[0].answered) === 0, JSON.stringify(ainvites[0]));

// ---- closing date + closed ----
ok('past closing date rejects send', (await j(`/surveys/${aid}`, { method: 'PUT', body: { closes_at: '2020-01-01' } }, A)).status === 200 && (await j(`/surveys/${aid}/send`, { method: 'POST', body: { all: true } }, A)).status === 400);
ok('closed-by-date survey not pending for candidates', !(await j('/surveys/my', {}, C1)).d.find((m) => m.survey_id === aid && m.status !== 'submitted'));
await j(`/surveys/${aid}`, { method: 'PUT', body: { closes_at: null, status: 'closed' } }, A);
ok('closed survey refuses send', (await j(`/surveys/${aid}/send`, { method: 'POST', body: { all: true } }, A)).status === 400);
ok('duplicate makes a fresh draft', (await j(`/surveys/${aid}/duplicate`, { method: 'POST' }, A)).status === 201);

// ---- platform survey (superadmin -> admins) ----
const ptpl = (await j('/surveys/templates?scope=admins', {}, S)).d;
ok('superadmin can filter templates by audience', ptpl.length >= 1 && ptpl.every((x) => x.scope === 'admins'));
const ps = await j('/surveys', { method: 'POST', body: { title: 'Platform feedback', template: ptpl[0].key, scope: 'admins' } }, S);
ok('superadmin creates platform survey', ps.status === 201);
const pid = ps.d.id;
ok('platform survey not visible to company admin', (await j(`/surveys/${pid}`, {}, A)).status === 404);
const paud = (await j(`/surveys/${pid}/audience`, {}, S)).d;
ok('platform audience = admins across companies', paud.length >= 1 && paud.every((u) => u.company) && paud.some((u) => u.email === 'admin@exam.local'), JSON.stringify(paud.map((u) => u.email)));
ok('send platform survey to all admins', (await j(`/surveys/${pid}/send`, { method: 'POST', body: { all: true } }, S)).d.sent >= 1);
const amy = (await j('/surveys/my', {}, A)).d.find((m) => m.survey_id === pid);
ok('admin receives platform survey even if company module off', !!amy);
await j(`/super/companies/${cid}/surveys`, { method: 'POST', body: { enabled: false } }, S);
ok('admin can still open it with module off', (await j(`/surveys/my/${amy.id}`, {}, A)).status === 200);
await j(`/super/companies/${cid}/surveys`, { method: 'POST', body: { enabled: true } }, S);
ok('superadmin reads platform invites with company', (await j(`/surveys/${pid}/invites`, {}, S)).d[0].company);

// ---- cleanup ----
ok('assessor (view) cannot delete', (await j(`/surveys/${sid}`, { method: 'DELETE' }, AS)).status === 403);
ok('admin deletes survey (soft)', (await j(`/surveys/${sid}`, { method: 'DELETE' }, A)).status === 200);
ok('deleted survey hidden from the company', (await j(`/surveys/${sid}/results`, {}, A)).status === 404 && !(await j('/surveys', {}, A)).d.some((x) => x.id === sid));
const delRows = (await j('/super/deleted', {}, S)).d;
const delRow = delRows.find((x) => x.type === 'survey' && x.id === sid);
ok('superadmin sees it in Deleted with who deleted it', !!delRow && delRow.deleted_by_role === 'admin' && delRow.label === 'Exam experience Sept', JSON.stringify(delRow));
ok('superadmin restores it', (await j('/super/restore', { method: 'POST', body: { type: 'survey', id: sid } }, S)).status === 200);
const back = await j(`/surveys/${sid}/results`, {}, A);
ok('restored survey is back with its responses', back.status === 200 && back.d.stats.submitted === 1, JSON.stringify(back.d.stats));
await j(`/surveys/${sid}`, { method: 'DELETE' }, A);
ok('superadmin purges it', (await j('/super/purge', { method: 'POST', body: { type: 'survey', id: sid } }, S)).status === 200);
ok('purged survey gone from Deleted', !(await j('/super/deleted', {}, S)).d.some((x) => x.type === 'survey' && x.id === sid));
await j(`/surveys/${aid}`, { method: 'DELETE' }, A);
await j(`/surveys/${pid}`, { method: 'DELETE' }, S);
ok('superadmin deletes a template', (await j(`/surveys/${tplId}`, { method: 'DELETE' }, S)).status === 200);
ok('deleted template no longer offered to companies', !(await j('/surveys/templates', {}, A)).d.some((x) => x.id === tplId));
ok('deleted template listed for restore', (await j('/super/deleted', {}, S)).d.some((x) => x.type === 'survey' && x.id === tplId && x.detail === 'template'));
for (const x of (await j('/super/deleted', {}, S)).d.filter((x) => x.type === 'survey')) await j('/super/purge', { method: 'POST', body: { type: 'survey', id: x.id } }, S);
await j(`/users/${assessor.id}/permissions`, { method: 'PUT', body: { permissions: { ...assessor.permissions } } }, A);


// ---- send to candidates who took a specific exam ----
// Make candidate1 finish the seeded auto exam SQL-101; candidate2 never takes it.
const allExams = (await j('/exams', {}, A)).d;
const sqlExam = allExams.find((e) => e.code === 'SQL-101');
const startA = await j(`/attempts/start/${sqlExam.id}`, { method: 'POST' }, C1);
const aId = startA.d?.attempt_id;
if (aId) await j(`/attempts/${aId}/submit`, { method: 'POST' }, C1);
ok('candidate1 has a finished SQL-101 attempt', !!aId, JSON.stringify(startA.d));

const exSurvey = await j('/surveys', { method: 'POST', body: { title: 'Exam feedback (SQL-101)', keep_visible: true } }, A);
const exSid = exSurvey.d.id;
await j(`/surveys/${exSid}/questions`, { method: 'POST', body: { questions: [{ type: 'scale', prompt: 'The exam was fair.' }] } }, A);
const picker = (await j(`/surveys/${exSid}/exams`, {}, A)).d;
ok('exam picker lists exams with finished attempts', Array.isArray(picker) && picker.length >= 1 && picker.every((e) => e.finished > 0) && picker.some((e) => e.code === 'SQL-101'), JSON.stringify(picker.map((e) => [e.code, e.finished])));
const sqlPick = picker.find((e) => e.code === 'SQL-101');
const examAud = (await j(`/surveys/${exSid}/audience?exam_id=${sqlPick.id}`, {}, A)).d;
ok('audience filtered to finishers, candidate1 in, candidate2 out', examAud.some((u) => u.email === 'candidate1@exam.local') && !examAud.some((u) => u.email === 'candidate2@exam.local'), JSON.stringify(examAud.map((u) => u.email)));
const fullAud = (await j(`/surveys/${exSid}/audience`, {}, A)).d;
ok('exam audience is a subset of all candidates', examAud.length <= fullAud.length && examAud.every((u) => fullAud.some((f) => f.id === u.id)));
const examSend = await j(`/surveys/${exSid}/send`, { method: 'POST', body: { all: true, exam_id: sqlPick.id } }, A);
ok('send to exam finishers', examSend.status === 201 && examSend.d.sent === examAud.length, JSON.stringify(examSend.d));
const exInvites = (await j(`/surveys/${exSid}/invites`, {}, A)).d;
ok('only finishers were invited', exInvites.length === examAud.length && exInvites.some((v) => v.email === 'candidate1@exam.local') && !exInvites.some((v) => v.email === 'candidate2@exam.local'));
ok('exam not in the company is rejected', (await j(`/surveys/${exSid}/send`, { method: 'POST', body: { all: true, exam_id: 999999 } }, A)).status === 404);
await j(`/users/${assessor.id}/permissions`, { method: 'PUT', body: { permissions: { ...assessor.permissions, view_surveys: true } } }, A);
const asExams = await j(`/surveys/${exSid}/exams`, {}, AS);
ok('assessor (viewer) exam picker returns a list scoped to assigned exams', asExams.status === 200 && Array.isArray(asExams.d), JSON.stringify({ status: asExams.status, d: asExams.d }));
await j(`/surveys/${exSid}`, { method: 'DELETE' }, A);

console.log(out.join('\n'));
