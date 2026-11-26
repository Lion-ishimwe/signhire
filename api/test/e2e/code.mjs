// e2e: code questions (v3.1) — bank editor config, candidate runner payload
// (hidden tests keep their expected output on the server), grading of a run,
// partial marks, finalize, marking view.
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

const A = (await login('admin@exam.local', 'admin123')).token;
// candidate2 (its temporary password was changed by the livemsg suite, which runs first)
let C2 = (await login('candidate2@exam.local', 'Cand2-Pass-1'))?.token;
if (!C2) {
  const first = await login('candidate2@exam.local', 'Temp-Pass1');
  C2 = first?.token;
  if (first?.must_change_password || first?.user?.must_change_password) {
    const ch = await j('/auth/change-password', { method: 'POST', body: { current_password: 'Temp-Pass1', new_password: 'Cand2-Pass-1' } }, C2);
    C2 = ch.d?.token || C2;
  }
}
ok('candidate signs in', !!C2);

// ---- bank: a Python code question with one visible and one hidden test ----
const cfg = {
  language: 'python', starter: '# read two numbers and print their sum\n', time_limit_ms: 2000,
  tests: [
    { name: 'Sample', input: '2 3\n', expected: '5\n', hidden: false },
    { name: 'Negative numbers', input: '-4 1\n', expected: '-3', hidden: true },
  ],
};
const bad = await j('/bank/questions', { method: 'POST', body: { type: 'code', prompt: 'Sum two numbers', marks: 10, code_config: { language: 'python', tests: [] } } }, A);
ok('a code question needs at least one test', bad.status === 400, JSON.stringify(bad.d));
const created = await j('/bank/questions', { method: 'POST', body: { type: 'code', prompt: 'Read two integers from the input and print their sum.', marks: 10, code_config: cfg } }, A);
ok('code question created', created.status === 201 && created.d.id, JSON.stringify(created.d));
const qid = created.d.id;
const bank = (await j('/bank/questions', {}, A)).d;
const row = (Array.isArray(bank) ? bank : bank.questions || []).find((q) => q.id === qid);
ok('bank lists it with its config', row && row.type === 'code' && row.code_config?.language === 'python' && row.code_config.tests.length === 2, JSON.stringify(row?.code_config));
ok('config can be edited', (await j(`/bank/questions/${qid}`, { method: 'PUT', body: { type: 'code', prompt: 'Read two integers from the input and print their sum.', marks: 10, code_config: { ...cfg, starter: '# sum\n' } } }, A)).status === 200);

// ---- an exam with just this question ----
const code = `CODE-${Date.now().toString().slice(-5)}`;
const exam = await j('/exams', { method: 'POST', body: { code, title: 'Coding check', duration_minutes: 30 } }, A);
ok('exam created', exam.status === 201, JSON.stringify(exam.d));
ok('code question added to the exam', (await j(`/exams/${exam.d.id}/questions`, { method: 'POST', body: { question_id: qid } }, A)).status === 201 || (await j(`/exams/${exam.d.id}`, {}, A)).d.questions.some((q) => q.id === qid));
const users = (await j('/users', {}, A)).d;
const cand2 = users.find((u) => u.email === 'candidate2@exam.local');
ok('candidate assigned', (await j(`/exams/${exam.d.id}/assignments`, { method: 'POST', body: { candidate_id: cand2.id } }, A)).status < 300);
ok('exam published', (await j(`/exams/${exam.d.id}/force-publish`, { method: 'POST' }, A)).status === 200 || (await j(`/exams/${exam.d.id}`, { method: 'PUT', body: { status: 'published' } }, A)).status === 200);

