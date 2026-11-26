// e2e: the AI assistant of live interviews. The parts that do not need a real
// AI answer: cleaning what speech-to-text returns, reading the AI's JSON, the
// PDF, the setting per interview, the audio-clip
// gate, the question being asked, the assistant's state, the end of the room,
// the report endpoints and their permissions.
import { cleanSpeech, wordCount, turnsOf, scriptOf, shapeLive, shapeReport, parseAiJson, clock } from '../../src/interviews/assistText.js';
import { interviewReportPdf } from '../../src/interviews/reportPdf.js';

const B = (process.env.API_URL || 'http://localhost:4330') + '/api';
let out = [];
let flushed = false;
const flush = () => { if (!flushed) { flushed = true; console.log(out.join('\n')); } };
process.on('exit', flush);
const ok = (n, c, x = '') => { out.push(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); if (!c) process.exitCode = 1; };
const j = async (path, opts = {}, token) => {
  const r = await fetch(B + path, {
    ...opts,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(opts.headers || {}) },
    body: opts.raw ?? (opts.body ? JSON.stringify(opts.body) : undefined),
  });
  let d = null; const ct = r.headers.get('content-type') || '';
  if (ct.includes('json')) { try { d = await r.json(); } catch {} } else d = Buffer.from(await r.arrayBuffer());
  return { status: r.status, d, ct };
};
const login = async (email, password) => (await j('/auth/login', { method: 'POST', body: { email, password } })).d;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------- 1. what speech-to-text returns ----------------
ok('a spoken sentence is kept', cleanSpeech('  I close the books   in five days. ') === 'I close the books in five days.');
ok('silence that came back as a stock phrase is dropped', ['Thank you.', 'Thanks for watching!', 'you', '...', '[BLANK_AUDIO]', "Sous-titres réalisés par la communauté d'Amara.org", 'Bye.', ''].every((x) => cleanSpeech(x) === ''), ['Thank you.', 'Thanks for watching!', 'you', '...', '[BLANK_AUDIO]', 'Bye.'].map((x) => `${x}=>${cleanSpeech(x)}`).join(' | '));
ok('a real answer that starts with thanks is kept', cleanSpeech('Thank you for the question, I would start with the bank reconciliations.') !== '');
ok('the same word over and over is noise', cleanSpeech('la la la la la la la la la la la la la') === '');
ok('words are counted', wordCount('one two  three') === 3 && wordCount('') === 0);
ok('the clock reads mm:ss then h:mm:ss', clock(65_000) === '01:05' && clock(3_725_000) === '1:02:05');
const t0 = Date.parse('2026-01-01T10:00:00Z');
const rows = [
  { id: 1, role: 'interviewer', speaker: 'Ann', question_id: 7, body: 'Tell us about budgets.', spoken_at: new Date(t0), duration_ms: 3000 },
  { id: 2, role: 'candidate', speaker: 'Bo', question_id: 7, body: 'I prepare the budget', spoken_at: new Date(t0 + 5000), duration_ms: 8000 },
  { id: 3, role: 'candidate', speaker: 'Bo', question_id: 7, body: 'and I follow the variances.', spoken_at: new Date(t0 + 14000), duration_ms: 6000 },
  { id: 4, role: 'interviewer', speaker: 'Ann', question_id: null, body: 'Thank you.', spoken_at: new Date(t0 + 60000), duration_ms: 1000 },
];
const turns = turnsOf(rows);
ok('clips of one speaker read as one turn', turns.length === 3 && turns[1].body === 'I prepare the budget and I follow the variances.' && turns[1].role === 'candidate', JSON.stringify(turns.map((t) => t.body)));
const script = scriptOf(rows);
ok('the script names who speaks and when', /^\[00:00\] INTERVIEWER \(Ann\): Tell us/.test(script) && /\[00:05\] CANDIDATE: I prepare/.test(script), script);
ok('a long script keeps its end and says what was cut', (() => { const s = scriptOf(rows, { maxChars: 60 }); return s.startsWith('[... the earlier part') && s.endsWith('Thank you.'); })());
const comps = [{ id: 11, name: 'Budgeting', weight: 60 }, { id: 12, name: 'Leadership', weight: 40 }];
const live = shapeLive(parseAiJson('noise {"now":"Explains budgets","strong_points":["a","b","c","d","e"],"gaps":"one gap","follow_ups":["q1","q2","q3","q4"],"scores":{"11":{"score":4.4,"evidence":"prepares the budget"},"12":{"score":null,"evidence":""},"99":{"score":5}}} trailing'), comps);
ok('live suggestions are read defensively', live.now === 'Explains budgets' && live.strong_points.length === 4 && live.gaps.length === 1 && live.follow_ups.length === 3 && live.scores[11].score === 4 && !live.scores[12] && !live.scores[99], JSON.stringify(live));
ok('a score out of range is clamped, a missing one is null', shapeLive({ scores: { 11: { score: 9 }, 12: { score: 0, evidence: 'nothing yet' } } }, comps).scores[11].score === 5 && shapeLive({ scores: { 12: { score: 0, evidence: 'nothing yet' } } }, comps).scores[12].score === null);
const rep = shapeReport({ summary: 'Good — overall.', scores: { 11: 4, 12: null }, competency_notes: { 11: 'note' }, strengths: ['s1'], concerns: 'c1', answers: [{ question: 'Q?', summary: 'A.', assessment: 'fine', competency_id: 11 }, { question: '', summary: 'x' }, { question: 'Q2', summary: 'A2', competency_id: 404 }], follow_up: ['f'], recommendation: 'hire', coverage: 'short' }, comps);
ok('the report is read defensively', rep.scores[11] === 4 && !(12 in rep.scores) && rep.concerns[0] === 'c1' && rep.answers.length === 2 && rep.answers[1].competency_id === null && rep.recommendation === null && rep.summary === 'Good, overall.', JSON.stringify(rep));
ok('unreadable AI text gives null', parseAiJson('no json here') === null);

