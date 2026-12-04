// Assets (People): assigning an item to an employee, their confirmation (with a
// signature when the organisation asks for one), saying it was not received,
// taking it back, who may assign, and what stays on record.
import 'dotenv/config';
const { pool } = await import('../../src/db.js');

const B = (process.env.API_URL || 'http://localhost:4330') + '/api';
let out = [];
const ok = (n, c, x = '') => { out.push(`${c ? 'PASS' : 'FAIL'} ${n}${x && !c ? ' — ' + (typeof x === 'string' ? x : JSON.stringify(x)).slice(0, 420) : ''}`); if (!c) process.exitCode = 1; };
const j = async (path, opts = {}, token) => {
  const r = await fetch(B + path, { ...opts, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: opts.body ? JSON.stringify(opts.body) : undefined });
  let d = null; try { d = await r.json(); } catch { /* not JSON */ }
  return { status: r.status, d };
};
const login = async (email, password) => (await j('/auth/login', { method: 'POST', body: { email, password } })).d?.token;
const R = '/people/assets';
const stamp = `${Date.now()}`.slice(-7);

const S = await login('super@signhire.local', 'super123');
const A = await login('admin@exam.local', 'admin123');
const [[co]] = await pool.query("SELECT id, people_enabled, asset_settings FROM companies WHERE name = 'Acme Assessments Ltd'");
await j(`/super/companies/${co.id}/people`, { method: 'POST', body: { enabled: false } }, S);
ok('assets are part of People: off without it', (await j(`${R}/status`, {}, A)).status === 403);
await j(`/super/companies/${co.id}/people`, { method: 'POST', body: { enabled: true } }, S);
await pool.query('UPDATE companies SET asset_settings = NULL WHERE id = ?', [co.id]);

async function employee(first) {
  const email = `${first.toLowerCase()}-as-${stamp}@test.invalid`;
  const e = (await j('/people/employees', { method: 'POST', body: { first_name: first, last_name: 'Asset', email } }, A)).d;
  const inv = (await j(`/people/employees/${e.id}/invite`, { method: 'POST' }, A)).d;
  const t0 = await login(email, inv.temp_password);
  await j('/auth/change-password', { method: 'POST', body: { current_password: inv.temp_password, new_password: `Ast-${stamp}-Pass1` } }, t0);
  const [[u]] = await pool.query('SELECT id FROM users WHERE email = ?', [email]);
  return { id: e.id, email, userId: u.id, name: `${first} Asset`, token: await login(email, `Ast-${stamp}-Pass1`) };
}
const emp = await employee('Elia');
const it = await employee('Ivan');
const other = await employee('Olga');
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const mails = async (email) => (await pool.query('SELECT COUNT(*) AS n FROM mail_outbox WHERE to_email = ?', [email]))[0][0].n;

// ---- who may do what
const st = await j(`${R}/status`, {}, A);
ok('HR may assign; an employee may not, until named under Settings', st.d.can_assign === true && st.d.signature === false && st.d.categories.includes('laptop') && (await j(`${R}/status`, {}, it.token)).d.can_assign === false
  && (await j(R, { method: 'POST', body: { employee_id: emp.id, name: 'Phone' } }, it.token)).status === 403 && (await j(`${R}/all`, {}, it.token)).status === 403 && (await j(`${R}/settings`, {}, it.token)).status === 403);
ok('an item needs an employee of the organisation, a name, a real date and a sensible value', (await j(R, { method: 'POST', body: { name: 'Phone' } }, A)).status === 400 && (await j(R, { method: 'POST', body: { employee_id: 99999999, name: 'Phone' } }, A)).status === 400
  && (await j(R, { method: 'POST', body: { employee_id: emp.id, name: ' ' } }, A)).status === 400 && (await j(R, { method: 'POST', body: { employee_id: emp.id, name: 'Phone', given_on: '2026-02-31x' } }, A)).status === 400
  && (await j(R, { method: 'POST', body: { employee_id: emp.id, name: 'Phone', value: -1 } }, A)).status === 400);

