// Documents to sign: upload, signers in levels, fields, sending, signing with an
// account and with an emailed code, the order of levels, decline, cancel, the signed PDF.
import 'dotenv/config';
import zlib from 'node:zlib';
import { PDFDocument } from 'pdf-lib';
const { pool } = await import('../../src/db.js');

const B = (process.env.API_URL || 'http://localhost:4330') + '/api';
let out = [];
const ok = (n, c, x = '') => { out.push(`${c ? 'PASS' : 'FAIL'} ${n}${x && !c ? ' — ' + x : ''}`); if (!c) process.exitCode = 1; };
const j = async (path, opts = {}, token, session) => {
  const r = await fetch(B + path, { ...opts, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(session ? { 'X-Sign-Session': session } : {}) }, body: opts.body ? JSON.stringify(opts.body) : undefined });
  let d = null; try { d = await r.json(); } catch { /* not JSON */ }
  return { status: r.status, d };
};
const raw = (path, token, session) => fetch(B + path, { headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(session ? { 'X-Sign-Session': session } : {}) } });
const login = async (email, password) => (await j('/auth/login', { method: 'POST', body: { email, password } })).d?.token;

// a small real PNG (a noisy strip, like a scribbled signature) as a data URL
function png(w = 120, h = 40) {
  const crc = (buf) => { let c, n = ~0; for (const b of buf) { c = (n ^ b) & 0xff; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; n = (n >>> 8) ^ c; } return (~n) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  const rows = Buffer.alloc(h * (1 + w * 4));
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const o = y * (1 + w * 4) + 1 + x * 4; const on = (x * 7 + y * 13) % 11 < 3; rows[o] = 6; rows[o + 1] = 4; rows[o + 2] = 46; rows[o + 3] = on ? 255 : 0; }
  return 'data:image/png;base64,' + Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(rows, { level: 0 })), chunk('IEND', Buffer.alloc(0))]).toString('base64');
}
async function pdf(pages = 2) {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i++) doc.addPage([595, 842]).drawText(`Employment contract, page ${i + 1}`, { x: 60, y: 760, size: 16 });
  return Buffer.from(await doc.save()).toString('base64');
}
const lastCode = async (email) => {
  const [[m]] = await pool.query("SELECT subject FROM mail_outbox WHERE to_email = ? AND subject LIKE '% is your Signhire code' ORDER BY id DESC LIMIT 1", [email]);
  return m ? m.subject.slice(0, 6) : null;
};

const S = await login('super@signhire.local', 'super123');
const A = await login('admin@exam.local', 'admin123');
const T = await login('assessor@exam.local', 'assess123');
const [[co]] = await pool.query("SELECT id FROM companies WHERE name = 'Acme Assessments Ltd'");

// ---- the module is switched on per organisation
await j(`/super/companies/${co.id}/documents`, { method: 'POST', body: { enabled: false } }, S);
ok('off by default: an admin cannot send documents', (await j('/documents', {}, A)).status === 403);
ok('the superadmin switches Documents on', (await j(`/super/companies/${co.id}/documents`, { method: 'POST', body: { enabled: true } }, S)).status === 200);
const st = (await j('/documents/status', {}, A)).d;
ok('an admin may then send', st.enabled === true && st.can_send === true, JSON.stringify(st));
ok('an assessor needs the permission', (await j('/documents/status', {}, T)).d.can_send === false && (await j('/documents', {}, T)).status === 403);

// ---- upload
ok('only PDF files are accepted', (await j('/documents', { method: 'POST', body: { file: Buffer.from('hello world, not a pdf').toString('base64'), file_name: 'x.pdf' } }, A)).status === 400);
const up = await j('/documents', { method: 'POST', body: { file: await pdf(2), file_name: 'Contract.pdf' } }, A);
ok('a PDF becomes a draft, titled after its file', up.status === 201 && up.d.id > 0, JSON.stringify(up.d));
const id = up.d.id;
const draft = (await j(`/documents/${id}`, {}, A)).d;
ok('the draft knows its pages', draft.status === 'draft' && draft.title === 'Contract' && draft.page_count === 2, JSON.stringify(draft).slice(0, 200));

