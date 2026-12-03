// The Psychometrics stage, and assigning an exam or a psychometric assessment
// at the moment a candidate enters the stage that asks for one.
import 'dotenv/config';
const { pool } = await import('../../src/db.js');
const { officeKind, isPdf, converter } = await import('../../src/documents/convert.js');

const B = (process.env.API_URL || 'http://localhost:4330') + '/api';
let out = [];
const ok = (n, c, x = '') => { out.push(`${c ? 'PASS' : 'FAIL'} ${n}${x && !c ? ' — ' + (typeof x === 'string' ? x : JSON.stringify(x)).slice(0, 400) : ''}`); if (!c) process.exitCode = 1; };
const j = async (path, opts = {}, token) => {
  const r = await fetch(B + path, { ...opts, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: opts.body ? JSON.stringify(opts.body) : undefined });
  let d = null; try { d = await r.json(); } catch { /* not JSON */ }
  return { status: r.status, d };
};
const login = async (email, password) => (await j('/auth/login', { method: 'POST', body: { email, password } })).d?.token;
const S = await login('super@signhire.local', 'super123');
const A = await login('admin@exam.local', 'admin123');
const companyId = JSON.parse(Buffer.from(A.split('.')[1], 'base64url').toString()).company_id;
const stamp = Date.now().toString().slice(-6);
await j(`/super/companies/${companyId}/careers`, { method: 'POST', body: { enabled: true } }, S);
await j(`/super/companies/${companyId}/psychometric`, { method: 'POST', body: { enabled: true } }, S);

// ---- the stages
const stages = (await j('/careers/stages', {}, A)).d;
const names = stages.map((s) => s.name);
const exam = stages.find((s) => s.assigns === 'exam'), psy = stages.find((s) => s.assigns === 'psychometric'), first = stages.find((s) => s.kind === 'open');
ok('the pipeline has a Psychometrics stage right after the stage that assigns an exam', !!exam && !!psy && psy.position === exam.position + 1 && psy.creates_account === 1, names);
ok('only those two stages ask for something', stages.filter((s) => s.assigns).length === 2 && !stages.find((s) => s.kind !== 'open')?.assigns);
ok('positions are a clean sequence', stages.every((s, i) => i === 0 || s.position > stages[i - 1].position));
const again = (await j('/careers/stages', {}, A)).d;
ok('the stage is added once, not on every visit', again.length === stages.length);

// an organisation whose pipeline was made before the stage existed gets it once; removing it sticks
const [co] = await pool.query("INSERT INTO companies (name, slug, careers_enabled, is_active) VALUES (?, ?, 1, 1)", [`Old Pipeline ${stamp}`, `old-pipe-${stamp}`]);
for (const [i, s] of [['New', 'open'], ['Assessment', 'open'], ['Interview', 'open'], ['Hired', 'hired'], ['Rejected', 'rejected']].entries()) await pool.query('INSERT INTO pipeline_stages (company_id, name, kind, position) VALUES (?, ?, ?, ?)', [co.insertId, s[0], s[1], i]);
const { ensureStages } = await import('../../src/careers/pipeline.js');
const old = await ensureStages(co.insertId);
ok('an older pipeline gets Psychometrics after Assessment, and Assessment starts asking for an exam', old.map((s) => s.name).join() === 'New,Assessment,Psychometrics,Interview,Hired,Rejected' && old[1].assigns === 'exam' && old[2].assigns === 'psychometric', old.map((s) => `${s.name}:${s.assigns}`));
await pool.query("DELETE FROM pipeline_stages WHERE company_id = ? AND name = 'Psychometrics'", [co.insertId]);
ok('an organisation that removes the stage does not get it back', (await ensureStages(co.insertId)).every((s) => s.name !== 'Psychometrics'));
await pool.query('DELETE FROM pipeline_stages WHERE company_id = ?', [co.insertId]); await pool.query('DELETE FROM companies WHERE id = ?', [co.insertId]);

