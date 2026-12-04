// Requests (People): request types, sending a request, the approval chain with
// several approvers, the buttons of the email, HR stepping in, cancelling and
// the last "issued" step.
import 'dotenv/config';
const { pool } = await import('../../src/db.js');

const B = (process.env.API_URL || 'http://localhost:4330') + '/api';
let out = [];
const ok = (n, c, x = '') => { out.push(`${c ? 'PASS' : 'FAIL'} ${n}${x && !c ? ' — ' + (typeof x === 'string' ? x : JSON.stringify(x)).slice(0, 420) : ''}`); if (!c) process.exitCode = 1; };
const j = async (path, opts = {}, token) => {
  const r = await fetch(B + path, { ...opts, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: opts.body ? JSON.stringify(opts.body) : undefined });
  let d = null; try { d = await r.json(); } catch { /* not JSON */ }
  return { status: r.status, d, ct: r.headers.get('content-type') || '' };
};
const login = async (email, password) => (await j('/auth/login', { method: 'POST', body: { email, password } })).d?.token;
const R = '/people/requests';
const stamp = `${Date.now()}`.slice(-7);

const S = await login('super@signhire.local', 'super123');
const A = await login('admin@exam.local', 'admin123');
const C = await login('candidate1@exam.local', 'cand1234');
const [[co]] = await pool.query("SELECT id, people_enabled FROM companies WHERE name = 'Acme Assessments Ltd'");
await j(`/super/companies/${co.id}/people`, { method: 'POST', body: { enabled: false } }, S);
ok('requests are part of People: off without it', (await j(`${R}/types`, {}, A)).status === 403);
await j(`/super/companies/${co.id}/people`, { method: 'POST', body: { enabled: true } }, S);

async function employee(first, extra = {}) {
  const email = `${first.toLowerCase()}-rq-${stamp}@test.invalid`;
  const e = (await j('/people/employees', { method: 'POST', body: { first_name: first, last_name: 'Request', email, ...extra } }, A)).d;
  const inv = (await j(`/people/employees/${e.id}/invite`, { method: 'POST' }, A)).d;
  const t0 = await login(email, inv.temp_password);
  await j('/auth/change-password', { method: 'POST', body: { current_password: inv.temp_password, new_password: `Req-${stamp}-Pass1` } }, t0);
  const [[u]] = await pool.query('SELECT id FROM users WHERE email = ?', [email]);
  return { id: e.id, email, userId: u.id, name: `${first} Request`, token: await login(email, `Req-${stamp}-Pass1`) };
}
const boss = await employee('Boss');
const emp = await employee('Emma', { supervisor_id: boss.id });
const fin = await employee('Fina');
const dir = await employee('Dora');
const store = await employee('Stan');
const other = await employee('Otto');

// ---- types
const types0 = await j(`${R}/types`, {}, A);
ok('an organisation starts with ready-made request types, given once', types0.status === 200 && types0.d.length >= 5 && types0.d.some((t) => t.name === 'Fuel') && types0.d.find((t) => t.name === 'Fuel').steps[0].kind === 'supervisor'
  && (await j(`${R}/types`, {}, A)).d.length === types0.d.length, types0.d?.map?.((t) => t.name));
ok('employees see the types; only HR writes them', (await j(`${R}/types`, {}, emp.token)).status === 200 && (await j(`${R}/types`, { method: 'POST', body: { name: 'Nope' } }, emp.token)).status === 403 && (await j(`${R}/people`, {}, emp.token)).status === 403);
ok('a type needs a name; a choice needs two choices; an approver must be an employee', (await j(`${R}/types`, { method: 'POST', body: { name: '' } }, A)).status === 400
  && (await j(`${R}/types`, { method: 'POST', body: { name: 'X', fields: [{ label: 'Kind', type: 'choice', options: ['one'] }] } }, A)).status === 400
  && (await j(`${R}/types`, { method: 'POST', body: { name: 'X', steps: [{ kind: 'person', employee_id: 99999999 }] } }, A)).status === 400
  && (await j(`${R}/types`, { method: 'POST', body: { name: 'fuel' } }, A)).status === 409);
