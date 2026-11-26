// e2e: live messages from staff to candidates sitting an exam or an interview
// (broadcast + single, delivery on the heartbeat, OK / auto-dismiss receipts,
// late starters, wall state, review record, validation, permissions)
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
// candidate2 still has the temporary password: set a real one so the account can sit an exam
const c2first = await login('candidate2@exam.local', 'Temp-Pass1');
let C2 = c2first?.token;
if (c2first?.must_change_password || c2first?.user?.must_change_password) {
  const ch = await j('/auth/change-password', { method: 'POST', body: { current_password: 'Temp-Pass1', new_password: 'Cand2-Pass-1' } }, C2);
  C2 = ch.d?.token || C2;
}
if (!C2) C2 = (await login('candidate2@exam.local', 'Cand2-Pass-1'))?.token;
ok('second candidate can sign in', !!C2);

// ================= Exams =================
const exams = (await j('/exams', {}, A)).d;
const inf = exams.find((e) => e.code === 'INF-201') || exams[0];

// sent BEFORE anyone sits: only the include_late one may reach a later starter
const preLate = await j('/marking/live/message', { method: 'POST', body: { exam_id: inf.id, body: 'Question 3 has a typo: read "net" as "gross"', include_late: true } }, A);
ok('broadcast with include_late accepted (nobody sitting yet)', preLate.status === 201 && preLate.d.recipients === 0, JSON.stringify(preLate.d));
const preNow = await j('/marking/live/message', { method: 'POST', body: { exam_id: inf.id, body: 'Only for those sitting now' } }, A);
ok('plain broadcast accepted (nobody sitting yet)', preNow.status === 201 && preNow.d.recipients === 0);

const start = await j(`/attempts/start/${inf.id}`, { method: 'POST' }, C2);
ok('candidate sits the exam', !!start.d?.attempt_id, JSON.stringify(start.d));
const aid = start.d.attempt_id;
let hb = await j(`/attempts/${aid}/frames`, { method: 'POST', body: {} }, C2);
ok('later starter gets only the include_late broadcast', hb.status === 200 && hb.d.messages?.length === 1 && hb.d.messages[0].body.startsWith('Question 3 has a typo'), JSON.stringify(hb.d?.messages));
await j(`/attempts/${aid}/messages/${preLate.d.id}/ack`, { method: 'POST', body: { ok: true } }, C2);

// broadcast to everyone sitting
const bc = await j('/marking/live/message', { method: 'POST', body: { exam_id: inf.id, body: '10 minutes left' } }, A);
ok('admin messages everyone sitting the exam', bc.status === 201 && bc.d.recipients === 1, JSON.stringify(bc.d));
let wall = (await j('/marking/live', {}, A)).d.find((r) => r.id === aid);
ok('wall shows the message as sent (not yet shown)', wall?.last_message?.body === '10 minutes left' && wall.last_message.state === 'sent' && wall.exam_id === inf.id, JSON.stringify(wall?.last_message));
hb = await j(`/attempts/${aid}/frames`, { method: 'POST', body: {} }, C2);
ok('heartbeat delivers the message once', hb.status === 200 && hb.d.messages?.length === 1 && hb.d.messages[0].body === '10 minutes left' && hb.d.messages[0].from === 'Alice Admin', JSON.stringify(hb.d.messages));
hb = await j(`/attempts/${aid}/frames`, { method: 'POST', body: {} }, C2);
ok('next heartbeat carries nothing new', hb.d.messages?.length === 0);
wall = (await j('/marking/live', {}, A)).d.find((r) => r.id === aid);
ok('wall shows it as shown', wall?.last_message?.state === 'shown', JSON.stringify(wall?.last_message));
const mid = bc.d.id;
ok('candidate presses OK', (await j(`/attempts/${aid}/messages/${mid}/ack`, { method: 'POST', body: { ok: true } }, C2)).status === 200);
wall = (await j('/marking/live', {}, A)).d.find((r) => r.id === aid);
ok('wall shows OK pressed', wall?.last_message?.state === 'ok');

// single candidate, auto-dismissed
const one = await j(`/marking/live/${aid}/message`, { method: 'POST', body: { body: 'Please keep your face in view' } }, A);
ok('admin messages one candidate', one.status === 201 && one.d.recipients === 1);
hb = await j(`/attempts/${aid}/frames`, { method: 'POST', body: {} }, C2);
ok('single message delivered', hb.d.messages?.length === 1 && hb.d.messages[0].id === one.d.id);
ok('candidate lets it close by itself', (await j(`/attempts/${aid}/messages/${one.d.id}/ack`, { method: 'POST', body: { ok: false } }, C2)).status === 200);
wall = (await j('/marking/live', {}, A)).d.find((r) => r.id === aid);
ok('wall shows dismissed', wall?.last_message?.state === 'dismissed', JSON.stringify(wall?.last_message));

// sent list with counts
const sent = (await j(`/marking/live/messages?exam_id=${inf.id}`, {}, A)).d;
const s0 = sent.find((m) => m.id === mid);
ok('sent list carries receipt counts', Array.isArray(sent) && s0 && s0.to_all === true && s0.recipients === 1 && s0.shown === 1 && s0.ok === 1, JSON.stringify(s0));

// candidate history + reviewer record
const hist = (await j(`/attempts/${aid}/messages`, {}, C2)).d;
ok('candidate history lists the delivered messages with states', hist.length === 3 && hist.map((m) => m.state).join(',') === 'ok,ok,dismissed' && !hist.some((m) => m.body === 'Only for those sitting now'), JSON.stringify(hist.map((m) => [m.body, m.state])));
const rec = (await j(`/marking/attempts/${aid}`, {}, A)).d;
ok('marking view records the messages', rec.messages?.length === 3 && rec.messages.some((m) => m.body === '10 minutes left' && m.state === 'ok'), JSON.stringify(rec.messages?.map((m) => m.state)));

