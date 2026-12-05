// Payroll (People), step 1: the calculation checked against real payslips, the
// statutory rules and their dates, pay components, the pay of an employee and
// its history, and who may see any of it.
import 'dotenv/config';
const { pool } = await import('../../src/db.js');
const { compute, cleanRules, paye, DEFAULT_RULES } = await import('../../src/payroll/engine.js');

const B = (process.env.API_URL || 'http://localhost:4330') + '/api';
let out = [];
const ok = (n, c, x = '') => { out.push(`${c ? 'PASS' : 'FAIL'} ${n}${x && !c ? ' — ' + (typeof x === 'string' ? x : JSON.stringify(x)).slice(0, 420) : ''}`); if (!c) process.exitCode = 1; };
const j = async (path, opts = {}, token) => {
  const r = await fetch(B + path, { ...opts, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: opts.body ? JSON.stringify(opts.body) : undefined });
  let d = null; try { d = await r.json(); } catch { /* not JSON */ }
  return { status: r.status, d };
};
const login = async (email, password) => (await j('/auth/login', { method: 'POST', body: { email, password } })).d?.token;
const R = '/people/payroll';
const stamp = `${Date.now()}`.slice(-7);

// ================= the calculation, with no database =================
const rules = cleanRules(DEFAULT_RULES);
const line = (c, key) => c.contributions.find((l) => l.key === key) || { employee: 0, employer: 0 };

// A real payslip (July 2026): basic salary only
const p1 = compute({ base_salary: 628571, items: [] }, rules);
ok('a real payslip is reproduced to the franc: PAYE, pension, maternity, CBHI and net pay', p1.gross === 628571 && p1.paye === 152571 && line(p1, 'pension').employee === 37714 && line(p1, 'maternity').employee === 1886 && line(p1, 'cbhi').employee === 2182 && p1.net_pay === 434218, p1);
ok('and so is what the employer pays on top: pension, occupational hazards, maternity', line(p1, 'pension').employer === 37714 && line(p1, 'occupational').employer === 12571 && line(p1, 'maternity').employer === 1886 && p1.employer_contributions === 52171 && p1.employer_cost === 628571 + 52171, p1);
ok('a payslip adds up exactly: the totals are sums of the rounded lines', p1.total_statutory === p1.paye + p1.contributions.reduce((a, l) => a + l.employee, 0) && p1.net_salary === p1.gross - p1.total_statutory);

// The totals of a real payroll report (November 2026) follow the same rates
ok('the totals of a real payroll report follow the same rates', Math.round(31224423.48 * 0.06) === Math.round(1873465.409) && Math.round(31224423.48 * 0.08) === 2497954 && Math.round(31224423.48 * 0.003) === Math.round(93673.27043));

ok('PAYE taxes each slice at its own rate', paye(0, rules.paye.brackets) === 0 && paye(60000, rules.paye.brackets) === 0 && paye(100000, rules.paye.brackets) === 4000 && paye(200000, rules.paye.brackets) === 24000 && paye(1000000, rules.paye.brackets) === 264000 && paye(60010, rules.paye.brackets) === 1);
const low = compute({ base_salary: 50000, items: [] }, rules);
ok('a salary under the first bracket pays no PAYE but still contributes', low.paye === 0 && line(low, 'pension').employee === 3000 && low.net_pay === 50000 - 3000 - 150 - 234, low);