// ---- assigning and confirming with one click
const before = await mails(emp.email);
const made = await j(R, { method: 'POST', body: { employee_id: emp.id, name: 'Dell Latitude 5440', category: 'laptop', serial: 'SN-77120', condition_out: 'new', value: '1,250,000', given_on: '2026-11-02', note: 'With charger and bag' } }, A);
ok('an assigned item waits for the employee, who is told by email and in the app', made.status === 201 && made.d.status === 'pending' && made.d.value === 1250000 && made.d.category === 'laptop' && made.d.acknowledged === null && made.d.can_edit === true
  && (await mails(emp.email)) === before + 1 && (await pool.query("SELECT COUNT(*) AS n FROM notices WHERE user_id = ? AND subject LIKE 'An item was assigned to you%'", [emp.userId]))[0][0].n === 1, made.d);
const id = made.d.id;
const mine0 = await j(`${R}/mine`, {}, emp.token);
ok('the employee sees it under their items and may answer; nobody else sees it', mine0.d.length === 1 && mine0.d[0].can_answer === true && mine0.d[0].can_edit === false && (await j(`${R}/${id}`, {}, other.token)).status === 403 && (await j(`${R}/mine`, {}, other.token)).d.length === 0 && (await j(`${R}/${id}`)).status === 401);
ok('only the person it was assigned to can confirm it', (await j(`${R}/${id}/accept`, { method: 'POST' }, A)).status === 403 && (await j(`${R}/${id}/accept`, { method: 'POST' }, other.token)).status === 403);
ok('it can be corrected while it is not confirmed', (await j(`${R}/${id}`, { method: 'PUT', body: { name: 'Dell Latitude 5440', category: 'laptop', serial: 'SN-77121', condition_out: 'new', value: 1250000, given_on: '2026-11-02', note: 'With charger and bag' } }, A)).d.serial === 'SN-77121');
const acc = await j(`${R}/${id}/accept`, { method: 'POST' }, emp.token);
ok('the employee confirms with one click, and what they agreed to is kept as it stood', acc.status === 200 && acc.d.status === 'accepted' && acc.d.ack_name === emp.name && !!acc.d.ack_at && acc.d.signed === false && acc.d.acknowledged.serial === 'SN-77121' && acc.d.acknowledged.given_on === '2026-11-02'
  && acc.d.can_answer === false && (await j(`${R}/${id}/accept`, { method: 'POST' }, emp.token)).status === 409, acc.d);
ok('the person who assigned it is told', (await pool.query("SELECT COUNT(*) AS n FROM notices n JOIN users u ON u.id = n.user_id WHERE u.email = 'admin@exam.local' AND n.subject LIKE ?", [`${emp.name} confirmed receiving%`]))[0][0].n === 1);
ok('a confirmed item can no longer be changed or removed', (await j(`${R}/${id}`, { method: 'PUT', body: { name: 'Something else' } }, A)).status === 409 && (await j(`${R}/${id}`, { method: 'DELETE' }, A)).status === 409);

// ---- not received
const second = (await j(R, { method: 'POST', body: { employee_id: emp.id, name: 'Company phone', category: 'phone' } }, A)).d;
ok('saying it was not received needs a reason', (await j(`${R}/${second.id}/dispute`, { method: 'POST', body: {} }, emp.token)).status === 400 && (await j(`${R}/${second.id}/dispute`, { method: 'POST', body: { reason: 'x' } }, other.token)).status === 403);
const dis = await j(`${R}/${second.id}/dispute`, { method: 'POST', body: { reason: 'I was given the box but it was empty' } }, emp.token);
ok('the employee says they did not receive it, and the assigner is told why', dis.d.status === 'disputed' && dis.d.dispute_reason === 'I was given the box but it was empty' && dis.d.can_answer === false && dis.d.acknowledged === null
  && (await pool.query("SELECT COUNT(*) AS n FROM notices n JOIN users u ON u.id = n.user_id WHERE u.email = 'admin@exam.local' AND n.subject LIKE ?", [`${emp.name} says they did not receive%`]))[0][0].n === 1, dis.d);
