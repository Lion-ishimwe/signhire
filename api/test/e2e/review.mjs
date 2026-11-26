// End-to-end test: share an exam to a guest for review (comment + edit)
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

const A = (await j('/auth/login', { method: 'POST', body: { email: 'admin@exam.local', password: 'admin123' } })).d.token;

// guest account for review
const g = await j('/users', { method: 'POST', body: { name: 'Review Guest', email: 'review-guest@test.invalid', role: 'guest', guest_hours: 48 } }, A);
ok('guest created', g.status === 201);
const guestLogin = (await j('/auth/login', { method: 'POST', body: { email: 'review-guest@test.invalid', password: g.d.temp_password } })).d;
// guests get must_change_password — change it
const ch = await j('/auth/change-password', { method: 'POST', body: { current_password: g.d.temp_password, new_password: 'Guest-Pass-1' } }, guestLogin.token);
const G = ch.d?.token || guestLogin.token;
ok('guest logged in', !!G);

const exams = (await j('/exams', {}, A)).d;
const exam = exams.find((e) => e.code === 'INF-201');

// before sharing: no review access
const before = await j(`/guest/exams/${exam.id}/questions`, {}, G);
ok('no access before share', before.status === 404 || before.status === 403, `status ${before.status}`);

// share with comment+edit
const share = await j(`/exams/${exam.id}/reviewers`, { method: 'POST', body: { guest_id: g.d.id, can_comment: true, can_edit: true } }, A);
ok('shared for review', share.status === 201, JSON.stringify(share.d));
const revs = (await j(`/exams/${exam.id}/reviewers`, {}, A)).d;
ok('reviewer listed', revs.some((r) => r.email === 'review-guest@test.invalid' && r.can_edit === 1));

// guest portal list shows review flag
const glist = (await j('/guest/exams', {}, G)).d;
ok('guest sees review flag', glist.exams.some((e) => e.id === exam.id && e.review === 1));

// guest reads the paper with correct answers
const paper = (await j(`/guest/exams/${exam.id}/questions`, {}, G)).d;
ok('guest reads questions', paper?.questions?.length > 0);
ok('correct answers visible', paper.questions.some((q) => q.options?.some((o) => o.is_correct)));
ok('edit allowed (no attempts)', paper.can_edit === true, `locked=${paper.locked}`);

// guest comments on Q1 + general
const q1 = paper.questions[0];
const c1 = await j(`/guest/exams/${exam.id}/comments`, { method: 'POST', body: { question_id: q1.id, body: 'This distractor is too obvious.' } }, G);
ok('guest question comment', c1.status === 201);
await j(`/guest/exams/${exam.id}/comments`, { method: 'POST', body: { body: 'Overall a solid paper.' } }, G);
const gc = (await j(`/guest/exams/${exam.id}/comments`, {}, G)).d;
ok('guest sees 2 comments', gc.length === 2);

// guest edits Q1 prompt + options
const newOptions = q1.options.map((o) => ({ label: o.label + ' (rev)', is_correct: !!o.is_correct }));
const edit = await j(`/guest/exams/${exam.id}/questions/${q1.id}`, { method: 'PUT', body: { prompt: q1.prompt + ' [revised]', marks: q1.marks, options: newOptions } }, G);
ok('guest edit saved', edit.status === 200, JSON.stringify(edit.d));
const paper2 = (await j(`/guest/exams/${exam.id}/questions`, {}, G)).d;
const q1b = paper2.questions.find((q) => q.id === q1.id);
ok('edit persisted', q1b.prompt.endsWith('[revised]') && q1b.options[0].label.endsWith('(rev)'));

// staff sees comments and replies
const sc = (await j(`/exams/${exam.id}/comments`, {}, A)).d;
ok('staff sees comments with q ref', sc.length === 2 && sc.some((c) => c.question_prompt));
const rep = await j(`/exams/${exam.id}/comments`, { method: 'POST', body: { body: 'Thanks — updated.' } }, A);
ok('staff reply', rep.status === 201);

// comment permission enforced: revoke comment, keep review
await j(`/exams/${exam.id}/reviewers`, { method: 'POST', body: { guest_id: g.d.id, can_comment: false, can_edit: false } }, A);
const c2 = await j(`/guest/exams/${exam.id}/comments`, { method: 'POST', body: { body: 'should fail' } }, G);
ok('comment blocked after revoke', c2.status === 403);
const edit2 = await j(`/guest/exams/${exam.id}/questions/${q1.id}`, { method: 'PUT', body: { prompt: 'x', options: newOptions } }, G);
ok('edit blocked after revoke', edit2.status === 403);

// unshare removes access
await j(`/exams/${exam.id}/reviewers/${g.d.id}`, { method: 'DELETE' }, A);
const after = await j(`/guest/exams/${exam.id}/questions`, {}, G);
ok('access gone after unshare', after.status === 404 || after.status === 403);

// email queued for the share (no SMTP in test env → stays queued)
console.log(out.join('\n'));
