// Offers: a document template with fields filled in by the sender, an offer
// prepared for an applicant, the applicant moving to the Offer stage when it is
// sent, and the offer's state following the document (accepted, declined, withdrawn).
import 'dotenv/config';
import zlib from 'node:zlib';
import { PDFDocument } from 'pdf-lib';
const { pool } = await import('../../src/db.js');

const B = (process.env.API_URL || 'http://localhost:4330') + '/api';
let out = [];
const ok = (n, c, x = '') => { out.push(`${c ? 'PASS' : 'FAIL'} ${n}${x && !c ? ' — ' + (typeof x === 'string' ? x : JSON.stringify(x)).slice(0, 400) : ''}`); if (!c) process.exitCode = 1; };
const j = async (path, opts = {}, token, session) => {
  const r = await fetch(B + path, { ...opts, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(session ? { 'X-Sign-Session': session } : {}) }, body: opts.body ? JSON.stringify(opts.body) : undefined });
  let d = null; try { d = await r.json(); } catch { /* not JSON */ }
  return { status: r.status, d };
};
const login = async (email, password) => (await j('/auth/login', { method: 'POST', body: { email, password } })).d?.token;
function png(w = 120, h = 40) {
  const crc = (buf) => { let c, n = ~0; for (const b of buf) { c = (n ^ b) & 0xff; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; n = (n >>> 8) ^ c; } return (~n) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  const rows = Buffer.alloc(h * (1 + w * 4));
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const o = y * (1 + w * 4) + 1 + x * 4; rows[o + 3] = (x * 7 + y * 13) % 11 < 3 ? 255 : 0; }
  return 'data:image/png;base64,' + Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(rows, { level: 0 })), chunk('IEND', Buffer.alloc(0))]).toString('base64');
}
const pdf = async () => { const d = await PDFDocument.create(); d.addPage([595, 842]).drawText('Offer of employment', { x: 60, y: 760, size: 16 }); return Buffer.from(await d.save()).toString('base64'); };
const stamp = `${Date.now()}`.slice(-7);

const S = await login('super@signhire.local', 'super123');
const A = await login('admin@exam.local', 'admin123');
const AS = await login('assessor@exam.local', 'assess123');
const [[co]] = await pool.query("SELECT id, careers_enabled FROM companies WHERE name = 'Acme Assessments Ltd'");
await j(`/super/companies/${co.id}/documents`, { method: 'POST', body: { enabled: true } }, S);
await j(`/super/companies/${co.id}/careers`, { method: 'POST', body: { enabled: true } }, S);

// ---- a position with applicants (put straight into the database: applying is covered by the careers suite)
const job = (await j('/careers/jobs', { method: 'POST', body: { title: `Accountant ${stamp}`, description: 'Keeps the books.' } }, A)).d;
const stages = (await j('/careers/stages', {}, A)).d;
const first = stages.find((s) => s.kind === 'open');
const offerStage = stages.find((s) => s.key_offer) || stages.find((s) => /offer/i.test(s.name));
const hiredStage = stages.find((s) => s.kind === 'hired');
async function applicant(name, jobId = job.id, stageId = first.id) {
  const email = `${name.toLowerCase().replace(/\W+/g, '.')}.${stamp}@test.invalid`;
  const [r] = await pool.query(
    "INSERT INTO applicants (company_id, job_id, source, name, email, status, applied_at, stage_id, stage_changed_at, consent_at) VALUES (?, ?, ?, ?, ?, 'new', NOW(), ?, NOW(), NOW())",
    [co.id, jobId, jobId ? 'job' : 'talent', name, email, jobId ? stageId : null]);
  return { id: r.insertId, name, email };
}
const grace = await applicant('Grace Offer');

// ---- the template: a signer left open for the candidate, a countersigner, and fields we fill in
const hr = `hr.${stamp}@test.invalid`;
const tplId = (await j('/documents', { method: 'POST', body: { file: await pdf(), file_name: 'Offer letter.pdf', template: true } }, A)).d.id;
const tplSave = await j(`/documents/${tplId}`, { method: 'PUT', body: {
  title: 'Offer letter',
  signers: [{ name: '', email: '', role: 'Candidate', level: 1 }, { name: 'Helen HR', email: hr, role: 'HR Manager', level: 2 }],
  fields: [
    { signer: 0, type: 'signature', page: 1, x: 0.1, y: 0.8, w: 0.3, h: 0.06 },
    { signer: 1, type: 'signature', page: 1, x: 0.55, y: 0.8, w: 0.3, h: 0.06 },
    { signer: 0, type: 'text', page: 1, x: 0.1, y: 0.2, w: 0.3, h: 0.03, fill: 'candidate_name', value: 'never kept on a template' },
    { signer: 0, type: 'text', page: 1, x: 0.1, y: 0.25, w: 0.3, h: 0.03, fill: 'position' },
    { signer: 0, type: 'text', page: 1, x: 0.1, y: 0.3, w: 0.3, h: 0.03, fill: 'salary' },
    { signer: 0, type: 'text', page: 1, x: 0.1, y: 0.35, w: 0.3, h: 0.03, fill: 'start_date' },
    { signer: 0, type: 'text', page: 1, x: 0.1, y: 0.4, w: 0.3, h: 0.03, label: 'National ID', fill: 'nonsense' },
    { signer: 0, type: 'date', page: 1, x: 0.1, y: 0.45, w: 0.2, h: 0.03, fill: 'salary' },
  ] } }, A);
