// Paid psychometric assessments (price per taker, request, approval by the
// platform owner) and plans (Basic, Premium, Gold).
import 'dotenv/config';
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
const S = await login('super@signhire.local', 'super123');
const A = await login('admin@exam.local', 'admin123');
const C = await login('candidate1@exam.local', 'cand1234');
const companyId = JSON.parse(Buffer.from(A.split('.')[1], 'base64url').toString()).company_id;
const candId = JSON.parse(Buffer.from(C.split('.')[1], 'base64url').toString()).id;
const stamp = Date.now().toString().slice(-6);
const [[before]] = await pool.query('SELECT plan, documents_scope, ai_enabled, psychometric_enabled, surveys_enabled, interviews_enabled, documents_enabled, careers_enabled, people_enabled FROM companies WHERE id = ?', [companyId]);
await j(`/super/companies/${companyId}/psychometric`, { method: 'POST', body: { enabled: true } }, S);
await j(`/super/companies/${companyId}/careers`, { method: 'POST', body: { enabled: true } }, S);
const [[{ d0 }]] = await pool.query("SELECT DATE_FORMAT(CURDATE(), '%Y-%m-%d') AS d0");
const [[{ d7 }]] = await pool.query("SELECT DATE_FORMAT(DATE_ADD(CURDATE(), INTERVAL 7 DAY), '%Y-%m-%d') AS d7");
const [[{ dm }]] = await pool.query("SELECT DATE_FORMAT(DATE_SUB(CURDATE(), INTERVAL 2 DAY), '%Y-%m-%d') AS dm");
const [[{ d3 }]] = await pool.query("SELECT DATE_FORMAT(DATE_ADD(CURDATE(), INTERVAL 3 DAY), '%Y-%m-%d') AS d3");

// ---- the price belongs to the platform owner
const made = await j('/psychometric/tests', { method: 'POST', body: { title: `Paid Test ${stamp}`, scale_points: 5 } }, S);
const T = made.d.id;
const dim = await j(`/psychometric/tests/${T}/dimensions`, { method: 'POST', body: { name: 'Drive' } }, S);
await j(`/psychometric/tests/${T}/items`, { method: 'POST', body: { dimension_id: dim.d.id, prompt: 'I finish what I start' } }, S);
await j(`/psychometric/tests/${T}`, { method: 'PUT', body: { status: 'published' } }, S);
const priced = await j(`/psychometric/tests/${T}`, { method: 'PUT', body: { price: 5000 } }, S);
ok('the platform owner sets a price per taker, also on a published assessment', priced.status === 200 && (await j(`/psychometric/tests/${T}`, {}, S)).d.price === 5000, priced.d);
ok('a price must be a whole number of zero or more', (await j(`/psychometric/tests/${T}`, { method: 'PUT', body: { price: -5 } }, S)).status === 400 && (await j(`/psychometric/tests/${T}`, { method: 'PUT', body: { price: 'abc' } }, S)).status === 400);
ok('an organisation cannot change the price', [403].includes((await j(`/psychometric/tests/${T}`, { method: 'PUT', body: { price: 0 } }, A)).status));
const seen = (await j('/psychometric/tests', {}, A)).d.find((x) => x.id === T);
ok('the organisation sees the assessment with its price', seen?.price === 5000 && seen.currency === 'RWF', seen);
const opt = (await j('/careers/assign-options?kind=psychometric', {}, A)).d.items.find((x) => x.id === T);
ok('the price shows in the window of the Psychometrics stage', opt?.price === 5000);

// ---- no direct invitation to a priced assessment
const [u2] = await pool.query("INSERT INTO users (company_id, name, email, password_hash, role, is_active) VALUES (?, ?, ?, 'x', 'candidate', 1)", [companyId, `Paid Taker ${stamp}`, `paid-taker-${stamp}@example.com`]);
const direct = await j(`/psychometric/tests/${T}/invite`, { method: 'POST', body: { candidate_ids: [candId] } }, A);
ok('a priced assessment cannot be sent without a request', direct.status === 402 && /request/i.test(direct.d.error), direct);