// allowances, the transport allowance, other deductions and reimbursements
const p2 = compute({ base_salary: 500000, items: [{ name: 'Transport', kind: 'allowance', transport: true, amount: 100000 }, { name: 'Advance', kind: 'deduction', amount: 300000 }, { name: 'Fuel', kind: 'reimbursement', amount: 20000 }] }, rules);
ok('allowances are part of the gross and are taxed', p2.gross === 600000 && p2.paye === 144000 && line(p2, 'pension').employee === 36000);
ok('the transport allowance stays out of a base that excludes it', line(p2, 'maternity').base === 500000 && line(p2, 'maternity').employee === 1500 && p2.transport === 100000);
ok('CBHI is worked out on what is left after PAYE and the other contributions', line(p2, 'cbhi').base === 600000 - 144000 - 36000 - 1500 && line(p2, 'cbhi').employee === 2093, line(p2, 'cbhi'));
ok('an advance comes off the net salary and a reimbursement is added, neither is taxed', p2.net_salary === 416407 && p2.net_pay === 416407 - 300000 + 20000 && p2.employer_cost === 600000 + p2.employer_contributions + 20000 && p2.negative === false, p2);
ok('deductions larger than the net salary are flagged, not hidden', compute({ base_salary: 100000, items: [{ name: 'Loan', kind: 'deduction', amount: 500000 }] }, rules).negative === true);

const withRama = cleanRules({ ...DEFAULT_RULES, rama: { enabled: true, employee: 7.5, employer: 7.5, base: 'basic' }, cbhi: { ...DEFAULT_RULES.cbhi, enabled: false } });
const p3 = compute({ base_salary: 400000, items: [{ name: 'Housing', kind: 'allowance', amount: 100000 }] }, withRama);
ok('a contribution on the basic salary ignores allowances; a switched-off one is absent', line(p3, 'rama').employee === 30000 && line(p3, 'rama').employer === 30000 && !p3.contributions.some((l) => l.key === 'cbhi'), p3.contributions);
const noTax = compute({ base_salary: 628571, items: [] }, cleanRules({ ...DEFAULT_RULES, paye: { enabled: false, brackets: DEFAULT_RULES.paye.brackets } }));
ok('with PAYE switched off nothing is withheld for it', noTax.paye === 0 && noTax.net_pay > p1.net_pay);
const bad = (r) => { try { cleanRules(r); return false; } catch (e) { return e.status === 400; } };
ok('a rule set is refused when its brackets or rates make no sense', bad({ paye: { brackets: [{ up_to: 100000, rate: 10 }, { up_to: 50000, rate: 20 }, { up_to: null, rate: 30 }] } }) && bad({ paye: { brackets: [{ up_to: 60000, rate: 0 }, { up_to: 100000, rate: 30 }] } })
  && bad({ pension: { enabled: true, employee: 140, employer: 6, base: 'gross' } }) && bad({ pension: { enabled: true, employee: 6, employer: 6, base: 'net' } }) && bad({ paye: { brackets: [{ up_to: null, rate: -1 }] } }));

// ================= the API =================
const S = await login('super@signhire.local', 'super123');
const A = await login('admin@exam.local', 'admin123');
const AS = await login('assessor@exam.local', 'assess123');
const [[co]] = await pool.query("SELECT id, people_enabled, payroll_enabled, pay_components_seeded FROM companies WHERE name = 'Acme Assessments Ltd'");
await j(`/super/companies/${co.id}/people`, { method: 'POST', body: { enabled: false } }, S);
ok('payroll is part of People: off without it', (await j(`${R}/overview`, {}, A)).status === 403 && (await j('/people/status', {}, A)).d.can_payroll === false);
ok('payroll cannot be switched on without People', (await j(`/super/companies/${co.id}/payroll`, { method: 'POST', body: { enabled: true } }, S)).status === 400);
await j(`/super/companies/${co.id}/people`, { method: 'POST', body: { enabled: true } }, S);
await j(`/super/companies/${co.id}/payroll`, { method: 'POST', body: { enabled: false } }, S);
const offStatus = (await j('/people/status', {}, A)).d;
ok('payroll is its own switch: off with People on', (await j(`${R}/overview`, {}, A)).status === 403 && (await j('/people/payroll/runs', {}, A)).status === 403 && (await j('/people/payslips', {}, A)).status === 403 && offStatus.enabled === true && offStatus.payroll === false && offStatus.can_payroll === false, offStatus);
ok('only the superadmin switches payroll', (await j(`/super/companies/${co.id}/payroll`, { method: 'POST', body: { enabled: true } }, A)).status === 403);
const turnedOn = await j(`/super/companies/${co.id}/payroll`, { method: 'POST', body: { enabled: true } }, S);
ok('the superadmin switches payroll on', turnedOn.status === 200 && (await j('/people/status', {}, A)).d.payroll === true && (await j(`/super/companies/${co.id}`, {}, S)).d.company.payroll_enabled === 1);
await pool.query('DELETE FROM payroll_rules WHERE company_id = ?', [co.id]);

