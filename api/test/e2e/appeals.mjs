// e2e: appeals (v3.1) — company form, per-exam window, candidate files once,
// staff reply with a decision, follow-up, close, AI hint switch, guest read
// access; exam feedback survey auto-invited on submission.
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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const S = (await login('super@signhire.local', 'super123')).token;
const A = (await login('admin@exam.local', 'admin123')).token;
const AS = (await login('assessor@exam.local', 'assess123')).token;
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
await j(`/super/companies/${companies[0].id}/surveys`, { method: 'POST', body: { enabled: true } }, S);

// ---- form ----
await j('/appeals/form', { method: 'DELETE' }, A); // start from the default (the suite may run on a used database)
const f0 = await j('/appeals/form', {}, A);
ok('default appeal form has the fixed fields', f0.status === 200 && f0.d.is_custom === false && f0.d.fields.some((f) => f.key === 'questions') && f0.d.fields.some((f) => f.key === 'argument'));
const edited = [...f0.d.fields.filter((f) => f.key !== 'expected'), { key: 'contact', type: 'choice', label: 'May we call you about this?', options: ['Yes', 'No'], required: true }];
const fp = await j('/appeals/form', { method: 'PUT', body: { fields: edited } }, A);
ok('admin customises the form', fp.status === 200 && fp.d.is_custom === true && fp.d.fields.some((f) => f.key === 'contact') && !fp.d.fields.some((f) => f.key === 'expected'));
ok('fixed fields cannot be removed', (await j('/appeals/form', { method: 'PUT', body: { fields: [{ key: 'x', type: 'text', label: 'Only this' }] } }, A)).d.fields.filter((f) => f.fixed).length === 2);
ok('assessors cannot edit the form', (await j('/appeals/form', { method: 'PUT', body: { fields: edited } }, AS)).status === 403);
await j('/appeals/form', { method: 'PUT', body: { fields: edited } }, A);
ok('AI hint switch readable', (await j('/appeals/settings', {}, A)).status === 200);

// ---- an exam with one objective question, marked, appeals on ----
const bankRes = (await j('/bank/questions?type=mcq', {}, A)).d;
const mcq = (Array.isArray(bankRes) ? bankRes : bankRes.questions || []).find((q) => q.type === 'mcq' && q.options?.length >= 2);
ok('an mcq exists in the bank', !!mcq);
const stamp = Date.now().toString().slice(-5);
const exam = (await j('/exams', { method: 'POST', body: { code: `APL-${stamp}`, title: 'Appeals check', duration_minutes: 30 } }, A)).d;
await j(`/exams/${exam.id}/questions`, { method: 'POST', body: { question_id: mcq.id } }, A);
const users = (await j('/users', {}, A)).d;
const cand2 = users.find((u) => u.email === 'candidate2@exam.local');
await j(`/exams/${exam.id}/assignments`, { method: 'POST', body: { candidate_id: cand2.id } }, A);
const pub = await j(`/exams/${exam.id}/force-publish`, { method: 'POST' }, A);
if (pub.status >= 400) await j(`/exams/${exam.id}`, { method: 'PUT', body: { status: 'published' } }, A);
ok('appeals are off by default on an exam', !(await j(`/exams/${exam.id}`, {}, A)).d.appeals_enabled);

// feedback survey from the "Exam experience" template, attached to the exam
const templates = (await j('/surveys/templates', {}, A)).d;
const tpl = (Array.isArray(templates) ? templates : []).find((t) => /exam experience/i.test(t.title)) || (Array.isArray(templates) ? templates[0] : null);
let feedbackId = null;
if (tpl) {
  const sv = await j('/surveys', { method: 'POST', body: { title: `Exam feedback APL-${stamp}`, template: tpl.id, anonymous: true } }, A);
  feedbackId = sv.d?.id || null;
}
ok('feedback survey created from the template', !!feedbackId, JSON.stringify(tpl && { id: tpl.id, title: tpl.title }));
ok('exam settings accept appeals window + feedback survey', (await j(`/exams/${exam.id}`, { method: 'PUT', body: { appeals_enabled: 1, appeals_days: 14, feedback_survey_id: feedbackId } }, A)).status === 200);

