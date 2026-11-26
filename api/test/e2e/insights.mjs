// e2e: intelligent report (v3.2) — rule-based insights per exam and for the
// organisation: item analysis (facility, discrimination, distractors), score
// statistics, findings and recommendations in two languages, PDF export with
// the new section, and the optional AI commentary gate.
const B = (process.env.API_URL || 'http://localhost:4330') + '/api';
let out = [];
let flushed = false;
const flush = () => { if (!flushed) { flushed = true; console.log(out.join('\n')); } };
process.on('exit', flush);
const ok = (n, c, x = '') => { out.push(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); if (!c) process.exitCode = 1; };
const j = async (path, opts = {}, token) => {
  const r = await fetch(B + path, { ...opts, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: opts.body ? JSON.stringify(opts.body) : undefined });
  let d = null; const ct = r.headers.get('content-type') || '';
  if (ct.includes('json')) { try { d = await r.json(); } catch { /* empty */ } } else { d = Buffer.from(await r.arrayBuffer()); }
  return { status: r.status, d, ct };
};
const login = async (email, password) => (await j('/auth/login', { method: 'POST', body: { email, password } })).d;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const A = (await login('admin@exam.local', 'admin123')).token;
const AS = (await login('assessor@exam.local', 'assess123')).token;
const stamp = Date.now().toString().slice(-5);

// ---- five fresh candidates (temporary password, then changed)
const cands = [];
for (let i = 1; i <= 5; i++) {
  const u = await j('/users', { method: 'POST', body: { name: `Insight Cand ${i}`, email: `ins${stamp}-${i}@exam.local`, role: 'candidate' } }, A);
  const first = await login(`ins${stamp}-${i}@exam.local`, u.d.temp_password);
  const ch = await j('/auth/change-password', { method: 'POST', body: { current_password: u.d.temp_password, new_password: `Ins-Pass-${stamp}` } }, first.token);
  cands.push({ id: u.d.id, token: ch.d?.token || first.token });
}
ok('five candidates created and logged in', cands.length === 5 && cands.every((c) => c.id && c.token));

// ---- four single-answer questions with a known answer pattern
//  Q1 easy: everyone right · Q2 trap: 4 of 5 pick wrong option "B" · Q3 hard: nobody right · Q4 fair: top 3 right
const mk = async (prompt, labels) => {
  const id = (await j('/bank/questions', { method: 'POST', body: { type: 'mcq', prompt, marks: 10, options: labels.map((l, i) => ({ label: l, is_correct: i === 0 })) } }, A)).d?.id;
  const bank = (await j('/bank/questions?type=mcq', {}, A)).d;
  return (Array.isArray(bank) ? bank : bank?.questions || []).find((q) => q.id === id) || { id };
};
const q1 = await mk(`INS-${stamp} easy: 2 + 2 = ?`, ['4', '5', '6']);
const q2 = await mk(`INS-${stamp} trap: capital of Australia?`, ['Canberra', 'Sydney', 'Melbourne']);
const q3 = await mk(`INS-${stamp} hard: year of the Treaty of Westphalia?`, ['1648', '1748', '1548']);
const q4 = await mk(`INS-${stamp} fair: largest planet?`, ['Jupiter', 'Saturn', 'Mars']);
ok('four mcq questions created', [q1, q2, q3, q4].every((q) => q?.id), JSON.stringify(q1));
const exam = (await j('/exams', { method: 'POST', body: { code: `INS-${stamp}`, title: 'Insight check', duration_minutes: 30 } }, A)).d;
for (const q of [q1, q2, q3, q4]) await j(`/exams/${exam.id}/questions`, { method: 'POST', body: { question_id: q.id } }, A);
for (const c of cands) await j(`/exams/${exam.id}/assignments`, { method: 'POST', body: { candidate_id: c.id } }, A);
const pub = await j(`/exams/${exam.id}/force-publish`, { method: 'POST' }, A);
if (pub.status >= 400) await j(`/exams/${exam.id}`, { method: 'PUT', body: { status: 'published' } }, A);

