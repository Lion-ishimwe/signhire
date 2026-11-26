// e2e: live wall signalling — several viewers per candidate (wall tile +
// spotlight, several invigilators), per-viewer mailboxes, "busy" answers,
// ICE servers with short-lived TURN credentials when the relay is configured.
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
const AS = (await login('assessor@exam.local', 'assess123')).token;
const C1 = (await login('candidate1@exam.local', 'cand1234')).token;
const users = (await j('/users', {}, A)).d;
const cand1 = users.find((u) => u.email === 'candidate1@exam.local');
const stamp = Date.now().toString().slice(-5);
const SDP = (tag) => `v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\ns=${tag}\r\nt=0 0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\n`;

// ---- ICE servers
const ice = await j('/rtc/ice', {}, C1);
ok('candidates get ICE servers (STUN at least)', ice.status === 200 && Array.isArray(ice.d.iceServers) && ice.d.iceServers.some((s) => String(s.urls).startsWith('stun:')), JSON.stringify(ice.d).slice(0, 160));
const turn = ice.d.iceServers.find((s) => Array.isArray(s.urls) && s.urls.some((u) => u.startsWith('turn:')));
if (ice.d.relay) {
  ok('relay configured: TURN entry with udp, tcp and tls urls and a timed username', turn && turn.urls.length === 3 && /^\d+:ep\d+$/.test(turn.username) && typeof turn.credential === 'string' && turn.credential.length > 20, JSON.stringify(turn));
  ok('TURN username expiry is in the future', turn && Number(turn.username.split(':')[0]) > Date.now() / 1000 + 3600);
} else {
  ok('relay not configured here: STUN only (TURN_HOST/TURN_SECRET unset)', !turn);
}
ok('ICE servers need a login', (await j('/rtc/ice')).status === 401);

// ---- a candidate sitting an exam
const bank = (await j('/bank/questions?type=mcq', {}, A)).d;
const mcq = (Array.isArray(bank) ? bank : bank.questions || []).find((q) => q.type === 'mcq' && q.options?.length >= 2);
const exam = (await j('/exams', { method: 'POST', body: { code: `LW-${stamp}`, title: 'Live wall check', duration_minutes: 30 } }, A)).d;
await j(`/exams/${exam.id}/questions`, { method: 'POST', body: { question_id: mcq.id } }, A);
await j(`/exams/${exam.id}/assignments`, { method: 'POST', body: { candidate_id: cand1.id } }, A);
const pub = await j(`/exams/${exam.id}/force-publish`, { method: 'POST' }, A);
if (pub.status >= 400) await j(`/exams/${exam.id}`, { method: 'PUT', body: { status: 'published' } }, A);
const aid = (await j(`/attempts/start/${exam.id}`, { method: 'POST' }, C1)).d?.attempt_id;
ok('candidate starts the exam', !!aid);
const frames = (body = {}) => j(`/attempts/${aid}/frames`, { method: 'POST', body }, C1);
await frames();

// ---- two viewers of the same candidate: a wall tile and a spotlight
ok('watch needs a viewer id', (await j(`/marking/live/${aid}/watch`, { method: 'POST', body: { sdp: SDP('x') } }, A)).status === 400);
ok('admin tile offer accepted', (await j(`/marking/live/${aid}/watch`, { method: 'POST', body: { sdp: SDP('tile'), viewer_id: 'v1-t', mode: 'tile' } }, A)).status === 200);
ok('admin spotlight offer accepted', (await j(`/marking/live/${aid}/watch`, { method: 'POST', body: { sdp: SDP('full'), viewer_id: 'v1-s', mode: 'full' } }, A)).status === 200);
ok('assessor tile offer accepted (second invigilator)', (await j(`/marking/live/${aid}/watch`, { method: 'POST', body: { sdp: SDP('tile2'), viewer_id: 'v2-t', mode: 'tile' } }, AS)).status === 200);
const hb = await frames();
const offers = hb.d?.watch_offers || [];
ok('heartbeat hands the candidate every pending offer with viewer id and mode', offers.length === 3 && offers.find((o) => o.viewer_id === 'v1-t')?.mode === 'tile' && offers.find((o) => o.viewer_id === 'v1-s')?.mode === 'full' && offers.find((o) => o.viewer_id === 'v2-t')?.sdp === SDP('tile2'), JSON.stringify(offers.map((o) => [o.viewer_id, o.mode])));
ok('offers are handed over once', ((await frames()).d?.watch_offers || []).length === 0);
ok('no answers yet', (await j(`/marking/live/${aid}/answer?viewer_id=v1-t`, {}, A)).d?.sdp === null);
ok('answer needs a viewer id', (await j(`/marking/live/${aid}/answer`, {}, A)).status === 400);