const tpl = (await j(`/documents/${tplId}`, {}, A)).d;
ok('a template keeps which text fields we fill in, and no text', tplSave.status === 200 && tpl.fields.filter((f) => f.fill).length === 4 && tpl.fields.every((f) => !f.value)
  && tpl.fields.find((f) => f.label === 'National ID').fill === null && tpl.fields.find((f) => f.type === 'date').fill === null, tpl.fields);

const opts = (await j('/careers/offer-options', {}, A)).d;
const opt = opts.templates.find((t) => t.id === tplId);
ok('the offer dialog lists the template with its open signer and what it fills in', opts.can_send === true && opt?.open_signers === 1 && opt.fills.sort().join() === 'candidate_name,position,salary,start_date', opts);

// ---- preparing an offer
ok('an offer needs a template', (await j(`/careers/applicants/${grace.id}/offers`, { method: 'POST', body: { salary: 'x' } }, A)).status === 404);
ok('an offer needs a sign-in', (await j(`/careers/applicants/${grace.id}/offers`, { method: 'POST', body: { template_id: tplId } })).status === 401);
const made = await j(`/careers/applicants/${grace.id}/offers`, { method: 'POST', body: { template_id: tplId, salary: 'RWF 1,200,000 per month', start_date: '2027-01-04' } }, A);
ok('an offer is prepared as a draft document', made.status === 201 && made.d.document_id > 0, made.d);
const docId = made.d.document_id;
let doc = (await j(`/documents/${docId}`, {}, A)).d;
const val = (d, fill) => d.fields.find((f) => f.fill === fill)?.value;
ok('the candidate is the open signer; the countersigner is kept', doc.status === 'draft' && doc.signers[0].name === 'Grace Offer' && doc.signers[0].email === grace.email && doc.signers[0].role === 'Candidate' && doc.signers[1].email === hr, doc.signers);
ok('name, position, salary and start date are written into the document', val(doc, 'candidate_name') === 'Grace Offer' && val(doc, 'position') === job.title && val(doc, 'salary') === 'RWF 1,200,000 per month' && val(doc, 'start_date') === '4 January 2027', doc.fields);
ok('the document says which offer it is', doc.offer?.applicant_id === grace.id && doc.offer.job_id === job.id && doc.title === 'Offer letter - Grace Offer', doc.offer);
let offers = (await j(`/careers/applicants/${grace.id}/offers`, {}, A)).d;
ok('the applicant shows the offer as being prepared', offers.length === 1 && offers[0].status === 'draft' && offers[0].salary === 'RWF 1,200,000 per month' && String(offers[0].start_date).startsWith('2027-01-0'), offers);
const again = await j(`/careers/applicants/${grace.id}/offers`, { method: 'POST', body: { template_id: tplId } }, A);
ok('one offer at a time', again.status === 409 && /already an offer/.test(again.d.error), again.d);

// ---- the sender corrects the salary in the editor (which saves signers and fields whole)
const resave = await j(`/documents/${docId}`, { method: 'PUT', body: {
  title: doc.title, message: doc.message,
  signers: doc.signers.map((s) => ({ name: s.name, email: s.email, role: s.role, level: s.level })),
  fields: doc.fields.map((f) => ({ ...f, signer: doc.signers.findIndex((s) => s.id === f.signer_id), value: f.fill === 'salary' ? 'RWF 1,300,000 per month' : f.value })),
} }, A);
doc = (await j(`/documents/${docId}`, {}, A)).d;
ok('saving in the editor keeps the written text, and a correction', resave.status === 200 && val(doc, 'salary') === 'RWF 1,300,000 per month' && val(doc, 'candidate_name') === 'Grace Offer', doc.fields);
ok('the offer is still listed after the save', (await j(`/careers/applicants/${grace.id}/offers`, {}, A)).d[0]?.status === 'draft');