// ---- the request
const body = { candidate_ids: [candId, u2.insertId], starts_on: d0, ends_on: d7, paid_confirmed: true, payment_ref: `MOMO-${stamp}` };
ok('the payment must be confirmed', (await j(`/psychometric/tests/${T}/request`, { method: 'POST', body: { ...body, paid_confirmed: false } }, A)).status === 400);
ok('both dates are needed, in order, and not in the past', (await j(`/psychometric/tests/${T}/request`, { method: 'POST', body: { ...body, ends_on: '' } }, A)).status === 400
  && (await j(`/psychometric/tests/${T}/request`, { method: 'POST', body: { ...body, starts_on: d7, ends_on: d0 } }, A)).status === 400
  && (await j(`/psychometric/tests/${T}/request`, { method: 'POST', body: { ...body, starts_on: dm, ends_on: dm } }, A)).status === 400);
ok('somebody must take it', (await j(`/psychometric/tests/${T}/request`, { method: 'POST', body: { ...body, candidate_ids: [] } }, A)).status === 400);
const req1 = await j(`/psychometric/tests/${T}/request`, { method: 'POST', body }, A);
ok('a request shows the amount: price x takers', req1.status === 201 && req1.d.amount === 10000 && req1.d.takers === 2 && req1.d.unit_price === 5000 && req1.d.status === 'pending' && req1.d.currency === 'RWF' && !('token' in req1.d), req1.d);
const [[inv0]] = await pool.query('SELECT COUNT(*) AS n FROM psychometric_invites WHERE test_id = ?', [T]);
ok('nobody is invited while the request waits', inv0.n === 0);
const [mails] = await pool.query("SELECT to_email, subject, body FROM mail_outbox WHERE subject LIKE ? ORDER BY id DESC", [`Approve:%Paid Test ${stamp}%`]);
const [supers] = await pool.query("SELECT email FROM users WHERE role = 'superadmin' AND is_active = 1 AND deleted_at IS NULL");
const mail = mails[0];
ok('every platform owner gets the email, with the amount, the dates, the takers and an Approve button', mails.length === supers.length && supers.every((s) => mails.some((m) => m.to_email === s.email))
  && /RWF 10,000/.test(mail.subject) && /2 takers x RWF 5,000/.test(mail.body) && mail.body.includes(`MOMO-${stamp}`) && mail.body.includes(`Paid Taker ${stamp}`) && /Approve: http.*\/approve\/psychometric\/[a-f0-9]{48}\?do=approve/.test(mail.body), mail);
const token = mail.body.match(/approve\/psychometric\/([a-f0-9]{48})/)[1];
const again = await j(`/psychometric/tests/${T}/request`, { method: 'POST', body }, A);
ok('people already waiting in a request are not asked for twice', again.status === 400 && /already/.test(again.d.error), again);
const mine = await j('/psychometric/requests', {}, A);
ok('the organisation sees its request, the owner sees it with the organisation', mine.d.some((r) => r.id === req1.d.id && r.status === 'pending') && (await j('/psychometric/requests', {}, S)).d.some((r) => r.id === req1.d.id && r.company));
ok('the takers of a request can be read by the two sides only', (await j(`/psychometric/requests/${req1.d.id}`, {}, A)).d.takers_list.length === 2 && (await j(`/psychometric/requests/${req1.d.id}`, {}, C)).status === 403);
ok('only the platform owner approves', (await j(`/psychometric/requests/${req1.d.id}/approve`, { method: 'POST' }, A)).status === 403);