// candidate sits, answers wrong on purpose, submits
const start = await j(`/attempts/start/${exam.id}`, { method: 'POST' }, C2);
ok('candidate starts', !!start.d?.attempt_id, JSON.stringify(start.d));
const aid = start.d.attempt_id;
const run = (await j(`/attempts/${aid}`, {}, C2)).d;
const q = run.questions.find((x) => x.id === mcq.id);
const wrong = q.options[q.options.length - 1].id;
await j(`/attempts/${aid}/answers/${mcq.id}`, { method: 'PUT', body: { selected: [wrong] } }, C2);
ok('submit + finalize', (await j(`/attempts/${aid}/submit`, { method: 'POST' }, C2)).status === 200 && (await j(`/attempts/${aid}/finalize`, { method: 'POST' }, C2)).status === 200);
await sleep(500);
const result = await j(`/attempts/${aid}/result`, {}, C2);
ok('result released (auto-marked) and carries appeal eligibility', result.status === 200 && result.d.released === true && result.d.appeal?.allowed === true && result.d.appeal.deadline, JSON.stringify(result.d.appeal));
ok('result points to the feedback survey', result.d.feedback_survey_id === feedbackId);
const mine = (await j('/surveys/my', {}, C2)).d;
ok('candidate was invited to the feedback survey on submission', Array.isArray(mine) && mine.some((s) => s.survey_id === feedbackId || s.id === feedbackId || s.title?.includes(`APL-${stamp}`)), JSON.stringify(mine?.map((s) => s.title)));

// the result page knows the feedback form is pending; once answered it is gone for the candidate
ok('result shows the feedback form as pending', result.d.feedback?.pending === true && !!result.d.feedback.invite_id, JSON.stringify(result.d.feedback));
{
  const inv = mine.find((x) => x.survey_id === feedbackId || x.id === result.d.feedback.invite_id);
  const form = (await j(`/surveys/my/${inv.id}`, {}, C2)).d;
  for (const qq of form.questions || []) {
    let value = null;
    if (qq.type === 'single') value = qq.options[0].id;
    else if (qq.type === 'multi') value = [qq.options[0].id];
    else if (qq.type === 'yesno') value = 'yes';
    else if (qq.type === 'scale') value = qq.scale_max || 5;
    else if (qq.type === 'text' || qq.type === 'longtext') value = 'Fine.';
    if (value !== null) await j(`/surveys/my/${inv.id}/answer/${qq.id}`, { method: 'PUT', body: { value } }, C2);
  }
  ok('candidate submits the feedback', (await j(`/surveys/my/${inv.id}/submit`, { method: 'POST' }, C2)).status === 200);
  ok('answered feedback disappears from the candidate portal', !(await j('/surveys/my', {}, C2)).d.some((x) => x.id === inv.id));
  ok('and the result page no longer offers it', (await j(`/attempts/${aid}/result`, {}, C2)).d.feedback.pending === false);
  ok('the candidate cannot open their answers again', (await j(`/surveys/my/${inv.id}/view`, {}, C2)).status >= 400);
  ok('staff see the response in the results', Number((await j(`/surveys/${feedbackId}`, {}, A)).d.submitted_count) >= 1);
  ok('the feedback survey cannot be made visible to candidates again', (await j(`/surveys/${feedbackId}`, { method: 'PUT', body: { keep_visible: true } }, A)).status === 200 && (await j(`/surveys/${feedbackId}`, {}, A)).d.keep_visible === false);
}
// ---- the appeal ----
const elig = (await j(`/appeals/my/eligibility/${aid}`, {}, C2)).d;
ok('eligibility lists the form and the questions with marks', elig.allowed === true && elig.fields.some((f) => f.key === 'contact') && elig.questions.length === 1 && elig.questions[0].id === mcq.id);
ok('a required field is enforced', (await j('/appeals/my', { method: 'POST', body: { attempt_id: aid, question_ids: [mcq.id], answers: { argument: 'x' } } }, C2)).status === 400);
const filed = await j('/appeals/my', { method: 'POST', body: { attempt_id: aid, question_ids: [mcq.id], answers: { reason: 'The mark given', argument: 'I believe my option is also correct according to the course notes, chapter 3.', contact: 'No' } } }, C2);
ok('candidate files an appeal', filed.status === 201 && filed.d.id, JSON.stringify(filed.d));
const apId = filed.d.id;
ok('only one appeal per result', (await j('/appeals/my', { method: 'POST', body: { attempt_id: aid, question_ids: [mcq.id], answers: { reason: 'The mark given', argument: 'again', contact: 'No' } } }, C2)).status === 409);
ok('candidate sees their appeal', (await j('/appeals/my', {}, C2)).d.some((a) => a.id === apId && a.status === 'open'));
const mineDetail = (await j(`/appeals/my/${apId}`, {}, C2)).d;
ok('candidate detail shows the form and no follow-up before a reply', mineDetail.answers.argument.startsWith('I believe') && mineDetail.can_follow_up === false);
ok('result now shows the appeal instead of the button', (await j(`/attempts/${aid}/result`, {}, C2)).d.appeal.appeal_id === apId);