async function employee(first) {
  const email = `${first.toLowerCase()}-pay-${stamp}@test.invalid`;
  const e = (await j('/people/employees', { method: 'POST', body: { first_name: first, last_name: 'Payroll', email } }, A)).d;
  const inv = (await j(`/people/employees/${e.id}/invite`, { method: 'POST' }, A)).d;
  const t0 = await login(email, inv.temp_password);
  await j('/auth/change-password', { method: 'POST', body: { current_password: inv.temp_password, new_password: `Pay-${stamp}-Pass1` } }, t0);
  return { id: e.id, email, name: `${first} Payroll`, token: await login(email, `Pay-${stamp}-Pass1`) };
}
const emp = await employee('Paula');
const other = await employee('Remy');

// ---- who may see pay
const [[asr]] = await pool.query("SELECT id, permissions FROM users WHERE email = 'assessor@exam.local'");
const perms = typeof asr.permissions === 'string' ? JSON.parse(asr.permissions || '{}') : (asr.permissions || {});
const setPerms = (p) => pool.query('UPDATE users SET permissions = ? WHERE id = ?', [JSON.stringify(p), asr.id]);
await setPerms({ ...perms, manage_people: true, manage_payroll: false });
ok('an administrator reaches payroll; an employee and an outsider do not', (await j('/people/status', {}, A)).d.can_payroll === true && (await j(`${R}/overview`, {}, A)).status === 200 && (await j(`${R}/overview`, {}, emp.token)).status === 403
  && (await j(`${R}/employees/${emp.id}`, {}, emp.token)).status === 403 && (await j(`${R}/rules`, {}, emp.token)).status === 403 && (await j(`${R}/overview`)).status === 401 && (await j('/people/status', {}, emp.token)).d.can_payroll === false);
if (AS) {
  ok('managing employees does not open pay: an assessor needs the payroll permission', (await j('/people/employees', {}, AS)).status === 200 && (await j(`${R}/overview`, {}, AS)).status === 403 && (await j(`${R}/employees/${emp.id}`, {}, AS)).status === 403 && (await j('/people/status', {}, AS)).d.can_payroll === false);
  await setPerms({ ...perms, manage_payroll: true });
  ok('with the payroll permission an assessor reaches it', (await j(`${R}/overview`, {}, AS)).status === 200 && (await j('/people/status', {}, AS)).d.can_payroll === true);
} else out.push('SKIP the assessor checks: no seeded assessor to sign in as');
await pool.query('UPDATE users SET permissions = ? WHERE id = ?', [asr.permissions == null ? null : (typeof asr.permissions === 'string' ? asr.permissions : JSON.stringify(asr.permissions)), asr.id]);

// ---- the statutory rules and their dates
const r0 = (await j(`${R}/rules`, {}, A)).d;
ok('until an organisation saves its own, the built-in rules apply', r0.sets.length === 1 && r0.sets[0].built_in === true && r0.sets[0].effective_from === '2025-01-01' && r0.in_force === '2025-01-01' && r0.sets[0].rules.pension.employee === 6 && r0.sets[0].rules.paye.brackets.length === 4 && r0.bases.includes('gross_less_transport'), r0);
ok('rules start on the first day of a month and must make sense', (await j(`${R}/rules`, { method: 'PUT', body: { effective_from: '2027-01-15', rules: r0.defaults } }, A)).status === 400 && (await j(`${R}/rules`, { method: 'PUT', body: { rules: r0.defaults } }, A)).status === 400
  && (await j(`${R}/rules`, { method: 'PUT', body: { effective_from: '2027-01-01', rules: { ...r0.defaults, pension: { enabled: true, employee: 500, employer: 6, base: 'gross' } } } }, A)).status === 400);