// ---- sending moves the applicant to the Offer stage
const stageOf = async (id) => (await pool.query('SELECT stage_id FROM applicants WHERE id = ?', [id]))[0][0].stage_id;
const sent = await j(`/documents/${docId}/send`, { method: 'POST' }, A);
ok('sending the offer moves the applicant to the Offer stage', sent.status === 200 && !!offerStage && (await stageOf(grace.id)) === offerStage.id, { sent: sent.d, offerStage });
const hist = (await j(`/careers/applicants/${grace.id}`, {}, A)).d.history;
ok('the move is in the applicant history', hist[0]?.to_name === offerStage.name && /Offer sent/.test(hist[0].note || ''), hist[0]);
offers = (await j(`/careers/applicants/${grace.id}/offers`, {}, A)).d;
ok('the offer is waiting for an answer', offers[0].status === 'sent' && !!offers[0].sent_at, offers[0]);

// ---- the candidate signs
async function session(documentId, email) {
  const [[s]] = await pool.query('SELECT token FROM sign_signers WHERE document_id = ? AND email = ?', [documentId, email]);
  await j(`/sign/${s.token}/code`, { method: 'POST' });
  const [[m]] = await pool.query("SELECT subject FROM mail_outbox WHERE to_email = ? AND subject LIKE '% is your Signhire code' ORDER BY id DESC LIMIT 1", [email]);
  return { token: s.token, session: (await j(`/sign/${s.token}/verify`, { method: 'POST', body: { code: m.subject.slice(0, 6) } })).d.session };
}
const g = await session(docId, grace.email);
const content = (await j(`/sign/${g.token}/content`, {}, null, g.session)).d;
const locked = content.fields.filter((f) => f.locked);
const idField = content.fields.find((f) => f.label === 'National ID');
ok('the candidate sees our text as fixed, and their own field as theirs to fill', locked.length === 4 && locked.some((f) => f.value === 'RWF 1,300,000 per month') && idField.mine && !idField.locked && idField.value === undefined, content.fields);
const missing = await j(`/sign/${g.token}/sign`, { method: 'POST', body: { consent: true, signature: png(), values: {} } }, null, g.session);
ok('their own required field is still required', missing.status === 400, missing.d);
const salaryField = locked.find((f) => f.value === 'RWF 1,300,000 per month');
const signed = await j(`/sign/${g.token}/sign`, { method: 'POST', body: { consent: true, signature: png(), values: { [idField.id]: '1 1990 8 0000000 0 00', [salaryField.id]: 'RWF 9,999,999' } } }, null, g.session);
const [[kept]] = await pool.query('SELECT value FROM sign_fields WHERE id = ?', [salaryField.id]);
ok('the candidate signs, and cannot change what we wrote', signed.status === 200 && signed.d.completed === false && kept.value === 'RWF 1,300,000 per month', { signed: signed.d, kept });
offers = (await j(`/careers/applicants/${grace.id}/offers`, {}, A)).d;
ok('the offer is accepted once the candidate has signed, before the countersignature', offers[0].status === 'accepted' && offers[0].fully_signed === false && !!offers[0].signed_at, offers[0]);
ok('accepting does not move the applicant to Hired by itself', (await stageOf(grace.id)) === offerStage.id);
const h = await session(docId, hr);
const counter = await j(`/sign/${h.token}/sign`, { method: 'POST', body: { consent: true, signature: png() } }, null, h.session);
offers = (await j(`/careers/applicants/${grace.id}/offers`, {}, A)).d;
ok('after the countersignature the offer is fully signed', counter.status === 200 && counter.d.completed === true && offers[0].status === 'accepted' && offers[0].fully_signed === true, offers[0]);
const signedPdf = await fetch(`${B}/documents/${docId}/signed`, { headers: { Authorization: `Bearer ${A}` } });
const bytes = Buffer.from(await signedPdf.arrayBuffer());
ok('the signed offer can be downloaded', signedPdf.status === 200 && bytes.subarray(0, 4).toString() === '%PDF' && bytes.length > 2000);
ok('a further offer can still be prepared after an accepted one', (await j(`/careers/applicants/${grace.id}/offers`, { method: 'POST', body: { template_id: tplId } }, A)).status === 201);
const extra = (await j(`/careers/applicants/${grace.id}/offers`, {}, A)).d;
await j(`/documents/${extra[0].document_id}`, { method: 'DELETE' }, A);
ok('deleting the draft document removes that offer from the applicant', (await j(`/careers/applicants/${grace.id}/offers`, {}, A)).d.length === 1);

