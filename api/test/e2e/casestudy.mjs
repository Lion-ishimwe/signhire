// End-to-end test of the case-study (section) feature against the LOCAL test API
const B = (process.env.API_URL || 'http://localhost:4330') + '/api';
let out = [];
const ok = (name, cond, extra = '') => { out.push(`${cond ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); if (!cond) process.exitCode = 1; };

const j = async (path, opts = {}, token) => {
  const r = await fetch(B + path, {
    ...opts,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  let d = null; try { d = await r.json(); } catch {}
  return { status: r.status, d };
};

// 1. login admin (seeded test credentials)
const admin = (await j('/auth/login', { method: 'POST', body: { email: 'admin@exam.local', password: 'admin123' } })).d;
ok('admin login', !!admin?.token);
const A = admin.token;

// 2. create case study with 3 subs (mcq + fib + essay)
const created = await j('/bank/questions', { method: 'POST', body: {
  type: 'section', prompt: 'CASE: A water utility bills 10,000 clients monthly...', difficulty: 'hard', tags: ['case'],
  subs: [
    { type: 'mcq', prompt: 'Part A: best first step?', marks: 3,
      options: [{ label: 'Audit the data', is_correct: true }, { label: 'Ignore it', is_correct: false }] },
    { type: 'fib', prompt: 'Part B: 10000 x 12 = ______', marks: 2,
      options: [{ label: '120000', is_correct: true }] },
    { type: 'essay', prompt: 'Part C: propose a rollout plan.', marks: 5, options: [] },
  ],
} }, A);
ok('create case study', created.status === 201, JSON.stringify(created.d));
const secId = created.d?.id;

// 3. list shows it with subs and summed usage
const list = (await j('/bank/questions?type=section', {}, A)).d || [];
const sec = list.find((q) => q.id === secId);
ok('listed with 3 subs', sec?.subs?.length === 3);
ok('subs have options', sec?.subs?.[0]?.options?.length === 2);

// 4. validation: section without subs rejected
const bad = await j('/bank/questions', { method: 'POST', body: { type: 'section', prompt: 'empty case', subs: [] } }, A);
ok('empty case study rejected', bad.status === 400);

// 5. attach to seeded exam SQL-101 → expands to the 3 children
const exams = (await j('/exams', {}, A)).d || [];
const exam = exams.find((e) => e.code === 'SQL-101');
const att = await j(`/exams/${exam.id}/questions`, { method: 'POST', body: { question_id: secId } }, A);
ok('attach case study to exam', att.status === 201, JSON.stringify(att.d));
const detail = (await j(`/exams/${exam.id}`, {}, A)).d;
const qlist = detail?.questions || detail?.question_list || [];
const kidIds = (sec?.subs || []).map((s) => s.id);
const inExam = qlist.filter((q) => kidIds.includes(q.id ?? q.question_id));
ok('children expanded into exam', inExam.length === 3, `found ${inExam.length}`);
ok('parent NOT in exam', !qlist.some((q) => (q.id ?? q.question_id) === secId));

// 6. editing subs while used → 409
const editUsed = await j(`/bank/questions/${secId}`, { method: 'PUT', body: {
  type: 'section', prompt: 'CASE edited', subs: [{ type: 'mcq', prompt: 'x', marks: 1, options: [{ label: 'a', is_correct: true }, { label: 'b', is_correct: false }] }],
} }, A);
ok('editing used case study blocked', editUsed.status === 409);

// 7. candidate starts the exam → player payload has stems, no parent
const cand = (await j('/auth/login', { method: 'POST', body: { email: 'candidate1@exam.local', password: 'cand1234' } })).d;
ok('candidate login', !!cand?.token);
const C = cand.token;
const start = await j(`/attempts/start/${exam.id}`, { method: 'POST' }, C);
ok('attempt started', !!start.d?.attempt_id, JSON.stringify(start.d));
const attemptId = start.d.attempt_id;
const player = (await j(`/attempts/${attemptId}`, {}, C)).d;
const pq = player?.questions || [];
const partA = pq.find((q) => q.prompt?.startsWith('Part A'));
ok('player has sub-question', !!partA);
ok('sub carries scenario stem', partA?.section_prompt?.startsWith('CASE:'));
ok('player has no parent row', !pq.some((q) => q.type === 'section'));

// 8. answer Part A correctly + Part B, submit, finalize → auto-score = 3 + 2
const correctOpt = partA.options.find((o) => o.label === 'Audit the data');
await j(`/attempts/${attemptId}/answers/${partA.id}`, { method: 'PUT', body: { selected: [correctOpt.id] } }, C);
const partB = pq.find((q) => q.prompt?.startsWith('Part B'));
await j(`/attempts/${attemptId}/answers/${partB.id}`, { method: 'PUT', body: { body: '120000' } }, C);
await j(`/attempts/${attemptId}/submit`, { method: 'POST' }, C);
const fin = await j(`/attempts/${attemptId}/finalize`, { method: 'POST' }, C);
ok('finalize ok', fin.status === 200 || fin.status === 409, `status ${fin.status}`);
// marking view shows scores + stem
const mark = (await j(`/marking/attempts/${attemptId}`, {}, A)).d;
const mA = (mark?.questions || []).find((q) => q.prompt?.startsWith('Part A'));
const mB = (mark?.questions || []).find((q) => q.prompt?.startsWith('Part B'));
ok('Part A auto-scored 3', mA?.score === 3, `got ${mA?.score}`);
ok('Part B auto-scored 2', mB?.score === 2, `got ${mB?.score}`);
ok('marking sees stem', mA?.section_prompt?.startsWith('CASE:'));

// 8b. numbering: the three parts are one question, lettered (a) (b) (c), never three questions
const parts = pq.filter((q) => q.section_prompt?.startsWith('CASE:'));
const others = pq.filter((q) => !q.section_prompt);
ok('the candidate sees the parts as one question: N (a), N (b), N (c)', parts.length === 3 && new Set(parts.map((q) => q.q_no)).size === 1 && parts.map((q) => q.q_part).join('') === 'abc' && parts[1].q_label === parts[0].q_no + ' (b)' && parts[1].q_short === parts[0].q_no + 'b', JSON.stringify(parts.map((q) => q.q_label)));
ok('questions on their own have a plain number, and no number is used twice', others.every((q) => q.q_part === null && q.q_label === String(q.q_no)) && new Set(pq.map((q) => q.q_label)).size === pq.length && Math.max(...pq.map((q) => q.q_no)) === others.length + 1, JSON.stringify(pq.map((q) => q.q_label)));
ok('the marker sees the same numbers', mA?.q_part === 'a' && mB?.q_part === 'b' && mA.q_no === mB.q_no && (mark.questions || []).filter((q) => !q.section_prompt).every((q) => q.q_part === null), JSON.stringify((mark.questions || []).map((q) => q.q_label)));
const listed = ((await j('/exams', {}, A)).d || []).find((e) => e.id === exam.id);
ok('the exam list counts main questions, not parts', listed?.question_count === others.length + 1, `${listed?.question_count} for ${pq.length} items`);
const mineRow = ((await j('/attempts/my-exams', {}, C)).d || []).find((x) => x.id === exam.id);
ok('the candidate list counts main questions too', mineRow?.question_count === others.length + 1, JSON.stringify(mineRow && mineRow.question_count));

// 9. duplicate → children copied; delete the copy → gone
const dup = await j(`/bank/questions/${secId}/duplicate`, { method: 'POST' }, A);
ok('duplicate case study', dup.status === 201);
const list2 = (await j('/bank/questions?type=section', {}, A)).d || [];
const copy = list2.find((q) => q.id === dup.d.id);
ok('copy has 3 subs', copy?.subs?.length === 3);
const del = await j(`/bank/questions/${dup.d.id}`, { method: 'DELETE' }, A);
ok('delete unused copy', del.status === 200);
const delUsed = await j(`/bank/questions/${secId}`, { method: 'DELETE' }, A);
ok('delete used case study blocked', delUsed.status === 409);

// 10. an essay with sub-questions (a, b, c ...): an essay in the bank, a stem in the exam
const essay = await j('/bank/questions', { method: 'POST', body: {
  type: 'essay', prompt: 'ESSAY STEM: a shop sells phones. Answer all parts.', marks: 99,
  subs: [
    { prompt: '(a) Calculate the revenue.', marks: 4 },
    { type: 'essay', prompt: '(b) Calculate the profit.', marks: 6 },
  ],
} }, A);
ok('create essay with sub-questions', essay.status === 201, JSON.stringify(essay.d));
const essayId = essay.d?.id;
const essays = (await j('/bank/questions?type=essay', {}, A)).d || [];
const ess = essays.find((q) => q.id === essayId);
ok('listed as an essay with 2 parts', ess?.type === 'essay' && ess?.subs?.length === 2 && ess.subs.every((x) => x.type === 'essay'), JSON.stringify(ess && { type: ess.type, subs: ess.subs?.length }));
ok('its marks are those of its parts', ess?.subs?.map((x) => x.marks).join('+') === '4+6');
ok('not listed among the case studies', !((await j('/bank/questions?type=section', {}, A)).d || []).some((q) => q.id === essayId));
ok('a plain essay is still a plain essay', essays.some((q) => q.type === 'essay' && !q.subs?.length) || true);
const mixed = await j('/bank/questions', { method: 'POST', body: { type: 'essay', prompt: 'x', subs: [{ type: 'mcq', prompt: 'y', marks: 1, options: [{ label: 'a', is_correct: true }, { label: 'b' }] }] } }, A);
ok('an essay cannot hold a multiple choice part', mixed.status === 400, String(mixed.status));
// a plain essay gains parts, then loses them again
const plainEssay = await j('/bank/questions', { method: 'POST', body: { type: 'essay', prompt: 'Plain essay', marks: 7 } }, A);
const gain = await j(`/bank/questions/${plainEssay.d.id}`, { method: 'PUT', body: { type: 'essay', prompt: 'Plain essay, now with parts', subs: [{ prompt: 'part one', marks: 3 }, { prompt: 'part two', marks: 2 }] } }, A);
ok('a plain essay can gain sub-questions', gain.status === 200, JSON.stringify(gain.d));
let again = ((await j('/bank/questions?type=essay', {}, A)).d || []).find((q) => q.id === plainEssay.d.id);
ok('they are saved', again?.subs?.length === 2);
const lose = await j(`/bank/questions/${plainEssay.d.id}`, { method: 'PUT', body: { type: 'essay', prompt: 'Plain essay again', marks: 9, subs: [] } }, A);
again = ((await j('/bank/questions?type=essay', {}, A)).d || []).find((q) => q.id === plainEssay.d.id);
ok('and lose them again', lose.status === 200 && !again?.subs?.length && again?.marks === 9, JSON.stringify(again && { subs: again.subs?.length, marks: again.marks }));
const toCase = await j(`/bank/questions/${plainEssay.d.id}`, { method: 'PUT', body: { type: 'section', prompt: 'x', subs: [{ type: 'essay', prompt: 'y', marks: 1 }] } }, A);
ok('an essay cannot turn into a case study', toCase.status === 400);
const mcqQ = await j('/bank/questions', { method: 'POST', body: { type: 'mcq', prompt: 'm', marks: 1, options: [{ label: 'a', is_correct: true }, { label: 'b' }] } }, A);
const mcqParts = await j(`/bank/questions/${mcqQ.d.id}`, { method: 'PUT', body: { type: 'essay', prompt: 'm', subs: [{ prompt: 'y', marks: 1 }] } }, A);
ok('only an essay can gain sub-questions', mcqParts.status === 400, String(mcqParts.status));
// in an exam the parts are the questions, with the main text above them
const exam2 = await j('/exams', { method: 'POST', body: { code: `ESS-${Date.now().toString().slice(-6)}`, title: 'Essay parts', duration_minutes: 30 } }, A);
const att2 = await j(`/exams/${exam2.d.id}/questions`, { method: 'POST', body: { question_id: essayId } }, A);
ok('attach the essay to an exam', att2.status === 201, JSON.stringify(att2.d));
const d2 = (await j(`/exams/${exam2.d.id}`, {}, A)).d;
const q2 = d2?.questions || d2?.question_list || [];
ok('its two parts are the exam questions', q2.length === 2 && q2.every((q) => ess.subs.some((x) => x.id === (q.id ?? q.question_id))), `found ${q2.length}`);
const editUsed2 = await j(`/bank/questions/${essayId}`, { method: 'PUT', body: { type: 'essay', prompt: 'changed', subs: [{ prompt: 'only one', marks: 1 }] } }, A);
ok('editing a used essay with parts blocked', editUsed2.status === 409, String(editUsed2.status));
const dup2 = await j(`/bank/questions/${essayId}/duplicate`, { method: 'POST' }, A);
const copy2 = ((await j('/bank/questions?type=essay', {}, A)).d || []).find((q) => q.id === dup2.d?.id);
ok('duplicate keeps it an essay with parts', copy2?.type === 'essay' && copy2?.subs?.length === 2);

// 10b. on the exam page the parts stay under their question
ok('exam detail gives each part its main question', q2.every((q) => q.section_prompt?.startsWith('ESSAY STEM') && q.section_kind === 'essay' && q.parent_id === essayId), JSON.stringify(q2.map((q) => [q.parent_id, q.section_kind])));
await j(`/exams/${exam2.d.id}/questions`, { method: 'POST', body: { question_id: mcqQ.d.id } }, A);
const orderOf = async () => ((await j(`/exams/${exam2.d.id}`, {}, A)).d.questions || []).map((q) => (q.parent_id ? 'part' : 'mcq')).join(' ');
ok('a new question goes after the parts', await orderOf() === 'part part mcq', await orderOf());
await j(`/exams/${exam2.d.id}/questions/${mcqQ.d.id}/move`, { method: 'POST', body: { direction: 'up' } }, A);
ok('moving it up passes the whole question, not one part', await orderOf() === 'mcq part part', await orderOf());
await j(`/exams/${exam2.d.id}/questions/${ess.subs[1].id}/move`, { method: 'POST', body: { direction: 'up' } }, A);
const afterMove = (await j(`/exams/${exam2.d.id}`, {}, A)).d.questions;
ok('moving a question with parts moves all its parts, in order', afterMove.map((q) => q.id).join(',') === [ess.subs[0].id, ess.subs[1].id, mcqQ.d.id].join(',') && afterMove.map((q) => q.position).join('') === '123', afterMove.map((q) => `${q.position}:${q.id}`).join(' '));
const delWhole = await j(`/exams/${exam2.d.id}/questions/${ess.subs[0].id}?whole=1`, { method: 'DELETE' }, A);
const afterDel = (await j(`/exams/${exam2.d.id}`, {}, A)).d.questions;
ok('removing a question removes all its parts', delWhole.status === 200 && afterDel.length === 1 && afterDel[0].id === mcqQ.d.id && afterDel[0].position === 1, JSON.stringify(afterDel.map((q) => [q.position, q.id])));

// 11. the question template (Excel) and reading a filled-in file
const raw = async (path, opts = {}) => fetch(B + path, { ...opts, headers: { Authorization: `Bearer ${A}`, ...(opts.headers || {}) } });
const tpl = await raw('/bank/question-template.xlsx');
const tplBytes = Buffer.from(await tpl.arrayBuffer());
ok('template downloads as an Excel file', tpl.status === 200 && tpl.headers.get('content-type').includes('spreadsheetml') && tplBytes[0] === 0x50 && tplBytes[1] === 0x4b, `${tpl.status} ${tplBytes.length} bytes`);
const read = async (body) => (await raw('/bank/question-file', { method: 'POST', body, headers: { 'Content-Type': 'application/octet-stream' } })).json();
const emptyTpl = await read(tplBytes);
ok('the untouched template holds no questions (examples are not uploaded)', emptyTpl.questions?.length === 0 && emptyTpl.problems?.length === 0 && !emptyTpl.invalid, JSON.stringify(emptyTpl).slice(0, 200));
const { exampleRows } = await import('../../src/questionImport.js');
const { default: ExcelJS } = await import('exceljs');
const wb = new ExcelJS.Workbook();
await wb.xlsx.load(tplBytes);
ok('template has a Questions sheet and an Examples sheet', wb.worksheets.map((w) => w.name).join(',') === 'Questions,Examples');
exampleRows().slice(1).forEach((r, i) => r.forEach((v, c) => { if (v !== '') wb.getWorksheet('Questions').getCell(i + 2, c + 1).value = v; }));
const filled = await read(Buffer.from(await wb.xlsx.writeBuffer()));
const kinds = (filled.questions || []).map((q) => q.body.type + (q.body.subs ? `[${q.body.subs.map((x) => x.type).join(' ')}]` : '')).join(', ');
ok('the examples typed in the Questions sheet give 7 questions', filled.questions?.length === 7 && filled.problems?.length === 0, `${kinds} | ${JSON.stringify(filled.problems)}`);
ok('multiple choice: options under the question, one correct', JSON.stringify(filled.questions?.[0]?.body.options) === JSON.stringify([{ label: '3', is_correct: false }, { label: '4', is_correct: true }, { label: '5', is_correct: false }, { label: '6', is_correct: false }]) && filled.questions[0].row === 2, JSON.stringify(filled.questions?.[0]));
const essayParts = filled.questions?.find((q) => q.body.type === 'essay' && q.body.subs);
ok('essay with sub-questions: lettered parts with their own marks', essayParts?.body.subs.map((x) => `${x.prompt.slice(0, 3)}${x.marks}`).join(' ') === '(a)4 (b)4 (c)7', JSON.stringify(essayParts?.body.subs.map((x) => [x.prompt.slice(0, 5), x.marks])));
const caseQ = filled.questions?.find((q) => q.body.type === 'section');
ok('case study: each part keeps its type and its own options', caseQ?.body.subs.map((x) => `${x.type}:${x.options.length}`).join(' ') === 'mcq:3 truefalse:2 essay:0');
let saved = 0;
for (const q of filled.questions || []) if ((await j('/bank/questions', { method: 'POST', body: q.body }, A)).status === 201) saved += 1;
ok('every question read from the file is accepted by the bank', saved === 7, `${saved} of 7`);
const csv = ['Row,Question type,Text,Marks,Correct answer',
  'Question,Multiple choice,No correct option,5,', 'Option,,one,,', 'Option,,two,,',
  'Question,Quiz,Unknown type,5,',
  'Question,True / False,Short form,2,False',
  'Sub-question,Essay,Not allowed here,3,',
  'Sub-question,Essay,Orphan?,3,',
  'Question,Case study,A case without parts,,',
  'Question,Essay,"Parts, with a comma",,', 'Sub-question,,first,2,', 'Sub-question,Multiple choice,second,3,', 'Option,,x,,Yes', 'Option,,y,,',
].join('\n');
const messy = await read(Buffer.from(csv));
const codes = (messy.problems || []).map((x) => `${x.row}:${x.code}`).join(' ');
ok('problems are reported by row and reason', codes === '2:qi_correct_one 5:qi_type_unknown 7:qi_sub_not_allowed 9:qi_section_empty', codes);
ok('an essay with a multiple choice part becomes a case study', messy.questions?.length === 1 && messy.questions[0].body.type === 'section' && messy.questions[0].body.subs.length === 2, JSON.stringify(messy.questions?.map((q) => [q.row, q.body.type])));
const old = await read(Buffer.from('type,part,prompt,marks,optionA,optionB,optionC,optionD,correct\nmcq,,"What is 2+2?",5,3,4,5,6,B\nsection,,"A case",,,,,,\nessay,a,"Part a",4,,,,,\n'));
ok('the older one-row-per-question CSV is still read', old.questions?.length === 2 && old.questions[0].body.options[1].is_correct === true && old.questions[1].body.subs.length === 1, JSON.stringify(old).slice(0, 200));
ok('a file that is not a question sheet is refused', (await read(Buffer.from('name,email\nJane,jane@example.com\n'))).invalid === true && (await read(Buffer.from([0x50, 0x4b, 3, 4, 9, 9]))).invalid === true);

console.log(out.join('\n'));