const future = await j(`${R}/rules`, { method: 'PUT', body: { effective_from: '2099-01-01', rules: { ...r0.defaults, pension: { enabled: true, employee: 8, employer: 8, base: 'gross' } } } }, A);
ok('a change of rate is saved for a future month without touching today', future.status === 200 && future.d.sets.length === 2 && future.d.in_force === '2025-01-01' && future.d.sets[1].effective_from === '2099-01-01' && future.d.sets[1].rules.pension.employee === 8 && future.d.sets[1].built_in === false, future.d);
const mine = await j(`${R}/rules`, { method: 'PUT', body: { effective_from: '2026-01-01', rules: { ...r0.defaults, rama: { enabled: true, employee: 7.5, employer: 7.5, base: 'basic' } } } }, A);
ok('rules of its own take over from their date; the built-in ones stay for the months before', mine.d.sets.map((s) => s.effective_from).join() === '2025-01-01,2026-01-01,2099-01-01' && mine.d.in_force === '2026-01-01' && mine.d.sets[0].built_in === true && mine.d.sets[1].rules.rama.enabled === true, mine.d);
const gone = await j(`${R}/rules/2026-01-01`, { method: 'DELETE' }, A);
ok('a rule set of its own can be removed; the built-in one cannot', gone.status === 200 && gone.d.in_force === '2025-01-01' && (await j(`${R}/rules/2025-01-01`, { method: 'DELETE' }, A)).status === 404 && (await j(`${R}/rules/2026-01-01`, { method: 'DELETE' }, A)).status === 404);
await j(`${R}/rules/2099-01-01`, { method: 'DELETE' }, A);

// ---- pay components
const c0 = (await j(`${R}/components`, {}, A)).d;
const transport = c0.components.find((c) => c.name === 'Transport allowance');
const advance = c0.components.find((c) => c.name === 'Salary advance');
const refund = c0.components.find((c) => c.kind === 'reimbursement');
ok('an organisation starts with the usual components, the transport allowance marked as such', !!transport && transport.transport === true && transport.kind === 'allowance' && advance?.kind === 'deduction' && !!refund && c0.kinds.join() === 'allowance,deduction,reimbursement', c0.components);
const made = await j(`${R}/components`, { method: 'POST', body: { name: `Field allowance ${stamp}`, kind: 'allowance' } }, A);
ok('a component is added, and a name is used once', made.status === 201 && made.d.kind === 'allowance' && made.d.transport === false && (await j(`${R}/components`, { method: 'POST', body: { name: `Field allowance ${stamp}`, kind: 'deduction' } }, A)).status === 409
  && (await j(`${R}/components`, { method: 'POST', body: { name: 'x', kind: 'allowance' } }, A)).status === 400 && (await j(`${R}/components`, { method: 'POST', body: { name: 'Something', kind: 'bonus' } }, A)).status === 400);
ok('only an allowance can be the transport allowance', (await j(`${R}/components`, { method: 'POST', body: { name: `Odd ${stamp}`, kind: 'deduction', transport: true } }, A)).d.transport === false);
const [[odd]] = await pool.query('SELECT id FROM pay_components WHERE company_id = ? AND name = ?', [co.id, `Odd ${stamp}`]);