// empty report before anyone sits
const empty = await j(`/reports/exams/${exam.id}/insights`, {}, A);
ok('insights on an exam with no submission', empty.status === 200 && empty.d.sample.marked === 0 && empty.d.findings.some((f) => f.code === 'sample_none') && empty.d.items.length === 0, JSON.stringify(empty.d.findings));
ok('AI commentary refused when there is nothing to comment on', (await j(`/reports/exams/${exam.id}/insights/ai`, { method: 'POST', body: {} }, A)).status === 409);

// ---- the sittings. Candidate i (1..5): Q1 right for all; Q2 right only for #1; Q3 wrong for all; Q4 right for #1..#3
const optionIds = (run, qid) => run.questions.find((x) => x.id === qid).options.map((o) => o.id);
let i = 0;
for (const c of cands) {
  i++;
  const start = await j(`/attempts/start/${exam.id}`, { method: 'POST' }, c.token);
  const aid = start.d.attempt_id;
  const run = (await j(`/attempts/${aid}`, {}, c.token)).d;
  const pick = async (q, correct, wrongIndex = 1) => {
    const ids = optionIds(run, q.id);
    const correctId = q.options.find((o) => o.is_correct)?.id ?? ids[0];
    await j(`/attempts/${aid}/answers/${q.id}`, { method: 'PUT', body: { selected: [correct ? correctId : ids.filter((x) => x !== correctId)[wrongIndex - 1]] } }, c.token);
  };
  await pick(q1, true);
  await pick(q2, i === 1, 1);          // the wrong pick is always option "Sydney"
  await pick(q3, false, i % 2 ? 1 : 2);
  await pick(q4, i <= 3);
  await j(`/attempts/${aid}/submit`, { method: 'POST' }, c.token);
  await j(`/attempts/${aid}/finalize`, { method: 'POST' }, c.token);
}
await sleep(300);

// ---- per-exam insights
const r = await j(`/reports/exams/${exam.id}/insights`, {}, A);
ok('exam insights load', r.status === 200 && r.d.scope === 'exam' && r.d.exam.code === `INS-${stamp}`, JSON.stringify(r.d).slice(0, 200));
const ins = r.d;
ok('five marked submissions, not a small sample', ins.sample.marked === 5 && ins.sample.small === false, JSON.stringify(ins.sample));
// scores: #1 = 30/40 (75%), #2,#3 = 20/40 (50%), #4,#5 = 10/40 (25%) → mean 45, median 50; pass mark 50 → 3 of 5 pass
ok('score statistics are right', ins.scores.max_score === 40 && ins.scores.mean === 45 && ins.scores.median === 50 && ins.scores.max === 75 && ins.scores.min === 25, JSON.stringify(ins.scores));
ok('pass rate matches the pass mark', ins.scores.pass_rate === (ins.scores.pass_mark <= 50 ? 60 : ins.scores.pass_mark <= 100 ? 20 : 0), `${ins.scores.pass_rate}% at ${ins.scores.pass_mark}%`);
const item = (q) => ins.items.find((x) => x.id === q.id);
ok('item analysis covers every question in order', ins.items.length === 4 && ins.items.map((x) => x.position).join() === '1,2,3,4');
ok('Q1 is easy (everyone right)', item(q1).correct_rate === 1 && item(q1).difficulty === 'easy' && item(q1).verdict === 'easy', JSON.stringify(item(q1)));
ok('Q3 is hard (nobody right) and flagged for review', item(q3).correct_rate === 0 && item(q3).difficulty === 'hard' && item(q3).review === true, JSON.stringify(item(q3)));
ok('Q2 has a dominant wrong option (distractor) and is flagged', item(q2).distractor?.label === 'Sydney' && item(q2).distractor.percent === 80 && item(q2).review === true, JSON.stringify(item(q2).distractor));
ok('Q4 discriminates well (top 3 right, bottom 2 wrong)', item(q4).discrimination >= 0.3 && item(q4).discrimination_label === 'good' && item(q4).difficulty === 'fair', JSON.stringify({ d: item(q4).discrimination, l: item(q4).discrimination_label }));
ok('Q1 cannot discriminate (everyone equal)', item(q1).discrimination === 0 && item(q1).discrimination_label === 'weak');
const codes = ins.findings.map((f) => f.code);
ok('findings name the trap and the hard question', ins.findings.some((f) => f.question_id === q2.id && f.code === 'item_distractor') && ins.findings.some((f) => f.question_id === q3.id && f.severity === 'critical'), codes.join());
ok('findings are ordered by severity', ins.findings.findIndex((f) => f.severity === 'critical') === 0);
ok('recommendation to review the flagged items', ins.recommendations.some((x) => x.code === 'rec_items' && /Q2/.test(x.text) && /Q3/.test(x.text)), JSON.stringify(ins.recommendations));
ok('summary sentence is built', /5 marked candidates/.test(ins.summary) && /45%/.test(ins.summary), ins.summary);
ok('timing and integrity blocks are present', ins.timing.median_minutes != null && ins.integrity.total === 0 && ins.integrity.per_submission === 0);
ok('participation 5 of 5', ins.participation.assigned === 5 && ins.participation.rate === 100);
ok('response reports AI availability and no commentary yet', typeof ins.ai?.available === 'boolean' && ins.ai.commentary === null, JSON.stringify(ins.ai));