const made = await j(`${R}/types`, { method: 'POST', body: { name: `Field mission ${stamp}`, description: 'A trip to the field',
  fields: [{ label: 'Destination', type: 'text' }, { label: 'Amount', type: 'amount' }, { label: 'Transport', type: 'choice', options: ['Car', 'Bus'] }, { label: 'Notes', type: 'longtext', required: false }, { label: 'Leaving on', type: 'date' }],
  steps: [{ kind: 'supervisor' }, { kind: 'person', employee_id: fin.id }, { kind: 'person', employee_id: dir.id }, { kind: 'person', employee_id: fin.id }], fulfil: true, fulfil_ids: [store.id] } }, A);
const type = (await j(`${R}/types?all=1`, {}, A)).d.find((t) => t.id === made.d?.id);
ok('a type keeps its fields, three approvers in order (nobody twice) and who issues', made.status === 201 && type.fields.length === 5 && type.fields[1].key === 'amount' && type.steps.length === 3 && type.steps[1].name === fin.name && type.steps[2].name === dir.name && type.fulfil === true && type.fulfil_names[0] === store.name, type);

// ---- sending
const good = { destination: 'Musanze', amount: '45,000', transport: 'Car', leaving_on: '2027-01-12' };
const send = (who, values = good, title = 'Field visit to Musanze') => j(R, { method: 'POST', body: { type_id: type.id, title, values } }, who.token);
ok('a request needs a title, the required fields, a real number, a listed choice and a real date', (await send(emp, good, '')).status === 400 && (await send(emp, { ...good, destination: '' })).status === 400 && (await send(emp, { ...good, amount: 'lots' })).status === 400
  && (await send(emp, { ...good, transport: 'Plane' })).status === 400 && (await send(emp, { ...good, leaving_on: '2027-02-31x' })).status === 400);
ok('someone with no employee profile cannot send one', (await j(R, { method: 'POST', body: { type_id: type.id, title: 'x', values: good } }, A)).status === 403);
const mailsBefore = async (email) => (await pool.query('SELECT COUNT(*) AS n FROM mail_outbox WHERE to_email = ?', [email]))[0][0].n;
const bossMails = await mailsBefore(boss.email), finMails = await mailsBefore(fin.email);
const r1 = await send(emp);
ok('the request is pending with the supervisor first, then the two named approvers', r1.status === 201 && r1.d.status === 'pending' && r1.d.amount === 45000 && r1.d.chain.map((c) => c.name).join() === [boss.name, fin.name, dir.name].join()
  && r1.d.waiting_on.join() === boss.name && r1.d.values.length === 4 && r1.d.can_cancel === true && r1.d.can_decide === false, r1.d);
const [mail1] = await pool.query('SELECT subject, body FROM mail_outbox WHERE to_email = ? ORDER BY id DESC LIMIT 1', [boss.email]);
ok('only the first approver is told, by email with the details', (await mailsBefore(boss.email)) === bossMails + 1 && (await mailsBefore(fin.email)) === finMails && mail1[0].subject.includes('Field mission') && mail1[0].body.includes('Destination: Musanze') && mail1[0].body.includes('Amount: 45,000'), mail1[0]);
const [notice] = await pool.query('SELECT subject FROM notices WHERE user_id = ? ORDER BY id DESC LIMIT 1', [boss.userId]);
ok('and in the app', /sent a request/.test(notice[0]?.subject || ''), notice[0]);