const m2 = await mails(emp.email);
const fixed = await j(`${R}/${second.id}`, { method: 'PUT', body: { name: 'Company phone', category: 'phone', serial: 'IMEI-1', given_on: '2026-11-20' } }, A);
ok('correcting a disputed item asks the employee again', fixed.d.status === 'pending' && fixed.d.dispute_reason === null && (await mails(emp.email)) === m2 + 1);
ok('an item not yet confirmed can be removed', (await j(`${R}/${second.id}`, { method: 'DELETE' }, A)).status === 200 && (await j(`${R}/${second.id}`, {}, A)).status === 404);

// ---- returning
ok('only an assigner marks an item as returned, with its condition and a date not before it was given', (await j(`${R}/${id}/return`, { method: 'POST', body: { condition: 'good' } }, emp.token)).status === 403 && (await j(`${R}/${id}/return`, { method: 'POST', body: {} }, A)).status === 400
  && (await j(`${R}/${id}/return`, { method: 'POST', body: { condition: 'good', returned_on: '2026-10-01' } }, A)).status === 400);
const ret = await j(`${R}/${id}/return`, { method: 'POST', body: { condition: 'damaged', returned_on: '2026-12-01', note: 'Cracked screen' } }, A);
ok('a returned item keeps its whole story and can no longer be touched', ret.d.status === 'returned' && ret.d.return_condition === 'damaged' && ret.d.returned_on === '2026-12-01' && ret.d.return_note === 'Cracked screen' && ret.d.acknowledged.serial === 'SN-77121'
  && ret.d.can_return === false && (await j(`${R}/${id}/return`, { method: 'POST', body: { condition: 'good' } }, A)).status === 409
  && (await pool.query("SELECT COUNT(*) AS n FROM notices WHERE user_id = ? AND subject LIKE '%is no longer assigned to you'", [emp.userId]))[0][0].n === 1, ret.d);
const pend = (await j(R, { method: 'POST', body: { employee_id: other.id, name: 'Office keys', category: 'keys' } }, A)).d;
ok('an item that was never confirmed cannot be marked as returned', (await j(`${R}/${pend.id}/return`, { method: 'POST', body: { condition: 'good' } }, A)).status === 409);

// ---- settings: a signature, and other people who assign
ok('only HR changes the settings, and with real values', (await j(`${R}/settings`, { method: 'PUT', body: { signature: true } }, it.token)).status === 403 && (await j(`${R}/settings`, { method: 'PUT', body: { signature: 'yes' } }, A)).status === 400
  && (await j(`${R}/settings`, { method: 'PUT', body: { assigners: [99999999] } }, A)).status === 400);
const set1 = await j(`${R}/settings`, { method: 'PUT', body: { assigners: [it.id] } }, A);
ok('a named person may now assign and see every item, without touching the settings', set1.d.assigners.join() === `${it.id}` && set1.d.signature === false && (await j(`${R}/status`, {}, it.token)).d.can_assign === true && (await j(`${R}/all`, {}, it.token)).status === 200
  && (await j(`${R}/settings`, {}, it.token)).status === 403 && (await j(`${R}/settings`, {}, A)).d.assigner_names[0] === it.name);
