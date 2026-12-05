// Payroll, step 3: advances and reimbursements. Money that payroll settles
// for an employee outside their regular pay:
//   advance        given to the employee, taken back from the net pay by equal monthly instalments
//   reimbursement  owed to the employee, paid with the salary of the next month, not taxed
// One is created when a request of a type marked for payroll is settled, or by
// hand. A month of pay takes its share when it is prepared; what a month took is
// kept per run, so the balance always reads from what payroll really did.
import { pool } from '../db.js';
import { str, json, payrollEnabled } from '../people/core.js';
import { money } from './engine.js';

const fail = (status, message) => Object.assign(new Error(message), { status });
export const DUE_KINDS = ['advance', 'reimbursement'];
export const PAYROLL_KINDS = ['none', ...DUE_KINDS];
const periodOf = (v) => (/^\d{4}-(0[1-9]|1[0-2])$/.test(String(v || '')) ? String(v) : null);
const thisMonth = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };

const DUE = `SELECT d.id, d.company_id, d.employee_id, d.kind, d.label, d.total, d.months, d.start_period, d.status, d.request_id, d.note, d.created_by_name, d.closed_by_name, d.closed_at, d.created_at,
  CONCAT(e.first_name, ' ', e.last_name) AS employee, e.employee_no,
  COALESCE((SELECT SUM(x.amount) FROM payroll_due_lines x JOIN payroll_runs r ON r.id = x.run_id WHERE x.due_id = d.id AND r.status = 'approved'), 0) AS settled,
  COALESCE((SELECT SUM(x.amount) FROM payroll_due_lines x JOIN payroll_runs r ON r.id = x.run_id WHERE x.due_id = d.id AND r.status <> 'approved'), 0) AS planned
  FROM payroll_dues d JOIN employees e ON e.id = d.employee_id`;
const shape = (d) => {
  const total = Number(d.total), settled = Number(d.settled), planned = Number(d.planned);
  return { ...d, total, settled, planned, balance: Math.max(0, total - settled), instalment: instalmentOf({ kind: d.kind, total, months: d.months }) };
};
// what one month takes: an advance by equal parts (rounded up to a franc), a reimbursement all at once
export function instalmentOf(d) { return d.kind === 'advance' ? Math.ceil(Number(d.total) / Math.max(1, d.months)) : Number(d.total); }

export async function listDues(companyId, { employeeId = null } = {}) {
  const [rows] = await pool.query(`${DUE} WHERE d.company_id = ?${employeeId ? ' AND d.employee_id = ?' : ''} ORDER BY FIELD(d.status, 'open', 'done', 'cancelled'), d.created_at DESC, d.id DESC LIMIT 2000`, employeeId ? [companyId, employeeId] : [companyId]);
  return rows.map(shape);
}
export async function dueOf(companyId, id) {
  const [[d]] = await pool.query(`${DUE} WHERE d.company_id = ? AND d.id = ?`, [companyId, id]);
  return d ? shape(d) : null;
}
// the months that took something from it, the latest first
export async function historyOf(dueId) {
  const [rows] = await pool.query('SELECT r.id AS run_id, r.period, r.status, x.amount FROM payroll_due_lines x JOIN payroll_runs r ON r.id = x.run_id WHERE x.due_id = ? ORDER BY r.period DESC', [dueId]);
  return rows.map((r) => ({ ...r, amount: Number(r.amount) }));
}

