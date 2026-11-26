// e2e: interviews (toggle, permissions, JD-driven build, weighted competencies,
// rating scale, publish checks, send, candidate answers, submit, review with
// per-competency feedback, weighted results, AI gates, scheduling, soft delete)
const B = (process.env.API_URL || 'http://localhost:4330') + '/api';
let out = [];
let flushed = false;
const flush = () => { if (!flushed) { flushed = true; console.log(out.join('\n')); } };
process.on('exit', flush);
const ok = (n, c, x = '') => { out.push(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); if (!c) process.exitCode = 1; };
const j = async (path, opts = {}, token) => {
  const r = await fetch(B + path, {
    ...opts,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  let d = null; const ct = r.headers.get('content-type') || '';
  if (ct.includes('json')) { try { d = await r.json(); } catch {} } else d = await r.arrayBuffer();
  return { status: r.status, d };
};
const login = async (email, password) => (await j('/auth/login', { method: 'POST', body: { email, password } })).d;

const S = (await login('super@signhire.local', 'super123')).token;
const A = (await login('admin@exam.local', 'admin123')).token;
const AS = (await login('assessor@exam.local', 'assess123')).token;
const C1 = (await login('candidate1@exam.local', 'cand1234')).token;

// ---- toggle ----
const companies = (await j('/super/companies', {}, S)).d;
const cid = companies[0].id;
await j(`/super/companies/${cid}/interviews`, { method: 'POST', body: { enabled: false } }, S);
let st = await j('/interviews/status', {}, A);
ok('status off by default', st.status === 200 && st.d.enabled === false && st.d.can_manage === false, JSON.stringify(st.d));
ok('routes gated when off (403)', (await j('/interviews', {}, A)).status === 403);
ok('superadmin toggle on', (await j(`/super/companies/${cid}/interviews`, { method: 'POST', body: { enabled: true } }, S)).status === 200);
st = await j('/interviews/status', {}, A);
ok('admin can manage after toggle', st.d.enabled === true && st.d.can_manage === true);

// ---- assessor permission (off by default, granted by admin) ----
const users = (await j('/users', {}, A)).d;
const assessor = users.find((u) => u.email === 'assessor@exam.local');
await j(`/users/${assessor.id}/permissions`, { method: 'PUT', body: { permissions: { ...assessor.permissions, view_interviews: false, manage_interviews: false } } }, A);
ok('assessor without permission: no access', (await j('/interviews', {}, AS)).status === 403);
let pr = await j(`/users/${assessor.id}/permissions`, { method: 'PUT', body: { permissions: { ...assessor.permissions, view_interviews: true } } }, A);
ok('admin grants view_interviews (manage stays off)', pr.status === 200 && pr.d.permissions.view_interviews === true && pr.d.permissions.manage_interviews === false, JSON.stringify(pr.d));
ok('assessor with view can list', (await j('/interviews', {}, AS)).status === 200);
ok('assessor with view cannot create', (await j('/interviews', { method: 'POST', body: { title: 'X' } }, AS)).status === 403);
ok('no template endpoint any more', (await j('/interviews/templates', {}, A)).status === 404);

// ---- create from a job (no templates) ----
const created = await j('/interviews', { method: 'POST', body: { title: 'Support role — round 1', job_title: 'Customer Support Specialist', department: 'Customer Service', answer_type: 'text' } }, A);
ok('admin creates an interview', created.status === 201 && created.d.id, JSON.stringify(created.d));
const id = created.d.id;
let iv = (await j(`/interviews/${id}`, {}, A)).d;
ok('job fields stored, default rating scale, publish checks present', iv.job_title === 'Customer Support Specialist' && iv.department === 'Customer Service' && Array.isArray(iv.scale_labels) && iv.scale_labels.length === 5 && iv.scale_labels[0].value === 5 && iv.checks && iv.checks.ok === false, JSON.stringify(iv.checks));
ok('job description saved via settings', (await j(`/interviews/${id}`, { method: 'PUT', body: { job_description: 'We are looking for a Customer Support Specialist to resolve customer inquiries and ensure a positive experience.' } }, A)).status === 200 && (await j(`/interviews/${id}`, {}, A)).d.job_description.startsWith('We are looking'));

// ---- job description file: stored the moment it is uploaded (no AI needed) ----
{
  const txt = 'We are looking for a Recruitment and Training Specialist to run end-to-end hiring, onboard new staff and design training plans. Requirements: 3 years in HR, strong communication, planning.';
  const up = await j(`/interviews/${id}/jd-file`, { method: 'POST', body: { attachment: { name: 'JD.txt', media_type: 'text/plain', data: Buffer.from(txt).toString('base64') } } }, A);
  ok('text file becomes the job description', up.status === 200 && up.d.job_description.startsWith('We are looking for a Recruitment') && up.d.jd_file_name === 'JD.txt', JSON.stringify(up.d).slice(0, 120));
  const after = (await j(`/interviews/${id}`, {}, A)).d;
  ok('editor sees the stored text and file name', after.job_description === up.d.job_description && after.jd_file_name === 'JD.txt');
  ok('a file with no readable text is refused', (await j(`/interviews/${id}/jd-file`, { method: 'POST', body: { attachment: { name: 'empty.txt', media_type: 'text/plain', data: Buffer.from('   ').toString('base64') } } }, A)).status === 400);
  ok('unsupported file types are refused', (await j(`/interviews/${id}/jd-file`, { method: 'POST', body: { attachment: { name: 'x.exe', media_type: 'application/octet-stream', data: 'AAAA' } } }, A)).status === 400);
  const pdfTry = await j(`/interviews/${id}/jd-file`, { method: 'POST', body: { attachment: { name: 'jd.pdf', media_type: 'application/pdf', data: Buffer.from('%PDF-1.4 not really a pdf').toString('base64') } } }, A);
  ok('a broken PDF is refused cleanly (or the reader is not installed on this server)', pdfTry.status === 400 || pdfTry.status === 501 || pdfTry.status === 500, `status ${pdfTry.status}`);
  // typed text still wins when saved afterwards
  ok('typed text replaces it', (await j(`/interviews/${id}`, { method: 'PUT', body: { job_description: 'We are looking for a Customer Support Specialist to resolve customer inquiries and ensure a positive experience.' } }, A)).status === 200);
}
// ---- competencies with weights ----
const compAdd = await j(`/interviews/${id}/competencies`, { method: 'POST', body: { competencies: [{ name: 'Customer focus', description: 'Understands customer needs.', weight: 40 }, { name: 'Communication', weight: 30 }, { name: 'Problem solving' }] } }, A);
ok('add competencies in one call', compAdd.status === 201 && compAdd.d.ids.length === 3, JSON.stringify(compAdd.d));
const [cA, cB, cC] = compAdd.d.ids;
iv = (await j(`/interviews/${id}`, {}, A)).d;
ok('weights total counts only set weights', iv.checks.weights_total === 70 && iv.checks.competency_count === 3, JSON.stringify(iv.checks));
const even = await j(`/interviews/${id}/competencies/weights`, { method: 'PUT', body: { even: true } }, A);
ok('distribute evenly lands on 100%', even.status === 200 && even.d.total === 100 && even.d.competencies.map((c) => c.weight).sort().join(',') === '33,33,34', JSON.stringify(even.d.competencies.map((c) => c.weight)));
const bulkW = await j(`/interviews/${id}/competencies/weights`, { method: 'PUT', body: { weights: { [cA]: 50, [cB]: 30, [cC]: 20 } } }, A);
ok('bulk weights saved', bulkW.status === 200 && bulkW.d.total === 100);
ok('reorder competencies', (await j(`/interviews/${id}/competencies/order`, { method: 'PUT', body: { ids: [cC, cA, cB] } }, A)).status === 200 && (await j(`/interviews/${id}`, {}, A)).d.competencies.map((c) => c.id).join(',') === [cC, cA, cB].join(','));

// ---- questions mapped to competencies ----
const qAdd = await j(`/interviews/${id}/questions`, { method: 'POST', body: { questions: [
  { prompt: 'Tell us about a time you turned an unhappy customer into a satisfied one.', competency_id: cA },
  { prompt: 'Describe a difficult complaint you handled. What steps did you take?', competency_id: cB },
  { prompt: 'How do you stay calm and clear when a customer is upset?', competency_id: cC, time_limit_sec: 90 },
] } }, A);
ok('add questions', qAdd.status === 201 && qAdd.d.added === 3);
iv = (await j(`/interviews/${id}`, {}, A)).d;
ok('every competency is mapped (no unmapped warning)', iv.checks.unmapped.length === 0 && iv.checks.ok === true, JSON.stringify(iv.checks));
const order = iv.questions.map((q) => q.id).reverse();
ok('reorder questions', (await j(`/interviews/${id}/order`, { method: 'PUT', body: { ids: order } }, A)).status === 200 && (await j(`/interviews/${id}`, {}, A)).d.questions.map((q) => q.id).join(',') === order.join(','));
const imp = await j(`/interviews/${id}/import-questions`, { method: 'POST', body: { attachment: { name: 'q.txt', text: '1. Give an example of prioritising several customer requests.\n2) How do you keep information accurate?\nshort\n' } } }, A);
ok('import from a text file parses one question per line (nothing saved)', imp.status === 200 && imp.d.questions.length === 2 && imp.d.questions[0].prompt.startsWith('Give an example') && (await j(`/interviews/${id}`, {}, A)).d.questions.length === 3, JSON.stringify(imp.d));
const bulk = await j(`/interviews/${id}/questions/bulk`, { method: 'PUT', body: { questions: [{ id: order[0], prompt: 'How do you stay calm and communicate clearly when a customer is upset? Give a specific example.' }] } }, A);
ok('bulk prompt update (refined questions)', bulk.status === 200 && bulk.d.changed === 1 && (await j(`/interviews/${id}`, {}, A)).d.questions.find((q) => q.id === order[0]).prompt.startsWith('How do you stay calm and communicate'));

// ---- rating scale + settings ----
const customScale = [{ value: 5, label: 'Outstanding', description: 'Far exceeds' }, { value: 4, label: 'Strong', description: 'Exceeds' }, { value: 3, label: 'Meets', description: 'Satisfactory' }, { value: 2, label: 'Below', description: 'Gaps' }, { value: 1, label: 'Poor', description: 'Does not meet' }];
ok('rating scale and settings saved', (await j(`/interviews/${id}`, { method: 'PUT', body: { scale_labels: customScale, require_competency_feedback: true, show_weights: true } }, A)).status === 200);
iv = (await j(`/interviews/${id}`, {}, A)).d;
ok('scale reflected in order 5..1 with flags', iv.scale_labels[0].label === 'Outstanding' && iv.scale_labels[4].value === 1 && iv.require_competency_feedback === true && iv.show_weights === true);

// ---- publish checks ----
await j(`/interviews/${id}/competencies/weights`, { method: 'PUT', body: { weights: { [cA]: 40, [cB]: 30, [cC]: 20 } } }, A);
const badPub = await j(`/interviews/${id}`, { method: 'PUT', body: { status: 'open' } }, A);
ok('publish blocked while weights are not 100%', badPub.status === 400 && /100%/.test(badPub.d.error) && badPub.d.checks?.weights_total === 90, JSON.stringify(badPub.d));
ok('send blocked on a draft that fails the checks', (await j(`/interviews/${id}/send`, { method: 'POST', body: { all: true } }, A)).status === 400);
await j(`/interviews/${id}/competencies/weights`, { method: 'PUT', body: { weights: { [cA]: 50, [cB]: 30, [cC]: 20 } } }, A);
ok('publish succeeds once checks pass', (await j(`/interviews/${id}`, { method: 'PUT', body: { status: 'open' } }, A)).status === 200 && (await j(`/interviews/${id}`, {}, A)).d.status === 'open');

// ---- AI gates: skip cleanly without credits / when AI is off ----
for (const [name, path, body] of [['analyze-jd', 'analyze-jd', { job_description: 'x' }], ['ai-draft', 'ai-draft', {}], ['ai-refine', 'ai-refine', {}], ['ai-competencies', 'ai-competencies', {}]]) {
  const r = await j(`/interviews/${id}/${path}`, { method: 'POST', body }, A);
  if (r.status === 403 || r.status === 503) out.push(`SKIP interview ${name} (AI not enabled/funded: ${r.d?.error})`);
  else ok(`${name} responds when AI is available`, r.status === 200, JSON.stringify(r.d).slice(0, 200));
}

// ---- send to candidate1 ----
const aud = (await j(`/interviews/${id}/audience`, {}, A)).d;
ok('audience lists company candidates', Array.isArray(aud) && aud.some((u) => u.email === 'candidate1@exam.local'));
const c1 = aud.find((u) => u.email === 'candidate1@exam.local').id;
const send = await j(`/interviews/${id}/send`, { method: 'POST', body: { user_ids: [c1] } }, A);
ok('send to one candidate', send.status === 201 && send.d.sent === 1, JSON.stringify(send.d));
const invites = (await j(`/interviews/${id}/invites`, {}, A)).d;
ok('invite created', invites.length === 1 && invites[0].email === 'candidate1@exam.local');
const inviteId = invites[0].id;
const audAfter = (await j(`/interviews/${id}/audience`, {}, A)).d;
ok('only candidate1 is marked invited', audAfter.find((u) => u.email === 'candidate1@exam.local')?.invited === true && audAfter.some((u) => u.email === 'candidate2@exam.local' && !u.invited));

// ---- candidate answers + submit ----
const mine = (await j('/interviews/my', {}, C1)).d;
ok('candidate sees the interview on the dashboard feed', Array.isArray(mine) && mine.some((m) => m.id === inviteId));
ok('candidate cannot open an invite they were not sent', (await j('/interviews/my/99999999', {}, C1)).status === 404);
const run = (await j(`/interviews/my/${inviteId}`, {}, C1)).d;
ok('runner returns questions with resolved answer type', run.window === 'open' && run.questions.length === 3 && run.questions.every((q) => q.answer_type === 'text'), JSON.stringify(run.questions.map((q) => q.answer_type)));
ok('Start begins the interview', (await j(`/interviews/my/${inviteId}/start`, { method: 'POST' }, C1)).status === 200);
for (const q of run.questions) await j(`/interviews/my/${inviteId}/answer/${q.id}`, { method: 'PUT', body: { text: `Answer to ${q.id}: I listened, apologised, fixed the issue the same day and followed up.` } }, C1);
ok('answers autosaved', (await j(`/interviews/my/${inviteId}`, {}, C1)).d.questions.every((q) => q.text_answer));
// Questions stay editable after answers: earlier answers keep their wording, new candidates get the edit
const firstQ = run.questions[0];
ok('questions can still be edited after answers', (await j(`/interviews/${id}/questions/bulk`, { method: 'PUT', body: { questions: [{ id: firstQ.id, prompt: 'EDITED: ' + firstQ.prompt }] } }, A)).status === 200);
const revEarly = (await j(`/interviews/invites/${inviteId}`, {}, A)).d;
ok('reviewer sees the wording the candidate answered, flagged as edited later', revEarly.questions[0].prompt === firstQ.prompt && revEarly.questions[0].prompt_changed === true && revEarly.questions[0].prompt_now.startsWith('EDITED: '), JSON.stringify([revEarly.questions[0].prompt, revEarly.questions[0].prompt_now]));
ok('a fresh load of the runner shows the new wording', (await j(`/interviews/my/${inviteId}`, {}, C1)).d.questions[0].prompt.startsWith('EDITED: '));
const sub = await j(`/interviews/my/${inviteId}/submit`, { method: 'POST' }, C1);
ok('candidate submits', sub.status === 200 && sub.d.ok, JSON.stringify(sub.d));
ok('cannot submit twice', (await j(`/interviews/my/${inviteId}/submit`, { method: 'POST' }, C1)).status === 409);
ok('submitted interview disappears from the candidate feed', !(await j('/interviews/my', {}, C1)).d.some((m) => m.id === inviteId));

// ---- audio answer type on a fresh audio-only interview ----
const audioIv = await j('/interviews', { method: 'POST', body: { title: 'Audio only', answer_type: 'audio' } }, A);
const audioId = audioIv.d.id;
await j(`/interviews/${audioId}/competencies`, { method: 'POST', body: { name: 'Clarity', weight: 100 } }, A);
await j(`/interviews/${audioId}/questions`, { method: 'POST', body: { questions: [{ prompt: 'Say hello.' }] } }, A);
await j(`/interviews/${audioId}`, { method: 'PUT', body: { status: 'open' } }, A);
await j(`/interviews/${audioId}/send`, { method: 'POST', body: { user_ids: [c1] } }, A);
const audInvite = (await j(`/interviews/${audioId}/invites`, {}, A)).d[0];
const audRun = (await j(`/interviews/my/${audInvite.id}`, {}, C1)).d;
ok('audio-only resolves the answer type to audio', audRun.questions.every((q) => q.answer_type === 'audio'), JSON.stringify(audRun.questions.map((q) => q.answer_type)));
const audQ = audRun.questions[0];
ok('audio-only question rejects a text answer', (await j(`/interviews/my/${audInvite.id}/answer/${audQ.id}`, { method: 'PUT', body: { text: 'hi' } }, C1)).status === 400);
const tinyClip = 'data:audio/webm;base64,' + Buffer.from('fake-audio-bytes').toString('base64');
ok('audio-only question accepts an audio answer', (await j(`/interviews/my/${audInvite.id}/answer/${audQ.id}`, { method: 'PUT', body: { audio: tinyClip, mime: 'audio/webm', duration_sec: 3 } }, C1)).status === 200);
ok('oversized audio is rejected', (await j(`/interviews/my/${audInvite.id}/answer/${audQ.id}`, { method: 'PUT', body: { audio: 'data:audio/webm;base64,' + 'A'.repeat(7_100_000) } }, C1)).status === 413);
await j(`/interviews/${audioId}`, { method: 'DELETE' }, A);

// ---- staff review: job profile, scale, weighted scorecard with feedback ----
const review = (await j(`/interviews/invites/${inviteId}`, {}, A)).d;
ok('staff sees the submission with answers and the job profile', review.questions.length === 3 && review.questions.every((q) => q.answer?.text_answer) && review.interview.job_title === 'Customer Support Specialist' && review.interview.scale_labels[0].label === 'Outstanding' && review.interview.require_competency_feedback === true, JSON.stringify({ n: review.questions.length, jt: review.interview.job_title }));
ok('summary is empty before any review', review.summary.reviewers === 0 && review.summary.human.score === null);
const noNotes = await j(`/interviews/invites/${inviteId}/scorecard`, { method: 'POST', body: { scores: { [cA]: 5, [cB]: 3, [cC]: 4 }, recommendation: 'yes' } }, A);
ok('scorecard rejected without per-competency feedback when required', noNotes.status === 400 && Array.isArray(noNotes.d.missing) && noNotes.d.missing.length === 3, JSON.stringify(noNotes.d));
const card = await j(`/interviews/invites/${inviteId}/scorecard`, { method: 'POST', body: { scores: { [cA]: 5, [cB]: 3, [cC]: 4 }, competency_notes: { [cA]: 'Clear example of turning a customer around.', [cB]: 'Adequate but brief.', [cC]: 'Calm and structured.' }, strengths: 'Clear and specific.', recommendation: 'yes' } }, A);
// weights 50/30/20 with scores 5/3/4 -> (250 + 90 + 80) / 100 = 4.2 -> 84%
ok('scorecard saved with the weighted score', card.status === 200 && card.d.weighted.score === 4.2 && card.d.weighted.pct === 84 && card.d.weighted.complete === true, JSON.stringify(card.d));
const review2 = (await j(`/interviews/invites/${inviteId}`, {}, A)).d;
ok('review shows weighted summary, notes and reviewed status', review2.invite.status === 'reviewed' && review2.summary.reviewers === 1 && review2.summary.human.score === 4.2 && review2.scorecards.some((s) => s.source === 'human' && s.competency_notes[String(cA)]), JSON.stringify(review2.summary));
ok('updating my scorecard replaces it (no duplicate)', (await j(`/interviews/invites/${inviteId}/scorecard`, { method: 'POST', body: { scores: { [cA]: 4, [cB]: 4, [cC]: 4 }, competency_notes: { [cA]: 'a', [cB]: 'b', [cC]: 'c' }, recommendation: 'yes' } }, A)).status === 200 && (await j(`/interviews/invites/${inviteId}`, {}, A)).d.scorecards.filter((s) => s.source === 'human').length === 1);
const aiReview = await j(`/interviews/invites/${inviteId}/ai-review`, { method: 'POST' }, A);
if (aiReview.status === 503 || aiReview.status === 403) out.push('SKIP interview AI review (AI not enabled/funded)');
else ok('AI review accepted when available', aiReview.status === 200 && aiReview.d.ai_status === 'pending', JSON.stringify(aiReview.d));

// ---- results ----
const results = (await j(`/interviews/${id}/results`, {}, A)).d;
ok('results list the candidate with the weighted score', results.rows.length === 1 && results.rows[0].human_score === 4 && results.rows[0].human_pct === 80 && results.rows[0].human_complete === true && results.rows[0].recommendation === 'yes', JSON.stringify(results.rows[0]));

// ---- scheduling: opens window + timed questions (per-candidate clock), closing derived ----
const sch = await j('/interviews', { method: 'POST', body: { title: 'Timed window', answer_type: 'text', timed: true, opens_at: new Date(Date.now() + 3600e3).toISOString() } }, A);
const sid = sch.d.id;
ok('create a scheduled, timed interview', sch.status === 201 && (await j(`/interviews/${sid}`, {}, A)).d.timed === true, JSON.stringify(sch.d));
const schComp = (await j(`/interviews/${sid}/competencies`, { method: 'POST', body: { name: 'Speed', weight: 100 } }, A)).d.id;
await j(`/interviews/${sid}/questions`, { method: 'POST', body: { questions: [{ prompt: 'Quick one.', time_limit_sec: 1, competency_id: schComp }, { prompt: 'Second.', time_limit_sec: 60, competency_id: schComp }] } }, A);
const schIv = (await j(`/interviews/${sid}`, {}, A)).d;
ok('per-question time limit stored', schIv.questions.map((q) => q.time_limit_sec).join(',') === '1,60');
ok('closing time derived from opening + total question time', Math.abs((new Date(schIv.closes_at) - new Date(schIv.opens_at)) / 1000 - 61) < 2, JSON.stringify({ opens: schIv.opens_at, closes: schIv.closes_at }));
ok('typed closing time is ignored when timed', (await j(`/interviews/${sid}`, { method: 'PUT', body: { closes_at: new Date(Date.now() + 86400e3).toISOString() } }, A)).status === 200 && Math.abs((new Date((await j(`/interviews/${sid}`, {}, A)).d.closes_at) - new Date(schIv.opens_at)) / 1000 - 61) < 2);
ok('publish the scheduled interview', (await j(`/interviews/${sid}`, { method: 'PUT', body: { status: 'open' } }, A)).status === 200);
await j(`/interviews/${sid}/send`, { method: 'POST', body: { user_ids: [c1] } }, A);
const sInv = (await j(`/interviews/${sid}/invites`, {}, A)).d[0];
const early = await j(`/interviews/my/${sInv.id}`, {}, C1);
ok('intro available before opening, without question content', early.status === 200 && early.d.window === 'upcoming' && !!early.d.opens_at && early.d.questions.length === 2 && early.d.questions.every((q) => q.prompt === undefined && q.time_limit_sec != null), JSON.stringify(early.d.questions));
ok('dashboard lists it as upcoming', (await j('/interviews/my', {}, C1)).d.some((m) => m.id === sInv.id && m.window === 'upcoming'));
ok('Start is refused before the window opens', (await j(`/interviews/my/${sInv.id}/start`, { method: 'POST' }, C1)).status === 410);
ok('move the opening time to now', (await j(`/interviews/${sid}`, { method: 'PUT', body: { opens_at: new Date(Date.now() - 5e3).toISOString() } }, A)).status === 200);
const run2 = (await j(`/interviews/my/${sInv.id}`, {}, C1)).d;
ok('runner exposes timing and the clock has not started', run2.timed === true && run2.questions[0].time_limit_sec === 1 && run2.started_at == null && !!run2.server_now, JSON.stringify({ t: run2.timed, l: run2.questions.map((q) => q.time_limit_sec), s: run2.started_at }));
ok('answer before Start is refused', (await j(`/interviews/my/${sInv.id}/answer/${run2.questions[0].id}`, { method: 'PUT', body: { text: 'x' } }, C1)).status === 409);
const st2 = await j(`/interviews/my/${sInv.id}/start`, { method: 'POST' }, C1);
ok('Start sets the candidate clock', st2.status === 200 && !!st2.d.started_at && !!st2.d.server_now, JSON.stringify(st2.d));
ok('timing is locked once someone started', (await j(`/interviews/${sid}`, { method: 'PUT', body: { timed: false } }, A)).status === 409);
await new Promise((r) => setTimeout(r, 4300)); // question 1: 1 s limit + 3 s grace
ok('question 1 refused after its time is up', (await j(`/interviews/my/${sInv.id}/answer/${run2.questions[0].id}`, { method: 'PUT', body: { text: 'late' } }, C1)).status === 410);
ok('question 2 still accepts an answer', (await j(`/interviews/my/${sInv.id}/answer/${run2.questions[1].id}`, { method: 'PUT', body: { text: 'in time' } }, C1)).status === 200);
await j(`/interviews/${sid}`, { method: 'PUT', body: { opens_at: new Date(Date.now() - 2 * 86400e3).toISOString() } }, A);
ok('after the closing time nobody can answer', (await j(`/interviews/my/${sInv.id}/answer/${run2.questions[1].id}`, { method: 'PUT', body: { text: 'too late' } }, C1)).status === 410);
ok('closed interview disappears from the dashboard', !(await j('/interviews/my', {}, C1)).d.some((m) => m.id === sInv.id));
await j(`/interviews/${sid}`, { method: 'DELETE' }, A);

// ---- proctoring: camera requirement, heartbeat + stills, events, live wall, spotlight signalling ----
const pIv = await j('/interviews', { method: 'POST', body: { title: 'Proctored', answer_type: 'text' } }, A);
await j(`/interviews/${pIv.d.id}`, { method: 'PUT', body: { dq_tab_switch: false } }, A); // these checks expect a tab switch to be logged, not to disqualify (that rule has its own suite)
const pid = pIv.d.id;
ok('camera is required by default', (await j(`/interviews/${pid}`, {}, A)).d.require_camera === true);
ok('admin can relax the camera per interview', (await j(`/interviews/${pid}`, { method: 'PUT', body: { require_camera: false } }, A)).status === 200 && (await j(`/interviews/${pid}`, {}, A)).d.require_camera === false);
await j(`/interviews/${pid}`, { method: 'PUT', body: { require_camera: true } }, A);
await j(`/interviews/${pid}/competencies`, { method: 'POST', body: { name: 'Clarity', weight: 100 } }, A);
await j(`/interviews/${pid}/questions`, { method: 'POST', body: { questions: [{ prompt: 'One.' }, { prompt: 'Two.' }] } }, A);
await j(`/interviews/${pid}`, { method: 'PUT', body: { status: 'open' } }, A);
await j(`/interviews/${pid}/send`, { method: 'POST', body: { user_ids: [c1] } }, A);
const pInv = (await j(`/interviews/${pid}/invites`, {}, A)).d[0].id;
const pRun = (await j(`/interviews/my/${pInv}`, {}, C1)).d;
ok('runner tells the candidate the camera is required', pRun.require_camera === true);
ok('heartbeat refused before Start', (await j(`/interviews/my/${pInv}/frames`, { method: 'POST', body: {} }, C1)).status === 409);
await j(`/interviews/my/${pInv}/start`, { method: 'POST' }, C1);
const frame = 'data:image/jpeg;base64,' + Buffer.from('fake-jpeg-bytes').toString('base64');
const hb1 = await j(`/interviews/my/${pInv}/frames`, { method: 'POST', body: { camera: frame, question_id: pRun.questions[0].id } }, C1);
ok('heartbeat accepted with no pending watch offer', hb1.status === 200 && Array.isArray(hb1.d.watch_offers) && hb1.d.watch_offers.length === 0, JSON.stringify(hb1.d));
const live = (await j('/interviews/live', {}, A)).d;
const liveRow = Array.isArray(live) ? live.find((r) => r.id === pInv) : null;
ok('live wall lists the candidate with the camera frame and question position', !!liveRow && liveRow.camera === frame && liveRow.camera_ok === true && liveRow.question_index === 1 && liveRow.question_count === 2, JSON.stringify(liveRow && { q: liveRow.question_index, n: liveRow.question_count, cam: !!liveRow.camera }));
ok('assessor with view sees the live wall', (await j('/interviews/live', {}, AS)).status === 200);
const ev = await j(`/interviews/my/${pInv}/event`, { method: 'POST', body: { type: 'tab_switch', detail: 'Switched tab', snapshot: frame } }, C1);
ok('integrity event recorded', ev.status === 201 && ev.d.event_count === 1, JSON.stringify(ev.d));
const evFace = await j(`/interviews/my/${pInv}/event`, { method: 'POST', body: { type: 'face_missing', detail: 'No face for 12 s' } }, C1);
const evBad = await j(`/interviews/my/${pInv}/event`, { method: 'POST', body: { type: 'not_a_type' } }, C1);
const evList = (await j(`/interviews/invites/${pInv}`, {}, A)).d.events.map((e) => e.type);
ok('face events are accepted and unknown types fall back to other', evFace.status === 201 && evBad.status === 201 && evList.includes('face_missing') && evList.includes('other'), JSON.stringify(evList));
ok('staff post a watch offer', (await j(`/interviews/invites/${pInv}/watch`, { method: 'POST', body: { sdp: 'v=0 offer', viewer_id: 'iv-t' } }, A)).status === 200);
const hb2 = await j(`/interviews/my/${pInv}/frames`, { method: 'POST', body: { camera: frame, question_id: pRun.questions[1].id } }, C1);
ok('candidate heartbeat picks up the watch offer', hb2.status === 200 && hb2.d.watch_offers?.[0]?.sdp === 'v=0 offer' && hb2.d.watch_offers[0].viewer_id === 'iv-t' && hb2.d.watch_offers[0].mode === 'tile', JSON.stringify(hb2.d));
ok('candidate posts the answer', (await j(`/interviews/my/${pInv}/rtc-answer`, { method: 'POST', body: { viewer_id: 'iv-t', sdp: 'v=0 answer' } }, C1)).status === 200);
ok('staff receive the answer', (await j(`/interviews/invites/${pInv}/answer?viewer_id=iv-t`, {}, A)).d.sdp === 'v=0 answer');
ok('staff stop watching', (await j(`/interviews/invites/${pInv}/watch?viewer_id=iv-t`, { method: 'DELETE' }, A)).status === 200);
const pReview = (await j(`/interviews/invites/${pInv}`, {}, A)).d;
ok('review carries the stills (one per question) and the events', pReview.frames.length === 2 && pReview.frames[0].image === frame && pReview.events.length === 3 && pReview.events.some((e) => e.type === 'tab_switch'), JSON.stringify({ f: pReview.frames?.length, e: pReview.events?.length }));
for (const q of pRun.questions) await j(`/interviews/my/${pInv}/answer/${q.id}`, { method: 'PUT', body: { text: 'ok' } }, C1);
await j(`/interviews/my/${pInv}/submit`, { method: 'POST' }, C1);
ok('submitted candidate leaves the live wall', !(await j('/interviews/live', {}, A)).d.some((r) => r.id === pInv));
ok('heartbeat refused after submit', (await j(`/interviews/my/${pInv}/frames`, { method: 'POST', body: { camera: frame } }, C1)).status === 409);
await j(`/interviews/${pid}`, { method: 'DELETE' }, A);

// ---- duplicate keeps the rubric ----
const dup = await j(`/interviews/${id}/duplicate`, { method: 'POST' }, A);
const dupIv = (await j(`/interviews/${dup.d.id}`, {}, A)).d;
ok('duplicate copies job profile, weighted competencies and questions', dup.status === 201 && dupIv.job_title === 'Customer Support Specialist' && dupIv.competencies.length === 3 && dupIv.checks.weights_total === 100 && dupIv.questions.length === 3 && dupIv.status === 'draft' && dupIv.scale_labels[0].label === 'Outstanding', JSON.stringify(dupIv.checks));
await j(`/interviews/${dup.d.id}`, { method: 'DELETE' }, A);

// ---- soft delete -> superadmin Deleted tab ----
ok('delete the interview', (await j(`/interviews/${id}`, { method: 'DELETE' }, A)).status === 200);
ok('deleted interview gone from the list', !(await j('/interviews', {}, A)).d.some((x) => x.id === id));
const deleted = (await j('/super/deleted', {}, S)).d;
ok('appears in the superadmin Deleted tab as an interview', deleted.some((r) => r.type === 'interview' && r.id === id), JSON.stringify(deleted.filter((r) => r.type === 'interview').map((r) => r.id)));
ok('superadmin can restore it', (await j('/super/restore', { method: 'POST', body: { type: 'interview', id } }, S)).status === 200);
ok('restored interview is back', (await j('/interviews', {}, A)).d.some((x) => x.id === id));
await j(`/interviews/${id}`, { method: 'DELETE' }, A);


// ---- unpublish -> edit -> republish (user: "the interview can be unpublished, edited and republished") ----
{
  const u = (await j('/interviews', { method: 'POST', body: { title: 'Republish check', job_title: 'Clerk', answer_type: 'text' } }, A)).d;
  const uc = (await j(`/interviews/${u.id}/competencies`, { method: 'POST', body: { competencies: [{ name: 'Accuracy', weight: 100 }] } }, A)).d.ids;
  await j(`/interviews/${u.id}/questions`, { method: 'POST', body: { questions: [{ prompt: 'Describe a time you spotted an error.', competency_id: uc[0] }] } }, A);
  await j(`/interviews/${u.id}`, { method: 'PUT', body: { status: 'open' } }, A);
  const uCand = (await j(`/interviews/${u.id}/audience`, {}, A)).d.find((x) => x.email === 'candidate1@exam.local').id;
  await j(`/interviews/${u.id}/send`, { method: 'POST', body: { user_ids: [uCand] } }, A);
  const uInv = (await j(`/interviews/${u.id}/invites`, {}, A)).d[0].id;
  ok('candidate sees the published interview', (await j(`/interviews/my/${uInv}`, {}, C1)).status === 200);
  const unpub = await j(`/interviews/${u.id}`, { method: 'PUT', body: { status: 'draft' } }, A);
  ok('a sent interview can be unpublished', unpub.status === 200 && (await j(`/interviews/${u.id}`, {}, A)).d.status === 'draft', JSON.stringify(unpub.d));
  ok('candidate cannot open it while unpublished', (await j(`/interviews/my/${uInv}`, {}, C1)).status === 410);
  ok('and it is off the candidate list', !(await j('/interviews/my', {}, C1)).d.some((x) => x.id === uInv));
  const uq = (await j(`/interviews/${u.id}`, {}, A)).d.questions[0];
  ok('questions can be edited while unpublished (nobody answered)', (await j(`/interviews/${u.id}/questions/bulk`, { method: 'PUT', body: { questions: [{ id: uq.id, prompt: 'Describe a time you spotted and fixed an error.' }] } }, A)).status === 200);
  ok('republish runs the publish checks and reopens', (await j(`/interviews/${u.id}`, { method: 'PUT', body: { status: 'open' } }, A)).status === 200 && (await j(`/interviews/${u.id}`, {}, A)).d.status === 'open');
  const back = await j(`/interviews/my/${uInv}`, {}, C1);
  ok('candidate can open it again with the edited question, same invite', back.status === 200 && back.d.questions[0].prompt.includes('fixed an error'));
  await j(`/interviews/my/${uInv}/start`, { method: 'POST' }, C1);
  await j(`/interviews/my/${uInv}/answer/${uq.id}`, { method: 'PUT', body: { text: 'I found a wrong total and corrected it.' } }, C1);
  ok('unpublish still allowed after answers', (await j(`/interviews/${u.id}`, { method: 'PUT', body: { status: 'draft' } }, A)).status === 200);
  ok('questions can be added after answers', (await j(`/interviews/${u.id}/questions`, { method: 'POST', body: { questions: [{ prompt: 'Extra', competency_id: uc[0] }] } }, A)).status === 201);
  ok('editor reports that people have answered', (await j(`/interviews/${u.id}`, {}, A)).d.has_answers === true);
  const del = await j(`/interviews/${u.id}/questions/${uq.id}`, { method: 'DELETE' }, A);
  ok('deleting an answered question retires it instead', del.status === 200 && del.d.retired === true);
  ok('retired question is gone from the editor and new candidates', !(await j(`/interviews/${u.id}`, {}, A)).d.questions.some((q) => q.id === uq.id));
  const uRev = (await j(`/interviews/invites/${uInv}`, {}, A)).d;
  ok('but the reviewer still sees it with the answer', uRev.questions.some((q) => q.id === uq.id && q.retired === true && q.answer?.text_answer));
  const extraQ = (await j(`/interviews/${u.id}`, {}, A)).d.questions.find((q) => q.prompt === 'Extra');
  ok('an unanswered question is deleted outright', (await j(`/interviews/${u.id}/questions/${extraQ.id}`, { method: 'DELETE' }, A)).d.retired === false);
  ok('timing cannot change while a candidate is answering', (await j(`/interviews/${u.id}`, { method: 'PUT', body: { timed: true, opens_at: new Date().toISOString() } }, A)).status === 409);
  // with every question retired or deleted the publish checks fail: add one so it can reopen
  await j(`/interviews/${u.id}/questions`, { method: 'POST', body: { questions: [{ prompt: 'Replacement question', competency_id: uc[0], required: false }] } }, A);
  ok('republish after replacing the questions', (await j(`/interviews/${u.id}`, { method: 'PUT', body: { status: 'open' } }, A)).status === 200);
  ok('candidate finishes', (await j(`/interviews/my/${uInv}/submit`, { method: 'POST' }, C1)).status === 200);
  ok('timing can change once nobody is answering', (await j(`/interviews/${u.id}`, { method: 'PUT', body: { timed: true, opens_at: new Date().toISOString() } }, A)).status === 200 && (await j(`/interviews/${u.id}`, {}, A)).d.timed === true);
  await j(`/interviews/${u.id}`, { method: 'PUT', body: { status: 'open' } }, A);
}

// ---- attendance: anytime (default) / fixed session / booked slots ----
{
  let C2 = (await login('candidate2@exam.local', 'Cand2-Pass-1'))?.token;
  if (!C2) {
    const first = await login('candidate2@exam.local', 'Temp-Pass1');
    C2 = first?.token;
    if (first?.must_change_password || first?.user?.must_change_password) {
      const ch = await j('/auth/change-password', { method: 'POST', body: { current_password: 'Temp-Pass1', new_password: 'Cand2-Pass-1' } }, C2);
      C2 = ch.d?.token || C2;
    }
  }
  const c2 = aud.find((u) => u.email === 'candidate2@exam.local').id;
  const H = 3600e3;
  const at = (ms) => new Date(Date.now() + ms).toISOString();

  // defaults and the legacy "timed" switch
  const a1 = (await j('/interviews', { method: 'POST', body: { title: 'Attendance default', answer_type: 'text' } }, A)).d.id;
  let a = (await j(`/interviews/${a1}`, {}, A)).d;
  ok('attendance defaults to anytime (not timed)', a.attendance === 'anytime' && a.timed === false && a.booking_cutoff_hours === 24, JSON.stringify({ att: a.attendance, timed: a.timed }));
  ok('fixed session on an AI interview makes it timed', (await j(`/interviews/${a1}`, { method: 'PUT', body: { attendance: 'session', opens_at: at(2 * H) } }, A)).status === 200 && (a = (await j(`/interviews/${a1}`, {}, A)).d).attendance === 'session' && a.timed === true && !!a.closes_at, JSON.stringify({ att: a.attendance, timed: a.timed, closes: a.closes_at }));
  ok('legacy timed:false falls back to anytime', (await j(`/interviews/${a1}`, { method: 'PUT', body: { timed: false } }, A)).status === 200 && (a = (await j(`/interviews/${a1}`, {}, A)).d).attendance === 'anytime' && a.timed === false);
  ok('legacy timed:true means a fixed session', (await j(`/interviews/${a1}`, { method: 'PUT', body: { timed: true } }, A)).status === 200 && (a = (await j(`/interviews/${a1}`, {}, A)).d).attendance === 'session' && a.timed === true);
  ok('unknown attendance is ignored', (await j(`/interviews/${a1}`, { method: 'PUT', body: { attendance: 'whenever' } }, A)).status === 200 && (await j(`/interviews/${a1}`, {}, A)).d.attendance === 'session');
  ok('bad meeting link is dropped, cut-off clamps to 24 when invalid', (await j(`/interviews/${a1}`, { method: 'PUT', body: { meeting_url: 'meet.example', booking_cutoff_hours: 999 } }, A)).status === 200 && (a = (await j(`/interviews/${a1}`, {}, A)).d).meeting_url === null && a.booking_cutoff_hours === 24);
  await j(`/interviews/${a1}`, { method: 'DELETE' }, A);

  // booked slots on an AI interview
  const bk = (await j('/interviews', { method: 'POST', body: { title: 'Booked slots', answer_type: 'text', attendance: 'slots' } }, A)).d.id;
  let b = (await j(`/interviews/${bk}`, {}, A)).d;
  ok('created with booked-slot attendance, not timed', b.attendance === 'slots' && b.timed === false);
  ok('candidate cut-off saved', (await j(`/interviews/${bk}`, { method: 'PUT', body: { booking_cutoff_hours: 1 } }, A)).status === 200 && (await j(`/interviews/${bk}`, {}, A)).d.booking_cutoff_hours === 1);
  const bkComp = (await j(`/interviews/${bk}/competencies`, { method: 'POST', body: { name: 'Clarity', weight: 100 } }, A)).d.id;
  await j(`/interviews/${bk}/questions`, { method: 'POST', body: { questions: [{ prompt: 'Why this role?', competency_id: bkComp }] } }, A);
  const prev = (await j(`/interviews/${bk}/email-preview`, {}, A)).d;
  ok('invitation email tells the candidate to choose a time', /choose the date and time/i.test(prev.body), prev.body.replace(/s+/g, ' ').slice(0, 120));
  ok('publish', (await j(`/interviews/${bk}`, { method: 'PUT', body: { status: 'open' } }, A)).status === 200);
  ok('send to two candidates', (await j(`/interviews/${bk}/send`, { method: 'POST', body: { user_ids: [c1, c2] } }, A)).d.sent === 2);
  const bkInv = (await j(`/interviews/${bk}/invites`, {}, A)).d;
  const inv1 = bkInv.find((v) => v.user_id === c1).id, inv2 = bkInv.find((v) => v.user_id === c2).id;

  ok('assessor with view can read the slots', (await j(`/interviews/${bk}/slots`, {}, AS)).status === 200);
  ok('assessor with view cannot add slots', (await j(`/interviews/${bk}/slots`, { method: 'POST', body: { starts_at: at(2 * H), ends_at: at(2.5 * H), capacity: 1 } }, AS)).status === 403);
  ok('a slot must end after it starts', (await j(`/interviews/${bk}/slots`, { method: 'POST', body: { starts_at: at(2 * H), ends_at: at(H), capacity: 1 } }, A)).status === 400);
  ok('a slot in the past is refused', (await j(`/interviews/${bk}/slots`, { method: 'POST', body: { starts_at: at(-2 * H), ends_at: at(-H), capacity: 1 } }, A)).status === 400);
  ok('capacity must be at least 1', (await j(`/interviews/${bk}/slots`, { method: 'POST', body: { starts_at: at(2 * H), ends_at: at(2.5 * H), capacity: 0 } }, A)).status === 400);
  // The duplicate must carry the very same times: computed once, so a clock tick between two at() calls cannot make them differ
  const roomA = { starts_at: at(2 * H), ends_at: at(2.5 * H), capacity: 1, label: 'Room A' };
  const added = await j(`/interviews/${bk}/slots`, { method: 'POST', body: { slots: [
    roomA,
    { starts_at: at(3 * H), ends_at: at(3.5 * H), capacity: 2 },
    { ...roomA },
  ] } }, A);
  ok('slots added in one call, exact duplicate skipped', added.status === 201 && added.d.created === 2 && added.d.skipped === 1, JSON.stringify(added.d));
  const [slotA, slotB] = added.d.ids;
  let staffSlots = (await j(`/interviews/${bk}/slots`, {}, A)).d;
  ok('staff see both slots, nobody booked, two candidates unbooked', staffSlots.slots.length === 2 && staffSlots.slots.every((s) => s.booked === 0) && staffSlots.unbooked.length === 2 && staffSlots.attendance === 'slots', JSON.stringify(staffSlots).slice(0, 200));

  let dash = (await j('/interviews/my', {}, C1)).d.find((m) => m.id === inv1);
  ok('dashboard shows the interview as unbooked', dash && dash.window === 'unbooked' && dash.booking.unbooked === true && dash.booking.can_change === true, JSON.stringify(dash?.booking));
  const unb = await j(`/interviews/my/${inv1}`, {}, C1);
  ok('runner asks to choose a time first', unb.status === 200 && unb.d.window === 'unbooked' && unb.d.questions === undefined, JSON.stringify(unb.d));
  const noStart = await j(`/interviews/my/${inv1}/start`, { method: 'POST' }, C1);
  ok('Start refused without a booking', noStart.status === 410 && /choose your interview time/i.test(noStart.d.error), JSON.stringify(noStart.d));
  const mySlots = (await j(`/interviews/my/${inv1}/slots`, {}, C1)).d;
  ok('candidate sees the free slots with places left', mySlots.slots.length === 2 && mySlots.slots.find((s) => s.id === slotA).free === 1 && mySlots.slots.find((s) => s.id === slotB).free === 2 && mySlots.slots[0].label === 'Room A', JSON.stringify(mySlots.slots));
  ok('booking needs a slot id', (await j(`/interviews/my/${inv1}/book`, { method: 'POST', body: {} }, C1)).status === 400);
  ok('booking a slot of another interview fails', (await j(`/interviews/my/${inv1}/book`, { method: 'POST', body: { slot_id: 999999 } }, C1)).status === 404);
  const book1 = await j(`/interviews/my/${inv1}/book`, { method: 'POST', body: { slot_id: slotA } }, C1);
  ok('candidate 1 books slot A', book1.status === 200 && book1.d.booking.slot?.id === slotA && book1.d.booking.unbooked === false, JSON.stringify(book1.d));
  dash = (await j('/interviews/my', {}, C1)).d.find((m) => m.id === inv1);
  ok('the slot is now the candidate window (upcoming)', dash.window === 'upcoming' && new Date(dash.opens_at).getTime() === new Date(mySlots.slots.find((s) => s.id === slotA).starts_at).getTime() && !!dash.closes_at, JSON.stringify({ w: dash.window, o: dash.opens_at, c: dash.closes_at }));
  const full = await j(`/interviews/my/${inv2}/book`, { method: 'POST', body: { slot_id: slotA } }, C2);
  ok('slot A is full for candidate 2', full.status === 409 && /full/i.test(full.d.error), JSON.stringify(full.d));
  ok('candidate 2 sees slot A no more (full)', !(await j(`/interviews/my/${inv2}/slots`, {}, C2)).d.slots.some((s) => s.id === slotA));
  ok('candidate 2 books slot B', (await j(`/interviews/my/${inv2}/book`, { method: 'POST', body: { slot_id: slotB } }, C2)).status === 200);
  staffSlots = (await j(`/interviews/${bk}/slots`, {}, A)).d;
  ok('staff see the bookings per slot', staffSlots.slots.find((s) => s.id === slotA).booked === 1 && staffSlots.slots.find((s) => s.id === slotA).candidates[0]?.id === inv1 && staffSlots.slots.find((s) => s.id === slotB).free === 1 && staffSlots.unbooked.length === 0, JSON.stringify(staffSlots.slots.map((s) => [s.booked, s.free])));
  ok('candidate 1 moves to slot B (still before the cut-off)', (await j(`/interviews/my/${inv1}/book`, { method: 'POST', body: { slot_id: slotB } }, C1)).status === 200 && (await j(`/interviews/${bk}/slots`, {}, A)).d.slots.find((s) => s.id === slotA).booked === 0);
  ok('booking the same slot again is a no-op', (await j(`/interviews/my/${inv1}/book`, { method: 'POST', body: { slot_id: slotB } }, C1)).status === 200);
  await j(`/interviews/${bk}`, { method: 'PUT', body: { booking_cutoff_hours: 5 } }, A);
  const late = await j(`/interviews/my/${inv1}/book`, { method: 'POST', body: { slot_id: slotA } }, C1);
  ok('inside the cut-off the candidate can no longer change', late.status === 409 && (await j('/interviews/my', {}, C1)).d.find((m) => m.id === inv1).booking.can_change === false, JSON.stringify(late.d));
  ok('nor release the booking', (await j(`/interviews/my/${inv1}/book`, { method: 'DELETE' }, C1)).status === 409);
  const moved = await j(`/interviews/invites/${inv1}/book`, { method: 'POST', body: { slot_id: slotA } }, A);
  ok('staff can still move the candidate (cut-off does not apply)', moved.status === 200 && moved.d.slot?.id === slotA, JSON.stringify(moved.d));
  ok('assessor without manage cannot move candidates', (await j(`/interviews/invites/${inv1}/book`, { method: 'POST', body: { slot_id: slotB } }, AS)).status === 403);
  const invRows = (await j(`/interviews/${bk}/invites`, {}, A)).d;
  ok('invites list carries the slot', invRows.find((v) => v.id === inv1).slot_id === slotA && !!invRows.find((v) => v.id === inv1).slot_starts_at && invRows.find((v) => v.id === inv2).slot_id === slotB);
  const review = (await j(`/interviews/invites/${inv1}`, {}, A)).d;
  ok('review page shows the booked slot', review.invite.slot?.id === slotA && review.interview.attendance === 'slots', JSON.stringify(review.invite.slot));
  ok('capacity cannot drop below the bookings', (await j(`/interviews/${bk}/slots/${slotB}`, { method: 'PUT', body: { capacity: 0 } }, A)).status === 400 && (await j(`/interviews/${bk}/slots/${slotA}`, { method: 'PUT', body: { capacity: 1 } }, A)).status === 200);
  ok('slot label and capacity update', (await j(`/interviews/${bk}/slots/${slotB}`, { method: 'PUT', body: { capacity: 5, label: 'Panel 2' } }, A)).status === 200 && (await j(`/interviews/${bk}/slots`, {}, A)).d.slots.find((s) => s.id === slotB).label === 'Panel 2');
  const delBusy = await j(`/interviews/${bk}/slots/${slotB}`, { method: 'DELETE' }, A);
  ok('a booked slot is not deleted by accident', delBusy.status === 409 && delBusy.d.booked === 1, JSON.stringify(delBusy.d));
  const delForce = await j(`/interviews/${bk}/slots/${slotB}?force=1`, { method: 'DELETE' }, A);
  ok('forced removal releases the candidate', delForce.status === 200 && delForce.d.released === 1 && (await j('/interviews/my', {}, C2)).d.find((m) => m.id === inv2).window === 'unbooked', JSON.stringify(delForce.d));
  ok('unknown slot is 404', (await j(`/interviews/${bk}/slots/${slotB}`, { method: 'PUT', body: { capacity: 2 } }, A)).status === 404 && (await j(`/interviews/${bk}/slots/${slotB}`, { method: 'DELETE' }, A)).status === 404);
  const shifted = await j(`/interviews/${bk}/slots/${slotA}`, { method: 'PUT', body: { starts_at: at(-60e3), ends_at: at(30 * 60e3) } }, A);
  ok('moving a booked slot notifies its candidate', shifted.status === 200 && shifted.d.notified === 1, JSON.stringify(shifted.d));
  const runNow = (await j(`/interviews/my/${inv1}`, {}, C1)).d;
  ok('the slot has started: the runner is open with the questions', runNow.window === 'open' && runNow.questions.length === 1 && runNow.timed === false && runNow.booking.slot.id === slotA, JSON.stringify({ w: runNow.window, q: runNow.questions.length }));
  ok('Start works inside the slot', (await j(`/interviews/my/${inv1}/start`, { method: 'POST' }, C1)).status === 200);
  ok('a started candidate cannot be moved any more', (await j(`/interviews/invites/${inv1}/book`, { method: 'POST', body: { slot_id: slotA } }, A)).status === 409);
  ok('attendance cannot change while someone is answering', (await j(`/interviews/${bk}`, { method: 'PUT', body: { attendance: 'anytime' } }, A)).status === 409);
  ok('the live wall lists the candidate once they heartbeat', (await j(`/interviews/my/${inv1}/frames`, { method: 'POST', body: {} }, C1)).status === 200 && (await j('/interviews/live', {}, A)).d.some((r) => r.id === inv1));
  ok('candidate answers and submits inside the slot', (await j(`/interviews/my/${inv1}/answer/${runNow.questions[0].id}`, { method: 'PUT', body: { text: 'Because I care about customers.' } }, C1)).status === 200 && (await j(`/interviews/my/${inv1}/submit`, { method: 'POST' }, C1)).status === 200);
  await j(`/interviews/${bk}`, { method: 'DELETE' }, A);

  // live interviews: fixed session shares the time and link; booked slots carry their own link
  const ls = (await j('/interviews', { method: 'POST', body: { title: 'Panel session', mode: 'live', attendance: 'session', opens_at: at(24 * H), meeting_url: 'https://meet.example.com/panel' } }, A)).d.id;
  let l = (await j(`/interviews/${ls}`, {}, A)).d;
  ok('live fixed session is not timed and keeps its link', l.attendance === 'session' && l.timed === false && l.meeting_url === 'https://meet.example.com/panel' && l.closes_at == null, JSON.stringify({ att: l.attendance, timed: l.timed, url: l.meeting_url }));
  await j(`/interviews/${ls}/competencies`, { method: 'POST', body: { name: 'Fit', weight: 100 } }, A);
  const lsPrev = (await j(`/interviews/${ls}/email-preview`, {}, A)).d;
  ok('live session email names the date', /It takes place on/.test(lsPrev.body) && /interview room/i.test(lsPrev.body) && !/meeting link/i.test(lsPrev.body), lsPrev.body.replace(/s+/g, ' ').slice(0, 120));
  await j(`/interviews/${ls}`, { method: 'PUT', body: { status: 'open' } }, A);
  await j(`/interviews/${ls}/send`, { method: 'POST', body: { user_ids: [c1] } }, A);
  const lsInv = (await j(`/interviews/${ls}/invites`, {}, A)).d[0];
  ok('staff invites show the shared session time and link', new Date(lsInv.scheduled_at).getTime() === new Date(l.opens_at).getTime() && lsInv.meeting_url === 'https://meet.example.com/panel', JSON.stringify(lsInv));
  const lsMy = (await j(`/interviews/my/${lsInv.id}`, {}, C1)).d;
  ok('candidate sees the session time and the Join link', lsMy.mode === 'live' && new Date(lsMy.scheduled_at).getTime() === new Date(l.opens_at).getTime() && lsMy.meeting_url === 'https://meet.example.com/panel', JSON.stringify(lsMy));
  ok('dashboard card agrees', (await j('/interviews/my', {}, C1)).d.find((m) => m.id === lsInv.id)?.meeting_url === 'https://meet.example.com/panel');

  // the interview room: the candidate waits for the time (or an interviewer), signalling mailboxes, end
  const early = await j(`/interviews/my/${lsInv.id}/room/join`, { method: 'POST', body: {} }, C1);
  ok('candidate cannot enter the room long before the time', early.status === 409 && /opens 30 minutes/.test(early.d.error) && !!early.d.opens_at, JSON.stringify(early.d));
  ok('assessor without manage rights cannot run the room', (await j(`/interviews/invites/${lsInv.id}/room/join`, { method: 'POST', body: {} }, AS)).status === 403);

  // the panel: the creator invites a colleague, who may then run the room and score, even without the general permission
  const cand1 = users.find((u) => u.email === 'candidate1@exam.local');
  const pn0 = await j(`/interviews/${ls}/panel`, {}, A);
  ok('panel starts empty and lists the staff who can be invited', pn0.status === 200 && pn0.d.panel.length === 0 && pn0.d.staff.some((u) => u.id === assessor.id) && !pn0.d.staff.some((u) => u.id === cand1.id), JSON.stringify(pn0.d).slice(0, 200));
  ok('a viewer cannot invite to the panel', (await j(`/interviews/${ls}/panel`, { method: 'POST', body: { user_id: assessor.id } }, AS)).status === 403);
  ok('candidates cannot sit on the panel', (await j(`/interviews/${ls}/panel`, { method: 'POST', body: { user_id: cand1.id } }, A)).status === 404);
  const pa = await j(`/interviews/${ls}/panel`, { method: 'POST', body: { user_id: assessor.id, message: 'Please join us for this one.' } }, A);
  ok('the creator adds an interviewer to the panel', pa.status === 201 && pa.d.user_id === assessor.id && pa.d.email === 'assessor@exam.local' && !!pa.d.invited_by_name, JSON.stringify(pa.d));
  ok('not twice', (await j(`/interviews/${ls}/panel`, { method: 'POST', body: { user_id: assessor.id } }, A)).status === 409);
  const pn1 = (await j(`/interviews/${ls}/panel`, {}, A)).d;
  ok('the panel lists them and they are no longer invitable', pn1.panel.length === 1 && pn1.panel[0].user_id === assessor.id && !pn1.staff.some((u) => u.id === assessor.id), JSON.stringify(pn1).slice(0, 200));
  const pj = await j(`/interviews/invites/${lsInv.id}/room/join`, { method: 'POST', body: {} }, AS);
  ok('a panel member may enter the room as an interviewer', pj.status === 200 && pj.d.me?.role === 'interviewer' && !!pj.d.peer_id, JSON.stringify(pj.d).slice(0, 160));
  ok('and leave it again', (await j(`/interviews/invites/${lsInv.id}/room/leave`, { method: 'POST', body: { peer_id: pj.d.peer_id } }, AS)).status === 200 && (await j(`/interviews/invites/${lsInv.id}/room`, {}, AS)).d.participants.length === 0);
  // without any general permission the panel member still sees their panel interviews, and only those
  await j(`/users/${assessor.id}/permissions`, { method: 'PUT', body: { permissions: { ...assessor.permissions, view_interviews: false, manage_interviews: false } } }, A);
  const pl = await j('/interviews', {}, AS);
  ok('a panel member without the permission sees only their panel interviews', pl.status === 200 && pl.d.length === 1 && pl.d[0].id === ls, JSON.stringify(pl.d).slice(0, 200));
  const pst = (await j('/interviews/status', {}, AS)).d;
  ok('status opens the Interviews area for them, read-only', pst.can_view === true && pst.can_manage === false && pst.panel_only === true, JSON.stringify(pst));
  const pget = await j(`/interviews/${ls}`, {}, AS);
  ok('they can open the interview and run it, not manage it', pget.status === 200 && pget.d.can_manage === false && pget.d.can_run === true, JSON.stringify(pget.d).slice(0, 120));
  ok('the live wall stays empty for them', (await j('/interviews/live', {}, AS)).status === 200 && (await j('/interviews/live', {}, AS)).d.length === 0);
  ok('they cannot create interviews', (await j('/interviews', { method: 'POST', body: { title: 'X', mode: 'live' } }, AS)).status === 403);
  await j(`/users/${assessor.id}/permissions`, { method: 'PUT', body: { permissions: { ...assessor.permissions, view_interviews: true, manage_interviews: false } } }, A);
  // a guest (client-side observer) can sit on the panel as well
  const gmail = `panel-guest-${Date.now()}@client.example.com`;
  const gu = await j('/users', { method: 'POST', body: { name: 'Grace Guest', email: gmail, role: 'guest', guest_hours: 48 } }, A);
  let G = (await login(gmail, gu.d.temp_password)).token;
  await j('/auth/change-password', { method: 'POST', body: { current_password: gu.d.temp_password, new_password: 'Grace-Guest-Pass1' } }, G);
  G = (await login(gmail, 'Grace-Guest-Pass1')).token;
  ok('a guest off every panel has no interviews', (await j('/interviews', {}, G)).status === 403 && (await j('/interviews/status', {}, G)).d.can_view === false);
  ok('the guest is offered in the panel picker', (await j(`/interviews/${ls}/panel`, {}, A)).d.staff.some((u) => u.id === gu.d.id && u.role === 'guest'));
  const ga = await j(`/interviews/${ls}/panel`, { method: 'POST', body: { user_id: gu.d.id } }, A);
  ok('the creator puts the guest on the panel', ga.status === 201 && ga.d.role === 'guest', JSON.stringify(ga.d));
  ok('the guest now sees that interview only, read-only, and may run it', (await j('/interviews', {}, G)).d.map((x) => x.id).join() === String(ls) && (await j('/interviews/status', {}, G)).d.can_view === true && (await j(`/interviews/${ls}`, {}, G)).d.can_run === true && (await j(`/interviews/${ls}`, {}, G)).d.can_manage === false);
  const gj = await j(`/interviews/invites/${lsInv.id}/room/join`, { method: 'POST', body: {} }, G);
  ok('the guest enters the room as an interviewer', gj.status === 200 && gj.d.me?.role === 'interviewer', JSON.stringify(gj.d).slice(0, 120));
  ok('and leaves', (await j(`/interviews/invites/${lsInv.id}/room/leave`, { method: 'POST', body: { peer_id: gj.d.peer_id } }, G)).status === 200 && (await j(`/interviews/invites/${lsInv.id}/room`, {}, A)).d.participants.length === 0);
  ok('the guest cannot invite others nor create interviews', (await j(`/interviews/${ls}/panel`, { method: 'POST', body: { user_id: assessor.id } }, G)).status === 403 && (await j('/interviews', { method: 'POST', body: { title: 'X' } }, G)).status === 403);
  const gp = (await j(`/interviews/${ls}/panel`, {}, A)).d.panel.find((p) => p.user_id === gu.d.id);
  ok('removing the guest closes the interviews again', (await j(`/interviews/${ls}/panel/${gp.id}`, { method: 'DELETE' }, A)).status === 200 && (await j('/interviews', {}, G)).status === 403);
  const sj = await j(`/interviews/invites/${lsInv.id}/room/join`, { method: 'POST', body: {} }, A);
  ok('interviewer joins the room', sj.status === 200 && !!sj.d.peer_id && Array.isArray(sj.d.ice_servers) && sj.d.room.participants.length === 1 && sj.d.candidate?.email === 'candidate1@exam.local' && sj.d.room.started_at === null, JSON.stringify(sj.d).slice(0, 200));
  const cj = await j(`/interviews/my/${lsInv.id}/room/join`, { method: 'POST', body: {} }, C1);
  ok('with an interviewer in, the candidate may join early', cj.status === 200 && cj.d.room.participants.length === 2 && !!cj.d.room.started_at && cj.d.interview.title === 'Panel session', JSON.stringify(cj.d).slice(0, 200));
  ok('joining turns the invite in progress', (await j(`/interviews/${ls}/invites`, {}, A)).d[0].status === 'in_progress');
  ok('offer reaches the candidate mailbox', (await j(`/interviews/invites/${lsInv.id}/room/signal`, { method: 'POST', body: { peer_id: sj.d.peer_id, to: cj.d.peer_id, type: 'offer', payload: { sdp: 'v=0 offer' } } }, A)).status === 200);
  const cp = await j(`/interviews/my/${lsInv.id}/room/poll`, { method: 'POST', body: { peer_id: cj.d.peer_id, cam: false } }, C1);
  ok('candidate polls: sees the interviewer and the offer', cp.status === 200 && cp.d.messages.length === 1 && cp.d.messages[0].type === 'offer' && cp.d.messages[0].from === sj.d.peer_id && cp.d.messages[0].payload.sdp === 'v=0 offer' && cp.d.participants.length === 2, JSON.stringify(cp.d));
  ok('the mailbox is drained once read', (await j(`/interviews/my/${lsInv.id}/room/poll`, { method: 'POST', body: { peer_id: cj.d.peer_id } }, C1)).d.messages.length === 0);
  await j(`/interviews/my/${lsInv.id}/room/signal`, { method: 'POST', body: { peer_id: cj.d.peer_id, to: sj.d.peer_id, type: 'answer', payload: { sdp: 'v=0 answer' } } }, C1);
  const sp = await j(`/interviews/invites/${lsInv.id}/room/poll`, { method: 'POST', body: { peer_id: sj.d.peer_id } }, A);
  ok('interviewer polls: the answer and the candidate camera flag', sp.d.messages[0]?.type === 'answer' && sp.d.participants.find((p) => p.peer_id === cj.d.peer_id)?.cam === false, JSON.stringify(sp.d));
  ok('a wrong peer id is refused', (await j(`/interviews/my/${lsInv.id}/room/poll`, { method: 'POST', body: { peer_id: 'nope' } }, C1)).status === 403);
  ok('signalling to someone who is not in the room is 404', (await j(`/interviews/invites/${lsInv.id}/room/signal`, { method: 'POST', body: { peer_id: sj.d.peer_id, to: 'ghost', type: 'offer', payload: {} } }, A)).status === 404);
  ok('unknown signal types are refused', (await j(`/interviews/invites/${lsInv.id}/room/signal`, { method: 'POST', body: { peer_id: sj.d.peer_id, to: cj.d.peer_id, type: 'hack', payload: {} } }, A)).status === 400);
  ok('room state for staff', (await j(`/interviews/invites/${lsInv.id}/room`, {}, A)).d.participants.length === 2);
  const en = await j(`/interviews/invites/${lsInv.id}/room/end`, { method: 'POST', body: {} }, A);
  ok('interviewer ends the room', en.status === 200 && !!en.d.ended_at && en.d.status === 'submitted', JSON.stringify(en.d));
  ok('the candidate learns it ended on the next poll', !!(await j(`/interviews/my/${lsInv.id}/room/poll`, { method: 'POST', body: { peer_id: cj.d.peer_id } }, C1)).d.ended_at);
  ok('and cannot join again', (await j(`/interviews/my/${lsInv.id}/room/join`, { method: 'POST', body: {} }, C1)).status === 409);
  ok('the interview is submitted for review', (await j(`/interviews/${ls}/invites`, {}, A)).d[0].status === 'submitted' && (await j(`/interviews/invites/${lsInv.id}`, {}, A)).d.invite.status === 'submitted');
  const lsComps = (await j(`/interviews/${ls}`, {}, A)).d.competencies;
  const psc = await j(`/interviews/invites/${lsInv.id}/scorecard`, { method: 'POST', body: { scores: Object.fromEntries(lsComps.map((c) => [c.id, 4])), recommendation: 'yes' } }, AS);
  ok('a panel member fills their own scorecard', psc.status === 200 || psc.status === 201, JSON.stringify(psc.d).slice(0, 160));
  ok('the review shows the panel member can run but not manage', (await j(`/interviews/invites/${lsInv.id}`, {}, AS)).d.can_run === true && (await j(`/interviews/invites/${lsInv.id}`, {}, AS)).d.can_manage === false);
  const pn2 = (await j(`/interviews/${ls}/panel`, {}, A)).d;
  ok('the creator removes them from the panel', (await j(`/interviews/${ls}/panel/${pn2.panel[0].id}`, { method: 'DELETE' }, A)).status === 200 && (await j(`/interviews/${ls}/panel`, {}, A)).d.panel.length === 0);
  ok('off the panel, the room and scorecard are closed to them again', (await j(`/interviews/invites/${lsInv.id}/room/join`, { method: 'POST', body: {} }, AS)).status === 403 && (await j(`/interviews/invites/${lsInv.id}/scorecard`, { method: 'POST', body: { scores: {}, recommendation: 'yes' } }, AS)).status === 403);
  const pmail = (await j('/company/outbox', {}, A)).d || [];
  ok('the panel mail went out with the link', pmail.some((m) => /interview panel/i.test(m.subject || '') && m.to_email === 'assessor@exam.local' && /Please join us/.test(m.body || '') && m.body.includes(`/interviews/${ls}`)), JSON.stringify(pmail.slice(0, 2).map((m) => m.subject)));
  await j(`/interviews/${ls}`, { method: 'DELETE' }, A);

  const lb = (await j('/interviews', { method: 'POST', body: { title: 'One-to-one interviews', mode: 'live', attendance: 'slots', meeting_url: 'https://meet.example.com/default' } }, A)).d.id;
  await j(`/interviews/${lb}/competencies`, { method: 'POST', body: { name: 'Fit', weight: 100 } }, A);
  await j(`/interviews/${lb}`, { method: 'PUT', body: { status: 'open' } }, A);
  await j(`/interviews/${lb}/send`, { method: 'POST', body: { user_ids: [c1] } }, A);
  const lbInv = (await j(`/interviews/${lb}/invites`, {}, A)).d[0];
  const lbSlots = (await j(`/interviews/${lb}/slots`, { method: 'POST', body: { slots: [{ starts_at: at(26 * H), ends_at: at(26.5 * H), capacity: 1, meeting_url: 'https://meet.example.com/room-1' }, { starts_at: at(27 * H), ends_at: at(27.5 * H), capacity: 1 }] } }, A)).d.ids;
  let lbMy = (await j(`/interviews/my/${lbInv.id}`, {}, C1)).d;
  ok('live, unbooked: no time, no link yet', lbMy.mode === 'live' && lbMy.scheduled_at == null && lbMy.meeting_url == null && lbMy.booking.unbooked === true, JSON.stringify(lbMy));
  ok('candidate books the room with its own link', (await j(`/interviews/my/${lbInv.id}/book`, { method: 'POST', body: { slot_id: lbSlots[0] } }, C1)).d.meeting_url === 'https://meet.example.com/room-1');
  lbMy = (await j(`/interviews/my/${lbInv.id}`, {}, C1)).d;
  ok('live booking sets the candidate time and link', lbMy.scheduled_at != null && lbMy.meeting_url === 'https://meet.example.com/room-1' && lbMy.booking.slot.id === lbSlots[0], JSON.stringify(lbMy));
  ok('a slot without its own link uses the interview default', (await j(`/interviews/my/${lbInv.id}/book`, { method: 'POST', body: { slot_id: lbSlots[1] } }, C1)).d.meeting_url === 'https://meet.example.com/default');
  const rel = await j(`/interviews/my/${lbInv.id}/book`, { method: 'DELETE' }, C1);
  ok('candidate releases the booking before the cut-off', rel.status === 200 && rel.d.booking.unbooked === true && (await j(`/interviews/${lb}/slots`, {}, A)).d.slots.every((s) => s.booked === 0), JSON.stringify(rel.d));
  ok('staff place the candidate and can take them out again', (await j(`/interviews/invites/${lbInv.id}/book`, { method: 'POST', body: { slot_id: lbSlots[1] } }, A)).status === 200 && (await j(`/interviews/invites/${lbInv.id}/book`, { method: 'POST', body: { slot_id: null } }, A)).d.slot === null);
  const dup = await j(`/interviews/${lb}/duplicate`, { method: 'POST' }, A);
  const dupIv = (await j(`/interviews/${dup.d.id}`, {}, A)).d;
  ok('duplicate keeps the attendance settings but not the slots', dupIv.attendance === 'slots' && dupIv.meeting_url === 'https://meet.example.com/default' && dupIv.slot_count === 0, JSON.stringify({ att: dupIv.attendance, slots: dupIv.slot_count }));
  await j(`/interviews/${dup.d.id}`, { method: 'DELETE' }, A);
  await j(`/interviews/${lb}`, { method: 'DELETE' }, A);
}


flush();