// ---- candidate: payload hides the expected output of hidden tests ----
const start = await j(`/attempts/start/${exam.d.id}`, { method: 'POST' }, C2);
ok('candidate starts the exam', !!start.d?.attempt_id, JSON.stringify(start.d));
const aid = start.d.attempt_id;
const run = (await j(`/attempts/${aid}`, {}, C2)).d;
const cq = run.questions.find((q) => q.id === qid);
ok('runner gets the code config', cq?.type === 'code' && cq.code_config?.language === 'python' && cq.code_config.starter === '# sum\n' && cq.code_config.tests.length === 2, JSON.stringify(cq?.code_config));
ok('visible test carries its expected output, hidden one does not', cq.code_config.tests[0].expected === '5\n' && cq.code_config.tests[1].expected === undefined && cq.code_config.tests[1].input === '-4 1\n' && cq.code_config.tests[1].hidden === true);

// ---- a run: one right, one wrong -> half marks ----
const program = 'a, b = map(int, input().split())\nprint(a + b)\n';
const half = await j(`/attempts/${aid}/code/${qid}`, { method: 'POST', body: { code: program, outputs: [{ index: 0, output: '5\n' }, { index: 1, output: '-5' }] } }, C2);
ok('run graded: 1 of 2 passed, 5/10', half.status === 200 && half.d.passed === 1 && half.d.total === 2 && half.d.score === 5, JSON.stringify(half.d));
ok('hidden test result shows pass/fail without the output', half.d.results[1].passed === false && half.d.results[1].output === undefined && half.d.results[0].output === '5\n');
ok('whitespace differences are forgiven', (await j(`/attempts/${aid}/code/${qid}`, { method: 'POST', body: { code: program, outputs: [{ index: 0, output: '5  \n\n' }, { index: 1, output: '-3\r\n' }] } }, C2)).d.score === 10);
const errRun = await j(`/attempts/${aid}/code/${qid}`, { method: 'POST', body: { code: 'print(1/0)', outputs: [{ index: 0, output: '', error: 'ZeroDivisionError: division by zero' }, { index: 1, output: '', error: 'ZeroDivisionError' }] } }, C2);
ok('errors count as failed tests', errRun.d.score === 0 && errRun.d.results[0].error.startsWith('ZeroDivisionError'));
const full = await j(`/attempts/${aid}/code/${qid}`, { method: 'POST', body: { code: program, outputs: [{ index: 0, output: '5' }, { index: 1, output: '-3' }] } }, C2);
ok('last run counts: 2 of 2, 10/10', full.d.passed === 2 && full.d.score === 10);
const again = (await j(`/attempts/${aid}`, {}, C2)).d;
const ans = again.answers.find((x) => x.question_id === qid);
ok('code and results are stored with the answer', ans && ans.body === program && (typeof ans.code_results === 'string' ? JSON.parse(ans.code_results) : ans.code_results).passed === 2);
ok('a non-code question is refused', (await j(`/attempts/${aid}/code/999999`, { method: 'POST', body: { code: 'x', outputs: [] } }, C2)).status === 404);

// ---- submit: auto-marked from the last run ----
ok('candidate submits', (await j(`/attempts/${aid}/submit`, { method: 'POST' }, C2)).status === 200);
// finalize happens when the grace period lapses; the marking view finalizes lazily
await new Promise((r) => setTimeout(r, 500));
const marking = await j(`/marking/attempts/${aid}`, {}, A);
const mq = marking.d?.questions?.find((q) => q.id === qid);
ok('marking view shows the code, the results and the auto mark', marking.status === 200 && mq && mq.body === program && (typeof mq.code_results === 'string' ? JSON.parse(mq.code_results) : mq.code_results)?.passed === 2 && mq.code_config?.language === 'python', JSON.stringify({ body: mq?.body?.slice(0, 20), score: mq?.score }));
ok('assessor can override the mark', (await j(`/marking/attempts/${aid}/answers/${qid}`, { method: 'PUT', body: { score: 8, feedback: 'Works, but no input validation' } }, A)).status === 200);
ok('run refused once submitted', (await j(`/attempts/${aid}/code/${qid}`, { method: 'POST', body: { code: program, outputs: [] } }, C2)).status === 409);