// ---------------- 2. the PDF ----------------
const pdfBytes = (data) => new Promise((resolve, reject) => { const doc = interviewReportPdf(data); const parts = []; doc.on('data', (c) => parts.push(c)); doc.on('end', () => resolve(Buffer.concat(parts))); doc.on('error', reject); doc.end(); });
const bundle = {
  company: { name: 'Acme', logo: null }, candidate: { name: 'Bo Candidate', email: 'bo@example.com', candidate_no: 'C-1' },
  interview: { title: 'Finance interview', job_title: 'Finance Manager', department: 'Finance' },
  when: { scheduled_at: new Date(t0), started_at: new Date(t0), ended_at: new Date(t0 + 30 * 60000) }, interviewers: ['Ann'],
  scale: [5, 4, 3, 2, 1].map((v) => ({ value: v, label: `L${v}`, description: '' })), competencies: [...comps, { id: 13, name: 'Communication', weight: 0 }], show_weights: true,
  summary: { human: { score: 4, pct: 80, complete: false, rated: 2, of: 3 }, ai: { score: 3.5, pct: 70, complete: false, rated: 1, of: 3 }, reviewers: 1, per_competency: { 11: 4, 12: 4 } },
  ai: { report: { ...rep, summary: 'Emoji \u{1F600} and “quotes” must not break the PDF.' }, model: 'm', at: new Date(), error: null }, aiCard: null,
  scorecards: [{ reviewer_name: 'Ann', scores: { 11: 4, 12: 4 }, competency_notes: { 11: 'solid' }, strengths: 'clear', concerns: '', recommendation: 'yes', weighted: { score: 4 } }],
  transcript: turns,
};
const pdf1 = await pdfBytes(bundle);
ok('the report PDF is drawn', pdf1.slice(0, 5).toString() === '%PDF-' && pdf1.length > 3000, `${pdf1.length} bytes`);
const pdf2 = await pdfBytes({ ...bundle, transcript: null });
ok('without the transcript it is shorter', pdf2.slice(0, 5).toString() === '%PDF-' && pdf2.length < pdf1.length, `${pdf2.length} < ${pdf1.length}`);
const pdf3 = await pdfBytes({ ...bundle, ai: { report: null, error: 'Nothing was transcribed.' }, scorecards: [], summary: { human: { score: null }, ai: null, reviewers: 0, per_competency: {} }, transcript: null, competencies: comps });
ok('a report with no AI part and no scorecard still draws', pdf3.slice(0, 5).toString() === '%PDF-');
const longTurns = Array.from({ length: 220 }, (_, i) => ({ role: i % 2 ? 'candidate' : 'interviewer', speaker: 'Ann', body: 'A fairly long sentence about closing the books and reconciling the bank accounts. '.repeat(4), at: t0 + i * 20000 }));
const pagesOf = (buf) => (buf.toString('latin1').match(/\/Type \/Page[^s]/g) || []).length;
ok('a long transcript runs over many pages', pagesOf(await pdfBytes({ ...bundle, transcript: longTurns })) > pagesOf(pdf1) + 5, `${pagesOf(pdf1)} page(s) without it`);