// candidate answers each viewer separately; the spotlight gets "busy"
ok('candidate answer needs a viewer id', (await j(`/attempts/${aid}/rtc-answer`, { method: 'POST', body: { sdp: SDP('a') } }, C1)).status === 400);
await j(`/attempts/${aid}/rtc-answer`, { method: 'POST', body: { viewer_id: 'v1-t', sdp: SDP('answer-tile') } }, C1);
await j(`/attempts/${aid}/rtc-answer`, { method: 'POST', body: { viewer_id: 'v1-s', busy: true } }, C1);
await j(`/attempts/${aid}/rtc-answer`, { method: 'POST', body: { viewer_id: 'v2-t', sdp: SDP('answer-tile2') } }, C1);
const a1 = (await j(`/marking/live/${aid}/answer?viewer_id=v1-t`, {}, A)).d;
ok('admin tile receives its own answer', a1?.sdp === SDP('answer-tile') && a1.busy === false, JSON.stringify(a1));
const a2 = (await j(`/marking/live/${aid}/answer?viewer_id=v1-s`, {}, A)).d;
ok('spotlight is told the candidate is busy', a2?.busy === true && a2.sdp === null, JSON.stringify(a2));
const a3 = (await j(`/marking/live/${aid}/answer?viewer_id=v2-t`, {}, AS)).d;
ok('assessor tile receives its own answer (mailboxes are per viewer)', a3?.sdp === SDP('answer-tile2'), JSON.stringify(a3));
ok('an answer is handed over once', (await j(`/marking/live/${aid}/answer?viewer_id=v1-t`, {}, A)).d?.sdp === null);

// closing one viewer leaves the others alone
await j(`/marking/live/${aid}/watch`, { method: 'POST', body: { sdp: SDP('again'), viewer_id: 'v1-t', mode: 'tile' } }, A);
await j(`/marking/live/${aid}/watch`, { method: 'POST', body: { sdp: SDP('again2'), viewer_id: 'v2-t', mode: 'tile' } }, AS);
await j(`/marking/live/${aid}/watch?viewer_id=v1-t`, { method: 'DELETE' }, A);
const after = (await frames()).d?.watch_offers || [];
ok('DELETE with a viewer id drops that mailbox only', after.length === 1 && after[0].viewer_id === 'v2-t', JSON.stringify(after.map((o) => o.viewer_id)));

// the wall list still works and does not carry signalling state
const live = (await j('/marking/live', {}, A)).d;
ok('live wall lists the candidate', Array.isArray(live) && live.some((r) => r.id === aid));

// guests without view_live cannot signal
const guestLogin = await login('guest@exam.local', 'guest123');
if (guestLogin?.token) ok('a guest without live access cannot request video', (await j(`/marking/live/${aid}/watch`, { method: 'POST', body: { sdp: SDP('g'), viewer_id: 'g1', mode: 'tile' } }, guestLogin.token)).status === 403);

// after submit nothing is served any more
await j(`/attempts/${aid}/submit`, { method: 'POST' }, C1);
ok('during the grace period the candidate is still on the wall', (await j(`/marking/live/${aid}/watch`, { method: 'POST', body: { sdp: SDP('grace'), viewer_id: 'v1-t', mode: 'tile' } }, A)).status === 200);
await j(`/attempts/${aid}/finalize`, { method: 'POST' }, C1);
ok('a finalized candidate is no longer watchable', (await j(`/marking/live/${aid}/watch`, { method: 'POST', body: { sdp: SDP('late'), viewer_id: 'v1-t', mode: 'tile' } }, A)).status === 404);
