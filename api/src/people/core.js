// People (HRIS): the employees of an organisation, or of the clients an HR firm
// manages staff for. A paid module (companies.people_enabled, superadmin).
//
// An employee is a record of its own, optionally linked to a sign-in account.
// The account keeps its candidate role underneath, so a hired candidate keeps
// their exams, interviews and documents to sign; having an employee record is
// what makes the portal say "Employee" and show My profile / My documents.
// Every employee has an employer: a client (an HR firm that outsources) or the
// organisation itself (its default client).
import { pool } from '../db.js';
import { permsFor } from '../auth.js';

export async function moduleEnabled(companyId) {
  if (!companyId) return false;
  const [[c]] = await pool.query('SELECT people_enabled FROM companies WHERE id = ?', [companyId]);
  return !!c?.people_enabled;
}
// Payroll is in development: a switch of its own on top of People, set by the superadmin
export async function payrollEnabled(companyId) {
  if (!companyId) return false;
  const [[c]] = await pool.query('SELECT people_enabled, payroll_enabled FROM companies WHERE id = ?', [companyId]);
  return !!c?.people_enabled && !!c?.payroll_enabled;
}
// Who manages employees: admins always, assessors with the granted permission
export async function canManage(user) {
  if (!user?.company_id || !(await moduleEnabled(user.company_id))) return false;
  if (user.role === 'admin') return true;
  if (user.role !== 'assessor') return false;
  const [[u]] = await pool.query('SELECT permissions FROM users WHERE id = ?', [user.id]);
  return permsFor({ ...user, permissions: u?.permissions }).manage_people === true;
}
export const hr = async (req, res, next) => {
  if (!req.user.company_id) return res.status(403).json({ error: 'Forbidden' });
  if (!(await moduleEnabled(req.user.company_id))) return res.status(403).json({ error: 'The People module is not enabled for your organisation' });
  if (!(await canManage(req.user))) return res.status(403).json({ error: 'You do not have access to People' });
  next();
};

// Active: employed and using the system. Inactive: not signed in yet (still on reports).
// The four others close the account's access.
export const STATUSES = ['active', 'inactive', 'suspended', 'terminated', 'retired', 'deceased'];
export const NO_ACCESS = new Set(['suspended', 'terminated', 'retired', 'deceased']);

// The profile, in the four sections of the employee form. Top-level fields
// (names, contact, job, department, branch, supervisor, joining date) are columns.
export const SECTIONS = {
  personal: [
    { key: 'gender', label: 'Gender', type: 'select', options: ['Female', 'Male'] },
    { key: 'marital_status', label: 'Marital status', type: 'select', options: ['Single', 'Married', 'Divorced', 'Widowed'] },
    { key: 'date_of_birth', label: 'Date of birth', type: 'date' },
    { key: 'province', label: 'Province', type: 'text' },
    { key: 'district', label: 'District', type: 'text' },
    { key: 'sector', label: 'Sector', type: 'text' },
    { key: 'cell', label: 'Cell', type: 'text' },
    { key: 'village', label: 'Village', type: 'text' },
    { key: 'address', label: 'Address', type: 'text' },
    { key: 'rssb_number', label: 'RSSB number', type: 'text' },
    { key: 'mmi_number', label: 'MMI number', type: 'text' },
    { key: 'education_level', label: 'Education level', type: 'text' },
  ],
  identification: [
    { key: 'citizenship', label: 'Citizenship', type: 'text' },
    { key: 'id_type', label: 'ID type', type: 'select', options: ['National ID', 'Passport', 'Other'] },
    { key: 'id_number', label: 'ID number', type: 'text' },
    { key: 'id_issue_date', label: 'Date of issue', type: 'date' },
    { key: 'next_of_kin', label: 'Next of kin', type: 'text' },
    { key: 'next_of_kin_relationship', label: 'Next of kin relationship', type: 'text' },
    { key: 'next_of_kin_contact', label: 'Next of kin contact', type: 'text' },
  ],
  work: [
    { key: 'work_email', label: 'Work email', type: 'text' },
    { key: 'contract_type', label: 'Contract type', type: 'select', options: ['Permanent', 'Fixed-term', 'Internship', 'Consultancy', 'Casual'] },
    { key: 'employment_type', label: 'Employment type', type: 'select', options: ['Full-time', 'Part-time'] },
    { key: 'employee_group', label: 'Group', type: 'select', options: ['Local', 'Expatriate'] },
    { key: 'probation_end_date', label: 'Probation end date', type: 'date' },
    { key: 'contract_end_date', label: 'Contract end date', type: 'date' },
    { key: 'salary', label: 'Salary', type: 'text' },
  ],
  payment: [
    { key: 'payment_method', label: 'Payment method', type: 'select', options: ['Bank transfer', 'Mobile money', 'Cash', 'Cheque'] },
    { key: 'bank_name', label: 'Bank name', type: 'text' },
    { key: 'account_name', label: 'Account name', type: 'text' },
    { key: 'account_number', label: 'Account number', type: 'text' },
    { key: 'mobile_money_number', label: 'Mobile money number', type: 'text' },
  ],
};
export const SECTION_KEYS = Object.keys(SECTIONS);
// What an employee may correct about themselves (never their job or pay)
export const SELF_SECTIONS = ['personal', 'identification', 'payment'];