const byIt = await j(R, { method: 'POST', body: { employee_id: emp.id, name: 'Access badge', category: 'badge', serial: 'B-204' } }, it.token);
ok('what they assign carries their name', byIt.status === 201 && byIt.d.assigned_by_name === it.name);
const set2 = await j(`${R}/settings`, { method: 'PUT', body: { signature: true } }, A);
ok('HR switches the signature on; the assigners are kept', set2.d.signature === true && set2.d.assigners.join() === `${it.id}` && (await j(`${R}/status`, {}, emp.token)).d.signature === true && (await j(`${R}/status`, {}, emp.token)).d.has_saved_signature === false);
ok('now a confirmation needs a signature: none, a bad one or an unsaved one is refused', (await j(`${R}/${byIt.d.id}/accept`, { method: 'POST' }, emp.token)).status === 400 && (await j(`${R}/${byIt.d.id}/accept`, { method: 'POST', body: { signature: 'data:text/html;base64,AAAA' } }, emp.token)).status === 400
  && (await j(`${R}/${byIt.d.id}/accept`, { method: 'POST', body: { use_saved: true } }, emp.token)).status === 400);
const signed = await j(`${R}/${byIt.d.id}/accept`, { method: 'POST', body: { signature: PNG } }, emp.token);
const detail = await j(`${R}/${byIt.d.id}`, {}, it.token);
ok('a drawn signature confirms it and is kept with the item, for the employee and the assigners only', signed.d.status === 'accepted' && signed.d.signed === true && !('ack_signature' in signed.d) && detail.d.signature === PNG && (await j(`${R}/${byIt.d.id}`, {}, emp.token)).d.signature === PNG
  && (await j(`${R}/${byIt.d.id}`, {}, other.token)).status === 403);
await j('/people/me/signature', { method: 'PUT', body: { signature: PNG } }, other.token);
const saved = await j(`${R}/${pend.id}/accept`, { method: 'POST', body: { use_saved: true } }, other.token);
ok('the signature saved on the profile can be used instead', (await j(`${R}/status`, {}, other.token)).d.has_saved_signature === true && saved.d.status === 'accepted' && saved.d.signed === true && (await j(`${R}/${pend.id}`, {}, A)).d.signature === PNG, saved.d);