// ---- who sees and decides what
const id = r1.d.id;
ok('the requester and the people on the chain see it; a bystander does not', (await j(`${R}/${id}`, {}, emp.token)).status === 200 && (await j(`${R}/${id}`, {}, dir.token)).status === 200 && (await j(`${R}/${id}`, {}, other.token)).status === 403 && (await j(`${R}/${id}`)).status === 401);
ok('it waits in the inbox of the first approver only', (await j(`${R}/inbox`, {}, boss.token)).d.to_approve.some((x) => x.id === id) && !(await j(`${R}/inbox`, {}, fin.token)).d.to_approve.some((x) => x.id === id));
ok('nobody approves their own request or out of turn', (await j(`${R}/${id}/approve`, { method: 'POST' }, emp.token)).status === 403 && (await j(`${R}/${id}/approve`, { method: 'POST' }, fin.token)).status === 403);
ok('declining needs a reason', (await j(`${R}/${id}/decline`, { method: 'POST', body: { reason: ' ' } }, boss.token)).status === 400);
const a1 = await j(`${R}/${id}/approve`, { method: 'POST', body: { note: 'Fine by me' } }, boss.token);
ok('the first approval passes it to the second approver', a1.status === 200 && a1.d.status === 'pending' && a1.d.waiting_on.join() === fin.name && a1.d.chain[0].status === 'approved' && a1.d.chain[0].comment === 'Fine by me' && (await mailsBefore(fin.email)) === finMails + 1, a1.d);
ok('the first approver cannot decide again', (await j(`${R}/${id}/approve`, { method: 'POST' }, boss.token)).status === 403);

// the second approver uses the button of the email
const { default: crypto } = await import('node:crypto');
const token = crypto.randomBytes(24).toString('hex');
await pool.query('INSERT INTO staff_request_tokens (token_hash, request_id, employee_id, expires_at) VALUES (?, ?, ?, DATE_ADD(NOW(), INTERVAL 1 DAY))', [crypto.createHash('sha256').update(token).digest('hex'), id, fin.id]);
const P = '/public/staff-request';
const seen = await j(`${P}/${token}`);
ok('the link of the email shows the request without signing in, and reading it decides nothing', seen.status === 200 && seen.d.can_decide === true && seen.d.request.title === 'Field visit to Musanze' && seen.d.approver === fin.name && (await j(`${R}/${id}`, {}, A)).d.status === 'pending'
  && (await j(`${P}/nope`)).status === 404 && (await j(`${P}/${token}`, { method: 'POST', body: {} })).status === 400, seen.d);
const a2 = await j(`${P}/${token}`, { method: 'POST', body: { action: 'approve' } });
ok('approving from the email passes it to the third approver', a2.status === 200 && a2.d.request.status === 'pending' && a2.d.request.waiting_on.join() === dir.name && a2.d.can_decide === false, a2.d);
const a3 = await j(`${R}/${id}/approve`, { method: 'POST' }, dir.token);
const [told] = await pool.query("SELECT subject FROM notices WHERE user_id = ? AND subject LIKE 'Your request was approved%'", [emp.userId]);
ok('the last approval approves it and the requester is told', a3.status === 200 && a3.d.status === 'approved' && a3.d.decided_by_name === dir.name && told.length === 1 && (await j(`${R}/${id}/approve`, { method: 'POST' }, A)).status === 409, a3.d);

// ---- issued
ok('the person who issues is told and finds it in their inbox', (await pool.query("SELECT COUNT(*) AS n FROM notices WHERE user_id = ? AND subject LIKE 'Approved request to issue%'", [store.userId]))[0][0].n === 1 && (await j(`${R}/inbox`, {}, store.token)).d.to_issue.some((x) => x.id === id));
ok('only they or HR mark it as issued', (await j(`${R}/${id}/issue`, { method: 'POST' }, boss.token)).status === 403 && (await j(`${R}/${id}/issue`, { method: 'POST' }, emp.token)).status === 403);
const iss = await j(`${R}/${id}/issue`, { method: 'POST', body: { note: 'Voucher 118' } }, store.token);
ok('marking as issued closes the request', iss.status === 200 && iss.d.status === 'issued' && iss.d.fulfilled_by_name === store.name && iss.d.fulfil_note === 'Voucher 118' && (await j(`${R}/${id}/issue`, { method: 'POST' }, A)).status === 409 && (await j(`${R}/${id}/cancel`, { method: 'POST' }, A)).status === 409, iss.d);