// ---------------- 3. the API ----------------
const S = (await login('super@signhire.local', 'super123')).token;
const A = (await login('admin@exam.local', 'admin123')).token;
const AS = (await login('assessor@exam.local', 'assess123')).token;
const C1 = (await login('candidate1@exam.local', 'cand1234')).token;
const cid = (await j('/super/companies', {}, S)).d[0].id;
await j(`/super/companies/${cid}/interviews`, { method: 'POST', body: { enabled: true } }, S);
const c1 = (await j('/users', {}, A)).d.find((u) => u.email === 'candidate1@exam.local').id;

const iv = (await j('/interviews', { method: 'POST', body: { title: 'Assistant check', mode: 'live', attendance: 'anytime' } }, A)).d.id;
let full = (await j(`/interviews/${iv}`, {}, A)).d;
ok('a live interview has the assistant on by default', full.ai_assist === true && full.assist_language === '', JSON.stringify({ a: full.ai_assist, l: full.assist_language }));
ok('the language is saved', (await j(`/interviews/${iv}`, { method: 'PUT', body: { assist_language: 'fr' } }, A)).status === 200 && (await j(`/interviews/${iv}`, {}, A)).d.assist_language === 'fr');
ok('an unknown language means "detect it"', (await j(`/interviews/${iv}`, { method: 'PUT', body: { assist_language: 'xx' } }, A)).status === 200 && (await j(`/interviews/${iv}`, {}, A)).d.assist_language === '');
await j(`/interviews/${iv}/competencies`, { method: 'POST', body: { competencies: [{ name: 'Budgeting', weight: 60 }, { name: 'Leadership', weight: 40 }] } }, A);
await j(`/interviews/${iv}/questions`, { method: 'POST', body: { questions: [{ prompt: 'Tell us about budgets.' }, { prompt: 'How do you lead?' }] } }, A);
full = (await j(`/interviews/${iv}`, {}, A)).d;
const [q1, q2] = full.questions.map((q) => q.id);
const dup = (await j(`/interviews/${iv}/duplicate`, { method: 'POST' }, A)).d.id;
await j(`/interviews/${dup}`, { method: 'PUT', body: { ai_assist: false } }, A);
ok('the switch can be turned off (on the copy)', (await j(`/interviews/${dup}`, {}, A)).d.ai_assist === false && (await j(`/interviews/${iv}`, {}, A)).d.ai_assist === true);

// the switched-off copy: nobody is listened to
await j(`/interviews/${dup}/send`, { method: 'POST', body: { user_ids: [c1] } }, A);
const offInv = (await j(`/interviews/${dup}/invites`, {}, A)).d[0].id;
const offStaff = await j(`/interviews/invites/${offInv}/room/join`, { method: 'POST', body: {} }, A);
ok('assistant off: the interviewer is told so', offStaff.d.assist?.enabled === false && offStaff.d.assist.reason === 'off' && /switched off/.test(offStaff.d.assist.message), JSON.stringify(offStaff.d.assist));
const offCand = await j(`/interviews/my/${offInv}/room/join`, { method: 'POST', body: {} }, C1);
ok('assistant off: the candidate joins without it', offCand.d.assist?.enabled === false);
const clip = Buffer.alloc(2000, 7);
const offClip = await j(`/interviews/my/${offInv}/room/audio?peer_id=${offCand.d.peer_id}&ms=8000`, { method: 'POST', raw: clip, headers: { 'Content-Type': 'audio/webm' } }, C1);
ok('assistant off: a clip is refused and the browser told to stop', offClip.status === 200 && offClip.d.ok === false && offClip.d.off === true, JSON.stringify(offClip.d));
const offEnd = await j(`/interviews/invites/${offInv}/room/end`, { method: 'POST', body: {} }, A);
ok('assistant off: ending the room asks for no report', offEnd.d.status === 'submitted' && (await j(`/interviews/invites/${offInv}`, {}, A)).d.invite.ai_status === 'none');