export function cleanDue(body, cur = null) {
  const kind = cur ? cur.kind : body?.kind;
  if (!DUE_KINDS.includes(kind)) throw fail(400, 'Choose an advance or a reimbursement');
  const total = body?.total === undefined && cur ? cur.total : money(body?.total, 'The amount');
  if (!(total > 0)) throw fail(400, 'Enter the amount');
  const months = kind === 'advance' ? Number(body?.months ?? cur?.months ?? 1) : 1;
  if (!Number.isInteger(months) || months < 1 || months > 120) throw fail(400, 'The number of months is a whole number from 1 to 120');
  const start = body?.start_period === undefined && cur ? cur.start_period : periodOf(body?.start_period) || (body?.start_period ? null : thisMonth());
  if (!start) throw fail(400, 'The first month is not a month');
  const label = str(body?.label ?? cur?.label, 80) || (kind === 'advance' ? 'Salary advance' : 'Reimbursement');
  return { kind, label, total, months, start_period: start, note: body?.note === undefined && cur ? cur.note : str(body?.note, 300) || null };
}
export async function createDue(companyId, employeeId, d, { requestId = null, by = null } = {}) {
  const [r] = await pool.query('INSERT IGNORE INTO payroll_dues (company_id, employee_id, kind, label, total, months, start_period, request_id, note, created_by_name) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [companyId, employeeId, d.kind, d.label, d.total, d.months, d.start_period, requestId, d.note, by]);
  return r.insertId || null;
}

// ---- from Requests
// A request is settled when the money is known to move: an advance once it was really given (issued, when the
// type has that last step), a reimbursement as soon as it is approved.
export async function onRequestSettled(r) {
  try {
    if (!r?.type_id || !(Number(r.amount) > 0) || !(await payrollEnabled(r.company_id))) return;
    const [[t]] = await pool.query('SELECT payroll_kind, fulfil FROM request_types WHERE id = ?', [r.type_id]);
    if (!t || !DUE_KINDS.includes(t.payroll_kind)) return;
    if (t.payroll_kind === 'advance' && r.status === 'approved' && r.needs_fulfil) return; // not given yet
    if (t.payroll_kind === 'reimbursement' && r.status === 'issued') {
      // paid by hand before payroll got to it: payroll must not pay it a second time
      await pool.query("UPDATE payroll_dues d SET d.status = 'cancelled', d.closed_by_name = ?, d.closed_at = NOW() WHERE d.request_id = ? AND d.status = 'open' AND NOT EXISTS (SELECT 1 FROM payroll_due_lines x JOIN payroll_runs pr ON pr.id = x.run_id WHERE x.due_id = d.id AND pr.status IN ('approved', 'pending'))", [r.fulfilled_by_name || 'Requests', r.id]);
      await pool.query("DELETE x FROM payroll_due_lines x JOIN payroll_dues d ON d.id = x.due_id WHERE d.request_id = ? AND d.status = 'cancelled'", [r.id]);
      return;
    }
    // the months to pay back: the whole number the person filled in, when the type asks for one
    const n = json(r.field_values);
    const months = t.payroll_kind === 'advance' ? Number((Array.isArray(n) ? n : []).find((v) => v.type === 'number' && /month|mois/i.test(v.label))?.value) : 1;
    await createDue(r.company_id, r.employee_id, { kind: t.payroll_kind, label: str(r.type, 80), total: Number(r.amount), months: Number.isInteger(months) && months >= 1 && months <= 120 ? months : 1, start_period: thisMonth(), note: str(r.title, 300) || null },
      { requestId: r.id, by: r.fulfilled_by_name || r.decided_by_name || null });
  } catch (e) { console.error('payroll link of a request failed:', e.message); } // the request itself is settled either way
}
// A request cancelled after approval: what payroll has not touched yet is dropped
export async function onRequestCancelled(r) {
  try {
    const [[d]] = await pool.query('SELECT id FROM payroll_dues WHERE request_id = ? AND status = ?', [r.id, 'open']);
    if (!d) return;
    const [[{ n }]] = await pool.query("SELECT COUNT(*) AS n FROM payroll_due_lines x JOIN payroll_runs pr ON pr.id = x.run_id WHERE x.due_id = ? AND pr.status IN ('approved', 'pending')", [d.id]);
    if (n) return; // payroll already took part of it, or is about to: it stays, and is closed by hand if need be
    await pool.query("UPDATE payroll_dues SET status = 'cancelled', closed_by_name = ?, closed_at = NOW() WHERE id = ?", [r.decided_by_name || 'Requests', d.id]);
    await pool.query('DELETE FROM payroll_due_lines WHERE due_id = ?', [d.id]);
  } catch (e) { console.error('payroll link of a cancelled request failed:', e.message); }
}

// ---- in a month of pay
// What the run of `period` would take for each employee: open dues that have started, each with what is
// left after every other month. Returns Map(employee_id -> [{ due_id, kind, label, amount, left }]).
export async function plannedFor(companyId, runId, period) {
  const [rows] = await pool.query(
    `SELECT d.id, d.employee_id, d.kind, d.label, d.total, d.months,
       COALESCE((SELECT SUM(x.amount) FROM payroll_due_lines x WHERE x.due_id = d.id AND x.run_id <> ?), 0) AS elsewhere
     FROM payroll_dues d WHERE d.company_id = ? AND d.status = 'open' AND d.start_period <= ? ORDER BY d.id`, [runId || 0, companyId, period]);
  const out = new Map();
  for (const d of rows) {
    const left = Math.max(0, Math.round(Number(d.total) - Number(d.elsewhere)));
    if (!left) continue;
    if (!out.has(d.employee_id)) out.set(d.employee_id, []);
    out.get(d.employee_id).push({ due_id: d.id, kind: d.kind, label: d.label, amount: Math.min(left, instalmentOf(d)), left });
  }
  return out;
}
// the dues of a line as the calculation reads them: an advance is a deduction, a reimbursement a reimbursement
export const asItems = (dues) => (Array.isArray(dues) ? dues : []).filter((d) => d.amount > 0).map((d) => ({ name: d.label, kind: d.kind === 'advance' ? 'deduction' : 'reimbursement', amount: d.amount }));
// Write down what a line takes this month (nothing when the person is left out of the month)
export async function syncLine(runId, line) {
  const dues = line.included ? (line.dues || []).filter((d) => d.amount > 0) : [];
  const keep = dues.map((d) => d.due_id);
  const all = (line.dues || []).map((d) => d.due_id);
  if (all.length) await pool.query(`DELETE FROM payroll_due_lines WHERE run_id = ? AND due_id IN (?)${keep.length ? ' AND due_id NOT IN (?)' : ''}`, keep.length ? [runId, all, keep] : [runId, all]);
  for (const d of dues) await pool.query('INSERT INTO payroll_due_lines (due_id, run_id, amount) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE amount = VALUES(amount)', [d.due_id, runId, d.amount]);
}
// what the form of a line sends for this month: an amount per due, never more than what is left
export function cleanLineDues(current, given) {
  const src = Array.isArray(given) ? given : [];
  return (current || []).map((d) => {
    const g = src.find((x) => Number(x?.due_id) === d.due_id);
    if (!g) return d;
    const amount = Math.round(money(g.amount, d.label));
    if (amount > d.left) throw fail(400, `${d.label}: only ${d.left.toLocaleString('en-US')} is left`);
    return { ...d, amount };
  });
}
// A month was locked: whatever is now fully settled is closed
export async function closeSettled(companyId) {
  await pool.query(
    `UPDATE payroll_dues d SET d.status = 'done', d.closed_at = NOW()
     WHERE d.company_id = ? AND d.status = 'open' AND d.total <= (SELECT COALESCE(SUM(x.amount), 0) FROM payroll_due_lines x JOIN payroll_runs r ON r.id = x.run_id WHERE x.due_id = d.id AND r.status = 'approved')`, [companyId]);
}
