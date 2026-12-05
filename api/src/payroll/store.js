// Payroll: what is kept in the database. The statutory rules of an organisation
// (dated), its pay components, and the pay of each employee (dated, so the
// earlier rows are the history of their pay).
import { pool, localDay } from '../db.js';
import { permsFor } from '../auth.js';
import { payrollEnabled, str, day, json } from '../people/core.js';
import { cleanRules, compute, money, DEFAULT_RULES, DEFAULT_EFFECTIVE, KINDS } from './engine.js';

const fail = (status, message) => Object.assign(new Error(message), { status });
export const today = () => localDay();

// Pay is more private than the rest of People: administrators, and the assessors
// who were given "Manage payroll". Managing employees does not open it.
export async function canPayroll(user) {
  if (!user?.company_id || !(await payrollEnabled(user.company_id))) return false;
  if (user.role === 'admin') return true;
  if (user.role !== 'assessor') return false;
  const [[u]] = await pool.query('SELECT permissions FROM users WHERE id = ?', [user.id]);
  return permsFor({ ...user, permissions: u?.permissions }).manage_payroll === true;
}

// ---- rules
// The rule sets of an organisation, oldest first. Until it saves its own, the built-in
// set applies; it also stays as the first set when the organisation's own start later.
export async function ruleSets(companyId) {
  const [rows] = await pool.query("SELECT DATE_FORMAT(effective_from, '%Y-%m-%d') AS effective_from, rules, saved_by_name, COALESCE(updated_at, created_at) AS saved_at FROM payroll_rules WHERE company_id = ? ORDER BY effective_from", [companyId]);
  const sets = rows.map((r) => ({ effective_from: r.effective_from, rules: cleanRules(json(r.rules)), saved_by_name: r.saved_by_name, saved_at: r.saved_at, built_in: false }));
  if (!sets.length || sets[0].effective_from > DEFAULT_EFFECTIVE) sets.unshift({ effective_from: DEFAULT_EFFECTIVE, rules: cleanRules(DEFAULT_RULES), saved_by_name: null, saved_at: null, built_in: true });
  return sets;
}
// The set in force on a day: the latest that started on or before it (the oldest one for a day before them all)
export const setOn = (sets, on) => [...sets].reverse().find((s) => s.effective_from <= on) || sets[0];

// ---- components
const SEED = [['Transport allowance', 'allowance', 1], ['Housing allowance', 'allowance', 0], ['Communication allowance', 'allowance', 0], ['Salary advance', 'deduction', 0], ['Loan repayment', 'deduction', 0], ['Expense reimbursement', 'reimbursement', 0]];
export async function components(companyId) {
  const [[c]] = await pool.query('SELECT pay_components_seeded FROM companies WHERE id = ?', [companyId]);
  if (c && !c.pay_components_seeded) {
    // the flag first, and only the request that set it adds the starting list
    const [r] = await pool.query('UPDATE companies SET pay_components_seeded = 1 WHERE id = ? AND pay_components_seeded = 0', [companyId]);
    if (r.affectedRows) for (const [name, kind, transport] of SEED) await pool.query('INSERT IGNORE INTO pay_components (company_id, name, kind, transport) VALUES (?, ?, ?, ?)', [companyId, name, kind, transport]);
  }
  const [rows] = await pool.query("SELECT id, name, kind, transport, active FROM pay_components WHERE company_id = ? ORDER BY FIELD(kind, 'allowance', 'deduction', 'reimbursement'), name", [companyId]);
  return rows.map((r) => ({ ...r, transport: !!r.transport, active: !!r.active }));
}
export function cleanComponent(body, cur = {}) {
  const name = body?.name === undefined ? cur.name : str(body.name, 80);
  if (!name || name.length < 2) throw fail(400, 'Give it a name');
  const kind = body?.kind === undefined ? cur.kind || 'allowance' : body.kind;
  if (!KINDS.includes(kind)) throw fail(400, 'Choose allowance, deduction or reimbursement');
  // only an allowance can be the transport allowance
  const transport = kind === 'allowance' && (body?.transport === undefined ? !!cur.transport : body.transport === true);
  const active = body?.active === undefined ? cur.active !== false : body.active === true;
  return { name, kind, transport, active };
}