// ---- declined, then a new offer; withdrawn
const dan = await applicant('Dan Decline');
const o2 = (await j(`/careers/applicants/${dan.id}/offers`, { method: 'POST', body: { template_id: tplId, salary: 'RWF 900,000' } }, A)).d;
await j(`/documents/${o2.document_id}/send`, { method: 'POST' }, A);
const d2 = await session(o2.document_id, dan.email);
await j(`/sign/${d2.token}/decline`, { method: 'POST', body: { reason: 'The salary is too low' } }, null, d2.session);
let danOffers = (await j(`/careers/applicants/${dan.id}/offers`, {}, A)).d;
ok('a declined offer shows the reason', danOffers[0].status === 'declined' && danOffers[0].decline_reason === 'The salary is too low', danOffers[0]);
const o3 = await j(`/careers/applicants/${dan.id}/offers`, { method: 'POST', body: { template_id: tplId, salary: 'RWF 1,000,000' } }, A);
ok('a new offer can follow a declined one', o3.status === 201);
await j(`/documents/${o3.d.document_id}/send`, { method: 'POST' }, A);
await j(`/documents/${o3.d.document_id}/cancel`, { method: 'POST' }, A);
danOffers = (await j(`/careers/applicants/${dan.id}/offers`, {}, A)).d;
ok('cancelling the document withdraws the offer', danOffers.length === 2 && danOffers[0].status === 'withdrawn' && danOffers[1].status === 'declined', danOffers.map((o) => o.status));

// ---- never backwards, never out of Hired
const hira = await applicant('Hira Hired', job.id, hiredStage.id);
const o4 = (await j(`/careers/applicants/${hira.id}/offers`, { method: 'POST', body: { template_id: tplId } }, A)).d;
await j(`/documents/${o4.document_id}/send`, { method: 'POST' }, A);
ok('sending an offer never moves someone out of Hired', (await stageOf(hira.id)) === hiredStage.id);
await j(`/documents/${o4.document_id}/cancel`, { method: 'POST' }, A);

// ---- who may, and for whom
const pooled = await applicant('Tara Talent', null);
const t1 = await j(`/careers/applicants/${pooled.id}/offers`, { method: 'POST', body: { template_id: tplId } }, A);
ok('a talent pool entry needs a position first', t1.status === 400 && /position/.test(t1.d.error), t1.d);
ok('an unknown applicant is not found', (await j('/careers/applicants/99999999/offers', { method: 'POST', body: { template_id: tplId } }, A)).status === 404);
const closed = (await j('/documents', { method: 'POST', body: { file: await pdf(), file_name: 'Closed.pdf', template: true } }, A)).d.id;
await j(`/documents/${closed}`, { method: 'PUT', body: { signers: [{ name: 'Helen HR', email: hr, level: 1 }], fields: [{ signer: 0, type: 'signature', page: 1, x: 0.1, y: 0.8, w: 0.3, h: 0.06 }] } }, A);
const ivy = await applicant('Ivy Open');
const c1 = await j(`/careers/applicants/${ivy.id}/offers`, { method: 'POST', body: { template_id: closed } }, A);
ok('a template without an open signer cannot carry an offer', c1.status === 400 && /open signer/.test(c1.d.error), c1.d);
const [[asr]] = await pool.query("SELECT id, permissions FROM users WHERE email = 'assessor@exam.local'");
const perms = typeof asr.permissions === 'string' ? JSON.parse(asr.permissions || '{}') : (asr.permissions || {});
await pool.query('UPDATE users SET permissions = ? WHERE id = ?', [JSON.stringify({ ...perms, manage_careers: true, manage_documents: false }), asr.id]);
const ao = await j('/careers/offer-options', {}, AS);
const ap = await j(`/careers/applicants/${ivy.id}/offers`, { method: 'POST', body: { template_id: tplId } }, AS);
ok('a recruiter without Documents sees why, and cannot prepare an offer', ao.status === 200 && ao.d.can_send === false && ao.d.templates.length === 0 && ap.status === 403, { ao: ao.d, ap: ap.d });
await pool.query('UPDATE users SET permissions = ? WHERE id = ?', [JSON.stringify({ ...perms, manage_careers: false }), asr.id]);
ok('without Careers access there are no offers', (await j(`/careers/applicants/${ivy.id}/offers`, {}, AS)).status === 403);
await pool.query('UPDATE users SET permissions = ? WHERE id = ?', [asr.permissions == null ? null : (typeof asr.permissions === 'string' ? asr.permissions : JSON.stringify(asr.permissions)), asr.id]);

// leave Careers as it was found for the other suites
if (!co.careers_enabled) await j(`/super/companies/${co.id}/careers`, { method: 'POST', body: { enabled: false } }, S);
console.log(out.join('\n'));
await pool.end();