// ---- what can be picked
const [ex] = await pool.query("INSERT INTO exams (company_id, code, title, duration_minutes, status, created_by) SELECT ?, ?, ?, 45, 'published', id FROM users WHERE email = 'admin@exam.local'", [companyId, `AS-${stamp}`, `Assign Exam ${stamp}`]);
const [gone] = await pool.query("INSERT INTO exams (company_id, code, title, duration_minutes, status, deleted_at, created_by) SELECT ?, ?, ?, 45, 'published', NOW(), id FROM users WHERE email = 'admin@exam.local'", [companyId, `AD-${stamp}`, `Deleted Exam ${stamp}`]);
const [tst] = await pool.query("INSERT INTO psychometric_tests (company_id, is_standard, title, scale_points, status) VALUES (NULL, 1, ?, 5, 'published')", [`Assign Test ${stamp}`]);
const [hidden] = await pool.query("INSERT INTO psychometric_tests (company_id, is_standard, title, scale_points, status) VALUES (NULL, 1, ?, 5, 'draft')", [`Draft Test ${stamp}`]);
const opt = await j('/careers/assign-options?kind=exam', {}, A);
ok('the exams of the organisation can be picked, never a deleted one', opt.status === 200 && opt.d.items.some((x) => x.id === ex.insertId && /45 min/.test(x.detail)) && !opt.d.items.some((x) => x.id === gone.insertId), opt.d);
const popt = await j('/careers/assign-options?kind=psychometric', {}, A);
ok('published psychometric assessments of the platform can be picked, never a draft', popt.d.items.some((x) => x.id === tst.insertId) && !popt.d.items.some((x) => x.id === hidden.insertId), popt.d);
ok('the list needs a kind and a signed-in member of staff', (await j('/careers/assign-options?kind=nope', {}, A)).status === 400 && (await j('/careers/assign-options?kind=exam')).status === 401);
await j(`/super/companies/${companyId}/psychometric`, { method: 'POST', body: { enabled: false } }, S);
const off = await j('/careers/assign-options?kind=psychometric', {}, A);
ok('with psychometric assessments switched off the window says so', off.d.items.length === 0 && /not switched on/.test(off.d.unavailable));
await j(`/super/companies/${companyId}/psychometric`, { method: 'POST', body: { enabled: true } }, S);