// ---- the email link
const view = await j(`/public/psychometric-request/${token}`);
ok('the link of the email shows the request without signing in', view.status === 200 && view.d.amount === 10000 && view.d.status === 'pending' && view.d.takers_list.length === 2 && !('token' in view.d), view.d);
ok('opening the link decides nothing', (await pool.query('SELECT status FROM psychometric_requests WHERE id = ?', [req1.d.id]))[0][0].status === 'pending');
ok('a wrong link is refused', (await j(`/public/psychometric-request/${'0'.repeat(48)}`)).status === 404 && (await j('/public/psychometric-request/nope')).status === 404);
ok('the link needs a choice', (await j(`/public/psychometric-request/${token}`, { method: 'POST', body: {} })).status === 400);
const approved = await j(`/public/psychometric-request/${token}`, { method: 'POST', body: { action: 'approve' } });
const [invs] = await pool.query("SELECT candidate_id, DATE_FORMAT(opens_on, '%Y-%m-%d') AS o, DATE_FORMAT(closes_on, '%Y-%m-%d') AS c, request_id FROM psychometric_invites WHERE test_id = ?", [T]);
ok('approving from the email invites the takers for the requested dates', approved.status === 200 && approved.d.status === 'approved' && approved.d.invited === 2 && invs.length === 2 && invs.every((v) => v.o === d0 && v.c === d7 && v.request_id === req1.d.id), { a: approved.d, invs });
const [[tm]] = await pool.query("SELECT COUNT(*) AS n FROM mail_outbox WHERE to_email = ? AND subject = ?", [`paid-taker-${stamp}@example.com`, `Assessment invitation: Paid Test ${stamp}`]);
const [[rm]] = await pool.query("SELECT COUNT(*) AS n FROM mail_outbox WHERE to_email = 'admin@exam.local' AND subject LIKE ?", [`Approved: "Paid Test ${stamp}"%`]);
ok('the takers and the person who asked are told by email', tm.n === 1 && rm.n === 1);
ok('a request is decided once', (await j(`/public/psychometric-request/${token}`, { method: 'POST', body: { action: 'decline' } })).status === 409 && (await j(`/psychometric/requests/${req1.d.id}/approve`, { method: 'POST' }, S)).status === 409);
const my = (await j('/psychometric/my', {}, C)).d.find((v) => v.title === `Paid Test ${stamp}`);
ok('the taker sees the assessment with its dates and can open it', my?.opens_on === d0 && my.closes_on === d7 && (await j(`/psychometric/my/${my.id}`, {}, C)).status === 200, my);
await pool.query('UPDATE psychometric_invites SET opens_on = ?, closes_on = ? WHERE id = ?', [d3, d7, my.id]);
const early = await j(`/psychometric/my/${my.id}`, {}, C);
await pool.query('UPDATE psychometric_invites SET opens_on = ?, closes_on = ? WHERE id = ?', [dm, dm, my.id]);
const late = await j(`/psychometric/my/${my.id}`, {}, C);
ok('outside the dates the assessment is closed to the taker', early.status === 403 && /opens on/.test(early.d.error) && late.status === 410 && /closed on/.test(late.d.error), { early: early.d, late: late.d });

// ---- declining, withdrawing, the board
const [u3] = await pool.query("INSERT INTO users (company_id, name, email, password_hash, role, is_active) VALUES (?, ?, ?, 'x', 'candidate', 1)", [companyId, `Paid Third ${stamp}`, `paid-third-${stamp}@example.com`]);
const req2 = await j(`/psychometric/tests/${T}/request`, { method: 'POST', body: { ...body, candidate_ids: [candId, u3.insertId] } }, A);
ok('someone who already has the assessment is left out of a new request', req2.status === 201 && req2.d.takers === 1 && req2.d.amount === 5000 && req2.d.skipped === 1, req2.d);
const declined = await j(`/psychometric/requests/${req2.d.id}/decline`, { method: 'POST', body: { reason: 'Payment not received' } }, S);
const [[dmail]] = await pool.query("SELECT body FROM mail_outbox WHERE to_email = 'admin@exam.local' AND subject LIKE ? ORDER BY id DESC LIMIT 1", [`Not approved: "Paid Test ${stamp}"`]);
ok('declining invites nobody and tells the organisation why', declined.status === 200 && declined.d.status === 'declined' && declined.d.invited === 0 && /Payment not received/.test(dmail?.body || '')
  && (await pool.query('SELECT COUNT(*) AS n FROM psychometric_invites WHERE test_id = ? AND candidate_id = ?', [T, u3.insertId]))[0][0].n === 0);
const req3 = await j(`/psychometric/tests/${T}/request`, { method: 'POST', body: { ...body, candidate_ids: [u3.insertId] } }, A);
ok('a waiting request can be withdrawn by the organisation, a decided one cannot', req3.status === 201 && (await j(`/psychometric/requests/${req3.d.id}`, { method: 'DELETE' }, A)).status === 200
  && (await j(`/psychometric/requests/${req2.d.id}`, { method: 'DELETE' }, A)).status === 409);