// ---- declining, cancelling, HR stepping in
const r2 = (await send(emp, good, 'Second trip')).d;
const d2 = await j(`${R}/${r2.id}/decline`, { method: 'POST', body: { reason: 'No budget this month' } }, boss.token);
ok('a decline ends the request with its reason, and the later approvers are not asked', d2.d.status === 'declined' && d2.d.decline_reason === 'No budget this month' && d2.d.chain[1].status === 'skipped' && d2.d.can_cancel === false, d2.d);
const r3 = (await send(emp, good, 'Third trip')).d;
ok('the requester cancels a pending request; another employee cannot', (await j(`${R}/${r3.id}/cancel`, { method: 'POST' }, other.token)).status === 403 && (await j(`${R}/${r3.id}/cancel`, { method: 'POST' }, emp.token)).d.status === 'cancelled' && (await j(`${R}/${r3.id}/approve`, { method: 'POST' }, boss.token)).status === 409);
const r4 = (await send(emp, good, 'Fourth trip')).d;
const hrIn = await j(`${R}/${r4.id}/approve`, { method: 'POST' }, A);
ok('HR can step in and settle a request whatever the chain says', hrIn.d.status === 'approved' && hrIn.d.chain.some((c) => c.via === 'hr' && c.status === 'approved') && hrIn.d.chain[0].status === 'skipped', hrIn.d);
ok('HR may cancel an approved request; the requester may not', (await j(`${R}/${r4.id}/cancel`, { method: 'POST' }, emp.token)).status === 403 && (await j(`${R}/${r4.id}/cancel`, { method: 'POST' }, A)).d.status === 'cancelled');
// the supervisor asks: their own step is passed over
const r5 = await send(boss, good, 'Boss trip');
ok('a step with nobody to ask is passed over: the chain starts at the next approver', r5.d.chain.map((c) => c.name).join() === [fin.name, dir.name].join());
// a type with no approver at all goes to HR
const bare = (await j(`${R}/types`, { method: 'POST', body: { name: `Airtime ${stamp}`, steps: [] } }, A)).d.id;
const r6 = (await j(R, { method: 'POST', body: { type_id: bare, title: 'Airtime for June' } }, other.token)).d;
ok('with nobody named, HR decides', r6.status === 'pending' && r6.chain.length === 0 && r6.waiting_on.join() === 'HR' && (await j(`${R}/${r6.id}/approve`, { method: 'POST' }, A)).d.status === 'approved', r6);

// ---- lists for HR
const all = await j(`${R}/all`, {}, A);
ok('HR sees every request with counts per status; employees do not', all.status === 200 && all.d.requests.length >= 6 && all.d.counts.issued >= 1 && all.d.counts.declined >= 1 && (await j(`${R}/all`, {}, emp.token)).status === 403);
ok('the list filters by status, type and name', (await j(`${R}/all?status=issued`, {}, A)).d.requests.every((x) => x.status === 'issued') && (await j(`${R}/all?type_id=${bare}`, {}, A)).d.requests.length === 1 && (await j(`${R}/all?q=Otto`, {}, A)).d.requests.every((x) => x.employee === other.name));
const xl = await fetch(`${B}${R}/export`, { headers: { Authorization: `Bearer ${A}` } });
ok('and exports to Excel', xl.status === 200 && (xl.headers.get('content-type') || '').includes('spreadsheet') && (await xl.arrayBuffer()).byteLength > 3000);
ok('my requests lists what I sent', (await j(`${R}/mine`, {}, emp.token)).d.length === 4 && (await j(`${R}/mine`, {}, A)).d.length === 0);

