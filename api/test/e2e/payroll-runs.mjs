// Payroll (People), step 2: a month of pay. Starting the month, adjusting a line
// for that month only, approval, the lock, the payslips and who may read them.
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
// a file: its status, its type and its first bytes
const file = async (path, token) => {
  const r = await fetch(B + path, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  const b = Buffer.from(await r.arrayBuffer());
  return { status: r.status, type: r.headers.get('content-type') || '', head: b.subarray(0, 4).toString('latin1'), size: b.length, name: r.headers.get('content-disposition') || '' };
};
const login = async (email, password) => (await j('/auth/login', { method: 'POST', body: { email, password } })).d?.token;
const P = '/people/payroll', R = '/people/payroll/runs';
const stamp = `${Date.now()}`.slice(-7);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const S = await login('super@signhire.local', 'super123');
const A = await login('admin@exam.local', 'admin123');
const AS = await login('assessor@exam.local', 'assess123');
const [[co]] = await pool.query("SELECT id, people_enabled, payroll_enabled, payroll_approvers FROM companies WHERE name = 'Acme Assessments Ltd'");
await j(`/super/companies/${co.id}/people`, { method: 'POST', body: { enabled: true } }, S);
await j(`/super/companies/${co.id}/payroll`, { method: 'POST', body: { enabled: true } }, S);
await pool.query('DELETE FROM payroll_runs WHERE company_id = ?', [co.id]);
await pool.query('DELETE FROM payroll_rules WHERE company_id = ?', [co.id]);
await pool.query('UPDATE companies SET payroll_approvers = NULL WHERE id = ?', [co.id]);
const [[adminUser]] = await pool.query("SELECT id, name FROM users WHERE email = 'admin@exam.local'");
const [[asr]] = await pool.query("SELECT id, name, permissions FROM users WHERE email = 'assessor@exam.local'");
const perms = typeof asr?.permissions === 'string' ? JSON.parse(asr.permissions || '{}') : (asr?.permissions || {});
if (AS) await pool.query('UPDATE users SET permissions = ? WHERE id = ?', [JSON.stringify({ ...perms, manage_payroll: true }), asr.id]);
// the approver of these checks: the assessor when there is one to sign in as, else the administrator
const AP = AS ? { token: AS, id: asr.id } : { token: A, id: adminUser.id };

async function employee(first, invite = true) {
  const email = `${first.toLowerCase()}-run-${stamp}@test.invalid`;
  const e = (await j('/people/employees', { method: 'POST', body: { first_name: first, last_name: 'Runner', email, job_title: 'Officer' } }, A)).d;
  if (!invite) return { id: e.id, name: `${first} Runner` };
  const inv = (await j(`/people/employees/${e.id}/invite`, { method: 'POST' }, A)).d;
  const t0 = await login(email, inv.temp_password);
  await j('/auth/change-password', { method: 'POST', body: { current_password: inv.temp_password, new_password: `Run-${stamp}-Pass1` } }, t0);
  const [[row]] = await pool.query('SELECT user_id FROM employees WHERE id = ?', [e.id]);
  return { id: e.id, name: `${first} Runner`, user_id: row.user_id, token: await login(email, `Run-${stamp}-Pass1`) };
}
const emp = await employee('Nadia');
const other = await employee('Olivier');
const nopay = await employee('Pascal', false);
const left = await employee('Quentin', false);
const comps = (await j(`${P}/components`, {}, A)).d.components;
const transport = comps.find((c) => c.transport), advance = comps.find((c) => c.name === 'Salary advance');
const setPay = (id, body) => j(`${P}/employees/${id}`, { method: 'PUT', body: { effective_from: '2026-01-01', items: [], ...body } }, A);
await setPay(emp.id, { base_salary: 628571 });
await setPay(other.id, { base_salary: 500000, items: [{ component_id: transport.id, amount: 100000 }] });
await setPay(left.id, { base_salary: 300000 });
await pool.query("UPDATE employees SET status = 'terminated' WHERE id = ?", [left.id]);
await pool.query('UPDATE employees SET payment = ?, personal = ? WHERE id = ?', [JSON.stringify({ payment_method: 'Bank transfer', bank_name: 'Bank of Kigali', account_number: '000-111-222' }), JSON.stringify({ rssb_number: 'RSSB-77' }), emp.id]);

// ---- who reaches it, and starting a month
ok('a month of pay is behind the payroll permission', (await j(R, {}, emp.token)).status === 403 && (await j(R)).status === 401 && (await j(R, { method: 'POST', body: { period: '2026-11' } }, emp.token)).status === 403 && (await j(R, {}, A)).status === 200);
ok('starting a month needs a month, and people with a pay for it', (await j(R, { method: 'POST', body: {} }, A)).status === 400 && (await j(R, { method: 'POST', body: { period: '2026-13' } }, A)).status === 400
  && (await j(R, { method: 'POST', body: { period: '2026-11', pay_date: 'soon' } }, A)).status === 400 && (await j(R, { method: 'POST', body: { period: '2001-01' } }, A)).status === 400);
const made = await j(R, { method: 'POST', body: { period: '2026-11', pay_date: '2026-11-28' } }, A);
const id = made.d?.run?.id;
const lineOf = (d, e) => d.lines.find((l) => l.employee_id === e.id);
ok('a month starts as a draft with a line for everyone who has a pay', made.status === 201 && made.d.run.status === 'draft' && made.d.run.period === '2026-11' && made.d.run.month === 'November 2026' && made.d.run.pay_date === '2026-11-28' && made.d.run.rules_from === '2025-01-01'
  && !!lineOf(made.d, emp) && !!lineOf(made.d, other) && !lineOf(made.d, nopay), made.d);
ok('each line is the payslip of the month, to the franc', lineOf(made.d, emp).calc.net_pay === 434218 && lineOf(made.d, emp).calc.paye === 152571 && lineOf(made.d, other).calc.gross === 600000 && lineOf(made.d, other).calc.paye === 144000, lineOf(made.d, emp));
ok('a line keeps who the person was that month: job, bank account, RSSB number', lineOf(made.d, emp).job_title === 'Officer' && lineOf(made.d, emp).info.bank_name === 'Bank of Kigali' && lineOf(made.d, emp).info.account_number === '000-111-222' && lineOf(made.d, emp).info.rssb_number === 'RSSB-77', lineOf(made.d, emp));
ok('someone who left is listed but left out, and the totals count only the people paid', lineOf(made.d, left).included === false && made.d.run.totals.people === 2 && made.d.run.totals.left_out === 1 && made.d.run.totals.gross === 628571 + 600000
  && made.d.run.totals.net_pay === lineOf(made.d, emp).calc.net_pay + lineOf(made.d, other).calc.net_pay && made.d.run.totals.contributions.pension.employer === 37714 + 36000, made.d.run.totals);
ok('the people with no pay for the month are named', made.d.missing.some((m) => m.id === nopay.id) && !made.d.missing.some((m) => m.id === emp.id) && !made.d.missing.some((m) => m.id === left.id), made.d.missing);
ok('a month has one payroll', (await j(R, { method: 'POST', body: { period: '2026-11' } }, A)).status === 409 && (await j(R, {}, A)).d.runs.filter((r) => r.period === '2026-11').length === 1);

// ---- a line, for this month only
const oline = lineOf(made.d, other);
const adj = await j(`${R}/${id}/lines/${oline.id}`, { method: 'PUT', body: { base_salary: 250000, items: [{ component_id: transport.id, amount: 100000 }, { component_id: advance.id, amount: 50000 }], note: 'Half month' } }, A);
ok('a line is adjusted for the month: a part month, an advance to take back', adj.status === 200 && lineOf(adj.d, other).adjusted === true && lineOf(adj.d, other).calc.gross === 350000 && lineOf(adj.d, other).calc.total_deductions === 50000 && lineOf(adj.d, other).note === 'Half month'
  && adj.d.run.totals.gross === 628571 + 350000, lineOf(adj.d, other));
ok('and the pay on their record is untouched', (await j(`${P}/employees/${other.id}`, {}, A)).d.current.base_salary === 500000);
const neg = await j(`${R}/${id}/lines/${oline.id}`, { method: 'PUT', body: { items: [{ component_id: advance.id, amount: 900000 }] } }, A);
ok('a line that cannot be paid stops the month from being sent', lineOf(neg.d, other).calc.negative === true && neg.d.run.totals.negative === 1 && (await j(`${R}/${id}/submit`, { method: 'POST' }, A)).status === 400);
await setPay(emp.id, { base_salary: 700000 });
const again = await j(`${R}/${id}/refresh`, { method: 'POST' }, A);
ok('a draft is worked out again from the records; an adjusted line keeps its amounts', again.status === 200 && lineOf(again.d, emp).calc.basic === 700000 && lineOf(again.d, other).adjusted === true && lineOf(again.d, other).calc.total_deductions === 900000, again.d.lines);
await setPay(emp.id, { base_salary: 628571 });
await j(`${R}/${id}/refresh`, { method: 'POST' }, A);
const back = await j(`${R}/${id}/lines/${oline.id}`, { method: 'PUT', body: { reset: true } }, A);
ok('an adjustment is undone: the line goes back to the pay on record', lineOf(back.d, other).adjusted === false && lineOf(back.d, other).calc.gross === 600000 && lineOf(back.d, other).note === null && back.d.run.totals.negative === 0, lineOf(back.d, other));
const outL = await j(`${R}/${id}/lines/${oline.id}`, { method: 'PUT', body: { included: false } }, A);
const inL = await j(`${R}/${id}/lines/${oline.id}`, { method: 'PUT', body: { included: true } }, A);
ok('a person is left out of a month or brought back in', lineOf(outL.d, other).included === false && outL.d.run.totals.people === 1 && inL.d.run.totals.people === 2
  && (await j(`${R}/${id}/lines/99999999`, { method: 'PUT', body: { included: false } }, A)).status === 404 && (await j(`${R}/99999999`, {}, A)).status === 404);

// ---- files of a draft
const draftSlip = await file(`${R}/${id}/lines/${lineOf(made.d, emp).id}/payslip`, A);
ok('a draft payslip can be read before approval', draftSlip.status === 200 && draftSlip.type.includes('pdf') && draftSlip.head === '%PDF' && draftSlip.size > 1500 && draftSlip.name.includes('Payslip 2026-11 - Nadia Runner'), draftSlip);
const frSlip = await file(`${R}/${id}/lines/${lineOf(made.d, emp).id}/payslip?lang=fr`, A);
ok('and in French', frSlip.status === 200 && frSlip.head === '%PDF');
const xl = await file(`${R}/${id}/export`, A);
ok('the month is exported to Excel', xl.status === 200 && xl.type.includes('spreadsheetml') && xl.head.startsWith('PK') && xl.size > 3000, xl);
ok('the payslips of everyone come only once the month is approved', (await j(`${R}/${id}/payslips`, {}, A)).status === 409 && (await file(`${R}/${id}/export`, emp.token)).status === 403);
ok('an employee has no payslip of a month that is not approved', (await j('/people/payslips', {}, emp.token)).d.payslips.length === 0 && (await j(`/people/payslips/${lineOf(made.d, emp).id}/pdf`, {}, emp.token)).status === 404);

// ---- who approves
const ap0 = (await j(`${P}/approvers`, {}, A)).d;
ok('the approvers are chosen among the people who have access to Payroll', ap0.approvers.length === 0 && ap0.can_edit === true && ap0.people.some((u) => u.id === adminUser.id) && !ap0.people.some((u) => u.id === emp.user_id)
  && (await j(`${P}/approvers`, { method: 'PUT', body: { approvers: [emp.user_id] } }, A)).status === 400, ap0);
if (AS) ok('only an administrator chooses them', (await j(`${P}/approvers`, { method: 'PUT', body: { approvers: [] } }, AS)).status === 403 && (await j(`${P}/approvers`, {}, AS)).d.can_edit === false);
else out.push('SKIP the assessor checks: no seeded assessor to sign in as');
const ap1 = await j(`${P}/approvers`, { method: 'PUT', body: { approvers: [AP.id, AP.id] } }, A);
ok('an approver is saved once', ap1.status === 200 && ap1.d.approvers.join() === `${AP.id}`, ap1.d);

// ---- approval
const sent = await j(`${R}/${id}/submit`, { method: 'POST' }, A);
ok('a sent payroll waits for its approver', sent.status === 200 && sent.d.run.status === 'pending' && sent.d.turn.user_id === AP.id && sent.d.mine === (AP.id === adminUser.id) && sent.d.approvers.length === 1 && sent.d.approvers[0].decision === null, sent.d.run);
ok('while it waits nothing in it changes', (await j(`${R}/${id}/lines/${oline.id}`, { method: 'PUT', body: { included: false } }, A)).status === 409 && (await j(`${R}/${id}/refresh`, { method: 'POST' }, A)).status === 409 && (await j(`${R}/${id}`, { method: 'DELETE' }, A)).status === 409
  && (await j(`${R}/${id}`, { method: 'PUT', body: { pay_date: '2026-11-30' } }, A)).status === 409);
if (AS) ok('only the approver whose turn it is answers', (await j(`${R}/${id}/approve`, { method: 'POST' }, A)).status === 403 && (await j(`${R}/${id}/decline`, { method: 'POST', body: { reason: 'No' } }, A)).status === 403 && (await j(`${R}/${id}`, {}, AP.token)).d.mine === true);
ok('the approver is told', (await pool.query("SELECT COUNT(*) AS n FROM notices WHERE user_id = ? AND subject = 'Payroll of November 2026 to approve'", [AP.id]))[0][0].n >= 1);
const declined = await j(`${R}/${id}/decline`, { method: 'POST', body: { reason: 'Olivier was on unpaid leave for a week' } }, AP.token);
ok('a payroll is sent back with what has to be corrected', (await j(`${R}/${id}/decline`, { method: 'POST', body: { reason: '' } }, AP.token)).status !== 200 && declined.status === 200 && declined.d.run.status === 'draft' && declined.d.run.declined_reason === 'Olivier was on unpaid leave for a week' && !!declined.d.run.declined_by_name, declined.d.run);
if (AS) ok('and the person who prepared it is told why', (await pool.query("SELECT COUNT(*) AS n FROM notices WHERE user_id = ? AND subject = 'Payroll of November 2026 sent back' AND body LIKE '%unpaid leave%'", [adminUser.id]))[0][0].n >= 1);
await j(`${R}/${id}/submit`, { method: 'POST' }, A);
const taken = await j(`${R}/${id}/withdraw`, { method: 'POST' }, A);
ok('a sent payroll is taken back to change it', taken.status === 200 && taken.d.run.status === 'draft' && (await j(`${R}/${id}/withdraw`, { method: 'POST' }, A)).status === 409 && (await j(`${R}/${id}/approve`, { method: 'POST' }, AP.token)).status === 409);
const resent = await j(`${R}/${id}/submit`, { method: 'POST' }, A);
ok('sending it again clears the earlier refusal', resent.d.run.status === 'pending' && resent.d.run.declined_reason === null);
const approved = await j(`${R}/${id}/approve`, { method: 'POST' }, AP.token);
ok('the last approval locks the month', approved.status === 200 && approved.d.run.status === 'approved' && !!approved.d.run.approved_at && approved.d.approvers[0].decision === 'approved' && approved.d.turn === null, approved.d.run);
ok('a locked month never changes: no adjustment, no refresh, no removal, no second approval', (await j(`${R}/${id}/lines/${oline.id}`, { method: 'PUT', body: { base_salary: 1 } }, A)).status === 409 && (await j(`${R}/${id}/refresh`, { method: 'POST' }, A)).status === 409
  && (await j(`${R}/${id}`, { method: 'DELETE' }, A)).status === 409 && (await j(`${R}/${id}/withdraw`, { method: 'POST' }, A)).status === 409 && (await j(`${R}/${id}/approve`, { method: 'POST' }, AP.token)).status === 409 && (await j(`${R}/${id}/submit`, { method: 'POST' }, A)).status === 409);

// ---- after the lock: the records move on, the month does not
await setPay(emp.id, { base_salary: 900000 });
await j(`${P}/rules`, { method: 'PUT', body: { effective_from: '2026-01-01', rules: { ...(await j(`${P}/rules`, {}, A)).d.defaults, pension: { enabled: true, employee: 10, employer: 10, base: 'gross' } } } }, A);
await pool.query('UPDATE employees SET job_title = ? WHERE id = ?', ['Director', emp.id]);
const frozen = (await j(`${R}/${id}`, {}, A)).d;
ok('a later change of pay, of the rules or of the record leaves a locked month as it was paid', lineOf(frozen, emp).calc.net_pay === 434218 && lineOf(frozen, emp).job_title === 'Officer' && frozen.run.rules_from === '2025-01-01' && frozen.run.totals.gross === 628571 + 600000, lineOf(frozen, emp));

// ---- the payslips
let told = 0;
for (let i = 0; i < 20 && !told; i++) { [[{ n: told }]] = await pool.query("SELECT COUNT(*) AS n FROM notices WHERE user_id = ? AND subject = 'Your payslip of November 2026 is ready'", [emp.user_id]); if (!told) await wait(250); }
ok('each employee paid is told their payslip is ready', told >= 1);
const mine = (await j('/people/payslips', {}, emp.token)).d;
ok('an employee sees their own payslips of approved months', mine.payslips.length === 1 && mine.payslips[0].period === '2026-11' && mine.payslips[0].month === 'November 2026' && mine.payslips[0].net_pay === 434218 && mine.payslips[0].gross === 628571 && mine.payslips[0].pay_date === '2026-11-28', mine);
const myPdf = await file(`/people/payslips/${mine.payslips[0].id}/pdf`, emp.token);
ok('and downloads them', myPdf.status === 200 && myPdf.head === '%PDF' && myPdf.type.includes('pdf'), myPdf);
ok('never the payslip of someone else', (await j(`/people/payslips/${oline.id}/pdf`, {}, emp.token)).status === 404 && (await j(`${R}/${id}/lines/${oline.id}/payslip`, {}, emp.token)).status === 403 && (await j(`${R}/${id}`, {}, emp.token)).status === 403);
ok('someone who is not an employee has no payslips page', (await j('/people/payslips', {}, A)).status === 403 && (await j('/people/payslips')).status === 401);
const zip = await file(`${R}/${id}/payslips`, A);
ok('the payslips of the month download in one file', zip.status === 200 && zip.type.includes('zip') && zip.head.startsWith('PK') && zip.size > 2500, zip);

// ---- with nobody to approve
await j(`${P}/approvers`, { method: 'PUT', body: { approvers: [] } }, A);
await j(`${P}/rules/2026-01-01`, { method: 'DELETE' }, A);
const dec = await j(R, { method: 'POST', body: { period: '2026-12' } }, A);
const gone = await j(`${R}/${dec.d.run.id}`, { method: 'DELETE' }, A);
ok('a draft is removed and the month can be started again', gone.status === 200 && (await j(`${R}/${dec.d.run.id}`, {}, A)).status === 404);
const dec2 = await j(R, { method: 'POST', body: { period: '2026-12' } }, A);
ok('the next month is worked out from the pay now on record', lineOf(dec2.d, emp).calc.basic === 900000 && dec2.d.run.pay_date === null);
const direct = await j(`${R}/${dec2.d.run.id}/submit`, { method: 'POST' }, A);
ok('with no approver chosen, the person who prepares the payroll locks it', direct.status === 200 && direct.d.run.status === 'approved' && (await j('/people/payslips', {}, emp.token)).d.payslips.length === 2, direct.d.run);
const list = (await j(R, {}, A)).d.runs;
ok('the months are listed, the latest first, with their totals', list[0].period === '2026-12' && list[1].period === '2026-11' && list[1].totals.people === 2 && list[1].status === 'approved' && list[0].rules === undefined, list);
ok('the amounts stay out of the audit log', (await pool.query("SELECT COUNT(*) AS n FROM audit_logs WHERE company_id = ? AND action LIKE 'payroll_%' AND (detail LIKE '%628571%' OR detail LIKE '%434218%' OR detail LIKE '%250000%')", [co.id]))[0][0].n === 0
  && (await pool.query("SELECT COUNT(*) AS n FROM audit_logs WHERE company_id = ? AND action = 'payroll_run_approved'", [co.id]))[0][0].n >= 2);

// ---- leaving things tidy
await wait(600); // the payslip notices of the last lock
await pool.query('DELETE FROM payroll_runs WHERE company_id = ?', [co.id]);
for (const e of [emp, other, nopay, left]) { await pool.query('DELETE FROM employee_pay WHERE employee_id = ?', [e.id]); await j(`/people/employees/${e.id}`, { method: 'DELETE' }, A); }
await pool.query('DELETE FROM payroll_rules WHERE company_id = ?', [co.id]);
await pool.query('UPDATE companies SET payroll_approvers = ? WHERE id = ?', [co.payroll_approvers == null ? null : (typeof co.payroll_approvers === 'string' ? co.payroll_approvers : JSON.stringify(co.payroll_approvers)), co.id]);
if (asr) await pool.query('UPDATE users SET permissions = ? WHERE id = ?', [asr.permissions == null ? null : (typeof asr.permissions === 'string' ? asr.permissions : JSON.stringify(asr.permissions)), asr.id]);
await j(`/super/companies/${co.id}/payroll`, { method: 'POST', body: { enabled: !!co.payroll_enabled } }, S);
await j(`/super/companies/${co.id}/people`, { method: 'POST', body: { enabled: !!co.people_enabled } }, S);
console.log(out.join('\n'));
await pool.end();