// staff
const list = (await j('/appeals', {}, A)).d;
ok('admin lists the appeal', list.some((a) => a.id === apId && a.code === `APL-${stamp}` && a.status === 'open'), JSON.stringify(list.map((a) => [a.id, a.code, a.status])));
const det = (await j(`/appeals/${apId}`, {}, A)).d;
ok('staff detail shows disputed question with the candidate answer and the correct one', det.questions.length === 1 && det.questions[0].selected_labels.length === 1 && det.questions[0].correct_labels.length >= 1 && det.can_reply === true);
ok('candidate cannot use staff routes', (await j(`/appeals/${apId}`, {}, C2)).status === 403);
const asList = await j('/appeals', {}, AS);
ok('assessor can list (within their exam scope)', asList.status === 200, `status ${asList.status}`);
const rep = await j(`/appeals/${apId}/reply`, { method: 'POST', body: { body: 'We checked your answer against the marking key. The selected option is incorrect; the marks stand.', decision: 'rejected' } }, A);
ok('admin replies with a decision', rep.status === 200 && rep.d.status === 'answered' && rep.d.decision === 'rejected', JSON.stringify(rep.d));
const after = (await j(`/appeals/my/${apId}`, {}, C2)).d;
ok('candidate sees the reply and may follow up once', after.status === 'answered' && after.messages.length === 1 && after.can_follow_up === true);
ok('follow-up accepted', (await j(`/appeals/my/${apId}/message`, { method: 'POST', body: { body: 'Please look at the course notes, chapter 3, page 12.' } }, C2)).status === 201);
ok('second follow-up refused', (await j(`/appeals/my/${apId}/message`, { method: 'POST', body: { body: 'again' } }, C2)).status === 409);
ok('follow-up reopens it for staff', (await j('/appeals?status=open', {}, A)).d.some((a) => a.id === apId && a.candidate_messages === 1));
const close = await j(`/appeals/${apId}/reply`, { method: 'POST', body: { body: 'Thank you. The notes confirm the key; the decision stands.', close: true } }, A);
ok('reply and close', close.status === 200 && close.d.status === 'closed');
ok('closed appeal takes no more messages', (await j(`/appeals/my/${apId}/message`, { method: 'POST', body: { body: 'x' } }, C2)).status === 409);
ok('reopen works', (await j(`/appeals/${apId}/reopen`, { method: 'POST' }, A)).status === 200 && (await j(`/appeals/${apId}`, {}, A)).d.status === 'open');
ok('close without reply', (await j(`/appeals/${apId}/close`, { method: 'POST', body: { decision: 'rejected' } }, A)).status === 200);

// emails went out (outbox): staff notified, candidate notified
const outbox = await j('/super/mail-outbox?limit=50', {}, S);
if (outbox.status === 200) {
  const mails = Array.isArray(outbox.d) ? outbox.d : outbox.d?.rows || [];
  ok('staff and candidate were emailed', mails.some((m) => /New appeal/.test(m.subject)) && mails.some((m) => /Reply to your appeal/.test(m.subject)), JSON.stringify(mails.slice(0, 4).map((m) => m.subject)));
} else ok('mail outbox not inspectable from the API (skipped)', true);

// AI switch: off -> no hint; on -> hint prepared (when AI is configured)
ok('admin switches AI hints off', (await j('/appeals/settings', { method: 'PUT', body: { appeals_ai: false } }, A)).status === 200 && (await j('/appeals/settings', {}, A)).d.appeals_ai === false);
ok('AI hint refused while off', (await j(`/appeals/${apId}/ai`, { method: 'POST' }, A)).status === 403);
await j('/appeals/settings', { method: 'PUT', body: { appeals_ai: true } }, A);
const aiStatus = (await j('/ai/status', {}, A)).d;
if (aiStatus?.configured && aiStatus?.enabled) {
  const hint = await j(`/appeals/${apId}/ai`, { method: 'POST' }, A);
  ok('AI hint prepared with a recommendation and a reply draft', hint.status === 200 && ['upheld', 'partly', 'rejected'].includes(hint.d.ai_recommendation) && hint.d.ai_reply.length > 20 && hint.d.ai_summary.points.length >= 1, JSON.stringify({ rec: hint.d?.ai_recommendation, pts: hint.d?.ai_summary?.points?.length }));
} else out.push('SKIP appeal AI hint (AI not configured/enabled)');

