// Payroll, step 2: a month of pay. A run is prepared (draft), sent to the
// approvers (pending) and locked (approved). The rules it was worked out under
// and what each person was paid are copied into it, so nothing done later to
// the rules, the pay of an employee or their record changes a month already paid.
import { pool } from '../db.js';
import { normalizePerms } from '../auth.js';
import { json } from '../people/core.js';
import { compute, cleanRules, CONTRIBUTIONS } from './engine.js';
import { ruleSets, setOn, payRows, payOn } from './store.js';
import { plannedFor, asItems, syncLine } from './dues.js';

const fail = (status, message) => Object.assign(new Error(message), { status });
// the people a run pays unless told otherwise: on record as active, or not signed in yet
export const PAYABLE = ['active', 'inactive'];

// ---- a month
export const periodOf = (v) => (/^\d{4}-(0[1-9]|1[0-2])$/.test(String(v || '')) ? String(v) : null);
export const firstDay = (p) => `${p}-01`;
export const lastDay = (p) => { const [y, m] = p.split('-').map(Number); return `${p}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`; };

// ---- who may approve: the people who can open Payroll at all
export async function payrollUsers(companyId) {
  const [rows] = await pool.query("SELECT id, name, email, role, permissions FROM users WHERE company_id = ? AND deleted_at IS NULL AND is_active = 1 AND role IN ('admin','assessor') ORDER BY name, id", [companyId]);
  return rows.filter((u) => u.role === 'admin' || normalizePerms(u.permissions).manage_payroll === true).map((u) => ({ id: u.id, name: u.name || u.email, email: u.email, role: u.role }));
}
// The approvers of the organisation, in order. Someone who lost access to Payroll drops out of the list.
export async function approvers(companyId) {
  const [[c]] = await pool.query('SELECT payroll_approvers FROM companies WHERE id = ?', [companyId]);
  let ids = c?.payroll_approvers;
  if (typeof ids === 'string') { try { ids = JSON.parse(ids); } catch { ids = []; } }
  const users = await payrollUsers(companyId);
  return (Array.isArray(ids) ? ids : []).map((id) => users.find((u) => u.id === Number(id))).filter(Boolean);
}

// ---- the lines
// Everyone on record with the pay in force on the last day of the month (null when they have none)
async function sources(companyId, period) {
  const [people] = await pool.query(
    `SELECT e.id, e.employee_no, CONCAT(e.first_name, ' ', e.last_name) AS name, e.job_title, e.status, e.personal, e.payment, d.name AS department
     FROM employees e LEFT JOIN departments d ON d.id = e.department_id WHERE e.company_id = ? AND e.deleted_at IS NULL ORDER BY e.first_name, e.last_name LIMIT 5000`, [companyId]);
  const byEmployee = new Map();
  for (const p of await payRows(companyId)) { if (!byEmployee.has(p.employee_id)) byEmployee.set(p.employee_id, []); byEmployee.get(p.employee_id).push(p); }
  const end = lastDay(period);
  return people.map((e) => ({ e, pay: payOn(byEmployee.get(e.id) || [], end) }));
}
// who they were that month, as the payslip needs it
const person = (e) => {
  const personal = json(e.personal), payment = json(e.payment);
  return { employee_no: e.employee_no || null, name: e.name, job_title: e.job_title || null, department: e.department || null,
    info: { status: e.status, rssb_number: personal.rssb_number || null, payment_method: payment.payment_method || null, bank_name: payment.bank_name || null, account_name: payment.account_name || null, account_number: payment.account_number || null, mobile_money_number: payment.mobile_money_number || null } };
};
const SHAPE = "SELECT l.id, l.run_id, l.employee_id, l.employee_no, l.name, l.job_title, l.department, l.info, l.base_salary, l.items, l.dues, l.calc, l.included, l.adjusted, l.note FROM payroll_run_lines l";
const list = (v) => { const a = json(v); return Array.isArray(a) ? a : []; };
const shapeLine = (l) => ({ ...l, info: json(l.info), base_salary: Number(l.base_salary), items: list(l.items), dues: list(l.dues), calc: json(l.calc), included: !!l.included, adjusted: !!l.adjusted });
// what a line comes to: the pay of the month, plus the advances taken back and the reimbursements paid with it
const calcOf = (pay, dues, rules) => compute({ base_salary: pay.base_salary, items: [...pay.items, ...asItems(dues)] }, rules);
export async function linesOf(runId) {
  const [rows] = await pool.query(`${SHAPE} WHERE l.run_id = ? ORDER BY l.name, l.id`, [runId]);
  return rows.map(shapeLine);
}
export async function lineOf(runId, lineId) {
  const [[l]] = await pool.query(`${SHAPE} WHERE l.run_id = ? AND l.id = ?`, [runId, lineId]);
  return l ? shapeLine(l) : null;
}