// ---- the buttons of the email: a private link, no sign-in
{
  const { default: crypto } = await import('node:crypto');
  const P = '/public/asset';
  const link = async (assetId) => { const t = crypto.randomBytes(24).toString('hex'); await pool.query('INSERT INTO asset_tokens (token_hash, asset_id, expires_at) VALUES (?, ?, DATE_ADD(NOW(), INTERVAL 1 DAY))', [crypto.createHash('sha256').update(t).digest('hex'), assetId]); return t; };
  const tokensBefore = (await pool.query('SELECT COUNT(*) AS n FROM asset_tokens'))[0][0].n;
  await j(`${R}/settings`, { method: 'PUT', body: { signature: false } }, A);
  const e1 = (await j(R, { method: 'POST', body: { employee_id: emp.id, name: 'Mouse', category: 'other', serial: 'M-1' } }, A)).d;
  const [mail] = await pool.query('SELECT body FROM mail_outbox WHERE to_email = ? ORDER BY id DESC LIMIT 1', [emp.email]);
  ok('assigning an item makes its private link, and the email describes the item', (await pool.query('SELECT COUNT(*) AS n FROM asset_tokens'))[0][0].n === tokensBefore + 1 && mail[0].body.includes('Mouse') && mail[0].body.includes('M-1'), mail[0]);
  const [[life]] = await pool.query('SELECT TIMESTAMPDIFF(HOUR, NOW(), expires_at) AS h FROM asset_tokens ORDER BY id DESC LIMIT 1');
  ok('the link lasts seven days, and the email says so', life.h >= 166 && life.h <= 168 && mail[0].body.includes('work for 7 days') && mail[0].body.includes('sign in to Signhire and open Assets'), { life, body: mail[0].body.slice(-260) });
  const t1 = await link(e1.id);
  const seen = await j(`${P}/${t1}`);
  ok('the link shows the item without signing in, and reading it confirms nothing', seen.status === 200 && seen.d.can_answer === true && seen.d.item.name === 'Mouse' && seen.d.employee === emp.name && seen.d.signature === false && (await j(`${R}/${e1.id}`, {}, A)).d.status === 'pending'
    && (await j(`${P}/nope`)).status === 404 && (await j(`${P}/${t1}`, { method: 'POST', body: {} })).status === 400, seen.d);
  const one = await j(`${P}/${t1}`, { method: 'POST', body: { action: 'accept' } });
  const after = (await j(`${R}/${e1.id}`, {}, A)).d;
  ok('one click from the email confirms the item, in the name of the employee', one.status === 200 && one.d.item.status === 'accepted' && one.d.can_answer === false && after.status === 'accepted' && after.ack_name === emp.name && after.acknowledged.serial === 'M-1'
    && (await j(`${P}/${t1}`, { method: 'POST', body: { action: 'accept' } })).status === 409, { one: one.d, after });
  const e2 = (await j(R, { method: 'POST', body: { employee_id: emp.id, name: 'Headset' } }, A)).d;
  const t2 = await link(e2.id);
  ok('saying "not received" from the email needs the reason too', (await j(`${P}/${t2}`, { method: 'POST', body: { action: 'dispute' } })).status === 400 && (await j(`${P}/${t2}`, { method: 'POST', body: { action: 'dispute', reason: 'Never handed to me' } })).d.item.status === 'disputed'
    && (await j(`${R}/${e2.id}`, {}, A)).d.dispute_reason === 'Never handed to me');
  await j(`${R}/settings`, { method: 'PUT', body: { signature: true } }, A);
  const e3 = (await j(R, { method: 'POST', body: { employee_id: emp.id, name: 'Monitor' } }, A)).d;
  const t3 = await link(e3.id);
  const noSig = await j(`${P}/${t3}`, { method: 'POST', body: { action: 'accept' } });
  const withSig = await j(`${P}/${t3}`, { method: 'POST', body: { action: 'accept', signature: PNG } });
  ok('when a signature is asked, the link asks for it too and keeps it', (await j(`${P}/${t3}`)).d.item.status === 'accepted' && noSig.status === 400 && withSig.status === 200 && (await j(`${R}/${e3.id}`, {}, A)).d.signature === PNG, { noSig: noSig.d });
  const e4 = (await j(R, { method: 'POST', body: { employee_id: emp.id, name: 'Old link item' } }, A)).d;
  const t4 = await link(e4.id);
  await pool.query('UPDATE asset_tokens SET expires_at = DATE_SUB(NOW(), INTERVAL 1 DAY) WHERE asset_id = ?', [e4.id]);
  ok('an expired link shows the item but confirms nothing', (await j(`${P}/${t4}`)).d.can_answer === false && (await j(`${P}/${t4}`, { method: 'POST', body: { action: 'accept', signature: PNG } })).status === 410 && (await j(`${R}/${e4.id}`, {}, A)).d.status === 'pending');
  for (const x of [e1, e2, e3, e4]) await pool.query('DELETE FROM employee_assets WHERE id = ?', [x.id]);
  ok('a removed item takes its link with it', (await j(`${P}/${t1}`)).status === 404);
}

// ---- lists
const all = await j(`${R}/all`, {}, A);
ok('the list has every item with counts per status', all.d.items.length === 3 && all.d.counts.accepted === 2 && all.d.counts.returned === 1 && all.d.counts.pending === 0 && all.d.held_by_leavers === 0, all.d.counts);
ok('it filters by status, category, employee and text', (await j(`${R}/all?status=returned`, {}, A)).d.items.length === 1 && (await j(`${R}/all?category=keys`, {}, A)).d.items[0].name === 'Office keys' && (await j(`${R}/all?employee_id=${emp.id}`, {}, A)).d.items.length === 2
  && (await j(`${R}/all?q=B-204`, {}, A)).d.items.length === 1 && (await j(`${R}/all?q=Olga`, {}, A)).d.items.length === 1);