// ---- moving candidates
const job = (await j('/careers/jobs', { method: 'POST', body: { title: `Assign role ${stamp}`, description: 'A position for the assign-on-move checks.', status: 'published' } }, A)).d;
const person = async (n) => {
  const email = `assign-${n}-${stamp}@example.com`;
  const [r] = await pool.query("INSERT INTO applicants (company_id, job_id, source, name, email, status, applied_at, stage_id, stage_changed_at, consent_at) VALUES (?, ?, 'job', ?, ?, 'new', NOW(), ?, NOW(), NOW())", [companyId, job.id, `Assign Person ${n}`, email, first.id]);
  return { id: r.insertId, email };
};
const p1 = await person(1), p2 = await person(2), p3 = await person(3);
const m1 = await j(`/careers/applicants/${p1.id}/stage`, { method: 'PUT', body: { stage_id: exam.id, exam_id: ex.insertId } }, A);
const [[u1]] = await pool.query('SELECT candidate_user_id AS id FROM applicants WHERE id = ?', [p1.id]);
const [[as1]] = await pool.query('SELECT COUNT(*) AS n FROM assignments WHERE exam_id = ? AND candidate_id = ?', [ex.insertId, u1.id]);
const [[mail1]] = await pool.query('SELECT COUNT(*) AS n FROM mail_outbox WHERE to_email = ? AND subject LIKE ?', [p1.email, 'New exam assigned%']);
ok('moving into the exam stage with an exam picked creates the account and assigns the exam', m1.status === 200 && m1.d.account_created === true && m1.d.assigned?.kind === 'exam' && m1.d.assigned.title === `Assign Exam ${stamp}` && m1.d.assigned.already === false && as1.n === 1, m1.d);
ok('the candidate is told about the exam by email', mail1.n === 1);
const m1b = await j(`/careers/applicants/${p1.id}/stage`, { method: 'PUT', body: { stage_id: exam.id, exam_id: ex.insertId } }, A);
ok('assigning the same exam again changes nothing', m1b.d.assigned?.already === true && (await pool.query('SELECT COUNT(*) AS n FROM assignments WHERE exam_id = ? AND candidate_id = ?', [ex.insertId, u1.id]))[0][0].n === 1);
const m2 = await j(`/careers/applicants/${p2.id}/stage`, { method: 'PUT', body: { stage_id: exam.id } }, A);
ok('moving without picking assigns nothing', m2.status === 200 && m2.d.assigned === null && m2.d.assign_warning === null && m2.d.account_created === true);
const m3 = await j(`/careers/applicants/${p3.id}/stage`, { method: 'PUT', body: { stage_id: exam.id, exam_id: gone.insertId } }, A);
ok('a deleted exam is refused, and the move still happens', m3.status === 200 && m3.d.assigned === null && /not available/.test(m3.d.assign_warning) && m3.d.stage_id === exam.id, m3.d);
const m4 = await j(`/careers/applicants/${p1.id}/stage`, { method: 'PUT', body: { stage_id: psy.id, test_id: tst.insertId } }, A);
const [[inv]] = await pool.query('SELECT COUNT(*) AS n FROM psychometric_invites WHERE test_id = ? AND candidate_id = ?', [tst.insertId, u1.id]);
const [[mail2]] = await pool.query('SELECT COUNT(*) AS n FROM mail_outbox WHERE to_email = ? AND subject LIKE ?', [p1.email, 'Assessment invitation%']);
ok('moving into Psychometrics with an assessment picked invites the candidate and tells them', m4.d.assigned?.kind === 'psychometric' && m4.d.assigned.already === false && inv.n === 1 && mail2.n === 1, m4.d);
const m5 = await j(`/careers/applicants/${p2.id}/stage`, { method: 'PUT', body: { stage_id: psy.id, test_id: hidden.insertId, exam_id: ex.insertId } }, A);
ok('a draft assessment is refused, and an exam is not assigned in the psychometric stage', m5.d.assigned === null && /not available/.test(m5.d.assign_warning) && (await pool.query('SELECT COUNT(*) AS n FROM assignments a JOIN applicants p ON p.candidate_user_id = a.candidate_id WHERE p.id = ? AND a.exam_id = ?', [p2.id, ex.insertId]))[0][0].n === 0, m5.d);
const m6 = await j(`/careers/applicants/${p3.id}/stage`, { method: 'PUT', body: { stage_id: first.id, exam_id: ex.insertId } }, A);
ok('a stage that asks for nothing assigns nothing, whatever is sent', m6.d.assigned === null && m6.d.assign_warning === null);
const [[other]] = await pool.query("SELECT e.id FROM exams e WHERE e.company_id <> ? LIMIT 1", [companyId]);
if (other) ok('an exam of another organisation cannot be assigned', (await j(`/careers/applicants/${p3.id}/stage`, { method: 'PUT', body: { stage_id: exam.id, exam_id: other.id } }, A)).d.assigned === null);

// ---- Word and Excel files: recognised by their content and their name together
const zip = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(40)]);
const ole = Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), Buffer.alloc(40)]);
ok('Word and Excel files are recognised by content and name together', officeKind(zip, 'a.docx') === 'docx' && officeKind(zip, 'a.XLSX') === 'xlsx' && officeKind(ole, 'old.doc') === 'doc' && officeKind(ole, 'old.xls') === 'xls'
  && officeKind(zip, 'a.pdf') === null && officeKind(zip, 'a.zip') === null && officeKind(ole, 'a.docx') === null && officeKind(Buffer.from('plain text here'), 'a.docx') === null && isPdf(Buffer.from('%PDF-1.7 x')) && !isPdf(zip));