// ---- French wording
const fr = (await j(`/reports/exams/${exam.id}/insights?lang=fr`, {}, A)).d;
ok('French wording', fr.lang === 'fr' && /candidats corrigés/.test(fr.summary) && fr.items.find((x) => x.id === q3.id).verdict_label === 'À revoir', fr.summary);

// ---- period filter: a window in the past has no data
ok('date range filters the submissions', (await j(`/reports/exams/${exam.id}/insights?from=2020-01-01&to=2020-01-31`, {}, A)).d.sample.marked === 0);

// ---- organisation scope
const org = await j('/reports/insights', {}, A);
ok('organisation insights load', org.status === 200 && org.d.scope === 'overall' && org.d.totals.marked >= 5, JSON.stringify(org.d.totals));
const row = org.d.exams.find((e) => e.id === exam.id);
ok('the exam appears in the organisation table with its numbers', row && row.marked === 5 && row.mean === 45 && row.participation === 100, JSON.stringify(row));
ok('organisation summary and recommendations present', org.d.summary.length > 10 && org.d.recommendations.length >= 1);

// ---- assessor scope: an unassigned exam is hidden when the assessor is restricted
const asIns = await j(`/reports/exams/${exam.id}/insights`, {}, AS);
ok('assessor gets insights or a clean 404 (restricted)', asIns.status === 200 || asIns.status === 404, String(asIns.status));
ok('candidates cannot read insights', (await j(`/reports/exams/${exam.id}/insights`, {}, cands[0].token)).status === 403);

// ---- PDF export carries the new section
const pdf = await j(`/reports/exams/${exam.id}/export-pdf`, {}, A);
const pdfPages = pdf.d ? (pdf.d.toString('latin1').match(/\/Type\s*\/Page(?!s)/g) || []).length : 0;
ok('PDF export carries the intelligent report section (one more page)', pdf.status === 200 && pdf.ct.includes('pdf') && pdfPages >= 6, `${pdf.status} ${pdf.ct} ${pdf.d ? pdf.d.length : 0} bytes, ${pdfPages} pages`);

// ---- AI commentary gate: either disabled (403), not configured (503), budget (503) or a real commentary (200).
// Generating costs AI credit and takes a minute, so the live call is opt-in: INSIGHTS_AI=1
const ai = !process.env.INSIGHTS_AI ? { status: 403, d: { skipped: true } } : await j(`/reports/exams/${exam.id}/insights/ai`, { method: 'POST', body: {} }, A);
ok(ai.d?.skipped ? 'AI commentary live call skipped (set INSIGHTS_AI=1 to run it)' : 'AI commentary endpoint answers with a gate or a commentary', [200, 403, 503, 502].includes(ai.status), `${ai.status} ${JSON.stringify(ai.d).slice(0, 160)}`);
if (ai.status === 200) {
  ok('commentary has the agreed shape', typeof ai.d.commentary.summary === 'string' && Array.isArray(ai.d.commentary.recommendations), JSON.stringify(ai.d.commentary).slice(0, 200));
  const again = await j(`/reports/exams/${exam.id}/insights/ai`, { method: 'POST', body: {} }, A);
  ok('second call reuses the cached commentary (no second spend)', again.status === 200 && again.d.reused === true);
  ok('insights now carry the commentary', !!(await j(`/reports/exams/${exam.id}/insights`, {}, A)).d.ai.commentary);
}
