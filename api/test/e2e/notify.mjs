// Notifications: the catalogue each role sees, saving choices, and that the
// choices decide what goes under the bell and what is emailed.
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
const login = async (email, password) => (await j('/auth/login', { method: 'POST', body: { email, password } })).d?.token;
function png(w = 120, h = 40) {
  const crc = (buf) => { let c, n = ~0; for (const b of buf) { c = (n ^ b) & 0xff; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; n = (n >>> 8) ^ c; } return (~n) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  const rows = Buffer.alloc(h * (1 + w * 4));
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const o = y * (1 + w * 4) + 1 + x * 4; rows[o + 3] = (x * 7 + y * 13) % 11 < 3 ? 255 : 0; }
  return 'data:image/png;base64,' + Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(rows, { level: 0 })), chunk('IEND', Buffer.alloc(0))]).toString('base64');
}
const pdf = async () => { const d = await PDFDocument.create(); d.addPage([595, 842]).drawText('Notice', { x: 60, y: 760, size: 16 }); return Buffer.from(await d.save()).toString('base64'); };

const S = await login('super@signhire.local', 'super123');
const A = await login('admin@exam.local', 'admin123');
const C = await login('candidate1@exam.local', 'cand1234');
const [[co]] = await pool.query("SELECT id FROM companies WHERE name = 'Acme Assessments Ltd'");
const [[admin]] = await pool.query("SELECT id FROM users WHERE email = 'admin@exam.local'");
const [[cand]] = await pool.query("SELECT id FROM users WHERE email = 'candidate1@exam.local'");
await j(`/super/companies/${co.id}/documents`, { method: 'POST', body: { enabled: true } }, S);
await pool.query('UPDATE users SET notify_prefs = NULL WHERE id IN (?, ?)', [admin.id, cand.id]);

// ---- the catalogue each role sees
const pa = (await j('/company/notification-prefs', {}, A)).d;
const ev = (p, k) => p.events.find((e) => e.key === k);
ok('an admin sees their events with the defaults', pa.app_all && pa.email_all && !pa.email_locked && ev(pa, 'doc_completed')?.email === true && ev(pa, 'doc_signed')?.email === false && ev(pa, 'user_changed')?.app === true, JSON.stringify(pa).slice(0, 300));
ok('an admin does not see candidate-only events', !ev(pa, 'appeal_reply'));
const pc = (await j('/company/notification-prefs', {}, C)).d;
ok('a candidate sees only their events, emails locked on', pc.email_locked === true && !!ev(pc, 'doc_to_sign') && !!ev(pc, 'appeal_reply') && !ev(pc, 'submission_ready') && pc.events.every((e) => e.email === true), JSON.stringify(pc));
ok('choices need a sign-in', (await j('/company/notification-prefs')).status === 401);

// one document sent to one outside signer, signed to completion; returns what the sender received
const count = async (sql, p) => (await pool.query(sql, p))[0][0].n;
async function runDocument(title) {
  const to = `n-${Date.now()}-${Math.round(Math.random() * 1e6)}@test.invalid`;
  const id = (await j('/documents', { method: 'POST', body: { file: await pdf(), file_name: `${title}.pdf` } }, A)).d.id;
  await j(`/documents/${id}`, { method: 'PUT', body: { signers: [{ name: 'Outside', email: to, level: 1 }], fields: [{ signer: 0, type: 'signature', page: 1, x: 0.1, y: 0.2, w: 0.3, h: 0.06 }] } }, A);
  await j(`/documents/${id}/send`, { method: 'POST' }, A);
  const [[s]] = await pool.query('SELECT token FROM sign_signers WHERE document_id = ?', [id]);
  await j(`/sign/${s.token}/code`, { method: 'POST' });
  const [[m]] = await pool.query("SELECT subject FROM mail_outbox WHERE to_email = ? AND subject LIKE '% is your Signhire code' ORDER BY id DESC LIMIT 1", [to]);
  const session = (await j(`/sign/${s.token}/verify`, { method: 'POST', body: { code: m.subject.slice(0, 6) } })).d.session;
  await j(`/sign/${s.token}/sign`, { method: 'POST', body: { consent: true, signature: png() } }, null, session);
  await new Promise((r) => setTimeout(r, 400)); // the "signed" notice is sent without waiting
  return {
    signedNotice: await count('SELECT COUNT(*) AS n FROM notices WHERE user_id = ? AND subject = ?', [admin.id, `Outside signed "${title}"`]),
    doneNotice: await count('SELECT COUNT(*) AS n FROM notices WHERE user_id = ? AND subject = ?', [admin.id, `"${title}" is fully signed`]),
    doneEmail: await count('SELECT COUNT(*) AS n FROM mail_outbox WHERE to_email = ? AND subject LIKE ?', ['admin@exam.local', `%"${title}" is fully signed`]),
    signedEmail: await count('SELECT COUNT(*) AS n FROM mail_outbox WHERE to_email = ? AND subject = ?', ['admin@exam.local', `Outside signed "${title}"`]),
  };
}

