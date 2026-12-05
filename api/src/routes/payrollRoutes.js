// Payroll (People), step 1: the statutory rules of the organisation, its pay
// components, the pay of each employee, and what that pay comes to. Running a
// month, approving it and the payslips come next; nothing here pays anyone.
//
// Pay is more private than the rest of People: only administrators and the
// assessors who were given "Manage payroll" reach these routes.
import { Router } from 'express';
import { pool } from '../db.js';
import { requireAuth } from '../auth.js';
import { audit } from '../audit.js';
import { moduleEnabled, payrollEnabled, day } from '../people/core.js';
import { cleanRules, DEFAULT_RULES, BASES, CONTRIBUTIONS, KINDS, compute, money } from '../payroll/engine.js';
import { canPayroll, ruleSets, setOn, components, cleanComponent, payRows, payOn, cleanPay, calc, overview, today } from '../payroll/store.js';
import { approverSettings, saveApprovers } from './payrollRunRoutes.js';
import { DUE_KINDS, listDues, dueOf, historyOf, cleanDue, createDue } from '../payroll/dues.js';
import { report, reportWorkbook } from '../payroll/reports.js';

const router = Router();
const fail = (status, message) => Object.assign(new Error(message), { status });
const wrap = (fn) => async (req, res) => { try { await fn(req, res); } catch (e) { if (!e.status) throw e; res.status(e.status).json({ error: e.message }); } };

router.use(requireAuth);
router.use(async (req, res, next) => {
  if (!req.user.company_id || !(await moduleEnabled(req.user.company_id))) return res.status(403).json({ error: 'The People module is not enabled for your organisation' });
  if (!(await payrollEnabled(req.user.company_id))) return res.status(403).json({ error: 'Payroll is not enabled for your organisation' });
  if (!(await canPayroll(req.user))) return res.status(403).json({ error: 'You do not have access to Payroll' });
  next();
});
const who = (req) => req.user.name || req.user.email || null;

// ---- everyone, with the pay in force today
router.get('/overview', wrap(async (req, res) => res.json(await overview(req.user.company_id))));

// ---- the statutory rules (Settings, Payroll)
router.get('/rules', wrap(async (req, res) => {
  const sets = await ruleSets(req.user.company_id);
  res.json({ sets, in_force: setOn(sets, today()).effective_from, today: today(), defaults: cleanRules(DEFAULT_RULES), bases: BASES, contributions: CONTRIBUTIONS });
}));
// Rules start on the first day of a month: a month is paid under one set of rules
const firstOfMonth = (v) => { const d = day(v); if (!d || !d.endsWith('-01')) throw fail(400, 'Rules start on the first day of a month'); if (d < '2000-01-01' || d > '2100-01-01') throw fail(400, 'The date is not a sensible one'); return d; };
router.put('/rules', wrap(async (req, res) => {
  const from = firstOfMonth(req.body?.effective_from);
  const rules = cleanRules(req.body?.rules);
  await pool.query('INSERT INTO payroll_rules (company_id, effective_from, rules, saved_by_name) VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE rules = VALUES(rules), saved_by_name = VALUES(saved_by_name), updated_at = NOW()',
    [req.user.company_id, from, JSON.stringify(rules), who(req)]);
  audit(req.user, 'payroll_rules_saved', `Payroll rules saved, applying from ${from}`);
  const sets = await ruleSets(req.user.company_id);
  res.json({ sets, in_force: setOn(sets, today()).effective_from });
}));
router.delete('/rules/:from', wrap(async (req, res) => {
  const from = firstOfMonth(req.params.from);
  const [r] = await pool.query('DELETE FROM payroll_rules WHERE company_id = ? AND effective_from = ?', [req.user.company_id, from]);
  if (!r.affectedRows) throw fail(404, 'There are no rules of your own starting on that date');
  audit(req.user, 'payroll_rules_removed', `Payroll rules applying from ${from} removed`);
  const sets = await ruleSets(req.user.company_id);
  res.json({ sets, in_force: setOn(sets, today()).effective_from });
}));