// ---- signers in two levels, and their fields
const OUT = `signer-${Date.now()}@test.invalid`;
const signers = [{ name: 'Chris Candidate', email: 'candidate1@exam.local', level: 1 }, { name: 'Olive Outside', email: OUT, level: 2 }];
const box = (signer, type, y) => ({ signer, type, page: 2, x: 0.1, y, w: 0.3, h: 0.05 });
ok('a signer needs a valid email', (await j(`/documents/${id}`, { method: 'PUT', body: { signers: [{ name: 'X', email: 'nope' }], fields: [] } }, A)).status === 400);
ok('the same email cannot sign twice', (await j(`/documents/${id}`, { method: 'PUT', body: { signers: [signers[0], { ...signers[0], level: 2 }], fields: [] } }, A)).status === 400);
await j(`/documents/${id}`, { method: 'PUT', body: { title: 'Employment contract', message: 'Please sign by Friday.', signers, fields: [box(0, 'signature', 0.5)] } }, A);
ok('it cannot be sent while a signer has no signature field', (await j(`/documents/${id}/send`, { method: 'POST' }, A)).status === 400);
const saved = await j(`/documents/${id}`, { method: 'PUT', body: { title: 'Employment contract', message: 'Please sign by Friday.', signers,
  fields: [box(0, 'signature', 0.5), box(0, 'date', 0.57), box(1, 'signature', 0.7), box(1, 'name', 0.77), { ...box(1, 'text', 0.84), label: 'Job title' }, { signer: 9, type: 'signature', page: 1, x: 0, y: 0, w: 0.2, h: 0.1 }, { ...box(0, 'signature', 0.1), page: 99 }] } }, A);
ok('signers and fields are saved; fields for nobody or off the document are dropped', saved.d.signers === 2 && saved.d.fields === 5, JSON.stringify(saved.d));

// ---- sending invites level 1 only
ok('the document is sent', (await j(`/documents/${id}/send`, { method: 'POST' }, A)).status === 200);
ok('a sent document can no longer be edited', (await j(`/documents/${id}`, { method: 'PUT', body: { signers, fields: [] } }, A)).status === 409);
let d = (await j(`/documents/${id}`, {}, A)).d;
const s1 = d.signers.find((s) => s.level === 1), s2 = d.signers.find((s) => s.level === 2);
ok('level 1 is invited, level 2 waits', d.status === 'sent' && d.current_level === 1 && s1.status === 'notified' && s2.status === 'pending' && s1.has_account && !s2.has_account, JSON.stringify(d.signers));
const [[t1]] = await pool.query('SELECT token FROM sign_signers WHERE id = ?', [s1.id]);
const [[t2]] = await pool.query('SELECT token FROM sign_signers WHERE id = ?', [s2.id]);
const [[inv]] = await pool.query('SELECT COUNT(*) AS n FROM mail_outbox WHERE to_email = ? AND subject LIKE ?', ['candidate1@exam.local', '%please sign "Employment contract"%']);
const [[inv2]] = await pool.query('SELECT COUNT(*) AS n FROM mail_outbox WHERE to_email = ?', [OUT]);
ok('only level 1 received the invitation email', inv.n === 1 && inv2.n === 0);

// ---- signing with an account
const C = await login('candidate1@exam.local', 'cand1234');
const mine = (await j('/documents/mine', {}, C)).d;
ok('the candidate finds it under My documents, their turn', mine.length >= 1 && mine[0].my_turn === true && mine[0].token === t1.token, JSON.stringify(mine[0]));
ok('the menu counts it as waiting', (await j('/documents/status', {}, C)).d.waiting >= 1);
const info = (await j(`/sign/${t1.token}`)).d;
ok('the link shows who and what, not the content', info.state === 'ready' && info.document.title === 'Employment contract' && info.verified === false && /\*/.test(info.signer.email), JSON.stringify(info));
ok('the content needs a confirmed identity', (await j(`/sign/${t1.token}/content`)).status === 401 && (await raw(`/sign/${t1.token}/file`)).status === 401);
ok('someone else signed in cannot open it', (await j(`/sign/${t1.token}/session`, { method: 'POST' }, T)).status === 403);
const sess1 = (await j(`/sign/${t1.token}/session`, { method: 'POST' }, C)).d.session;
ok('the right account gets a signing session without a code', !!sess1);
const content = (await j(`/sign/${t1.token}/content`, {}, null, sess1)).d;
ok('the signer sees their own fields marked', content.fields.filter((f) => f.mine).length === 2 && content.fields.length === 5 && content.signers.some((s) => s.me) && /\*/.test(content.signers.find((s) => !s.me).email), JSON.stringify(content.fields.map((f) => f.mine)));
const file = await raw(`/sign/${t1.token}/file`, null, sess1);
ok('and can read the PDF', file.status === 200 && Buffer.from(await file.arrayBuffer()).subarray(0, 4).toString() === '%PDF');
ok('a session of one signer does not open another signer\'s link', (await j(`/sign/${t2.token}/content`, {}, null, sess1)).status === 401);
ok('signing needs consent', (await j(`/sign/${t1.token}/sign`, { method: 'POST', body: { signature: png() } }, null, sess1)).status === 400);
ok('and a signature', (await j(`/sign/${t1.token}/sign`, { method: 'POST', body: { consent: true, signature: 'data:image/png;base64,AAAA' } }, null, sess1)).status === 400);
const sig1 = await j(`/sign/${t1.token}/sign`, { method: 'POST', body: { consent: true, signature: png() } }, null, sess1);
ok('level 1 signs; the document is not finished yet', sig1.status === 200 && sig1.d.completed === false, JSON.stringify(sig1.d));
ok('signing twice is refused', (await j(`/sign/${t1.token}/sign`, { method: 'POST', body: { consent: true, signature: png() } }, null, sess1)).status === 409);