const xl = await fetch(`${B}${R}/export`, { headers: { Authorization: `Bearer ${A}` } });
ok('and exports to Excel', xl.status === 200 && (xl.headers.get('content-type') || '').includes('spreadsheet') && (await xl.arrayBuffer()).byteLength > 3000 && (await fetch(`${B}${R}/export`, { headers: { Authorization: `Bearer ${emp.token}` } })).status === 403);
// someone who leaves while holding items
await j(`/people/employees/${other.id}/status`, { method: 'POST', body: { status: 'terminated' } }, A);
const left = await j(`${R}/all`, {}, A);
ok('items still on the name of someone who left are counted and can be listed', left.d.held_by_leavers === 1 && (await j(`${R}/all?left=1`, {}, A)).d.items.map((x) => x.name).join() === 'Office keys', { n: left.d.held_by_leavers });
await j(`${R}/${pend.id}/return`, { method: 'POST', body: { condition: 'good' } }, A);
ok('until they are returned', (await j(`${R}/all`, {}, A)).d.held_by_leavers === 0);
// removing someone from the assigners takes the right away
await j(`${R}/settings`, { method: 'PUT', body: { assigners: [] } }, A);
ok('someone removed from the assigners can no longer assign or see every item', (await j(`${R}/status`, {}, it.token)).d.can_assign === false && (await j(`${R}/all`, {}, it.token)).status === 403);

// ---- the account actions of the Employees page
{
  const E = `/people/employees/${emp.id}`;
  const bare = (await j('/people/employees', { method: 'POST', body: { first_name: 'Nora', last_name: 'Noaccount', email: `nora-as-${stamp}@test.invalid` } }, A)).d;
  ok('an employee with no account has no password or 2FA to reset', (await j(`/people/employees/${bare.id}/reset-password`, { method: 'POST' }, A)).status === 409 && (await j(`/people/employees/${bare.id}/reset-2fa`, { method: 'POST' }, A)).status === 409);
  ok('only HR does this', (await j(`${E}/reset-password`, { method: 'POST' }, it.token)).status === 403 && (await j(`${E}/reset-2fa`, { method: 'POST' }, it.token)).status === 403);
  const m0 = await mails(emp.email);
  const rp = await j(`${E}/reset-password`, { method: 'POST' }, A);
  const [[u1]] = await pool.query('SELECT must_change_password FROM users WHERE id = ?', [emp.userId]);
  ok('resetting the password emails a temporary one, which must be changed at sign-in; the old one stops working', rp.status === 200 && rp.d.email === emp.email && !('temp_password' in rp.d) && (await mails(emp.email)) === m0 + 1 && u1.must_change_password === 1
    && !(await login(emp.email, `Ast-${stamp}-Pass1`)), rp.d);
  ok('with no two-step sign-in there is nothing to reset', (await j(`${E}/reset-2fa`, { method: 'POST' }, A)).status === 409);
  await pool.query("UPDATE users SET twofa_enabled = 1, totp_secret = 'JBSWY3DPEHPK3PXP' WHERE id = ?", [emp.userId]);
  const listed = (await j('/people/employees', {}, A)).d.employees.find((x) => x.id === emp.id);
  const r2 = await j(`${E}/reset-2fa`, { method: 'POST' }, A);
  const [[u2]] = await pool.query('SELECT twofa_enabled, totp_secret FROM users WHERE id = ?', [emp.userId]);
  ok('the list says who uses two-step sign-in, and resetting it switches it off', !!listed.twofa_enabled && r2.status === 200 && u2.twofa_enabled === 0 && u2.totp_secret === null, { listed: listed.twofa_enabled, u2 });
  ok('someone who has left gets no new password', (await j(`/people/employees/${other.id}/reset-password`, { method: 'POST' }, A)).status === 409);
}

await pool.query('UPDATE companies SET asset_settings = ? WHERE id = ?', [co.asset_settings ? JSON.stringify(co.asset_settings) : null, co.id]);
await j(`/super/companies/${co.id}/people`, { method: 'POST', body: { enabled: !!co.people_enabled } }, S);
console.log(out.join('\n'));
await pool.end();