// ---- who approves a payroll before it is locked. Only an administrator changes it:
// otherwise the person who prepares a payroll could remove the people who check it.
router.get('/approvers', wrap(async (req, res) => res.json({ ...(await approverSettings(req.user.company_id)), can_edit: req.user.role === 'admin' })));
router.put('/approvers', wrap(async (req, res) => {
  if (req.user.role !== 'admin') throw fail(403, 'Only an administrator chooses who approves payroll');
  res.json({ ...(await saveApprovers(req)), can_edit: true });
}));

// ---- advances and reimbursements: what payroll takes back from, or pays with, the salary over the coming months
router.get('/dues', wrap(async (req, res) => res.json({ dues: await listDues(req.user.company_id, { employeeId: Number(req.query.employee_id) || null }), kinds: DUE_KINDS })));
router.get('/dues/:id', wrap(async (req, res) => {
  const d = await dueOf(req.user.company_id, req.params.id);
  if (!d) throw fail(404, 'Not found');
  res.json({ ...d, history: await historyOf(d.id) });
}));
router.post('/dues', wrap(async (req, res) => {
  const [[e]] = await pool.query("SELECT id, CONCAT(first_name, ' ', last_name) AS name FROM employees WHERE id = ? AND company_id = ? AND deleted_at IS NULL", [req.body?.employee_id, req.user.company_id]);
  if (!e) throw fail(400, 'Choose the employee');
  const d = cleanDue(req.body);
  const id = await createDue(req.user.company_id, e.id, d, { by: who(req) });
  audit(req.user, 'payroll_due_added', `${d.kind === 'advance' ? 'Advance' : 'Reimbursement'} recorded for ${e.name}: ${d.label}`); // no amount
  res.status(201).json(await dueOf(req.user.company_id, id));
}));
// the amount is fixed once a locked month took part of it; the months and the first month can still change
router.put('/dues/:id', wrap(async (req, res) => {
  const cur = await dueOf(req.user.company_id, req.params.id);
  if (!cur) throw fail(404, 'Not found');
  if (cur.status !== 'open') throw fail(409, 'This one is closed');
  const d = cleanDue(req.body, cur);
  if (d.total !== cur.total && cur.settled > 0) throw fail(409, 'A locked month already took part of it, so the amount stays. Close it and record a new one instead.');
  if (d.total < cur.planned) throw fail(409, 'A month being prepared already takes more than that. Work that month out again first.');
  await pool.query('UPDATE payroll_dues SET label = ?, total = ?, months = ?, start_period = ?, note = ? WHERE id = ?', [d.label, d.total, d.months, d.start_period, d.note, cur.id]);
  audit(req.user, 'payroll_due_changed', `${cur.kind === 'advance' ? 'Advance' : 'Reimbursement'} of ${cur.employee} changed: ${d.label}`);
  res.json(await dueOf(req.user.company_id, cur.id));
}));
// stop it: nothing more is taken or paid. What locked months already did stays on record.
router.post('/dues/:id/close', wrap(async (req, res) => {
  const cur = await dueOf(req.user.company_id, req.params.id);
  if (!cur) throw fail(404, 'Not found');
  if (cur.status !== 'open') throw fail(409, 'This one is already closed');
  const [[waiting]] = await pool.query("SELECT r.period FROM payroll_due_lines x JOIN payroll_runs r ON r.id = x.run_id WHERE x.due_id = ? AND r.status = 'pending' LIMIT 1", [cur.id]);
  if (waiting) throw fail(409, `The payroll of ${waiting.period} is waiting for approval and counts on it. Take that payroll back first.`);
  await pool.query("UPDATE payroll_dues SET status = 'cancelled', closed_by_name = ?, closed_at = NOW() WHERE id = ?", [who(req), cur.id]);
  // a month still being prepared lets go of it the next time it is worked out; its rows go now
  await pool.query("DELETE x FROM payroll_due_lines x JOIN payroll_runs r ON r.id = x.run_id WHERE x.due_id = ? AND r.status <> 'approved'", [cur.id]);
  audit(req.user, 'payroll_due_closed', `${cur.kind === 'advance' ? 'Advance' : 'Reimbursement'} of ${cur.employee} closed: ${cur.label}`);
  res.json(await dueOf(req.user.company_id, cur.id));
}));