// ---- level 2 is invited by itself; an outside signer confirms a code
d = (await j(`/documents/${id}`, {}, A)).d;
ok('level 2 is now invited', d.current_level === 2 && d.signers.find((s) => s.level === 2).status === 'notified' && d.signers.find((s) => s.level === 1).status === 'signed');
const [[inv3]] = await pool.query('SELECT COUNT(*) AS n FROM mail_outbox WHERE to_email = ? AND subject LIKE ?', [OUT, '%please sign%']);
ok('and received the invitation email', inv3.n === 1);
ok('a code is sent on request', (await j(`/sign/${t2.token}/code`, { method: 'POST' })).status === 200);
ok('a second code right away is refused', (await j(`/sign/${t2.token}/code`, { method: 'POST' })).status === 429);
const code = await lastCode(OUT);
ok('the code arrives by email', /^\d{6}$/.test(code || ''), String(code));
ok('a wrong code is refused', (await j(`/sign/${t2.token}/verify`, { method: 'POST', body: { code: code === '000000' ? '111111' : '000000' } })).status === 400);
const sess2 = (await j(`/sign/${t2.token}/verify`, { method: 'POST', body: { code } })).d?.session;
ok('the right code opens a signing session', !!sess2);
ok('a code works once', (await j(`/sign/${t2.token}/verify`, { method: 'POST', body: { code } })).status === 400);
const c2 = (await j(`/sign/${t2.token}/content`, {}, null, sess2)).d;
const textField = c2.fields.find((f) => f.mine && f.type === 'text');
ok('a required text field must be filled in', (await j(`/sign/${t2.token}/sign`, { method: 'POST', body: { consent: true, signature: png() } }, null, sess2)).status === 400);
const sig2 = await j(`/sign/${t2.token}/sign`, { method: 'POST', body: { consent: true, signature: png(), values: { [textField.id]: 'Finance Officer' } } }, null, sess2);
ok('the last signer completes the document', sig2.status === 200 && sig2.d.completed === true, JSON.stringify(sig2.d));

// ---- the signed PDF
d = (await j(`/documents/${id}`, {}, A)).d;
ok('the document is completed with its history', d.status === 'completed' && !!d.completed_at && ['created', 'sent', 'invited', 'viewed', 'signed', 'completed'].every((k) => d.events.some((e) => e.kind === k)), d.events.map((e) => e.kind).join(','));
const signed = await raw(`/documents/${id}/signed`, A);
const bytes = Buffer.from(await signed.arrayBuffer());
const signedDoc = signed.status === 200 ? await PDFDocument.load(bytes) : null;
ok('the signed PDF has the original pages plus the certificate', !!signedDoc && signedDoc.getPageCount() === 3 && bytes.length > 2000, String(signed.status));
ok('each signer can download it from their link', (await raw(`/sign/${t2.token}/signed`, null, sess2)).status === 200 && (await raw(`/sign/${t1.token}/signed`, null, sess1)).status === 200);
const [[done]] = await pool.query('SELECT COUNT(*) AS n FROM mail_outbox WHERE subject LIKE ? AND to_email IN (?, ?, ?)', ['%"Employment contract" is fully signed%', OUT, 'candidate1@exam.local', 'admin@exam.local']);
ok('everyone is told when it is fully signed', done.n === 3, String(done.n));
ok('a completed document cannot be deleted', (await j(`/documents/${id}`, { method: 'DELETE' }, A)).status === 409);