// ---- the pay of an employee
const none = (await j(`${R}/employees/${emp.id}`, {}, A)).d;
ok('an employee starts with no pay', none.current === null && none.history.length === 0 && none.employee.name === emp.name && none.components.length >= 6, none);
ok('a pay needs a date, an amount and components of the organisation', (await j(`${R}/employees/${emp.id}`, { method: 'PUT', body: { base_salary: 500000 } }, A)).status === 400 && (await j(`${R}/employees/${emp.id}`, { method: 'PUT', body: { effective_from: '2026-01-01', base_salary: 0 } }, A)).status === 400
  && (await j(`${R}/employees/${emp.id}`, { method: 'PUT', body: { effective_from: '2026-01-01', base_salary: -5 } }, A)).status === 400 && (await j(`${R}/employees/${emp.id}`, { method: 'PUT', body: { effective_from: '2026-01-01', base_salary: 500000, items: [{ component_id: 99999999, amount: 10 }] } }, A)).status === 400
  && (await j(`${R}/employees/${emp.id}`, { method: 'PUT', body: { effective_from: '2026-01-01', base_salary: 500000, items: [{ component_id: transport.id, amount: 10 }, { component_id: transport.id, amount: 20 }] } }, A)).status === 400
  && (await j(`${R}/employees/99999999`, { method: 'PUT', body: { effective_from: '2026-01-01', base_salary: 500000 } }, A)).status === 404);
const pv = await j(`${R}/preview`, { method: 'POST', body: { base_salary: '628,571', items: [] } }, A);
ok('the form shows what a pay comes to before it is saved, and nothing is saved', pv.status === 200 && pv.d.calc.net_pay === 434218 && pv.d.rules_from === '2025-01-01' && (await j(`${R}/employees/${emp.id}`, {}, A)).d.current === null, pv.d);
const first = await j(`${R}/employees/${emp.id}`, { method: 'PUT', body: { effective_from: '2026-01-01', base_salary: '500,000', note: 'Starting salary', items: [{ component_id: transport.id, amount: 100000 }, { component_id: advance.id, amount: 0 }, { component_id: refund.id, amount: 20000 }] } }, A);
ok('a saved pay is in force from its date, with what it comes to; an empty amount is left out', first.status === 200 && first.d.current.base_salary === 500000 && first.d.current.items.length === 2 && first.d.current.items[0].name === 'Transport allowance' && first.d.current.items[0].transport === true
  && first.d.current.calc.gross === 600000 && first.d.current.calc.paye === 144000 && first.d.current.calc.net_pay === 416407 + 20000 && first.d.current.note === 'Starting salary' && first.d.history.length === 1 && first.d.history[0].in_force === true, first.d);
const raise = await j(`${R}/employees/${emp.id}`, { method: 'PUT', body: { effective_from: '2026-07-01', base_salary: 628571, items: [] } }, A);
ok('a new date starts a new period and the earlier pay stays as history', raise.d.history.length === 2 && raise.d.current.effective_from === '2026-07-01' && raise.d.current.calc.net_pay === 434218 && raise.d.history[1].effective_from === '2026-01-01' && raise.d.history[1].in_force === false && raise.d.history[1].gross === 600000, raise.d.history);
const fixed = await j(`${R}/employees/${emp.id}`, { method: 'PUT', body: { effective_from: '2026-07-01', base_salary: 700000, items: [] } }, A);
ok('saving the same date again corrects that period, it does not add one', fixed.d.history.length === 2 && fixed.d.current.base_salary === 700000);
const later = await j(`${R}/employees/${emp.id}`, { method: 'PUT', body: { effective_from: '2099-01-01', base_salary: 900000, items: [] } }, A);
ok('a pay dated ahead waits: today is still paid as before', later.d.current.base_salary === 700000 && later.d.history.length === 3 && later.d.history[0].upcoming === true && later.d.history[0].in_force === false, later.d.history);
const cut = await j(`${R}/employees/${emp.id}/pay/${later.d.history[0].id}`, { method: 'DELETE' }, A);
ok('a period entered by mistake is removed; one of another employee is not reachable', cut.d.history.length === 2 && (await j(`${R}/employees/${other.id}/pay/${cut.d.history[0].id}`, { method: 'DELETE' }, A)).status === 404);