// ---- defaults decide what is sent
const d1 = await runDocument('Defaults');
ok('by default the sender gets both notices, and an email only for "fully signed"', d1.signedNotice === 1 && d1.doneNotice === 1 && d1.doneEmail === 1 && d1.signedEmail === 0, JSON.stringify(d1));
const bell = (await j('/company/notifications', {}, A)).d;
ok('the notices show under the bell with a link', bell.some((n) => n.subject === '"Defaults" is fully signed' && /^\/documents\/\d+$/.test(n.link || '')), JSON.stringify(bell.slice(0, 2)));

// ---- a person's own choices
const saved = await j('/company/notification-prefs', { method: 'PUT', body: { app_all: true, email_all: true, events: { doc_completed: { email: false }, doc_signed: { app: false, email: true }, nonsense: { app: false }, appeal_reply: { app: false } } } }, A);
ok('choices are saved; unknown events and other roles\' events are ignored', saved.status === 200 && ev(saved.d, 'doc_completed').email === false && ev(saved.d, 'doc_completed').app === true && ev(saved.d, 'doc_signed').app === false && ev(saved.d, 'doc_signed').email === true && !ev(saved.d, 'appeal_reply'));
const [[stored]] = await pool.query('SELECT notify_prefs FROM users WHERE id = ?', [admin.id]);
const kept = typeof stored.notify_prefs === 'string' ? JSON.parse(stored.notify_prefs) : stored.notify_prefs;
ok('only what differs from the defaults is stored', Object.keys(kept.events).sort().join() === 'doc_completed,doc_signed', JSON.stringify(kept));
const d2 = await runDocument('Chosen');
ok('each switch is respected', d2.signedNotice === 0 && d2.signedEmail === 1 && d2.doneNotice === 1 && d2.doneEmail === 0, JSON.stringify(d2));

// ---- the master switches
await j('/company/notification-prefs', { method: 'PUT', body: { app_all: false, email_all: false, events: {} } }, A);
const d3 = await runDocument('Silent');
ok('with both master switches off nothing is sent', d3.signedNotice + d3.doneNotice + d3.doneEmail + d3.signedEmail === 0, JSON.stringify(d3));

// ---- candidates: in-app is theirs to choose, emails stay on
const tryOff = await j('/company/notification-prefs', { method: 'PUT', body: { app_all: true, email_all: false, events: { doc_to_sign: { app: false, email: false } } } }, C);
ok('a candidate cannot switch emails off', tryOff.d.email_all === true && ev(tryOff.d, 'doc_to_sign').email === true && ev(tryOff.d, 'doc_to_sign').app === false, JSON.stringify(tryOff.d));
const idc = (await j('/documents', { method: 'POST', body: { file: await pdf(), file_name: 'For candidate.pdf' } }, A)).d.id;
await j(`/documents/${idc}`, { method: 'PUT', body: { signers: [{ name: 'Chris Candidate', email: 'candidate1@exam.local', level: 1 }], fields: [{ signer: 0, type: 'signature', page: 1, x: 0.1, y: 0.2, w: 0.3, h: 0.06 }] } }, A);
await j(`/documents/${idc}/send`, { method: 'POST' }, A);
ok('the candidate is still emailed, with no notice under the bell',
  (await count('SELECT COUNT(*) AS n FROM mail_outbox WHERE to_email = ? AND subject LIKE ?', ['candidate1@exam.local', '%please sign "For candidate"%'])) === 1
  && (await count('SELECT COUNT(*) AS n FROM notices WHERE user_id = ? AND subject = ?', [cand.id, 'Please sign "For candidate"'])) === 0);