// The totals of a run: the people it pays. Kept on the run so the list of runs reads without the lines.
export function totalsOf(lines) {
  const paid = lines.filter((l) => l.included);
  const sum = (f) => paid.reduce((a, l) => a + (f(l.calc) || 0), 0);
  const contributions = {};
  for (const key of CONTRIBUTIONS) {
    const of = (c, side) => c.contributions?.find((x) => x.key === key)?.[side] || 0;
    const employee = sum((c) => of(c, 'employee')), employer = sum((c) => of(c, 'employer'));
    if (employee || employer) contributions[key] = { employee, employer };
  }
  return { people: paid.length, left_out: lines.length - paid.length, negative: paid.filter((l) => l.calc.negative).length,
    basic: sum((c) => c.basic), gross: sum((c) => c.gross), paye: sum((c) => c.paye), employee_contributions: sum((c) => c.employee_contributions), employer_contributions: sum((c) => c.employer_contributions),
    statutory: sum((c) => c.total_statutory), deductions: sum((c) => c.total_deductions), reimbursements: sum((c) => c.total_reimbursements), net_pay: sum((c) => c.net_pay), employer_cost: sum((c) => c.employer_cost), contributions };
}
export async function retotal(runId) {
  const totals = totalsOf(await linesOf(runId));
  await pool.query('UPDATE payroll_runs SET totals = ?, updated_at = NOW() WHERE id = ?', [JSON.stringify(totals), runId]);
  return totals;
}

// ---- runs
const RUN = `SELECT r.id, r.company_id, r.period, r.status, DATE_FORMAT(r.pay_date, '%Y-%m-%d') AS pay_date, DATE_FORMAT(r.rules_from, '%Y-%m-%d') AS rules_from, r.rules, r.approvers, r.step, r.totals,
  r.created_by, r.created_by_name, r.submitted_by, r.submitted_by_name, r.submitted_at, r.approved_at, r.declined_by_name, r.declined_reason, r.declined_at, r.created_at FROM payroll_runs r`;
const shapeRun = (r) => {
  const list = json(r.approvers);
  return { ...r, rules: cleanRules(json(r.rules)), approvers: Array.isArray(list) ? list : [], totals: json(r.totals) };
};
export async function listRuns(companyId) {
  const [rows] = await pool.query(`${RUN} WHERE r.company_id = ? ORDER BY r.period DESC LIMIT 240`, [companyId]);
  return rows.map(shapeRun).map((r) => ({ ...r, rules: undefined })); // the list does not carry the rules
}
export async function loadRun(companyId, id) {
  const [[r]] = await pool.query(`${RUN} WHERE r.id = ? AND r.company_id = ?`, [id, companyId]);
  return r ? shapeRun(r) : null;
}