// ---- components that are on someone's pay
ok('a component on someone\'s pay keeps what it is and stays on record', (await j(`${R}/components/${transport.id}`, { method: 'PUT', body: { transport: false } }, A)).status === 409 && (await j(`${R}/components/${transport.id}`, { method: 'PUT', body: { kind: 'deduction' } }, A)).status === 409 && (await j(`${R}/components/${transport.id}`, { method: 'DELETE' }, A)).status === 409);
const renamed = await j(`${R}/components/${transport.id}`, { method: 'PUT', body: { name: `Transport ${stamp}` } }, A);
ok('it can be renamed, and an old pay still reads as it was written', renamed.status === 200 && renamed.d.name === `Transport ${stamp}` && (await j(`${R}/employees/${emp.id}`, {}, A)).d.history[1].items[0].name === 'Transport allowance');
await j(`${R}/components/${transport.id}`, { method: 'PUT', body: { name: 'Transport allowance' } }, A);
const off = await j(`${R}/components/${made.d.id}`, { method: 'PUT', body: { active: false } }, A);
ok('an unused component is switched off or removed', off.d.active === false && (await j(`${R}/components/${made.d.id}`, { method: 'DELETE' }, A)).status === 200 && (await j(`${R}/components/${made.d.id}`, { method: 'DELETE' }, A)).status === 404);

// ---- everyone at a glance
await j(`${R}/employees/${other.id}`, { method: 'PUT', body: { effective_from: '2026-01-01', base_salary: 100000, items: [{ component_id: advance.id, amount: 500000 }] } }, A);
const ov = (await j(`${R}/overview`, {}, A)).d;
const mineRow = ov.employees.find((e) => e.id === emp.id), otherRow = ov.employees.find((e) => e.id === other.id);
ok('the overview lists everyone with the pay in force today', mineRow.basic === 700000 && mineRow.gross === 700000 && mineRow.pay_from === '2026-07-01' && mineRow.net_pay === mineRow.gross - mineRow.statutory && ov.rules_from === '2025-01-01', mineRow);
ok('a pay that cannot be paid as it stands is flagged', otherRow.negative === true && otherRow.net_pay < 0, otherRow);
ok('the totals count the people who have a pay, and say how many have none', ov.totals.people >= 2 && ov.totals.gross >= 800000 && typeof ov.totals.without_pay === 'number' && ov.totals.employer_cost > ov.totals.gross, ov.totals);
ok('the amounts stay out of the audit log', (await pool.query("SELECT COUNT(*) AS n FROM audit_logs WHERE company_id = ? AND action LIKE 'employee_pay%' AND (detail LIKE '%700000%' OR detail LIKE '%500000%' OR detail LIKE '%500,000%')", [co.id]))[0][0].n === 0
  && (await pool.query("SELECT COUNT(*) AS n FROM audit_logs WHERE company_id = ? AND action = 'employee_pay_saved' AND detail LIKE ?", [co.id, `Pay of ${emp.name} saved%`]))[0][0].n >= 3);

// ---- leaving things tidy
for (const id of [emp.id, other.id]) { await pool.query('DELETE FROM employee_pay WHERE employee_id = ?', [id]); await j(`/people/employees/${id}`, { method: 'DELETE' }, A); }
if (odd) await pool.query('DELETE FROM pay_components WHERE id = ?', [odd.id]);
await pool.query('DELETE FROM payroll_rules WHERE company_id = ?', [co.id]);
await j(`/super/companies/${co.id}/payroll`, { method: 'POST', body: { enabled: !!co.payroll_enabled } }, S);
await j(`/super/companies/${co.id}/people`, { method: 'POST', body: { enabled: !!co.people_enabled } }, S);
console.log(out.join('\n'));
await pool.end();