export const str = (v, n = 190) => String(v ?? '').replace(/[\u0000-\u001f]+/g, ' ').trim().slice(0, n);
export const day = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) && !Number.isNaN(Date.parse(v)) ? String(v) : null);
export const json = (v) => { if (!v) return {}; if (typeof v === 'object') return v; try { return JSON.parse(v) || {}; } catch { return {}; } };
export const isEmail = (v) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(v || ''));

// Merge given values into a section: only known fields; empty clears; a select accepts its options
export function mergeSection(section, current, given) {
  const out = { ...json(current) };
  if (!given || typeof given !== 'object') return out;
  for (const f of SECTIONS[section]) {
    if (!(f.key in given)) continue;
    let v = f.type === 'date' ? day(given[f.key]) : str(given[f.key], 300) || null;
    if (v && f.type === 'select' && !f.options.includes(v)) v = null;
    if (v == null) delete out[f.key]; else out[f.key] = v;
  }
  return out;
}

export async function nextEmployeeNo(companyId) {
  const [[row]] = await pool.query("SELECT MAX(CAST(SUBSTRING(employee_no, 5) AS UNSIGNED)) AS mx FROM employees WHERE company_id = ? AND employee_no LIKE 'EMP-%'", [companyId]);
  return `EMP-${String((row.mx || 0) + 1).padStart(4, '0')}`;
}

export const DEFAULT_FOLDERS = ['Recruitment', 'Contracts', 'Personal'];
export async function ensureFolders(employeeId) {
  const [have] = await pool.query('SELECT id, name FROM employee_folders WHERE employee_id = ?', [employeeId]);
  for (const name of DEFAULT_FOLDERS) {
    if (!have.some((f) => f.name === name)) {
      const [r] = await pool.query('INSERT INTO employee_folders (employee_id, name) VALUES (?, ?)', [employeeId, name]);
      have.push({ id: r.insertId, name });
    }
  }
  return Object.fromEntries(have.map((f) => [f.name, f.id]));
}

const COLS = `e.id, e.company_id, e.client_id, e.user_id, e.applicant_id, e.employee_no, e.status, e.first_name, e.last_name, e.email, e.phone, e.job_title,
  e.department_id, e.branch_id, e.supervisor_id, DATE_FORMAT(e.joining_date, '%Y-%m-%d') AS joining_date, e.invited_at, e.created_at, e.updated_at,
  d.name AS department, b.name AS branch, cl.name AS employer, CONCAT(s.first_name, ' ', s.last_name) AS supervisor`;
const JOINS = `FROM employees e LEFT JOIN departments d ON d.id = e.department_id LEFT JOIN branches b ON b.id = e.branch_id
  LEFT JOIN clients cl ON cl.id = e.client_id LEFT JOIN employees s ON s.id = e.supervisor_id AND s.deleted_at IS NULL`;