const insertLine = async (run, e, pay, included, dues = []) => {
  const p = person(e);
  const calc = calcOf(pay, dues, run.rules);
  await pool.query('INSERT INTO payroll_run_lines (run_id, company_id, employee_id, employee_no, name, job_title, department, info, base_salary, items, dues, calc, net_pay, included) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [run.id, run.company_id, e.id, p.employee_no, p.name, p.job_title, p.department, JSON.stringify(p.info), pay.base_salary, JSON.stringify(pay.items), JSON.stringify(dues), JSON.stringify(calc), calc.net_pay, included ? 1 : 0]);
  await syncLine(run.id, { included, dues });
};

// Start the month: everyone who has a pay on its last day, under the rules in force on its first.
// People who left (suspended, terminated...) are listed but left out until someone includes them.
export async function createRun(user, period, payDate) {
  const companyId = user.company_id;
  const src = (await sources(companyId, period)).filter((s) => s.pay);
  if (!src.length) throw fail(400, 'Nobody has a pay for that month yet. Set the pay of your employees first.');
  const set = setOn(await ruleSets(companyId), firstDay(period));
  let id;
  try {
    [{ insertId: id }] = await pool.query('INSERT INTO payroll_runs (company_id, period, pay_date, rules_from, rules, created_by, created_by_name) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [companyId, period, payDate, set.effective_from, JSON.stringify(set.rules), user.id, user.name || user.email || null]);
  } catch (e) {
    if (e.code === 'ER_DUP_ENTRY') throw fail(409, 'That month already has a payroll');
    throw e;
  }
  const run = { id, company_id: companyId, rules: set.rules };
  const planned = await plannedFor(companyId, id, period);
  for (const { e, pay } of src) await insertLine(run, e, pay, PAYABLE.includes(e.status), planned.get(e.id) || []);
  await retotal(id);
  return id;
}

// Work a draft out again from today's records: new people, changed pay, changed rules, changed bank details.
// A line someone adjusted for this month keeps its amounts; only who the person is and the rules are refreshed.
export async function refreshRun(run) {
  const set = setOn(await ruleSets(run.company_id), firstDay(run.period));
  await pool.query('UPDATE payroll_runs SET rules_from = ?, rules = ? WHERE id = ?', [set.effective_from, JSON.stringify(set.rules), run.id]);
  const fresh = { ...run, rules: set.rules };
  const have = new Map((await linesOf(run.id)).map((l) => [l.employee_id, l]));
  const planned = await plannedFor(run.company_id, run.id, run.period);
  for (const { e, pay } of await sources(run.company_id, run.period)) {
    const cur = have.get(e.id);
    if (!pay) continue; // their line, if any, goes below
    have.delete(e.id);
    const plan = planned.get(e.id) || [];
    if (!cur) { await insertLine(fresh, e, pay, PAYABLE.includes(e.status), plan); continue; }
    const p = person(e);
    const use = cur.adjusted ? { base_salary: cur.base_salary, items: cur.items } : pay;
    // an adjusted line keeps the amount chosen for each advance or refund, within what is still left of it
    const dues = cur.adjusted ? plan.map((d) => { const was = cur.dues.find((x) => x.due_id === d.due_id); return was ? { ...d, amount: Math.min(was.amount, d.left) } : d; }) : plan;
    const calc = calcOf(use, dues, set.rules);
    await pool.query('UPDATE payroll_run_lines SET employee_no = ?, name = ?, job_title = ?, department = ?, info = ?, base_salary = ?, items = ?, dues = ?, calc = ?, net_pay = ? WHERE id = ?',
      [p.employee_no, p.name, p.job_title, p.department, JSON.stringify(p.info), use.base_salary, JSON.stringify(use.items), JSON.stringify(dues), JSON.stringify(calc), calc.net_pay, cur.id]);
    await syncLine(run.id, { included: false, dues: cur.dues }); // drop what the line took before
    await syncLine(run.id, { included: cur.included, dues });
  }
  // whoever is left has no pay for the month any more, or is no longer on record
  for (const l of have.values()) await syncLine(run.id, { included: false, dues: l.dues });
  if (have.size) await pool.query('DELETE FROM payroll_run_lines WHERE id IN (?)', [[...have.values()].map((l) => l.id)]);
  await retotal(run.id);
}

// The pay an employee has on record for the month of a run (what a line goes back to when its adjustment is undone)
export async function recordedPay(run, employeeId) {
  return payOn(await payRows(run.company_id, [employeeId]), lastDay(run.period));
}
export async function saveLine(run, line, { pay, dues, adjusted, included, note }) {
  const use = pay || { base_salary: line.base_salary, items: line.items };
  const due = dues || line.dues;
  const calc = calcOf(use, due, run.rules);
  await pool.query('UPDATE payroll_run_lines SET base_salary = ?, items = ?, dues = ?, calc = ?, net_pay = ?, adjusted = ?, included = ?, note = ? WHERE id = ?',
    [use.base_salary, JSON.stringify(use.items), JSON.stringify(due), JSON.stringify(calc), calc.net_pay, adjusted ? 1 : 0, included ? 1 : 0, note || null, line.id]);
  await syncLine(run.id, { included: false, dues: line.dues });
  await syncLine(run.id, { included, dues: due });
  await retotal(run.id);
}
// what the month would take from this person's advances and refunds if nobody adjusted it
export async function plannedDues(run, employeeId) {
  return (await plannedFor(run.company_id, run.id, run.period)).get(employeeId) || [];
}

// The people a draft does not cover: payable, but with no pay for the month
export async function missingFor(run) {
  return (await sources(run.company_id, run.period)).filter((s) => !s.pay && PAYABLE.includes(s.e.status)).map((s) => ({ id: s.e.id, name: s.e.name, employee_no: s.e.employee_no }));
}