await j('/company/notification-prefs', { method: 'PUT', body: { events: {} } }, C);
const idc2 = (await j('/documents', { method: 'POST', body: { file: await pdf(), file_name: 'For candidate again.pdf' } }, A)).d.id;
await j(`/documents/${idc2}`, { method: 'PUT', body: { signers: [{ name: 'Chris Candidate', email: 'candidate1@exam.local', level: 1 }], fields: [{ signer: 0, type: 'signature', page: 1, x: 0.1, y: 0.2, w: 0.3, h: 0.06 }] } }, A);
await j(`/documents/${idc2}/send`, { method: 'POST' }, A);
const cbell = (await j('/company/notifications', {}, C)).d;
ok('with the default back, the candidate has a bell notice that opens the signing page', Array.isArray(cbell) && cbell.some((n) => n.subject === 'Please sign "For candidate again"' && /^\/sign\/[a-f0-9]{48}$/.test(n.link || '')), JSON.stringify(cbell).slice(0, 200));
for (const d of [idc, idc2]) { await j(`/documents/${d}/cancel`, { method: 'POST' }, A); await j(`/documents/${d}`, { method: 'DELETE' }, A); }

// ---- the organisation's choice: tell applicants when they move to another stage
const [[coRow]] = await pool.query('SELECT careers_enabled FROM companies WHERE id = ?', [co.id]);
await j(`/super/companies/${co.id}/careers`, { method: 'POST', body: { enabled: true } }, S);
await pool.query('UPDATE companies SET notify_stage_change = 0 WHERE id = ?', [co.id]);
const cn = await j('/company/candidate-notices', {}, A);
ok('admins see the stage-change choice, off by default', cn.status === 200 && cn.d.available === true && cn.d.stage_change === false, JSON.stringify(cn.d));
ok('only admins can see or change it', (await j('/company/candidate-notices', {}, C)).status === 403 && (await j('/company/candidate-notices', { method: 'PUT', body: { stage_change: true } }, C)).status === 403);
const nJob = (await j('/careers/jobs', { method: 'POST', body: { title: `Notified ${Date.now()}`, description: 'x' } }, A)).d;
const nStages = (await j('/careers/stages', {}, A)).d;
const opens = nStages.filter((x) => x.kind === 'open'), rej = nStages.find((x) => x.kind === 'rejected'), hir = nStages.find((x) => x.kind === 'hired');
const appEmail = `moved-${Date.now()}@test.invalid`;
const [ins] = await pool.query("INSERT INTO applicants (company_id, job_id, source, name, email, status, applied_at, stage_id, stage_changed_at, consent_at) VALUES (?, ?, 'job', 'Mona Moved', ?, 'new', NOW(), ?, NOW(), NOW())", [co.id, nJob.id, appEmail, opens[0].id]);
const mails = async () => (await pool.query('SELECT subject, body FROM mail_outbox WHERE to_email = ? ORDER BY id', [appEmail]))[0];
const moveTo = (stage, extra = {}) => j(`/careers/applicants/${ins.insertId}/stage`, { method: 'PUT', body: { stage_id: stage.id, ...extra } }, A);
const quiet = await moveTo(opens[1]);
ok('while it is off, a move sends nothing', quiet.status === 200 && quiet.d.candidate_notified === false && (await mails()).length === 0, JSON.stringify(quiet.d));
const on = await j('/company/candidate-notices', { method: 'PUT', body: { stage_change: true } }, A);
const m1 = await moveTo(opens[2]);
let sentMails = await mails();
ok('once on, a move emails the applicant with the new step', on.d.stage_change === true && m1.d.candidate_notified === true && sentMails.length === 1 && /has moved forward$/.test(sentMails[0].subject) && sentMails[0].body.includes(opens[2].name) && sentMails[0].body.includes(nJob.title), JSON.stringify(sentMails));
const same = await moveTo(opens[2]);
ok('staying in the same stage sends nothing', same.d.candidate_notified === false && (await mails()).length === 1);
const m2 = await moveTo(rej, { drop_reason: 'Salary expectations' });
sentMails = await mails();
ok('a drop is announced kindly, without the reason', m2.d.candidate_notified === true && sentMails.length === 2 && /an update on your application$/.test(sentMails[1].subject) && !/Salary expectations|Rejected/i.test(sentMails[1].body), JSON.stringify(sentMails[1]));
await moveTo(hir);
sentMails = await mails();
ok('being hired is announced as good news', sentMails.length === 3 && /good news/.test(sentMails[2].subject) && /selected/.test(sentMails[2].body), JSON.stringify(sentMails[2]));
await j('/company/candidate-notices', { method: 'PUT', body: { stage_change: false } }, A);
await pool.query('DELETE FROM applicants WHERE id = ?', [ins.insertId]);
if (!coRow.careers_enabled) await j(`/super/companies/${co.id}/careers`, { method: 'POST', body: { enabled: false } }, S);

// leave both accounts on the defaults for the other suites
await pool.query('UPDATE users SET notify_prefs = NULL WHERE id IN (?, ?)', [admin.id, cand.id]);
console.log(out.join('\n'));
await pool.end();