// ---- the pay of employees
const PAY = "SELECT p.id, p.employee_id, DATE_FORMAT(p.effective_from, '%Y-%m-%d') AS effective_from, p.base_salary, p.items, p.note, p.saved_by_name, COALESCE(p.updated_at, p.created_at) AS saved_at FROM employee_pay p";
const shapePay = (p) => ({ id: p.id, employee_id: p.employee_id, effective_from: p.effective_from, base_salary: Number(p.base_salary), items: Array.isArray(json(p.items)) ? json(p.items) : [], note: p.note, saved_by_name: p.saved_by_name, saved_at: p.saved_at });
// every pay row of the organisation (or of the given employees), newest first per employee
export async function payRows(companyId, employeeIds) {
  if (employeeIds && !employeeIds.length) return [];
  const [rows] = await pool.query(`${PAY} WHERE p.company_id = ?${employeeIds ? ' AND p.employee_id IN (?)' : ''} ORDER BY p.employee_id, p.effective_from DESC`, employeeIds ? [companyId, employeeIds] : [companyId]);
  return rows.map(shapePay);
}
// from rows newest first: the one in force on a day
export const payOn = (rows, on) => rows.find((p) => p.effective_from <= on) || null;

// What a form sends: a date, a basic salary, and an amount per component of the organisation
export async function cleanPay(companyId, body) {
  const from = day(body?.effective_from);
  if (!from) throw fail(400, 'Say from which date this pay applies');
  if (from < '2000-01-01' || from > '2100-01-01') throw fail(400, 'The date is not a sensible one');
  const base = money(body?.base_salary, 'The basic salary');
  const list = await components(companyId);
  const items = [], seen = new Set();
  for (const it of Array.isArray(body?.items) ? body.items.slice(0, 60) : []) {
    const amount = money(it?.amount, 'An amount');
    if (!amount) continue;
    const c = list.find((x) => x.id === Number(it?.component_id));
    if (!c) throw fail(400, 'One of these pay components does not exist in your organisation');
    if (seen.has(c.id)) throw fail(400, `"${c.name}" appears twice`);
    seen.add(c.id);
    items.push({ component_id: c.id, name: c.name, kind: c.kind, transport: c.transport, amount });
  }
  if (!base && !items.some((i) => i.kind === 'allowance')) throw fail(400, 'Enter a basic salary or at least one allowance');
  return { effective_from: from, base_salary: base, items, note: str(body?.note, 300) || null };
}

export const calc = (pay, sets, on) => compute(pay, setOn(sets, on).rules);

// The people who can be paid: everyone still on record, with the pay in force today and what it comes to
export async function overview(companyId, on = today()) {
  const [people] = await pool.query(
    `SELECT e.id, e.employee_no, CONCAT(e.first_name, ' ', e.last_name) AS name, e.job_title, e.status, d.name AS department
     FROM employees e LEFT JOIN departments d ON d.id = e.department_id WHERE e.company_id = ? AND e.deleted_at IS NULL ORDER BY e.first_name, e.last_name LIMIT 5000`, [companyId]);
  const rows = await payRows(companyId);
  const sets = await ruleSets(companyId);
  const byEmployee = new Map();
  for (const p of rows) { if (!byEmployee.has(p.employee_id)) byEmployee.set(p.employee_id, []); byEmployee.get(p.employee_id).push(p); }
  const employees = people.map((e) => {
    const list = byEmployee.get(e.id) || [];
    const pay = payOn(list, on);
    const next = [...list].reverse().find((p) => p.effective_from > on) || null;
    const c = pay ? calc(pay, sets, on) : null;
    return { ...e, pay_from: pay?.effective_from || null, next_from: next?.effective_from || null,
      basic: c?.basic ?? null, gross: c?.gross ?? null, statutory: c?.total_statutory ?? null, deductions: c?.total_deductions ?? null, reimbursements: c?.total_reimbursements ?? null,
      net_pay: c?.net_pay ?? null, employer_cost: c?.employer_cost ?? null, negative: !!c?.negative };
  });
  // the totals count the people who would be paid: on record as active or not signed in yet
  const paid = employees.filter((e) => e.gross != null && ['active', 'inactive'].includes(e.status));
  const total = (k) => paid.reduce((a, e) => a + (e[k] || 0), 0);
  return { on, rules_from: setOn(sets, on).effective_from, employees,
    totals: { people: paid.length, without_pay: employees.filter((e) => e.gross == null && ['active', 'inactive'].includes(e.status)).length, gross: total('gross'), statutory: total('statutory'), net_pay: total('net_pay'), employer_cost: total('employer_cost') } };
}