export async function listEmployees(companyId, q = {}) {
  const where = ['e.company_id = ?', 'e.deleted_at IS NULL'], params = [companyId];
  if (STATUSES.includes(q.status)) { where.push('e.status = ?'); params.push(q.status); }
  for (const k of ['department_id', 'branch_id', 'client_id']) if (Number(q[k]) > 0) { where.push(`e.${k} = ?`); params.push(Number(q[k])); }
  const text = str(q.q, 100);
  if (text) { where.push("(CONCAT(e.first_name, ' ', e.last_name) LIKE ? OR e.email LIKE ? OR e.job_title LIKE ? OR e.employee_no LIKE ?)"); params.push(...Array(4).fill(`%${text}%`)); }
  const [rows] = await pool.query(`SELECT ${COLS}, (e.photo IS NOT NULL) AS has_photo, (SELECT u.twofa_enabled FROM users u WHERE u.id = e.user_id) AS twofa_enabled ${JOINS} WHERE ${where.join(' AND ')} ORDER BY e.first_name, e.last_name LIMIT 2000`, params);
  const [counts] = await pool.query('SELECT status, COUNT(*) AS n FROM employees WHERE company_id = ? AND deleted_at IS NULL GROUP BY status', [companyId]);
  return { employees: rows, counts: Object.fromEntries(counts.map((c) => [c.status, c.n])) };
}

export async function loadEmployee(companyId, id) {
  const [[e]] = await pool.query(`SELECT ${COLS}, e.personal, e.identification, e.work, e.payment, e.signature, e.photo ${JOINS} WHERE e.id = ? AND e.company_id = ? AND e.deleted_at IS NULL`, [id, companyId]);
  if (!e) return null;
  for (const k of SECTION_KEYS) e[k] = json(e[k]);
  return e;
}
export async function employeeOfUser(userId) {
  const [[e]] = await pool.query('SELECT id, company_id, status FROM employees WHERE user_id = ? AND deleted_at IS NULL ORDER BY id DESC LIMIT 1', [userId]);
  return e || null;
}

// Top-level fields from a form or an import row; ids must belong to the organisation
export async function topLevel(companyId, body, cur = {}) {
  const out = {};
  for (const [k, n] of [['first_name', 80], ['last_name', 80], ['phone', 40], ['job_title', 120]]) if (body?.[k] !== undefined) out[k] = str(body[k], n) || null;
  if (body?.email !== undefined) out.email = str(body.email, 190).toLowerCase() || null;
  if (body?.joining_date !== undefined) out.joining_date = day(body.joining_date);
  const check = async (key, table) => {
    if (body?.[key] === undefined) return;
    const id = Number(body[key]) || null;
    if (!id) { out[key] = null; return; }
    const [[row]] = await pool.query(`SELECT id FROM ${table} WHERE id = ? AND company_id = ?${table === 'employees' ? ' AND deleted_at IS NULL' : table === 'clients' ? ' AND deleted_at IS NULL' : ''}`, [id, companyId]);
    if (!row) throw Object.assign(new Error(`Unknown ${key.replace('_id', '')}`), { status: 400 });
    out[key] = id;
  };
  await check('department_id', 'departments'); await check('branch_id', 'branches'); await check('client_id', 'clients'); await check('supervisor_id', 'employees');
  if (out.supervisor_id && cur.id && out.supervisor_id === cur.id) throw Object.assign(new Error('An employee cannot be their own supervisor'), { status: 400 });
  return out;
}

// The account follows the status: suspended, terminated, retired and deceased cannot sign in
// Only an ordinary (candidate-role) account: an admin, an assessor or a guest who also has an
// employee record is never locked out through it. And only an account this closed is reopened:
// one that was disabled in Settings -> Users stays disabled.
export async function applyAccess(employee, status) {
  if (!employee.user_id) return;
  const [[u]] = await pool.query('SELECT id, role, is_active FROM users WHERE id = ? AND company_id = ? AND deleted_at IS NULL', [employee.user_id, employee.company_id]);
  if (!u || u.role !== 'candidate') return;
  const [[e]] = await pool.query('SELECT access_closed FROM employees WHERE id = ?', [employee.id]);
  if (NO_ACCESS.has(status)) {
    if (u.is_active) {
      await pool.query('UPDATE users SET is_active = 0 WHERE id = ?', [u.id]);
      await pool.query('UPDATE employees SET access_closed = 1 WHERE id = ?', [employee.id]);
    }
  } else if (e?.access_closed) {
    await pool.query('UPDATE users SET is_active = 1 WHERE id = ?', [u.id]);
    await pool.query('UPDATE employees SET access_closed = 0 WHERE id = ?', [employee.id]);
  }
}
