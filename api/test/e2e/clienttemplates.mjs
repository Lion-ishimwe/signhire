// A client's templates (client page -> Templates): its offer letter and its
// contract, and the offer letter being used for the client's positions.
import 'dotenv/config';
import { PDFDocument } from 'pdf-lib';
const { pool } = await import('../../src/db.js');

const B = (process.env.API_URL || 'http://localhost:4330') + '/api';
let out = [];
const ok = (n, c, x = '') => { out.push(`${c ? 'PASS' : 'FAIL'} ${n}${x && !c ? ' — ' + (typeof x === 'string' ? x : JSON.stringify(x)).slice(0, 400) : ''}`); if (!c) process.exitCode = 1; };
const j = async (path, opts = {}, token) => {
  const r = await fetch(B + path, { ...opts, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: opts.body ? JSON.stringify(opts.body) : undefined });
  let d = null; try { d = await r.json(); } catch { /* not JSON */ }
  return { status: r.status, d };
};
const login = async (email, password) => (await j('/auth/login', { method: 'POST', body: { email, password } })).d?.token;
const pdf = async () => { const d = await PDFDocument.create(); d.addPage([595, 842]).drawText('Template', { x: 60, y: 760, size: 16 }); return 'data:application/pdf;base64,' + Buffer.from(await d.save()).toString('base64'); };
const stamp = `${Date.now()}`.slice(-7);

const S = await login('super@signhire.local', 'super123');
const A = await login('admin@exam.local', 'admin123');
const AS = await login('assessor@exam.local', 'assess123');
const [[co]] = await pool.query("SELECT id, careers_enabled FROM companies WHERE name = 'Acme Assessments Ltd'");
await j(`/super/companies/${co.id}/careers`, { method: 'POST', body: { enabled: true } }, S);
await j(`/super/companies/${co.id}/documents`, { method: 'POST', body: { enabled: true } }, S);

const client = (await j('/careers/clients', { method: 'POST', body: { name: `Tpl Client ${stamp}` } }, A)).d;
const other = (await j('/careers/clients', { method: 'POST', body: { name: `Tpl Other ${stamp}` } }, A)).d;
const T = (id = client.id) => `/careers/clients/${id}/templates`;

// ---- the tab
const empty = (await j(T(), {}, A)).d;
ok('a client starts with no template', empty.can_send === true && empty.offer.length === 0 && empty.contract.length === 0 && Array.isArray(empty.available), empty);
ok('the tab needs a sign-in, and a real client', (await j(T())).status === 401 && (await j(T(99999999), {}, A)).status === 404);

// ---- uploading
ok('an upload must say what it is', (await j(T(), { method: 'POST', body: { file: await pdf(), file_name: 'x.pdf' } }, A)).status === 400);
ok('an upload must be a PDF', (await j(T(), { method: 'POST', body: { kind: 'offer', file: 'data:text/plain;base64,' + Buffer.from('hello').toString('base64'), file_name: 'x.txt' } }, A)).status === 400);
const up = await j(T(), { method: 'POST', body: { kind: 'offer', file: await pdf(), file_name: 'Client offer letter.pdf' } }, A);
ok('an offer letter is uploaded as a template of the client', up.status === 201 && up.d.id > 0, up.d);
let tab = (await j(T(), {}, A)).d;
ok('it is listed under Offer letter, not ready until its boxes are placed', tab.offer.length === 1 && tab.offer[0].title === 'Client offer letter' && tab.offer[0].ready === false && tab.contract.length === 0, tab.offer);
const asDoc = (await j(`/documents/${up.d.id}`, {}, A)).d;
ok('it opens in the document editor as a template', asDoc.is_template === true && asDoc.status === 'draft');
ok('it is among the Docs templates', (await j('/documents/templates', {}, A)).d.some((t) => t.id === up.d.id));