// the interview with the assistant on
await j(`/interviews/${iv}/send`, { method: 'POST', body: { user_ids: [c1] } }, A);
const inv = (await j(`/interviews/${iv}/invites`, {}, A)).d[0].id;
const sj = await j(`/interviews/invites/${inv}/room/join`, { method: 'POST', body: {} }, A);
const enabled = sj.d.assist?.enabled === true;
ok('the interviewer learns whether the assistant listens', typeof sj.d.assist?.enabled === 'boolean' && (enabled || !!sj.d.assist.message), JSON.stringify(sj.d.assist));
ok("the candidate's own view of the interview says nothing about the assistant", !('ai_assist' in (await j(`/interviews/my/${inv}`, {}, C1)).d));
ok('the review page says why it is on or off', (await j(`/interviews/invites/${inv}`, {}, A)).d.assist?.enabled === enabled);

// before the interview has started (the candidate is not in yet), nothing is taken
const early = await j(`/interviews/invites/${inv}/room/audio?peer_id=${sj.d.peer_id}&ms=8000`, { method: 'POST', raw: clip, headers: { 'Content-Type': 'audio/webm' } }, A);
ok('no clip is taken before the candidate is in', enabled ? early.d.ok === false && early.d.reason === 'not_running' : early.d.off === true, JSON.stringify(early.d));
const cj = await j(`/interviews/my/${inv}/room/join`, { method: 'POST', body: {} }, C1);
ok('the candidate joins and learns the assistant listens', cj.status === 200 && cj.d.assist?.enabled === enabled && !!cj.d.room.started_at);

// the question being asked now
ok('an interviewer marks the question being asked', (await j(`/interviews/invites/${inv}/room/question`, { method: 'POST', body: { peer_id: sj.d.peer_id, question_id: q2 } }, A)).d.current_question_id === q2);
ok('everyone in the room sees it', (await j(`/interviews/invites/${inv}/room/poll`, { method: 'POST', body: { peer_id: sj.d.peer_id } }, A)).d.current_question_id === q2 && (await j(`/interviews/my/${inv}/room/poll`, { method: 'POST', body: { peer_id: cj.d.peer_id } }, C1)).d.current_question_id === q2);
ok('a question of another interview is refused', (await j(`/interviews/invites/${inv}/room/question`, { method: 'POST', body: { peer_id: sj.d.peer_id, question_id: 99999999 } }, A)).status === 404);
ok('someone who is not in the room cannot set it', (await j(`/interviews/invites/${inv}/room/question`, { method: 'POST', body: { peer_id: 'nope', question_id: q1 } }, A)).status === 403);
ok('the candidate has no such control', (await j(`/interviews/my/${inv}/room/question`, { method: 'POST', body: { peer_id: cj.d.peer_id, question_id: q1 } }, C1)).status === 404);
ok('it can be cleared', (await j(`/interviews/invites/${inv}/room/question`, { method: 'POST', body: { peer_id: sj.d.peer_id, question_id: null } }, A)).d.current_question_id === null && (await j(`/interviews/invites/${inv}/room`, {}, A)).d.current_question_id === null);

// audio clips
const audio = (who, token, peer, body, type = 'audio/webm', ms = 8000) => j(`/interviews/${who}/${inv}/room/audio?peer_id=${peer}&ms=${ms}`, { method: 'POST', raw: body, headers: { 'Content-Type': type } }, token);
if (enabled) {
  ok('a clip from someone who is not in the room is refused', (await audio('my', C1, 'nope', clip)).status === 403);
  ok("the candidate cannot post as an interviewer's peer", (await audio('my', C1, sj.d.peer_id, clip)).status === 403);
  ok('only audio is accepted', (await audio('my', C1, cj.d.peer_id, clip, 'application/pdf')).status === 415);
  ok('an empty clip is refused', (await audio('my', C1, cj.d.peer_id, Buffer.alloc(10))).status === 400);
  const a1 = await audio('my', C1, cj.d.peer_id, clip);
  ok('a clip is accepted and transcribed in the background', a1.status === 202 && a1.d.ok === true, JSON.stringify(a1.d));
  ok('clips cannot be fired in a burst', (await audio('my', C1, cj.d.peer_id, clip)).status === 429);
  ok('the interviewer speaks too', (await audio('invites', A, sj.d.peer_id, clip)).status === 202);
} else {
  ok('AI not available here: clips are refused and the browser told to stop', (await audio('my', C1, cj.d.peer_id, clip)).d.off === true);
  out.push('SKIP clip checks that need AI on this server');
}
ok('an assessor who is not on the panel cannot send clips or read the assistant', (await audio('invites', AS, sj.d.peer_id, clip)).status === 403 && (await j(`/interviews/invites/${inv}/assist`, {}, AS)).status === 403);
ok('nor can the candidate read the assistant', (await j(`/interviews/invites/${inv}/assist`, {}, C1)).status === 403);