const types = await j('/documents/upload-types', {}, A);
if (types.status === 200) {
  ok('the page is told whether Word and Excel can be converted here', types.d.pdf === true && types.d.office === !!converter(), types.d);
  const word = await j('/documents', { method: 'POST', body: { file: zip.toString('base64'), file_name: 'letter.docx' } }, A);
  ok(converter() ? 'a Word file that is not a real document is refused with a plain reason' : 'without a converter a Word file is refused with what to do instead', word.status === 400 && /Save (it|the file) as PDF/.test(word.d.error), word.d);
  ok('other kinds of file are refused', (await j('/documents', { method: 'POST', body: { file: zip.toString('base64'), file_name: 'archive.zip' } }, A)).status === 400 && (await j('/documents', { method: 'POST', body: { file: Buffer.from('MZ program').toString('base64'), file_name: 'run.docx' } }, A)).status === 400);
} else out.push('SKIP document upload checks (documents are not switched on for this organisation)');

// ---- a stage can be set to email the candidate when they are dropped from it
{
  const rejected = stages.find((s) => s.kind === 'rejected');
  const noticesWas = (await j('/company/candidate-notices', {}, A)).d;
  await j('/company/candidate-notices', { method: 'PUT', body: { stage_change: false } }, A);
  const dropMails = async (email) => (await pool.query("SELECT COUNT(*) AS n FROM mail_outbox WHERE to_email = ? AND subject LIKE '%an update on your application'", [email]))[0][0].n;
  const d1 = await person(11), d2 = await person(12);
  ok('by default no stage emails a dropped candidate', stages.every((s) => s.notify_drop === 0));
  const saved = await j('/careers/stages', { method: 'PUT', body: { stages: stages.map((s) => (s.id === first.id ? { ...s, notify_drop: 1 } : s)) } }, A);
  ok('the switch is kept per stage, on open stages only', saved.status === 200 && saved.d.find((s) => s.id === first.id).notify_drop === 1 && saved.d.filter((s) => s.notify_drop).length === 1
    && (await j('/careers/stages', { method: 'PUT', body: { stages: saved.d.map((s) => (s.kind === 'rejected' ? { ...s, notify_drop: 1 } : s)) } }, A)).d.find((s) => s.kind === 'rejected').notify_drop === 0, saved.d);
  const drop1 = await j(`/careers/applicants/${d1.id}/stage`, { method: 'PUT', body: { stage_id: rejected.id, drop_reason: 'Salary expectations' } }, A);
  const [[mail]] = await pool.query("SELECT body FROM mail_outbox WHERE to_email = ? ORDER BY id DESC LIMIT 1", [d1.email]);
  ok('a candidate dropped from that stage is told by email, without the reason', drop1.status === 200 && drop1.d.candidate_notified === true && (await dropMails(d1.email)) === 1 && /will not be taking it further/.test(mail.body) && !/Salary/.test(mail.body), { d: drop1.d, mail });
  await j(`/careers/applicants/${d2.id}/stage`, { method: 'PUT', body: { stage_id: exam.id } }, A);
  const drop2 = await j(`/careers/applicants/${d2.id}/stage`, { method: 'PUT', body: { stage_id: rejected.id, drop_reason: 'Salary expectations' } }, A);
  ok('a candidate dropped from a stage without the switch is not emailed', drop2.status === 200 && drop2.d.candidate_notified === false && (await dropMails(d2.email)) === 0);
  const back = await j(`/careers/applicants/${d1.id}/stage`, { method: 'PUT', body: { stage_id: first.id } }, A);
  ok('moving between open stages still follows the general switch only', back.status === 200 && back.d.candidate_notified === false);
  await j('/careers/stages', { method: 'PUT', body: { stages } }, A);
  await j('/company/candidate-notices', { method: 'PUT', body: { stage_change: noticesWas.stage_change } }, A);
}