const stages = (await j('/careers/stages', {}, A)).d;
const psy = stages.find((s) => s.assigns === 'psychometric'), first = stages.find((s) => s.kind === 'open');
const job = (await j('/careers/jobs', { method: 'POST', body: { title: `Paid role ${stamp}`, description: 'A position for the paid assessment checks.', status: 'published' } }, A)).d;
const [ap] = await pool.query("INSERT INTO applicants (company_id, job_id, source, name, email, status, applied_at, stage_id, stage_changed_at, consent_at) VALUES (?, ?, 'job', ?, ?, 'new', NOW(), ?, NOW(), NOW())", [companyId, job.id, `Paid Applicant ${stamp}`, `paid-app-${stamp}@example.com`, first.id]);
const mv = await j(`/careers/applicants/${ap.insertId}/stage`, { method: 'PUT', body: { stage_id: psy.id, test_id: T } }, A);
ok('moving a candidate into Psychometrics never assigns a priced assessment by itself', mv.status === 200 && mv.d.assigned === null && /paid/i.test(mv.d.assign_warning || ''), mv.d);
const req4 = await j(`/psychometric/tests/${T}/request`, { method: 'POST', body: { applicant_ids: [ap.insertId], starts_on: d0, ends_on: d7, paid_confirmed: true } }, A);
ok('the request can be made for candidates of the board', req4.status === 201 && req4.d.takers === 1 && req4.d.amount === 5000, req4.d);
await j(`/psychometric/requests/${req4.d.id}/approve`, { method: 'POST' }, S);
const [[appInv]] = await pool.query('SELECT COUNT(*) AS n FROM psychometric_invites v JOIN applicants a ON a.candidate_user_id = v.candidate_id WHERE a.id = ? AND v.test_id = ?', [ap.insertId, T]);
ok('approved by the owner from the platform, the candidate is invited', appInv.n === 1);

// a free assessment keeps working without a request
await j(`/psychometric/tests/${T}`, { method: 'PUT', body: { price: 0 } }, S);
ok('a free assessment needs no request', (await j(`/psychometric/tests/${T}/request`, { method: 'POST', body: { ...body, candidate_ids: [u3.insertId] } }, A)).status === 400
  && (await j(`/psychometric/tests/${T}/invite`, { method: 'POST', body: { candidate_ids: [u3.insertId] } }, A)).d?.invited === 1);

// ---- the organisation does not read the platform's questions
await j(`/psychometric/tests/${T}`, { method: 'PUT', body: { price: 5000 } }, S);
const asClient = (await j(`/psychometric/tests/${T}`, {}, A)).d, asOwner = (await j(`/psychometric/tests/${T}`, {}, S)).d;
ok('an organisation sees the assessment but nothing of how it is built: no statements, dimensions, counts or version', asClient.content_hidden === true && asClient.item_count === null && asClient.dimensions.length === 0 && asClient.version === null && asClient.scale_points === null
  && !JSON.stringify(asClient).includes('I finish what I start') && !JSON.stringify(asClient).includes('Drive') && asClient.price === 5000 && asClient.title === `Paid Test ${stamp}`, asClient);
const inList = (await j('/psychometric/tests', {}, A)).d.find((x) => x.id === T), inOwnerList = (await j('/psychometric/tests', {}, S)).d.find((x) => x.id === T);
ok('the list tells an organisation the same little; the platform owner sees everything', inList.content_hidden === true && inList.dimension_count === null && inList.item_count === null && inList.version === null && inList.locked_at === null && inList.price === 5000
  && inOwnerList.dimension_count === 1 && inOwnerList.item_count === 1 && inOwnerList.version === 1 && asOwner.content_hidden === false && asOwner.dimensions[0].items[0].prompt === 'I finish what I start', { inList, inOwnerList });

