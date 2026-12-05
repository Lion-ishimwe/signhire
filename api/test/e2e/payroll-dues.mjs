// Payroll (People), step 3: advances and reimbursements, from Requests or entered
// by hand, taken into the months of pay; and the reports over approved months.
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
const file = async (path, token) => {
  const r = await fetch(B + path, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  const b = Buffer.from(await r.arrayBuffer());
  return { status: r.status, type: r.headers.get('content-type') || '', head: b.subarray(0, 2).toString('latin1'), size: b.length };
};
const login = async (email, password) => (await j('/auth/login', { method: 'POST', body: { email, password } })).d?.token;
const P = '/people/payroll', R = '/people/payroll/runs', Q = '/people/requests';
const stamp = `${Date.now()}`.slice(-7);

const S = await login('super@signhire.local', 'super123');
const A = await login('admin@exam.local', 'admin123');
const [[co]] = await pool.query("SELECT id, people_enabled, payroll_enabled, payroll_approvers FROM companies WHERE name = 'Acme Assessments Ltd'");
await j(`/super/companies/${co.id}/people`, { method: 'POST', body: { enabled: true } }, S);
await j(`/super/companies/${co.id}/payroll`, { method: 'POST', body: { enabled: true } }, S);
await pool.query('DELETE FROM payroll_runs WHERE company_id = ?', [co.id]);
await pool.query('DELETE FROM payroll_dues WHERE company_id = ?', [co.id]);
await pool.query('DELETE FROM payroll_rules WHERE company_id = ?', [co.id]);
await pool.query('UPDATE companies SET payroll_approvers = NULL WHERE id = ?', [co.id]);

async function employee(first) {
  const email = `${first.toLowerCase()}-due-${stamp}@test.invalid`;
  const e = (await j('/people/employees', { method: 'POST', body: { first_name: first, last_name: 'Owing', email } }, A)).d;
  const inv = (await j(`/people/employees/${e.id}/invite`, { method: 'POST' }, A)).d;
  const t0 = await login(email, inv.temp_password);
  await j('/auth/change-password', { method: 'POST', body: { current_password: inv.temp_password, new_password: `Due-${stamp}-Pass1` } }, t0);
  return { id: e.id, name: `${first} Owing`, token: await login(email, `Due-${stamp}-Pass1`) };
}
const emp = await employee('Sandra');
const other = await employee('Thierry');
for (const e of [emp, other]) await j(`${P}/employees/${e.id}`, { method: 'PUT', body: { effective_from: '2026-01-01', base_salary: 628571, items: [] } }, A);
const NET = 434218;

// ---- request types that feed payroll
const F = (label, type, required = true) => ({ label, type, required });
const mkType = async (name, body) => { const r = await j(`${Q}/types`, { method: 'POST', body: { name: `${name} ${stamp}`, steps: [], ...body } }, A); return r.d?.id; };
const advT = await mkType('Advance', { payroll_kind: 'advance', fulfil: true, fields: [F('Amount', 'amount'), F('Months to pay back', 'number')] });
const refT = await mkType('Refund', { payroll_kind: 'reimbursement', fulfil: false, fields: [F('Amount', 'amount')] });
const cashT = await mkType('Cash refund', { payroll_kind: 'reimbursement', fulfil: true, fields: [F('Amount', 'amount')] });
const plainT = await mkType('Plain', { payroll_kind: 'salary', fields: [F('Amount', 'amount')] });
const types = (await j(`${Q}/types?all=1`, {}, A)).d;
const kindOf = (id) => types.find((t) => t.id === id)?.payroll_kind;
ok('a request type says whether payroll takes it back, pays it, or ignores it', kindOf(advT) === 'advance' && kindOf(refT) === 'reimbursement' && kindOf(plainT) === 'none' && types.filter((t) => !t.name.endsWith(stamp)).every((t) => t.payroll_kind === 'none'), types.map((t) => [t.name, t.payroll_kind]));

const ask = async (who, type, title, values) => (await j(Q, { method: 'POST', body: { type_id: type, title, values } }, who.token)).d;
const dues = async (e) => (await j(`${P}/dues?employee_id=${e.id}`, {}, A)).d.dues;
const adv = await ask(emp, advT, 'School fees', { amount: 300000, months_to_pay_back: 3 });
await j(`${Q}/${adv.id}/approve`, { method: 'POST' }, A);
ok('an approved advance waits until the money is really given', (await dues(emp)).length === 0);
await j(`${Q}/${adv.id}/issue`, { method: 'POST', body: { note: 'Paid in cash' } }, A);
const d1 = await dues(emp);
ok('once it is issued, payroll knows the advance and its instalments', d1.length === 1 && d1[0].kind === 'advance' && d1[0].total === 300000 && d1[0].months === 3 && d1[0].instalment === 100000 && d1[0].balance === 300000 && d1[0].status === 'open' && d1[0].request_id === adv.id && d1[0].label === `Advance ${stamp}` && d1[0].note === 'School fees', d1);
const ref = await ask(emp, refT, 'Taxi to the bank', { amount: 20000 });
await j(`${Q}/${ref.id}/approve`, { method: 'POST' }, A);
const plain = await ask(emp, plainT, 'Something else', { amount: 5000 });
await j(`${Q}/${plain.id}/approve`, { method: 'POST' }, A);
const d2 = await dues(emp);
ok('an approved reimbursement reaches payroll at once; other requests never do', d2.length === 2 && d2.some((d) => d.kind === 'reimbursement' && d.total === 20000 && d.months === 1 && d.request_id === ref.id), d2);
const cash = await ask(other, cashT, 'Paid by the cashier', { amount: 7000 });
await j(`${Q}/${cash.id}/approve`, { method: 'POST' }, A);
const beforeCash = await dues(other);
await j(`${Q}/${cash.id}/issue`, { method: 'POST' }, A);
ok('a reimbursement handed over in cash is not paid a second time by payroll', beforeCash.length === 1 && beforeCash[0].status === 'open' && (await dues(other))[0].status === 'cancelled');
const undo = await ask(other, refT, 'Entered by mistake', { amount: 9000 });
await j(`${Q}/${undo.id}/approve`, { method: 'POST' }, A);
await j(`${Q}/${undo.id}/cancel`, { method: 'POST' }, A);
ok('a request cancelled after approval drops out of payroll', (await dues(other)).filter((d) => d.status === 'cancelled').length === 2 && (await dues(other)).every((d) => d.status === 'cancelled'));
ok('advances and reimbursements are behind the payroll permission', (await j(`${P}/dues`, {}, emp.token)).status === 403 && (await j(`${P}/reports`, {}, emp.token)).status === 403 && (await j(`${P}/dues`)).status === 401);

// ---- a month takes its share
const lineOf = (d, e) => d.lines.find((l) => l.employee_id === e.id);
const start = (period) => j(R, { method: 'POST', body: { period } }, A);
const jan = await start('2030-01');
const l1 = lineOf(jan.d, emp);
ok('a month takes one instalment of the advance and pays the reimbursement, neither taxed', l1.dues.length === 2 && l1.calc.total_deductions === 100000 && l1.calc.total_reimbursements === 20000 && l1.calc.paye === 152571 && l1.calc.net_pay === NET - 100000 + 20000
  && l1.calc.deductions[0].name === `Advance ${stamp}` && lineOf(jan.d, other).dues.length === 0 && lineOf(jan.d, other).calc.net_pay === NET, l1);
ok('while the month is a draft the share is only planned', (await dues(emp)).find((d) => d.kind === 'advance').planned === 100000 && (await dues(emp)).find((d) => d.kind === 'advance').settled === 0);
const advDue = d1[0].id;
const less = await j(`${R}/${jan.d.run.id}/lines/${l1.id}`, { method: 'PUT', body: { dues: [{ due_id: advDue, amount: 50000 }] } }, A);
ok('this month\'s share can be changed, never beyond what is left', lineOf(less.d, emp).calc.total_deductions === 50000 && lineOf(less.d, emp).adjusted === true && lineOf(less.d, emp).calc.total_reimbursements === 20000
  && (await j(`${R}/${jan.d.run.id}/lines/${l1.id}`, { method: 'PUT', body: { dues: [{ due_id: advDue, amount: 300001 }] } }, A)).status === 400, lineOf(less.d, emp));
const skip = await j(`${R}/${jan.d.run.id}/lines/${l1.id}`, { method: 'PUT', body: { included: false } }, A);
ok('someone left out of the month keeps what they owe', lineOf(skip.d, emp).included === false && (await dues(emp)).every((d) => d.planned === 0));
await j(`${R}/${jan.d.run.id}/lines/${l1.id}`, { method: 'PUT', body: { included: true } }, A);
const reset = await j(`${R}/${jan.d.run.id}/lines/${l1.id}`, { method: 'PUT', body: { reset: true } }, A);
ok('undoing the adjustment goes back to the planned share', lineOf(reset.d, emp).calc.total_deductions === 100000 && lineOf(reset.d, emp).adjusted === false && (await dues(emp)).find((d) => d.kind === 'advance').planned === 100000);
const locked = await j(`${R}/${jan.d.run.id}/submit`, { method: 'POST' }, A);
const d3 = await dues(emp);
ok('a locked month settles its share: the reimbursement is done, the advance has a balance', locked.d.run.status === 'approved' && d3.find((d) => d.kind === 'reimbursement').status === 'done' && d3.find((d) => d.kind === 'advance').settled === 100000 && d3.find((d) => d.kind === 'advance').balance === 200000
  && d3.find((d) => d.kind === 'advance').planned === 0 && d3.find((d) => d.kind === 'advance').status === 'open', d3);
const feb = await start('2030-02');
ok('the next month takes the next instalment and nothing that is done', lineOf(feb.d, emp).dues.length === 1 && lineOf(feb.d, emp).calc.total_deductions === 100000 && lineOf(feb.d, emp).calc.total_reimbursements === 0, lineOf(feb.d, emp));
await j(`${R}/${feb.d.run.id}`, { method: 'DELETE' }, A);
ok('a deleted draft gives its share back', (await dues(emp)).find((d) => d.kind === 'advance').planned === 0);
const feb2 = await start('2030-02');
await j(`${R}/${feb2.d.run.id}/lines/${lineOf(feb2.d, emp).id}`, { method: 'PUT', body: { dues: [{ due_id: advDue, amount: 150000 }] } }, A);
await j(`${R}/${feb2.d.run.id}/submit`, { method: 'POST' }, A);
const mar = await start('2030-03');
ok('the last month takes only what is left', lineOf(mar.d, emp).calc.total_deductions === 50000 && lineOf(mar.d, emp).dues[0].left === 50000, lineOf(mar.d, emp).dues);
await j(`${R}/${mar.d.run.id}/submit`, { method: 'POST' }, A);
const done = (await j(`${P}/dues/${advDue}`, {}, A)).d;
ok('a fully paid advance is closed, with the months that took it', done.status === 'done' && done.balance === 0 && done.settled === 300000 && done.history.length === 3 && done.history.map((h) => h.amount).join() === '50000,150000,100000' && done.history[0].period === '2030-03', done);
const apr = await start('2030-04');
ok('and later months take nothing', lineOf(apr.d, emp).dues.length === 0 && lineOf(apr.d, emp).calc.net_pay === NET);

// ---- entered by hand
ok('one entered by hand needs an employee, a kind and an amount', (await j(`${P}/dues`, { method: 'POST', body: { employee_id: other.id, kind: 'gift', total: 1000 } }, A)).status === 400 && (await j(`${P}/dues`, { method: 'POST', body: { employee_id: other.id, kind: 'advance', total: 0 } }, A)).status === 400
  && (await j(`${P}/dues`, { method: 'POST', body: { employee_id: 99999999, kind: 'advance', total: 1000 } }, A)).status === 400 && (await j(`${P}/dues`, { method: 'POST', body: { employee_id: other.id, kind: 'advance', total: 1000, months: 0 } }, A)).status === 400);
const loan = await j(`${P}/dues`, { method: 'POST', body: { employee_id: other.id, kind: 'advance', label: 'Staff loan', total: '90,000', months: 2, start_period: '2030-05', note: 'Agreed with the director' } }, A);
ok('a loan is entered by hand with its months and its first month', loan.status === 201 && loan.d.total === 90000 && loan.d.instalment === 45000 && loan.d.start_period === '2030-05' && loan.d.label === 'Staff loan' && loan.d.request_id === null && loan.d.employee === other.name, loan.d);
const aprAgain = await j(`${R}/${apr.d.run.id}/refresh`, { method: 'POST' }, A);
ok('it waits for its first month', lineOf(aprAgain.d, other).dues.length === 0);
const sooner = await j(`${P}/dues/${loan.d.id}`, { method: 'PUT', body: { start_period: '2030-04', months: 3 } }, A);
const aprNow = await j(`${R}/${apr.d.run.id}/refresh`, { method: 'POST' }, A);
ok('its months and first month can change; the draft takes it in when worked out again', sooner.d.months === 3 && sooner.d.instalment === 30000 && lineOf(aprNow.d, other).calc.total_deductions === 30000 && lineOf(aprNow.d, other).calc.deductions[0].name === 'Staff loan', lineOf(aprNow.d, other));
const closed = await j(`${P}/dues/${loan.d.id}/close`, { method: 'POST' }, A);
ok('a closed one stops; a draft prepared before must be worked out again', closed.d.status === 'cancelled' && (await j(`${P}/dues/${loan.d.id}/close`, { method: 'POST' }, A)).status === 409 && (await j(`${P}/dues/${loan.d.id}`, { method: 'PUT', body: { months: 5 } }, A)).status === 409
  && (await j(`${R}/${apr.d.run.id}/submit`, { method: 'POST' }, A)).status === 409);
const aprClean = await j(`${R}/${apr.d.run.id}/refresh`, { method: 'POST' }, A);
ok('worked out again, the draft lets go of it', lineOf(aprClean.d, other).dues.length === 0 && lineOf(aprClean.d, other).calc.net_pay === NET && (await j(`${R}/${apr.d.run.id}/submit`, { method: 'POST' }, A)).d.run.status === 'approved');
ok('the amount of one that a locked month touched stays', (await j(`${P}/dues/${advDue}`, { method: 'PUT', body: { total: 10 } }, A)).status === 409);

// ---- reports
const rep = (await j(`${P}/reports?from=2030-01&to=2030-12`, {}, A)).d;
const mine = rep.employees.find((e) => e.employee_id === emp.id);
ok('a report adds up the approved months', rep.months.length === 4 && rep.months[0].period === '2030-01' && rep.months[0].people === 2 && rep.months[0].gross === 2 * 628571 && rep.total.gross === 8 * 628571 && rep.total.people === 2 && rep.lines === undefined, rep.months);
ok('per employee: the months paid, what was withheld and what was taken back', mine.months === 4 && mine.gross === 4 * 628571 && mine.paye === 4 * 152571 && mine.deductions === 300000 && mine.reimbursements === 20000 && mine.net_pay === 4 * NET - 300000 + 20000 && mine.name === emp.name, mine);
ok('per department and per contribution', rep.departments.length >= 1 && rep.departments.reduce((a, d) => a + d.gross, 0) === rep.total.gross && rep.keys.includes('pension') && rep.total.contributions.pension.employee === 8 * 37714 && rep.total.contributions.occupational.employer === 8 * 12571, rep.total);
ok('months outside the dates, and months not approved, stay out', (await j(`${P}/reports?from=2030-02&to=2030-03`, {}, A)).d.months.length === 2 && (await j(`${P}/reports?from=2031-01&to=2031-12`, {}, A)).d.months.length === 0 && (await j(`${P}/reports?from=2030-05&to=2030-01`, {}, A)).status === 400);
const xl = await file(`${P}/reports/export?from=2030-01&to=2030-12`, A);
const pay = await file(`${R}/${jan.d.run.id}/payments`, A);
ok('the report and the payment list of a month download as Excel', xl.status === 200 && xl.head === 'PK' && xl.type.includes('spreadsheetml') && xl.size > 4000 && pay.status === 200 && pay.head === 'PK' && (await file(`${R}/${jan.d.run.id}/payments`, emp.token)).status === 403, [xl, pay]);
ok('the amounts stay out of the audit log', (await pool.query("SELECT COUNT(*) AS n FROM audit_logs WHERE company_id = ? AND action LIKE 'payroll_due%' AND (detail LIKE '%90000%' OR detail LIKE '%90,000%' OR detail LIKE '%300000%')", [co.id]))[0][0].n === 0
  && (await pool.query("SELECT COUNT(*) AS n FROM audit_logs WHERE company_id = ? AND action = 'payroll_due_added'", [co.id]))[0][0].n >= 1);

// ---- leaving things tidy
await new Promise((r) => setTimeout(r, 600)); // the payslip notices of the last lock
await pool.query('DELETE FROM payroll_runs WHERE company_id = ?', [co.id]);
await pool.query('DELETE FROM payroll_dues WHERE company_id = ?', [co.id]);
for (const e of [emp, other]) { await pool.query('DELETE FROM employee_pay WHERE employee_id = ?', [e.id]); await j(`/people/employees/${e.id}`, { method: 'DELETE' }, A); }
await pool.query('DELETE FROM request_types WHERE company_id = ? AND name LIKE ?', [co.id, `% ${stamp}`]);
await pool.query('UPDATE companies SET payroll_approvers = ? WHERE id = ?', [co.payroll_approvers == null ? null : (typeof co.payroll_approvers === 'string' ? co.payroll_approvers : JSON.stringify(co.payroll_approvers)), co.id]);
await j(`/super/companies/${co.id}/payroll`, { method: 'POST', body: { enabled: !!co.payroll_enabled } }, S);
await j(`/super/companies/${co.id}/people`, { method: 'POST', body: { enabled: !!co.people_enabled } }, S);
console.log(out.join('\n'));
await pool.end();