// the boxes: what the candidate fills in and signs, what the company fills in and signs
await j(`/documents/${up.d.id}`, { method: 'PUT', body: { title: 'Client offer letter',
  signers: [{ name: '', email: '', role: 'Candidate', level: 1 }, { name: '', email: '', role: 'Company', level: 2 }],
  fields: [
    { signer: 0, type: 'name', page: 1, x: 0.1, y: 0.6, w: 0.3, h: 0.03 }, { signer: 0, type: 'date', page: 1, x: 0.1, y: 0.65, w: 0.2, h: 0.03 },
    { signer: 0, type: 'text', page: 1, x: 0.1, y: 0.7, w: 0.3, h: 0.03, label: 'ID number' }, { signer: 0, type: 'signature', page: 1, x: 0.1, y: 0.8, w: 0.3, h: 0.06 },
    { signer: 1, type: 'text', page: 1, x: 0.55, y: 0.2, w: 0.3, h: 0.03, fill: 'company_name' }, { signer: 1, type: 'text', page: 1, x: 0.55, y: 0.25, w: 0.3, h: 0.03, fill: 'position' },
    { signer: 1, type: 'text', page: 1, x: 0.55, y: 0.3, w: 0.3, h: 0.03, fill: 'salary' },
    { signer: 1, type: 'name', page: 1, x: 0.55, y: 0.7, w: 0.3, h: 0.03 }, { signer: 1, type: 'signature', page: 1, x: 0.55, y: 0.8, w: 0.3, h: 0.06 },
  ] } }, A);
tab = (await j(T(), {}, A)).d;
ok('once the candidate has a signer and a signature box it is ready', tab.offer[0].ready === true && tab.offer[0].signers === 2 && tab.offer[0].fields === 9, tab.offer[0]);
const saved = (await j(`/documents/${up.d.id}`, {}, A)).d;
ok('editing the template keeps it with the client', (await j(T(), {}, A)).d.offer.length === 1 && saved.is_template === true);

// ---- a template already in Docs becomes the client's contract
const docsTpl = (await j('/documents', { method: 'POST', body: { file: await pdf(), file_name: 'Employment contract.pdf', template: true } }, A)).d.id;
ok('templates not yet with a client are offered', (await j(T(), {}, A)).d.available.some((t) => t.id === docsTpl) && !(await j(T(), {}, A)).d.available.some((t) => t.id === up.d.id));
ok('attaching needs a kind', (await j(`${T()}/${docsTpl}`, { method: 'PUT', body: {} }, A)).status === 400);
const attached = await j(`${T()}/${docsTpl}`, { method: 'PUT', body: { kind: 'contract' } }, A);
tab = (await j(T(), {}, A)).d;
ok('it is held as the client\'s contract', attached.status === 200 && tab.contract.length === 1 && tab.contract[0].id === docsTpl && tab.offer.length === 1, tab.contract);
ok('a template belongs to one client', (await j(`${T(other.id)}/${docsTpl}`, { method: 'PUT', body: { kind: 'contract' } }, A)).status === 409 && (await j(`${T(other.id)}/${docsTpl}`, { method: 'DELETE' }, A)).status === 404);
ok('another client does not see them', (await j(T(other.id), {}, A)).d.offer.length === 0 && (await j(T(other.id), {}, A)).d.contract.length === 0);