// ---- attachments: switched on under Settings, Requests; a type may require one
{
  const { PDFDocument } = await import('pdf-lib');
  const doc = await PDFDocument.create(); doc.addPage([300, 200]).drawText('Quotation', { x: 30, y: 150, size: 14 });
  const pdf = Buffer.from(await doc.save()).toString('base64');
  const att = { data: `data:application/pdf;base64,${pdf}`, name: 'Quotation 12.pdf' };
  const set0 = await j(`${R}/settings`, {}, A);
  ok('attachments are off until HR switches them on; only HR may', set0.d.attachments === false && (await j(`${R}/settings`, {}, emp.token)).status === 403 && (await j(`${R}/settings`, { method: 'PUT', body: { attachments: true } }, emp.token)).status === 403
    && (await j(`${R}/settings`, { method: 'PUT', body: { attachments: 'yes' } }, A)).status === 400);
  const needy = (await j(`${R}/types`, { method: 'POST', body: { name: `Quoted purchase ${stamp}`, steps: [{ kind: 'person', employee_id: fin.id }], needs_attachment: true } }, A)).d.id;
  const ask = (body) => j(R, { method: 'POST', body: { type_id: needy, title: 'Printer toner', ...body } }, other.token);
  const off = await ask({ attachment: att });
  ok('while off, a file is not kept and a type that requires one does not block', off.status === 201 && off.d.has_attachment === false && (await j(`${R}/${off.d.id}/attachment`, {}, other.token)).status === 404, off.d);
  const on = await j(`${R}/settings`, { method: 'PUT', body: { attachments: true } }, A);
  ok('HR switches attachments on, and everyone is told so by the page', on.d.attachments === true && (await j(`${R}/status`, {}, other.token)).d.attachments === true && (await j(`${R}/types`, {}, other.token)).d.find((t) => t.id === needy).needs_attachment === true);
  ok('now the type requires its document, and only a real PDF, Word, JPG or PNG is taken', (await ask({})).status === 400 && (await ask({ attachment: { data: `data:text/plain;base64,${Buffer.from('not a document at all').toString('base64')}`, name: 'x.pdf' } })).status === 400);
  const before = (await pool.query("SELECT COUNT(*) AS n FROM staff_requests WHERE attachment_path IS NOT NULL"))[0][0].n;
  ok('a request refused for another reason keeps no file', (await j(R, { method: 'POST', body: { type_id: needy, title: '', attachment: att } }, other.token)).status === 400 && (await pool.query("SELECT COUNT(*) AS n FROM staff_requests WHERE attachment_path IS NOT NULL"))[0][0].n === before);
  const withFile = await ask({ attachment: att });
  ok('the request keeps its document', withFile.status === 201 && withFile.d.has_attachment === true && withFile.d.attachment_name === 'Quotation 12.pdf' && !('attachment_path' in withFile.d), withFile.d);
  const get = (token) => fetch(`${B}${R}/${withFile.d.id}/attachment`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  const mineFile = await get(other.token);
  ok('the requester, the approver and HR open it; a bystander does not', mineFile.status === 200 && (mineFile.headers.get('content-type') || '').includes('pdf') && Buffer.from(await mineFile.arrayBuffer()).subarray(0, 4).toString() === '%PDF'
    && (await get(fin.token)).status === 200 && (await get(A)).status === 200 && (await get(emp.token)).status === 403 && (await get()).status === 401);
  const [mailF] = await pool.query('SELECT body FROM mail_outbox WHERE to_email = ? ORDER BY id DESC LIMIT 1', [fin.email]);
  ok('the approval email names the document', mailF[0].body.includes('Attached: Quotation 12.pdf'), mailF[0]);
  const tk = crypto.randomBytes(24).toString('hex'), tk2 = crypto.randomBytes(24).toString('hex');
  const put = (t, who) => pool.query('INSERT INTO staff_request_tokens (token_hash, request_id, employee_id, expires_at) VALUES (?, ?, ?, DATE_ADD(NOW(), INTERVAL 1 DAY))', [crypto.createHash('sha256').update(t).digest('hex'), withFile.d.id, who]);
  await put(tk, fin.id); await put(tk2, emp.id);
  const pub = await fetch(`${B}${P}/${tk}/attachment`);
  ok('the approver also opens it from the link of the email; a link of someone not on the chain does not', (await j(`${P}/${tk}`)).d.request.attachment_name === 'Quotation 12.pdf' && pub.status === 200 && (pub.headers.get('content-type') || '').includes('pdf') && (await fetch(`${B}${P}/${tk2}/attachment`)).status === 403);
  await j(`${R}/settings`, { method: 'PUT', body: { attachments: false } }, A);
  ok('switching attachments off keeps the documents already sent', (await get(A)).status === 200 && (await ask({})).status === 201);
}

// ---- amount-based approval: switched on under Settings, Requests; set per approver of a type
{
  const tiered = await j(`${R}/types`, { method: 'POST', body: { name: `Tiered purchase ${stamp}`, fields: [{ label: 'Cost', type: 'amount' }, { label: 'Delivery', type: 'amount', required: false }],
    steps: [{ kind: 'supervisor' }, { kind: 'person', employee_id: fin.id, min_amount: '100,000' }, { kind: 'person', employee_id: dir.id, min_amount: 500000 }, { kind: 'person', employee_id: store.id, min_amount: -5 }] } }, A);
  const tt = (await j(`${R}/types?all=1`, {}, A)).d.find((t) => t.id === tiered.d.id);
  ok('an approver of a type keeps the amount from which they are asked; a bad amount means always', tiered.status === 201 && tt.steps[0].min_amount === undefined && tt.steps[1].min_amount === 100000 && tt.steps[2].min_amount === 500000 && tt.steps[3].min_amount === undefined, tt.steps);
  const ask = (cost, delivery = '') => j(R, { method: 'POST', body: { type_id: tiered.d.id, title: `Buy for ${cost}`, values: { cost, delivery } } }, emp.token);
  const names = (r) => r.d.chain.map((c) => c.name).join();
  ok('while the setting is off, every approver is asked whatever the amount', (await j(`${R}/settings`, {}, A)).d.amount_rules === false && names(await ask(50)) === [boss.name, fin.name, dir.name, store.name].join());
  const on = await j(`${R}/settings`, { method: 'PUT', body: { amount_rules: true } }, A);
  ok('HR switches amount-based approval on without touching the other setting; employees cannot', on.d.amount_rules === true && on.d.attachments === false && (await j(`${R}/status`, {}, emp.token)).d.amount_rules === true && (await j(`${R}/settings`, { method: 'PUT', body: { amount_rules: false } }, emp.token)).status === 403
    && (await j(`${R}/settings`, { method: 'PUT', body: {} }, A)).status === 400);
  ok('a small request stops at the approvers who are always asked', names(await ask(50000)) === [boss.name, store.name].join());
  ok('reaching an amount brings in its approver, in order', names(await ask(100000)) === [boss.name, fin.name, store.name].join() && names(await ask(750000)) === [boss.name, fin.name, dir.name, store.name].join());
  ok('the amount is the total of the money fields', names(await ask(450000, 60000)) === [boss.name, fin.name, dir.name, store.name].join());
  const small = await ask(1000);
  await j(`${R}/${small.d.id}/approve`, { method: 'POST' }, boss.token);
  const done = await j(`${R}/${small.d.id}/approve`, { method: 'POST' }, store.token);
  ok('and the shorter chain approves the request', done.d.status === 'approved' && !done.d.chain.some((c) => c.name === dir.name), done.d);
  await j(`${R}/settings`, { method: 'PUT', body: { amount_rules: false } }, A);
  ok('switching it off asks everyone again, and the amounts are kept on the type', names(await ask(10)) === [boss.name, fin.name, dir.name, store.name].join() && (await j(`${R}/types?all=1`, {}, A)).d.find((t) => t.id === tiered.d.id).steps[2].min_amount === 500000);
}

// ---- a used type is switched off, not deleted; an unused one is deleted
ok('a type that was used is only switched off', (await j(`${R}/types/${type.id}`, { method: 'DELETE' }, A)).d.deactivated === true && !(await j(`${R}/types`, {}, emp.token)).d.some((t) => t.id === type.id) && (await send(emp)).status === 400 && (await j(`${R}/${id}`, {}, A)).d.type === type.name);
const scrap = (await j(`${R}/types`, { method: 'POST', body: { name: `Scrap ${stamp}` } }, A)).d.id;
ok('an unused type is deleted outright', (await j(`${R}/types/${scrap}`, { method: 'DELETE' }, A)).d.deactivated === false && (await j(`${R}/types/${scrap}`, { method: 'DELETE' }, A)).status === 404);
ok('the candidate account with no employee profile has an empty page, not an error', (await j(`${R}/status`, {}, C)).status === 200);

await j(`/super/companies/${co.id}/people`, { method: 'POST', body: { enabled: !!co.people_enabled } }, S);
console.log(out.join('\n'));
await pool.end();