// what the interviewer's screen polls
await sleep(1500);
const st = await j(`/interviews/invites/${inv}/assist?after=0`, {}, A);
ok('the assistant state for the interviewer', st.status === 200 && st.d.enabled === enabled && Array.isArray(st.d.transcript) && typeof st.d.thinking === 'boolean' && typeof st.d.hearing === 'boolean' && 'live' in st.d && st.d.current_question_id === null, JSON.stringify(st.d).slice(0, 220));
ok('a clip that is not speech leaves no line in the transcript', st.d.transcript.length === 0, JSON.stringify(st.d.transcript));

// the report cannot be asked for while the interview runs
ok('no report while the interview is running', (await j(`/interviews/invites/${inv}/live-report`, { method: 'POST', body: {} }, A)).status === 400);

// the end: the report is attempted, and with nothing said there is none
const en = await j(`/interviews/invites/${inv}/room/end`, { method: 'POST', body: {} }, A);
ok('the interviewer ends the room', en.status === 200 && en.d.status === 'submitted');
let after = null;
for (let i = 0; i < 40; i++) { after = (await j(`/interviews/invites/${inv}`, {}, A)).d; if (after.invite.ai_status !== 'pending') break; await sleep(1500); }
ok('with nothing said there is no report, and the page says why', after.assist.report === null && after.assist.segments === 0 && (enabled ? after.invite.ai_status === 'skipped' && /Nothing was transcribed/.test(after.assist.error || '') : after.invite.ai_status === 'none'), JSON.stringify({ s: after.invite.ai_status, e: after.assist.error }));
ok('the transcript endpoint answers', (await j(`/interviews/invites/${inv}/transcript`, {}, A)).d.turns.length === 0);

// a scorecard, then the PDF
const compIds = full.competencies.map((c) => c.id);
ok('the interviewer saves a scorecard', (await j(`/interviews/invites/${inv}/scorecard`, { method: 'POST', body: { scores: { [compIds[0]]: 4, [compIds[1]]: 3 }, competency_notes: { [compIds[0]]: 'Clear on budgets.' }, strengths: 'Structured.', recommendation: 'yes' } }, A)).status === 200);
const pdf = await j(`/interviews/invites/${inv}/report.pdf`, {}, A);
ok('the report downloads as a PDF', pdf.status === 200 && /application\/pdf/.test(pdf.ct) && pdf.d.slice(0, 5).toString() === '%PDF-' && pdf.d.length > 2500, `${pdf.status} ${pdf.ct} ${pdf.d.length}`);
ok('and without the transcript', (await j(`/interviews/invites/${inv}/report.pdf?transcript=0`, {}, A)).d.slice(0, 5).toString() === '%PDF-');
ok('the candidate cannot download it', (await j(`/interviews/invites/${inv}/report.pdf`, {}, C1)).status === 403);
const rerun = await j(`/interviews/invites/${inv}/live-report`, { method: 'POST', body: {} }, A);
ok('the report can be asked for again once the interview ended', enabled ? rerun.status === 200 && rerun.d.ai_status === 'pending' : [403, 503].includes(rerun.status), JSON.stringify(rerun.d));
if (enabled) { for (let i = 0; i < 40; i++) { after = (await j(`/interviews/invites/${inv}`, {}, A)).d; if (after.invite.ai_status !== 'pending') break; await sleep(1500); } ok('and again there is nothing to report', after.invite.ai_status === 'skipped', JSON.stringify({ s: after.invite.ai_status, e: after.assist.error })); }

// a self-recorded interview has no such report
const ai = (await j('/interviews', { method: 'POST', body: { title: 'Self recorded', mode: 'ai' } }, A)).d.id;
await j(`/interviews/${ai}/competencies`, { method: 'POST', body: { name: 'Fit', weight: 100 } }, A);
await j(`/interviews/${ai}/questions`, { method: 'POST', body: { prompt: 'Why this job?' } }, A);
await j(`/interviews/${ai}/send`, { method: 'POST', body: { user_ids: [c1] } }, A);
const aiInv = (await j(`/interviews/${ai}/invites`, {}, A)).d[0].id;
ok('a self-recorded interview has no live report or PDF', (await j(`/interviews/invites/${aiInv}/report.pdf`, {}, A)).status === 400 && (await j(`/interviews/invites/${aiInv}`, {}, A)).d.assist === null);

for (const id of [iv, dup, ai]) await j(`/interviews/${id}`, { method: 'DELETE' }, A);
flush();
process.exit(process.exitCode || 0);