// ---- reports over approved months
const span = (req) => {
  const ok = (v) => (/^\d{4}-(0[1-9]|1[0-2])$/.test(String(v || '')) ? String(v) : null);
  const year = new Date().getFullYear();
  const from = ok(req.query.from) || `${year}-01`, to = ok(req.query.to) || `${year}-12`;
  if (from > to) throw fail(400, 'The first month is after the last');
  return [from, to];
};
router.get('/reports', wrap(async (req, res) => {
  const r = await report(req.user.company_id, ...span(req));
  res.json({ ...r, lines: undefined });
}));
router.get('/reports/export', wrap(async (req, res) => {
  const [from, to] = span(req);
  const [[company]] = await pool.query('SELECT name FROM companies WHERE id = ?', [req.user.company_id]);
  const wb = reportWorkbook(company || {}, await report(req.user.company_id, from, to));
  audit(req.user, 'payroll_report_exported', `Payroll report ${from} to ${to} exported`);
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="payroll-report-${from}-to-${to}.xlsx"`);
  res.send(Buffer.from(await wb.xlsx.writeBuffer()));
}));

// ---- pay components
router.get('/components', wrap(async (req, res) => res.json({ components: await components(req.user.company_id), kinds: KINDS })));
const unique = async (companyId, name, exceptId = 0) => {
  const [[dup]] = await pool.query('SELECT id FROM pay_components WHERE company_id = ? AND name = ? AND id <> ?', [companyId, name, exceptId]);
  if (dup) throw fail(409, `"${name}" already exists`);
};
router.post('/components', wrap(async (req, res) => {
  await components(req.user.company_id); // the starting list first, so a new one never stands in for it
  const c = cleanComponent(req.body);
  await unique(req.user.company_id, c.name);
  const [r] = await pool.query('INSERT INTO pay_components (company_id, name, kind, transport, active) VALUES (?, ?, ?, ?, ?)', [req.user.company_id, c.name, c.kind, c.transport, c.active]);
  audit(req.user, 'pay_component_added', `Pay component "${c.name}" (${c.kind}) added`);
  res.status(201).json({ id: r.insertId, ...c });
}));
router.put('/components/:id', wrap(async (req, res) => {
  const cur = (await components(req.user.company_id)).find((x) => x.id === Number(req.params.id));
  if (!cur) throw fail(404, 'Pay component not found');
  const c = cleanComponent(req.body, cur);
  // what it is decides how it is taxed: once it is on someone's pay, add a new component instead of changing this one
  if (c.kind !== cur.kind || c.transport !== cur.transport) {
    const [[used]] = await pool.query("SELECT COUNT(*) AS n FROM employee_pay WHERE company_id = ? AND JSON_CONTAINS(items, JSON_OBJECT('component_id', ?))", [req.user.company_id, cur.id]);
    if (used.n) throw fail(409, `"${cur.name}" is already on the pay of ${used.n === 1 ? 'an employee' : 'employees'}. Its name can change; to change what it is, switch it off and add a new one.`);
  }
  await unique(req.user.company_id, c.name, cur.id);
  await pool.query('UPDATE pay_components SET name = ?, kind = ?, transport = ?, active = ? WHERE id = ?', [c.name, c.kind, c.transport, c.active, cur.id]);
  audit(req.user, 'pay_component_changed', `Pay component "${c.name}" changed`);
  res.json({ id: cur.id, ...c });
}));
router.delete('/components/:id', wrap(async (req, res) => {
  const cur = (await components(req.user.company_id)).find((x) => x.id === Number(req.params.id));
  if (!cur) throw fail(404, 'Pay component not found');
  const [[used]] = await pool.query("SELECT COUNT(*) AS n FROM employee_pay WHERE company_id = ? AND JSON_CONTAINS(items, JSON_OBJECT('component_id', ?))", [req.user.company_id, cur.id]);
  if (used.n) throw fail(409, `"${cur.name}" is on the pay of ${used.n === 1 ? 'an employee' : 'employees'}, so it stays on record. Switch it off instead.`);
  await pool.query('DELETE FROM pay_components WHERE id = ?', [cur.id]);
  audit(req.user, 'pay_component_removed', `Pay component "${cur.name}" removed`);
  res.json({ ok: true });
}));

// ---- what a pay comes to, before it is saved (the form shows it as it is filled in)
router.post('/preview', wrap(async (req, res) => {
  const on = day(req.body?.effective_from) || today();
  const pay = await cleanPay(req.user.company_id, { ...req.body, effective_from: on });
  const sets = await ruleSets(req.user.company_id);
  // a month of pay also shows the advances taken back and the reimbursements paid with it
  const extra = (Array.isArray(req.body?.extra) ? req.body.extra.slice(0, 40) : []).filter((x) => ['deduction', 'reimbursement'].includes(x?.kind))
    .map((x) => ({ name: String(x.name || '').slice(0, 80), kind: x.kind, amount: money(x.amount, 'An amount') }));
  res.json({ calc: compute({ ...pay, items: [...pay.items, ...extra] }, setOn(sets, on).rules), rules_from: setOn(sets, on).effective_from });
}));

// ---- the pay of one employee
async function employee(req) {
  const [[e]] = await pool.query("SELECT id, CONCAT(first_name, ' ', last_name) AS name, status FROM employees WHERE id = ? AND company_id = ? AND deleted_at IS NULL", [req.params.id, req.user.company_id]);
  if (!e) throw fail(404, 'Employee not found');
  return e;
}
async function payOf(req, e) {
  const rows = await payRows(req.user.company_id, [e.id]);
  const sets = await ruleSets(req.user.company_id);
  const on = today();
  const current = payOn(rows, on);
  return {
    employee: e, today: on, components: await components(req.user.company_id),
    current: current ? { ...current, calc: calc(current, sets, on), rules_from: setOn(sets, on).effective_from } : null,
    // what each row came to under the rules of its own start date
    history: rows.map((p) => ({ ...p, in_force: p.id === current?.id, upcoming: p.effective_from > on, gross: calc(p, sets, p.effective_from).gross, net_pay: calc(p, sets, p.effective_from).net_pay })),
  };
}
router.get('/employees/:id', wrap(async (req, res) => res.json(await payOf(req, await employee(req)))));
// saving for a date that already has a row corrects that row; a new date starts a new period
router.put('/employees/:id', wrap(async (req, res) => {
  const e = await employee(req);
  const p = await cleanPay(req.user.company_id, req.body);
  await pool.query('INSERT INTO employee_pay (company_id, employee_id, effective_from, base_salary, items, note, saved_by, saved_by_name) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE base_salary = VALUES(base_salary), items = VALUES(items), note = VALUES(note), saved_by = VALUES(saved_by), saved_by_name = VALUES(saved_by_name), updated_at = NOW()',
    [req.user.company_id, e.id, p.effective_from, p.base_salary, JSON.stringify(p.items), p.note, req.user.id, who(req)]);
  // the amounts stay out of the audit log: it is read by people who do not see pay
  audit(req.user, 'employee_pay_saved', `Pay of ${e.name} saved, applying from ${p.effective_from}`);
  res.json(await payOf(req, e));
}));
router.delete('/employees/:id/pay/:payId', wrap(async (req, res) => {
  const e = await employee(req);
  const [[p]] = await pool.query("SELECT id, DATE_FORMAT(effective_from, '%Y-%m-%d') AS effective_from FROM employee_pay WHERE id = ? AND employee_id = ? AND company_id = ?", [req.params.payId, e.id, req.user.company_id]);
  if (!p) throw fail(404, 'That pay record was not found');
  await pool.query('DELETE FROM employee_pay WHERE id = ?', [p.id]);
  audit(req.user, 'employee_pay_removed', `Pay of ${e.name} applying from ${p.effective_from} removed`);
  res.json(await payOf(req, e));
}));

export default router;