// validation + permissions
ok('empty body rejected', (await j('/marking/live/message', { method: 'POST', body: { exam_id: inf.id, body: '   ' } }, A)).status === 400);
ok('another user cannot ack the candidate message', (await j(`/attempts/${aid}/messages/${mid}/ack`, { method: 'POST', body: { ok: true } }, C1)).status >= 400);
ok('unknown message ack -> 404', (await j(`/attempts/${aid}/messages/999999/ack`, { method: 'POST', body: { ok: true } }, C2)).status === 404);
const asMsg = await j(`/marking/live/${aid}/message`, { method: 'POST', body: { body: 'From the assessor' } }, AS);
ok('assessor can message (or is scoped out with 404)', asMsg.status === 201 || asMsg.status === 404, `status ${asMsg.status}`);
ok('candidate cannot use the staff endpoint', (await j(`/marking/live/${aid}/message`, { method: 'POST', body: { body: 'x' } }, C2)).status === 403);

// ================= Interviews =================
const companies = (await j('/super/companies', {}, S)).d;
await j(`/super/companies/${companies[0].id}/interviews`, { method: 'POST', body: { enabled: true } }, S);
const iv = (await j('/interviews', { method: 'POST', body: { title: 'Live message check', job_title: 'Team Lead', answer_type: 'text' } }, A)).d;
const comps = (await j(`/interviews/${iv.id}/competencies`, { method: 'POST', body: { competencies: [{ name: 'Leadership', weight: 100 }] } }, A)).d.ids;
await j(`/interviews/${iv.id}/questions`, { method: 'POST', body: { questions: [{ prompt: 'Q1', competency_id: comps[0] }] } }, A);
await j(`/interviews/${iv.id}`, { method: 'PUT', body: { status: 'open' } }, A);
const cand = (await j(`/interviews/${iv.id}/audience`, {}, A)).d.find((u) => u.email === 'candidate1@exam.local').id;
await j(`/interviews/${iv.id}/send`, { method: 'POST', body: { user_ids: [cand] } }, A);
const inviteId = (await j(`/interviews/${iv.id}/invites`, {}, A)).d[0].id;
ok('nobody answering yet: broadcast has 0 recipients', (await j(`/interviews/${iv.id}/message`, { method: 'POST', body: { body: 'Early' } }, A)).d?.recipients === 0);
await j(`/interviews/my/${inviteId}/start`, { method: 'POST' }, C1);
await j(`/interviews/my/${inviteId}/frames`, { method: 'POST', body: {} }, C1);
const ibc = await j(`/interviews/${iv.id}/message`, { method: 'POST', body: { body: 'Speak a little louder please' } }, A);
ok('admin messages everyone answering the interview', ibc.status === 201 && ibc.d.recipients === 1, JSON.stringify(ibc.d));
let ihb = await j(`/interviews/my/${inviteId}/frames`, { method: 'POST', body: {} }, C1);
ok('interview heartbeat delivers the message', ihb.d?.messages?.length === 1 && ihb.d.messages[0].body === 'Speak a little louder please', JSON.stringify(ihb.d?.messages));
ok('candidate presses OK', (await j(`/interviews/my/${inviteId}/messages/${ibc.d.id}/ack`, { method: 'POST', body: { ok: true } }, C1)).status === 200);
const one2 = await j(`/interviews/invites/${inviteId}/message`, { method: 'POST', body: { body: 'You have 2 questions left' } }, A);
ok('admin messages one interview candidate', one2.status === 201 && one2.d.recipients === 1);
ihb = await j(`/interviews/my/${inviteId}/frames`, { method: 'POST', body: {} }, C1);
ok('single interview message delivered', ihb.d?.messages?.length === 1 && ihb.d.messages[0].id === one2.d.id);
const iwall = (await j('/interviews/live', {}, A)).d.find((r) => r.id === inviteId);
ok('interview wall shows the latest message state', iwall?.last_message?.body === 'You have 2 questions left' && iwall.last_message.state === 'shown', JSON.stringify(iwall?.last_message));
const isent = (await j(`/interviews/live/messages?interview_id=${iv.id}`, {}, A)).d;
ok('interview sent list with counts', Array.isArray(isent) && isent.length === 3 && isent.some((m) => m.body === 'Speak a little louder please' && m.ok === 1), JSON.stringify(isent.map((m) => [m.body, m.recipients, m.shown, m.ok])));
const ihist = (await j(`/interviews/my/${inviteId}/messages`, {}, C1)).d;
ok('interview candidate history', ihist.length === 2 && ihist[0].state === 'ok' && ihist[1].state === 'shown', JSON.stringify(ihist.map((m) => m.state)));
const irev = (await j(`/interviews/invites/${inviteId}`, {}, A)).d;
ok('interview review records the messages', irev.messages?.length === 2, JSON.stringify(irev.messages?.map((m) => m.body)));
ok('empty interview message rejected', (await j(`/interviews/invites/${inviteId}/message`, { method: 'POST', body: { body: '' } }, A)).status === 400);
const run = (await j(`/interviews/my/${inviteId}`, {}, C1)).d;
await j(`/interviews/my/${inviteId}/answer/${run.questions[0].id}`, { method: 'PUT', body: { text: 'My answer' } }, C1);
const sub = await j(`/interviews/my/${inviteId}/submit`, { method: 'POST' }, C1);
ok('candidate submits', sub.status === 200, JSON.stringify(sub.d));
ok('cannot message a candidate who has submitted', (await j(`/interviews/invites/${inviteId}/message`, { method: 'POST', body: { body: 'Late' } }, A)).status === 404);