// ---- the organisation's own email templates, picked per stage
{
  const AS = await login('assessor@exam.local', 'assess123');
  const E = '/careers/email-templates';
  const rejected = stages.find((s) => s.kind === 'rejected');
  const noticesWas = (await j('/company/candidate-notices', {}, A)).d;
  await j('/company/candidate-notices', { method: 'PUT', body: { stage_change: false } }, A);
  const lastTo = async (email) => (await pool.query('SELECT subject, body FROM mail_outbox WHERE to_email = ? ORDER BY id DESC LIMIT 1', [email]))[0][0];
  const countTo = async (email) => (await pool.query('SELECT COUNT(*) AS n FROM mail_outbox WHERE to_email = ?', [email]))[0][0].n;
  const list0 = await j(E, {}, A);
  ok('an organisation starts with a few ready-made templates, given once', list0.status === 200 && list0.d.templates.length >= 5 && list0.d.templates.some((t) => t.name === 'Candidate rejection') && list0.d.placeholders.some((p) => p.key === 'candidate_name')
    && (await j(E, {}, A)).d.templates.length === list0.d.templates.length);
  const bad = await j(E, { method: 'POST', body: { name: '', subject: 'x', body: 'long enough text' } }, A);
  const made = await j(E, { method: 'POST', body: { name: `Drop note ${stamp}`, subject: 'About {{job_position_name}} at {{company_name}}', body: 'Dear {{candidate_name}},\n\nYou are no longer in {{stage_name}}. {{unknown_word}} stays.\n\n{{ company_name }}' } }, A);
  const enter = await j(E, { method: 'POST', body: { name: `Welcome step ${stamp}`, subject: 'Next step for {{candidate_name}}', body: 'Hello {{candidate_name}}, you are now in {{stage_name}}.' } }, A);
  ok('a template needs a name, a subject and a text; names are unique; only admins write them', bad.status === 400 && made.status === 201 && enter.status === 201
    && (await j(E, { method: 'POST', body: { name: `drop NOTE ${stamp}`, subject: 'x', body: 'long enough text' } }, A)).status === 409 && (await j(E, { method: 'POST', body: { name: 'By assessor', subject: 'x', body: 'long enough text' } }, AS)).status === 403
    && (await j(E, {}, AS)).status === 200);
  const prev = await j(`${E}/preview`, { method: 'POST', body: { subject: 'Hi {{candidate_name}}', body: '{{job_position_name}} / {{nope}}' } }, A);
  ok('the preview fills the known words and leaves the others', prev.d.subject === 'Hi Aline Uwimana' && prev.d.body === 'Finance Officer / {{nope}}', prev.d);
  const saved = await j('/careers/stages', { method: 'PUT', body: { stages: stages.map((s) => (s.id === first.id ? { ...s, drop_template_id: made.d.id } : s.id === exam.id ? { ...s, enter_template_id: enter.d.id } : s.kind === 'rejected' ? { ...s, drop_template_id: made.d.id, enter_template_id: 99999999 } : s)) } }, A);
  ok('a stage keeps the template to send on entering and the one for candidates dropped from it', saved.status === 200 && saved.d.find((s) => s.id === first.id).drop_template_id === made.d.id && saved.d.find((s) => s.id === exam.id).enter_template_id === enter.d.id
    && saved.d.find((s) => s.kind === 'rejected').drop_template_id === null && saved.d.find((s) => s.kind === 'rejected').enter_template_id === null, saved.d);
  ok('the list says which templates are in use', (await j(E, {}, A)).d.templates.find((t) => t.id === made.d.id).used === 1);
  const t1 = await person(21), t2 = await person(22);
  const before2 = await countTo(t2.email);
  const moved = await j(`/careers/applicants/${t2.id}/stage`, { method: 'PUT', body: { stage_id: exam.id } }, A);
  const [welcome] = await pool.query("SELECT subject, body FROM mail_outbox WHERE to_email = ? AND subject LIKE 'Next step for %'", [t2.email]);
  ok('entering a stage sends its template, filled in, even with the general switch off', moved.status === 200 && moved.d.candidate_notified === true && welcome.length === 1 && welcome[0].subject === 'Next step for Assign Person 22'
    && welcome[0].body.startsWith(`Hello Assign Person 22, you are now in ${exam.name}.`) && (await countTo(t2.email)) > before2, { d: moved.d, welcome });
  const dropped = await j(`/careers/applicants/${t1.id}/stage`, { method: 'PUT', body: { stage_id: rejected.id, drop_reason: 'Salary expectations' } }, A);
  const m1 = await lastTo(t1.email);
  ok('being dropped from a stage sends that stage\'s template, never the reason', dropped.d.candidate_notified === true && m1.subject === `About Assign role ${stamp} at Acme Assessments Ltd` && m1.body.includes('Dear Assign Person 21,') && m1.body.includes(`You are no longer in ${rejected.name}.`)
    && m1.body.includes('{{unknown_word}} stays.') && m1.body.trim().endsWith('Acme Assessments Ltd') && !/Salary/.test(m1.body), m1);
  const cut = await j(`${E}/${made.d.id}`, { method: 'PUT', body: { name: `Drop note ${stamp}`, subject: 'Changed {{candidate_name}}', body: 'A new text for the drop.' } }, A);
  ok('a template can be changed', cut.status === 200 && (await j(E, {}, A)).d.templates.find((t) => t.id === made.d.id).subject === 'Changed {{candidate_name}}');
  const gone = await j(`${E}/${made.d.id}`, { method: 'DELETE' }, A);
  ok('deleting a template frees the stages that used it', gone.status === 200 && (await j('/careers/stages', {}, A)).d.find((s) => s.id === first.id).drop_template_id === null && (await j(`${E}/${made.d.id}`, { method: 'DELETE' }, A)).status === 404);
  await j(`${E}/${enter.d.id}`, { method: 'DELETE' }, A);
  await j('/careers/stages', { method: 'PUT', body: { stages } }, A);
  await j('/company/candidate-notices', { method: 'PUT', body: { stage_change: noticesWas.stage_change } }, A);
}