// ---- the client's offer letter is used for its positions
const job = (await j('/careers/jobs', { method: 'POST', body: { title: `Tpl Job ${stamp}`, description: 'A position of the client.', client_id: client.id } }, A)).d;
const setup = (await j(`/careers/jobs/${job.id}/offer-setup`, {}, A)).d;
ok('a position of the client shows the client\'s offer letter', setup.template_id === null && setup.client_template?.id === up.d.id, setup);
const kept = await j(`/careers/jobs/${job.id}/offer-setup`, { method: 'PUT', body: { template_id: null, salary: 'RWF 750,000 per month' } }, A);
ok('the proposed salary is kept without a letter of its own', kept.d.salary === 'RWF 750,000 per month' && kept.d.template_id === null, kept.d);
const stages = (await j('/careers/stages', {}, A)).d;
const first = stages.find((s) => s.kind === 'open'), offerStage = stages.find((s) => s.key_offer) || stages.find((s) => /offer/i.test(s.name));
const email = `tpl-${stamp}@test.invalid`;
const [ins] = await pool.query("INSERT INTO applicants (company_id, job_id, source, name, email, status, applied_at, stage_id, stage_changed_at, consent_at) VALUES (?, ?, 'job', 'Tess Template', ?, 'new', NOW(), ?, NOW(), NOW())", [co.id, job.id, email, first.id]);
const opts = (await j(`/careers/offer-options?applicant_id=${ins.insertId}`, {}, A)).d;
ok('Make offer puts the client\'s templates first and chooses its offer letter', opts.preferred_template_id === up.d.id && opts.templates[0].client_id === client.id && opts.templates.find((t) => t.id === docsTpl).kind === 'contract', { preferred: opts.preferred_template_id, first: opts.templates[0] });
const moved = await j(`/careers/applicants/${ins.insertId}/stage`, { method: 'PUT', body: { stage_id: offerStage.id } }, A);
ok('at the Offer stage the client\'s offer letter is sent by itself', moved.d.offer_sent === true && moved.d.offer_document_id > 0, moved.d);
const sent = (await j(`/documents/${moved.d.offer_document_id}`, {}, A)).d;
const val = (fill) => sent.fields.find((f) => f.fill === fill)?.value;
ok('with the candidate, the company signer and the details written in', sent.status === 'sent' && sent.signers[0].email === email && sent.signers[1].email === 'admin@exam.local'
  && val('company_name') === 'Acme Assessments Ltd' && val('position') === job.title && val('salary') === 'RWF 750,000 per month' && sent.is_template === false, { signers: sent.signers, fields: sent.fields.filter((f) => f.fill) });
ok('the document made from it does not become a client template', (await j(T(), {}, A)).d.offer.length === 1);

// a position of another client gets nothing; a position's own letter wins
const otherJob = (await j('/careers/jobs', { method: 'POST', body: { title: `Tpl Other Job ${stamp}`, description: 'Another client.', client_id: other.id } }, A)).d;
ok('a position of another client has no letter', (await j(`/careers/jobs/${otherJob.id}/offer-setup`, {}, A)).d.client_template === null);
await j(`${T()}/${up.d.id}`, { method: 'DELETE' }, A);
tab = (await j(T(), {}, A)).d;
ok('a template can be taken off the client and stays in Docs', tab.offer.length === 0 && tab.available.some((t) => t.id === up.d.id) && (await j('/documents/templates', {}, A)).d.some((t) => t.id === up.d.id));
ok('then the position has no letter to send', (await j(`/careers/jobs/${job.id}/offer-setup`, {}, A)).d.client_template === null);

// ---- who may
const [[asr]] = await pool.query("SELECT id, permissions FROM users WHERE email = 'assessor@exam.local'");
const perms = typeof asr.permissions === 'string' ? JSON.parse(asr.permissions || '{}') : (asr.permissions || {});
await pool.query('UPDATE users SET permissions = ? WHERE id = ?', [JSON.stringify({ ...perms, manage_careers: true, manage_documents: false }), asr.id]);
const noDocs = await j(T(), {}, AS);
ok('a recruiter without Documents sees why, and cannot add a template', noDocs.status === 200 && noDocs.d.can_send === false && (await j(T(), { method: 'POST', body: { kind: 'offer', file: await pdf(), file_name: 'x.pdf' } }, AS)).status === 403, noDocs.d);
await pool.query('UPDATE users SET permissions = ? WHERE id = ?', [asr.permissions == null ? null : (typeof asr.permissions === 'string' ? asr.permissions : JSON.stringify(asr.permissions)), asr.id]);

await j(`/documents/${moved.d.offer_document_id}/cancel`, { method: 'POST' }, A);
if (!co.careers_enabled) await j(`/super/companies/${co.id}/careers`, { method: 'POST', body: { enabled: false } }, S);
console.log(out.join('\n'));
await pool.end();