// ---- two people on one level sign in any order; declining stops the flow
const up2 = (await j('/documents', { method: 'POST', body: { file: await pdf(1), file_name: 'NDA.pdf' } }, A)).d.id;
const two = [{ name: 'One', email: `one-${Date.now()}@test.invalid`, level: 1 }, { name: 'Two', email: `two-${Date.now()}@test.invalid`, level: 1 }, { name: 'Three', email: `three-${Date.now()}@test.invalid`, level: 3 }];
await j(`/documents/${up2}`, { method: 'PUT', body: { signers: two, fields: two.map((_, i) => ({ signer: i, type: 'signature', page: 1, x: 0.1, y: 0.2 + i * 0.1, w: 0.3, h: 0.06 })) } }, A);
await j(`/documents/${up2}/send`, { method: 'POST' }, A);
const [tk] = await pool.query('SELECT token, email, status FROM sign_signers WHERE document_id = ? ORDER BY id', [up2]);
ok('both people of level 1 are invited together, level 3 waits', tk[0].status === 'notified' && tk[1].status === 'notified' && tk[2].status === 'pending');
const session = async (i) => { await j(`/sign/${tk[i].token}/code`, { method: 'POST' }); return (await j(`/sign/${tk[i].token}/verify`, { method: 'POST', body: { code: await lastCode(tk[i].email) } })).d?.session; };
const sB = await session(1);
ok('the second of the level may sign first', (await j(`/sign/${tk[1].token}/sign`, { method: 'POST', body: { consent: true, signature: png() } }, null, sB)).d?.completed === false);
ok('the next level is not invited until the whole level has signed', (await j(`/documents/${up2}`, {}, A)).d.current_level === 1);
const sA = await session(0);
ok('declining needs a reason', (await j(`/sign/${tk[0].token}/decline`, { method: 'POST', body: { reason: '' } }, null, sA)).status === 400);
ok('a signer declines', (await j(`/sign/${tk[0].token}/decline`, { method: 'POST', body: { reason: 'The salary is not the one we agreed.' } }, null, sA)).status === 200);
const dec = (await j(`/documents/${up2}`, {}, A)).d;
ok('the document is declined and nobody else can sign', dec.status === 'declined' && dec.signers[0].decline_reason.includes('salary') && (await j(`/sign/${tk[2].token}`)).d.state === 'declined');
ok('a declined document can be deleted', (await j(`/documents/${up2}`, { method: 'DELETE' }, A)).status === 200 && (await j(`/documents/${up2}`, {}, A)).status === 404);

// ---- cancel, reminders, other organisations
const up3 = (await j('/documents', { method: 'POST', body: { file: await pdf(1), file_name: 'Offer.pdf' } }, A)).d.id;
await j(`/documents/${up3}`, { method: 'PUT', body: { signers: [two[0]], fields: [{ signer: 0, type: 'signature', page: 1, x: 0.1, y: 0.2, w: 0.3, h: 0.06 }] } }, A);
await j(`/documents/${up3}/send`, { method: 'POST' }, A);
const rem = await j(`/documents/${up3}/remind`, { method: 'POST' }, A);
ok('a reminder goes to whoever has not signed, once an hour at most', rem.d.reminded === 1 && (await j(`/documents/${up3}/remind`, { method: 'POST' }, A)).d.reminded === 0, JSON.stringify(rem.d));
const [[t3]] = await pool.query('SELECT token FROM sign_signers WHERE document_id = ?', [up3]);
ok('the sender cancels', (await j(`/documents/${up3}/cancel`, { method: 'POST' }, A)).status === 200 && (await j(`/sign/${t3.token}`)).d.state === 'cancelled');
ok('a wrong link says so', (await j('/sign/' + 'a'.repeat(48))).status === 404 && (await j('/sign/short')).status === 404);
ok('candidates cannot send documents', (await j('/documents', {}, C)).status === 403 && (await j(`/documents/${id}`, {}, C)).status === 403);

console.log(out.join('\n'));
await pool.end();