// ---- the two final stages always close the pipeline
{
  const now = (await j('/careers/stages', {}, A)).d;
  const kinds = (list) => list.map((s) => s.kind).join();
  ok('the pipeline reads as its ordinary stages, then Hired, then Rejected', /^(open,)+hired,rejected$/.test(kinds(now)), kinds(now));
  const rej = now.find((s) => s.kind === 'rejected'), hir = now.find((s) => s.kind === 'hired');
  const mixed = await j('/careers/stages', { method: 'PUT', body: { stages: [now[0], rej, ...now.slice(1).filter((s) => s.kind === 'open'), hir] } }, A);
  ok('a pipeline sent with Rejected in the middle is saved with the final stages at the end, the rest in the order sent', mixed.status === 200 && /^(open,)+hired,rejected$/.test(kinds(mixed.d)) && mixed.d.filter((s) => s.kind === 'open').map((s) => s.id).join() === now.filter((s) => s.kind === 'open').map((s) => s.id).join(), kinds(mixed.d || []));
  // an older pipeline stored with Rejected in the middle reads correctly without being saved again
  await pool.query('UPDATE pipeline_stages SET position = 1 WHERE id = ?', [rej.id]);
  const read = (await j('/careers/stages', {}, A)).d;
  ok('an older pipeline stored out of order still reads with Rejected last', read[read.length - 1].id === rej.id && read[read.length - 2].id === hir.id);
  await j('/careers/stages', { method: 'PUT', body: { stages: read } }, A);
}

// tidy up
await pool.query('UPDATE jobs SET deleted_at = NOW() WHERE id = ?', [job.id]);
await pool.query('UPDATE exams SET deleted_at = NOW() WHERE id IN (?)', [[ex.insertId]]);
await pool.query('UPDATE psychometric_tests SET deleted_at = NOW() WHERE id IN (?)', [[tst.insertId, hidden.insertId]]);
console.log(out.join('\n'));
await pool.end();