// ---- sending to someone outside the system
const outMail = `outside-taker-${stamp}@example.com`;
const mailsTo = async (to) => (await pool.query('SELECT subject, body FROM mail_outbox WHERE to_email = ? ORDER BY id', [to]))[0];
ok('a name and a valid email are needed', (await j(`/psychometric/tests/${T}/request`, { method: 'POST', body: { people: [{ name: '', email: outMail }], starts_on: d0, ends_on: d7, paid_confirmed: true } }, A)).status === 400
  && (await j(`/psychometric/tests/${T}/request`, { method: 'POST', body: { people: [{ name: 'X', email: 'not-an-email' }], starts_on: d0, ends_on: d7, paid_confirmed: true } }, A)).status === 400);
const reqOut = await j(`/psychometric/tests/${T}/request`, { method: 'POST', body: { people: [{ name: 'Olive Outside', email: outMail.toUpperCase() }], starts_on: d0, ends_on: d7, paid_confirmed: true } }, A);
const [[acct]] = await pool.query('SELECT id, role, company_id, must_change_password, candidate_no FROM users WHERE email = ?', [outMail]);
ok('a paid assessment can be requested for someone who has no account: one is made for them, quietly', reqOut.status === 201 && reqOut.d.takers === 1 && reqOut.d.amount === 5000 && acct?.role === 'candidate' && acct.company_id === companyId && !!acct.candidate_no
  && (await mailsTo(outMail)).length === 0, { r: reqOut.d, acct });
ok('they cannot sign in before the request is approved', !(await login(outMail, 'anything')));
await j(`/psychometric/requests/${reqOut.d.id}/approve`, { method: 'POST' }, S);
const got = await mailsTo(outMail);
const pw = got.find((m) => /your account to take an assessment/.test(m.subject))?.body.match(/Temporary password: (\S+)/)?.[1];
ok('on approval they get their account details and the invitation', got.length === 2 && !!pw && got.some((m) => m.subject === `Assessment invitation: Paid Test ${stamp}`) && !!(await login(outMail, pw)), got.map((m) => m.subject));
ok('and the assessment waits in their account, open on the requested dates', (await pool.query("SELECT COUNT(*) AS n FROM psychometric_invites v JOIN users u ON u.id = v.candidate_id WHERE u.email = ? AND v.test_id = ? AND DATE_FORMAT(v.opens_on, '%Y-%m-%d') = ?", [outMail, T, d0]))[0][0].n === 1);
// declined or withdrawn: the unused account goes away
const goneMail = `outside-gone-${stamp}@example.com`, backMail = `outside-back-${stamp}@example.com`;
const reqGone = await j(`/psychometric/tests/${T}/request`, { method: 'POST', body: { people: [{ name: 'Gary Gone', email: goneMail }], starts_on: d0, ends_on: d7, paid_confirmed: true } }, A);
await j(`/psychometric/requests/${reqGone.d.id}/decline`, { method: 'POST', body: { reason: 'No payment' } }, S);
const reqBack = await j(`/psychometric/tests/${T}/request`, { method: 'POST', body: { people: [{ name: 'Betty Back', email: backMail }], starts_on: d0, ends_on: d7, paid_confirmed: true } }, A);
await j(`/psychometric/requests/${reqBack.d.id}`, { method: 'DELETE' }, A);
ok('a declined or withdrawn request leaves no account and sends them nothing', (await pool.query('SELECT COUNT(*) AS n FROM users WHERE email IN (?, ?)', [goneMail, backMail]))[0][0].n === 0 && (await mailsTo(goneMail)).length === 0 && (await mailsTo(backMail)).length === 0);
ok('someone from another organisation or a member of staff is not turned into a taker', (await j(`/psychometric/tests/${T}/request`, { method: 'POST', body: { people: [{ name: 'Staff', email: 'assessor@exam.local' }], starts_on: d0, ends_on: d7, paid_confirmed: true } }, A)).status === 400);
// a free assessment: the account details and the invitation go out at once
await j(`/psychometric/tests/${T}`, { method: 'PUT', body: { price: 0 } }, S);
const freeMail = `outside-free-${stamp}@example.com`;
const freeInv = await j(`/psychometric/tests/${T}/invite`, { method: 'POST', body: { people: [{ name: 'Fred Free', email: freeMail }] } }, A);
const freeGot = await mailsTo(freeMail);
ok('a free assessment is sent to an outside person straight away, with their account details', freeInv.status === 201 && freeInv.d.invited === 1 && freeGot.length === 2 && freeGot.some((m) => /Temporary password: \S+/.test(m.body)) && freeGot.some((m) => /^Assessment invitation/.test(m.subject)), { d: freeInv.d, s: freeGot.map((m) => m.subject) });
await pool.query('DELETE FROM users WHERE email IN (?, ?)', [outMail, freeMail]);