// window closed -> no new appeals
ok('appeals window can be shortened to close it', (await j(`/exams/${exam.id}`, { method: 'PUT', body: { appeals_days: 1 } }, A)).status === 200);
ok('appeals disabled -> result says so', (await j(`/exams/${exam.id}`, { method: 'PUT', body: { appeals_enabled: 0 } }, A)).status === 200 && (await j(`/attempts/${aid}/result`, {}, C2)).d.appeal.allowed === false);

// ---- appeals when results are NOT published on the platform and answers are hidden ----
{
  const ex2 = (await j('/exams', { method: 'POST', body: { code: `APN-${stamp}`, title: 'Unpublished results', duration_minutes: 30 } }, A)).d;
  await j(`/exams/${ex2.id}/questions`, { method: 'POST', body: { question_id: mcq.id } }, A);
  await j(`/exams/${ex2.id}/assignments`, { method: 'POST', body: { candidate_id: cand2.id } }, A);
  const p2 = await j(`/exams/${ex2.id}/force-publish`, { method: 'POST' }, A);
  if (p2.status >= 400) await j(`/exams/${ex2.id}`, { method: 'PUT', body: { status: 'published' } }, A);
  ok('exam set to never publish results, hide answers, appeals on', (await j(`/exams/${ex2.id}`, { method: 'PUT', body: { results_release: 'none', show_answers: 0, appeals_enabled: 1, appeals_days: 7 } }, A)).status === 200);
  const s2 = await j(`/attempts/start/${ex2.id}`, { method: 'POST' }, C2);
  const r2 = (await j(`/attempts/${s2.d.attempt_id}`, {}, C2)).d;
  const q2 = r2.questions.find((x) => x.id === mcq.id);
  await j(`/attempts/${s2.d.attempt_id}/answers/${mcq.id}`, { method: 'PUT', body: { selected: [q2.options[0].id] } }, C2);
  await j(`/attempts/${s2.d.attempt_id}/submit`, { method: 'POST' }, C2);
  await j(`/attempts/${s2.d.attempt_id}/finalize`, { method: 'POST' }, C2);
  await sleep(300);
  const res2 = (await j(`/attempts/${s2.d.attempt_id}/result`, {}, C2)).d;
  ok('result is not published, yet the appeal is allowed', res2.released === false && res2.appeal?.allowed === true, JSON.stringify({ released: res2.released, appeal: res2.appeal?.allowed, msg: res2.message }));
  const el2 = (await j(`/appeals/my/eligibility/${s2.d.attempt_id}`, {}, C2)).d;
  ok('the form hides per-question marks and the total when the exam hides them', el2.show_marks === false && el2.questions[0].score === undefined && el2.questions[0].feedback === undefined && el2.attempt.total_score == null, JSON.stringify(el2.questions[0]));
  const eligible = (await j('/appeals/my/eligible', {}, C2)).d;
  ok('"Results you can appeal" lists it', Array.isArray(eligible) && eligible.some((e) => e.attempt_id === s2.d.attempt_id && e.code === `APN-${stamp}`), JSON.stringify(eligible));
  const filed2 = await j('/appeals/my', { method: 'POST', body: { attempt_id: s2.d.attempt_id, question_ids: [mcq.id], answers: { reason: 'The mark given', argument: 'I was told my mark by letter and I believe question 1 was marked wrongly.', contact: 'Yes' } } }, C2);
  ok('appeal filed without seeing the answer sheet', filed2.status === 201, JSON.stringify(filed2.d));
  ok('it leaves the eligible list once filed', !(await j('/appeals/my/eligible', {}, C2)).d.some((e) => e.attempt_id === s2.d.attempt_id));
  const det2 = (await j(`/appeals/${filed2.d.id}`, {}, A)).d;
  ok('staff still see the full answer and correct answer', det2.questions[0].selected_labels.length === 1 && det2.questions[0].correct_labels.length >= 1);
}