// ---- plans
const sw = async () => (await j(`/super/companies/${companyId}`, {}, S)).d.company;
const basic = await j(`/super/companies/${companyId}/plan`, { method: 'POST', body: { plan: 'basic' } }, S);
let c = await sw();
ok('Basic: careers, interviews, psychometrics, documents for recruitment; no AI, surveys or People', basic.status === 200 && c.plan === 'basic' && c.careers_enabled === 1 && c.interviews_enabled === 1 && c.psychometric_enabled === 1 && c.documents_enabled === 1 && c.documents_scope === 'recruitment' && c.ai_enabled === 0 && c.surveys_enabled === 0 && c.people_enabled === 0, c);
const st = await j('/documents/status', {}, A);
const pdf = 'data:application/pdf;base64,' + Buffer.from('%PDF-1.4\n').toString('base64');
const blocked = await j('/documents', { method: 'POST', body: { file: pdf, file_name: 'x.pdf' } }, A);
ok('on Basic a free document cannot be sent for signature', st.d.scope === 'recruitment' && st.d.enabled === true && blocked.status === 403 && /recruitment/.test(blocked.d.error), { st: st.d, blocked });
const tplTry = await j('/documents', { method: 'POST', body: { file: pdf, file_name: 'x.pdf', template: true } }, A);
ok('on Basic templates for offers and contracts can still be made', tplTry.status !== 403, tplTry);
await j(`/super/companies/${companyId}/plan`, { method: 'POST', body: { plan: 'premium' } }, S);
c = await sw();
ok('Premium: Basic + AI, surveys and full documents', c.plan === 'premium' && c.ai_enabled === 1 && c.surveys_enabled === 1 && c.documents_scope === 'full' && c.people_enabled === 0 && (await j('/documents', { method: 'POST', body: { file: pdf, file_name: 'x.pdf' } }, A)).status !== 403, c);
await j(`/super/companies/${companyId}/plan`, { method: 'POST', body: { plan: 'gold' } }, S);
c = await sw();
ok('Gold: Premium + People', c.plan === 'gold' && c.people_enabled === 1 && c.ai_enabled === 1 && c.surveys_enabled === 1 && c.documents_scope === 'full', c);
await j(`/super/companies/${companyId}/surveys`, { method: 'POST', body: { enabled: false } }, S);
c = await sw();
ok('a switch changed by hand shows the plan as custom', c.plan === 'custom' && (await j('/super/companies', {}, S)).d.find((x) => x.id === companyId).plan === 'custom');
ok('only known plans, only the platform owner', (await j(`/super/companies/${companyId}/plan`, { method: 'POST', body: { plan: 'platinum' } }, S)).status === 400 && (await j(`/super/companies/${companyId}/plan`, { method: 'POST', body: { plan: 'gold' } }, A)).status === 403);
const sc = await j(`/super/companies/${companyId}/documents-scope`, { method: 'POST', body: { scope: 'recruitment' } }, S);
ok('documents can be limited to recruitment on their own', sc.d.scope === 'recruitment' && (await sw()).documents_scope === 'recruitment');

// tidy up: the organisation goes back to exactly what it had
await pool.query('UPDATE companies SET ? WHERE id = ?', [before, companyId]);
await pool.query('UPDATE jobs SET deleted_at = NOW() WHERE id = ?', [job.id]);
await pool.query('DELETE FROM psychometric_tests WHERE id = ?', [T]);
await pool.query('DELETE FROM users WHERE id IN (?)', [[u2.insertId, u3.insertId]]);
console.log(out.join('\n'));
await pool.end();
