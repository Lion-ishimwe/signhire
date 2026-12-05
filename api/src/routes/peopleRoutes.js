// People (HRIS), phase 1: the employee directory and profiles, statuses,
// invitations, bulk import, the documents of each employee, turning a hired
// candidate into an employee, and what an employee sees of themselves.
import { Router } from 'express';
import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import ExcelJS from 'exceljs';
import { pool } from '../db.js';
import { requireAuth } from '../auth.js';
import { audit } from '../audit.js';
import { sendMail, APP_URL, L } from '../mailer.js';
import { decodeFile, sniffDoc, saveUpload, uploadPath, deleteUpload, MIME, MAX_CV_BYTES } from '../uploads.js';
import { hiringMode, ensureDefaultClient } from '../careers/access.js';
import {
  hr, moduleEnabled, canManage, STATUSES, NO_ACCESS, SECTIONS, SECTION_KEYS, SELF_SECTIONS, str, day, json, isEmail, mergeSection,
  nextEmployeeNo, ensureFolders, listEmployees, loadEmployee, employeeOfUser, topLevel, applyAccess,
} from '../people/core.js';
import { convertApplicant } from '../people/convert.js';
import { canPayroll } from '../payroll/store.js';
import { payrollEnabled } from '../people/core.js';

const router = Router();
router.use(requireAuth);
const fail = (res, e) => { if (!e.status) throw e; return res.status(e.status).json({ error: e.message }); };
const isPng = (v, max) => typeof v === 'string' && /^data:image\/(png|jpeg);base64,/.test(v) && v.length <= max;

// ---- what the menu needs
router.get('/status', async (req, res) => {
  const enabled = await moduleEnabled(req.user.company_id);
  const mine = enabled ? await employeeOfUser(req.user.id) : null;
  res.json({ enabled, can_manage: enabled && await canManage(req.user), payroll: enabled && await payrollEnabled(req.user.company_id), can_payroll: enabled && await canPayroll(req.user), is_employee: !!mine, employee_id: mine?.id || null });
});

// ================= the employee's own view =================
async function me(req, res) {
  if (!(await moduleEnabled(req.user.company_id))) { res.status(403).json({ error: 'The People module is not enabled for your organisation' }); return null; }
  const mine = await employeeOfUser(req.user.id);
  if (!mine) { res.status(404).json({ error: 'You have no employee profile' }); return null; }
  // first visit: the employee has engaged with the system
  if (mine.status === 'inactive') await pool.query("UPDATE employees SET status = 'active' WHERE id = ?", [mine.id]);
  return loadEmployee(mine.company_id, mine.id);
}
const documentsOf = async (employeeId) => {
  const [folders] = await pool.query('SELECT id, name, created_at FROM employee_folders WHERE employee_id = ? ORDER BY name', [employeeId]);
  const [files] = await pool.query('SELECT id, folder_id, name, ext, size, source, uploaded_by_name, created_at FROM employee_files WHERE employee_id = ? ORDER BY created_at DESC, id DESC', [employeeId]);
  return { folders, files };
};
router.get('/me', async (req, res) => {
  const e = await me(req, res);
  if (e) res.json({ employee: e, sections: SECTIONS, self_sections: SELF_SECTIONS, ...(await documentsOf(e.id)) });
});
router.put('/me', async (req, res) => {
  const e = await me(req, res);
  if (!e) return;
  const sets = [], vals = [];
  if (req.body?.phone !== undefined) { sets.push('phone = ?'); vals.push(str(req.body.phone, 40) || null); }
  for (const k of SELF_SECTIONS) if (req.body?.[k]) { sets.push(`${k} = ?`); vals.push(JSON.stringify(mergeSection(k, e[k], req.body[k]))); }
  if (sets.length) await pool.query(`UPDATE employees SET ${sets.join(', ')} WHERE id = ?`, [...vals, e.id]);
  res.json({ employee: await loadEmployee(e.company_id, e.id) });
});
router.put('/me/signature', async (req, res) => {
  const e = await me(req, res);
  if (!e) return;
  const sig = req.body?.signature;
  if (sig != null && !isPng(sig, 600_000)) return res.status(400).json({ error: 'The signature must be a PNG or JPG image' });
  await pool.query('UPDATE employees SET signature = ? WHERE id = ?', [sig || null, e.id]);
  res.json({ ok: true });
});
router.get('/me/files/:fileId', async (req, res) => {
  const e = await me(req, res);
  if (e) await sendFile(res, e.id, req.params.fileId);
});

async function sendFile(res, employeeId, fileId) {
  const [[f]] = await pool.query('SELECT name, path, ext FROM employee_files WHERE id = ? AND employee_id = ?', [fileId, employeeId]);
  if (!f) return res.status(404).json({ error: 'File not found' });
  res.setHeader('Content-Type', MIME[f.ext] || 'application/octet-stream');
  res.setHeader('Content-Disposition', `attachment; filename="${String(f.name).replace(/[^\w.\- ]+/g, '_')}"`);
  res.setHeader('Cache-Control', 'private, no-store');
  res.sendFile(uploadPath(f.path), (err) => { if (err && !res.headersSent) res.status(404).json({ error: 'The file is missing on the server' }); });
}

// ================= HR: everything below =================
// ---- what the forms need: fields, statuses, structure, employers, possible supervisors
router.get('/options', hr, async (req, res) => {
  const cid = req.user.company_id;
  const [departments] = await pool.query('SELECT d.id, d.name, (SELECT COUNT(*) FROM employees e WHERE e.department_id = d.id AND e.deleted_at IS NULL) AS employees FROM departments d WHERE d.company_id = ? ORDER BY d.name', [cid]);
  const [branches] = await pool.query('SELECT b.id, b.name, (SELECT COUNT(*) FROM employees e WHERE e.branch_id = b.id AND e.deleted_at IS NULL) AS employees FROM branches b WHERE b.company_id = ? ORDER BY b.name', [cid]);
  const mode = await hiringMode(cid);
  // an HR firm manages staff for its clients; an organisation that hires for itself is the only employer
  const [employers] = mode === 'agency' ? await pool.query('SELECT id, name, is_default FROM clients WHERE company_id = ? AND deleted_at IS NULL ORDER BY is_default DESC, name', [cid]) : [[]];
  const [people] = await pool.query("SELECT id, CONCAT(first_name, ' ', last_name) AS name, job_title FROM employees WHERE company_id = ? AND deleted_at IS NULL ORDER BY first_name, last_name", [cid]);
  res.json({ sections: SECTIONS, statuses: STATUSES, departments, branches, mode, employers, people });
});

// ---- organisation structure: departments and branches
const TABLE = { departments: 'departments', branches: 'branches' };
const COLUMN = { departments: 'department_id', branches: 'branch_id' };
router.post('/structure/:kind', hr, async (req, res) => {
  const table = TABLE[req.params.kind];
  const name = str(req.body?.name, 120);
  if (!table) return res.status(404).json({ error: 'Not found' });
  if (name.length < 2) return res.status(400).json({ error: 'Give it a name' });
  const [[dup]] = await pool.query(`SELECT id FROM ${table} WHERE company_id = ? AND name = ?`, [req.user.company_id, name]);
  if (dup) return res.status(409).json({ error: `"${name}" already exists` });
  const [r] = await pool.query(`INSERT INTO ${table} (company_id, name) VALUES (?, ?)`, [req.user.company_id, name]);
  res.status(201).json({ id: r.insertId, name });
});
router.put('/structure/:kind/:id', hr, async (req, res) => {
  const table = TABLE[req.params.kind];
  const name = str(req.body?.name, 120);
  if (!table) return res.status(404).json({ error: 'Not found' });
  if (name.length < 2) return res.status(400).json({ error: 'Give it a name' });
  const [r] = await pool.query(`UPDATE ${table} SET name = ? WHERE id = ? AND company_id = ?`, [name, req.params.id, req.user.company_id]);
  if (!r.affectedRows) return res.status(404).json({ error: 'Not found' });
  res.json({ ok: true });
});
router.delete('/structure/:kind/:id', hr, async (req, res) => {
  const table = TABLE[req.params.kind];
  if (!table) return res.status(404).json({ error: 'Not found' });
  const [[row]] = await pool.query(`SELECT id, name FROM ${table} WHERE id = ? AND company_id = ?`, [req.params.id, req.user.company_id]);
  if (!row) return res.status(404).json({ error: 'Not found' });
  const [[used]] = await pool.query(`SELECT COUNT(*) AS n FROM employees WHERE ${COLUMN[req.params.kind]} = ? AND deleted_at IS NULL`, [row.id]);
  if (used.n) return res.status(409).json({ error: `${used.n} employee${used.n === 1 ? ' is' : 's are'} in "${row.name}". Move them first.` });
  await pool.query(`DELETE FROM ${table} WHERE id = ?`, [row.id]);
  res.json({ ok: true });
});

// ---- the directory
router.get('/employees', hr, async (req, res) => { res.json(await listEmployees(req.user.company_id, req.query)); });

async function createEmployee(user, body, { status = 'inactive', extra = {} } = {}) {
  const top = await topLevel(user.company_id, body);
  if (!top.first_name || !top.last_name) throw Object.assign(new Error('First name and last name are required'), { status: 400 });
  if (!isEmail(top.email)) throw Object.assign(new Error('A valid email address is required'), { status: 400 });
  const [[dup]] = await pool.query('SELECT id FROM employees WHERE company_id = ? AND email = ? AND deleted_at IS NULL', [user.company_id, top.email]);
  if (dup) throw Object.assign(new Error(`${top.email} is already an employee`), { status: 409, employee_id: dup.id });
  // an organisation that hires for itself is its own (only) employer
  if (!top.client_id) top.client_id = await ensureDefaultClient(user.company_id);
  const sections = Object.fromEntries(SECTION_KEYS.map((k) => [k, JSON.stringify(mergeSection(k, {}, body?.[k]))]));
  const [r] = await pool.query(
    `INSERT INTO employees (company_id, client_id, user_id, applicant_id, employee_no, status, first_name, last_name, email, phone, job_title, department_id, branch_id, supervisor_id, joining_date,
                            personal, identification, work, payment, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [user.company_id, top.client_id, extra.user_id || null, extra.applicant_id || null, await nextEmployeeNo(user.company_id), status, top.first_name, top.last_name, top.email, top.phone || null, top.job_title || null,
      top.department_id || null, top.branch_id || null, top.supervisor_id || null, top.joining_date || null, sections.personal, sections.identification, sections.work, sections.payment, user.id]);
  await ensureFolders(r.insertId);
  return r.insertId;
}
router.post('/employees', hr, async (req, res) => {
  try {
    const id = await createEmployee(req.user, req.body);
    audit(req.user, 'employee_created', `Employee ${str(req.body?.first_name, 80)} ${str(req.body?.last_name, 80)} added`);
    res.status(201).json({ id });
  } catch (e) { if (e.status === 409) return res.status(409).json({ error: e.message, employee_id: e.employee_id }); fail(res, e); }
});

// ---- bulk import from Excel
const IMPORT_COLS = [
  ['first_name', 'First name *'], ['last_name', 'Last name *'], ['email', 'Email *'], ['phone', 'Phone'], ['job_title', 'Job title'], ['department', 'Department'], ['branch', 'Branch'],
  ['joining_date', 'Joining date (YYYY-MM-DD)'], ['gender', 'Gender'], ['date_of_birth', 'Date of birth (YYYY-MM-DD)'], ['citizenship', 'Citizenship'], ['id_number', 'ID number'],
  ['rssb_number', 'RSSB number'], ['contract_type', 'Contract type'], ['employment_type', 'Employment type'], ['salary', 'Salary'], ['bank_name', 'Bank name'], ['account_number', 'Account number'],
];
const SECTION_OF = Object.fromEntries(SECTION_KEYS.flatMap((s) => SECTIONS[s].map((f) => [f.key, s])));
router.get('/employees/template', hr, async (_req, res) => {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Employees', { views: [{ state: 'frozen', ySplit: 1 }] });
  ws.columns = IMPORT_COLS.map(([key, header]) => ({ header, key, width: Math.max(16, header.length + 2) }));
  ws.getRow(1).eachCell((c) => { c.font = { bold: true, color: { argb: 'FFFFFFFF' } }; c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0055FF' } }; });
  ws.addRow({ first_name: 'Aline', last_name: 'Uwase', email: 'aline.uwase@example.com', phone: '+250780000000', job_title: 'Accountant', department: 'Finance', branch: 'Kigali', joining_date: '2026-01-15', gender: 'Female', contract_type: 'Permanent', employment_type: 'Full-time' });
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', 'attachment; filename="employees-template.xlsx"');
  res.send(Buffer.from(await wb.xlsx.writeBuffer()));
});
const cellText = (v) => {
  if (v == null) return '';
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === 'object') return String(v.text ?? v.result ?? (Array.isArray(v.richText) ? v.richText.map((x) => x.text).join('') : ''));
  return String(v);
};
router.post('/employees/import', hr, async (req, res) => {
  const buffer = decodeFile(req.body?.file);
  if (!buffer?.length) return res.status(400).json({ error: 'Choose the Excel file' });
  if (buffer.length > MAX_CV_BYTES) return res.status(400).json({ error: 'The file is larger than 5 MB' });
  const wb = new ExcelJS.Workbook();
  try { await wb.xlsx.load(buffer); } catch { return res.status(400).json({ error: 'This is not an Excel (.xlsx) file' }); }
  const ws = wb.worksheets[0];
  if (!ws) return res.status(400).json({ error: 'The file has no sheet' });
  const head = Array.from(ws.getRow(1).values).slice(1).map((h) => cellText(h).trim().toLowerCase()); // Array.from: a blank header cell is a hole
  const at = Object.fromEntries(IMPORT_COLS.map(([key, header]) => [key, head.findIndex((h) => h === header.toLowerCase() || h === header.replace(/ \*| \(.*\)/g, '').toLowerCase()) + 1]));
  if (!at.first_name || !at.last_name || !at.email) return res.status(400).json({ error: 'Use the template: the columns First name, Last name and Email are needed' });
  // departments and branches are created as they are met
  const ensure = async (table, name) => {
    if (!name) return null;
    const [[row]] = await pool.query(`SELECT id FROM ${table} WHERE company_id = ? AND name = ?`, [req.user.company_id, name]);
    return row?.id || (await pool.query(`INSERT INTO ${table} (company_id, name) VALUES (?, ?)`, [req.user.company_id, name]))[0].insertId;
  };
  let created = 0; const skipped = [];
  for (let n = 2; n <= Math.min(ws.rowCount, 2001); n++) {
    const get = (key) => (at[key] ? str(cellText(ws.getRow(n).getCell(at[key]).value), 300) : '');
    if (!IMPORT_COLS.some(([k]) => get(k))) continue; // an empty line
    const body = { first_name: get('first_name'), last_name: get('last_name'), email: get('email'), phone: get('phone'), job_title: get('job_title'), joining_date: get('joining_date'), client_id: req.body?.client_id };
    for (const [key] of IMPORT_COLS) if (SECTION_OF[key] && get(key)) (body[SECTION_OF[key]] ||= {})[key] = get(key);
    try {
      body.department_id = await ensure('departments', get('department'));
      body.branch_id = await ensure('branches', get('branch'));
      await createEmployee(req.user, body);
      created++;
    } catch (e) { if (!e.status) throw e; skipped.push({ row: n, name: `${body.first_name} ${body.last_name}`.trim(), reason: e.message }); }
  }
  audit(req.user, 'employees_imported', `${created} employee(s) imported from Excel${skipped.length ? `, ${skipped.length} line(s) skipped` : ''}`);
  res.json({ created, skipped });
});

// ---- hired candidate -> employee (the recruiter's button)
router.post('/convert/:applicantId', hr, async (req, res) => {
  try {
    const out = await convertApplicant({ user: req.user, applicantId: req.params.applicantId, createEmployee });
    audit(req.user, 'employee_converted', `${out.name} became an employee (${out.files} document(s) filed)`);
    res.status(201).json(out);
  } catch (e) { if (e.status === 409 && e.employee_id) return res.status(409).json({ error: e.message, employee_id: e.employee_id }); fail(res, e); }
});
router.get('/convert/:applicantId', hr, async (req, res) => {
  const [[a]] = await pool.query('SELECT id, email FROM applicants WHERE id = ? AND company_id = ?', [req.params.applicantId, req.user.company_id]);
  if (!a) return res.status(404).json({ error: 'Applicant not found' });
  const [[e]] = await pool.query('SELECT id FROM employees WHERE company_id = ? AND (applicant_id = ? OR email = ?) AND deleted_at IS NULL', [req.user.company_id, a.id, String(a.email).toLowerCase()]);
  res.json({ employee_id: e?.id || null });
});

// ---- one employee
async function load(req, res) {
  const e = await loadEmployee(req.user.company_id, req.params.id);
  if (!e) res.status(404).json({ error: 'Employee not found' });
  return e;
}
router.get('/employees/:id', hr, async (req, res) => {
  const e = await load(req, res);
  if (!e) return;
  const [team] = await pool.query("SELECT id, CONCAT(first_name, ' ', last_name) AS name, job_title, status FROM employees WHERE supervisor_id = ? AND deleted_at IS NULL ORDER BY first_name", [e.id]);
  const [[acct]] = e.user_id ? await pool.query('SELECT is_active FROM users WHERE id = ?', [e.user_id]) : [[null]];
  res.json({ employee: e, team, account: e.user_id ? { active: !!acct?.is_active } : null });
});
router.put('/employees/:id', hr, async (req, res) => {
  const e = await load(req, res);
  if (!e) return;
  try {
    const top = await topLevel(req.user.company_id, req.body, e);
    if ('first_name' in top && !top.first_name) return res.status(400).json({ error: 'First name is required' });
    if ('last_name' in top && !top.last_name) return res.status(400).json({ error: 'Last name is required' });
    if ('email' in top) {
      if (!isEmail(top.email)) return res.status(400).json({ error: 'A valid email address is required' });
      const [[dup]] = await pool.query('SELECT id FROM employees WHERE company_id = ? AND email = ? AND id <> ? AND deleted_at IS NULL', [req.user.company_id, top.email, e.id]);
      if (dup) return res.status(409).json({ error: `${top.email} is already an employee` });
    }
    const sets = Object.keys(top).map((k) => `${k} = ?`), vals = Object.values(top);
    for (const k of SECTION_KEYS) if (req.body?.[k]) { sets.push(`${k} = ?`); vals.push(JSON.stringify(mergeSection(k, e[k], req.body[k]))); }
    if (req.body?.signature !== undefined) {
      if (req.body.signature != null && !isPng(req.body.signature, 600_000)) return res.status(400).json({ error: 'The signature must be a PNG or JPG image' });
      sets.push('signature = ?'); vals.push(req.body.signature || null);
    }
    if (req.body?.photo !== undefined) {
      if (req.body.photo != null && !isPng(req.body.photo, 900_000)) return res.status(400).json({ error: 'The photo must be a PNG or JPG image under 600 KB' });
      sets.push('photo = ?'); vals.push(req.body.photo || null);
    }
    if (sets.length) await pool.query(`UPDATE employees SET ${sets.join(', ')} WHERE id = ?`, [...vals, e.id]);
    audit(req.user, 'employee_updated', `Profile of ${e.first_name} ${e.last_name} updated`);
    res.json({ employee: await loadEmployee(req.user.company_id, e.id) });
  } catch (err) { fail(res, err); }
});
router.post('/employees/:id/status', hr, async (req, res) => {
  const e = await load(req, res);
  if (!e) return;
  if (!STATUSES.includes(req.body?.status)) return res.status(400).json({ error: 'Unknown status' });
  await pool.query('UPDATE employees SET status = ? WHERE id = ?', [req.body.status, e.id]);
  await applyAccess(e, req.body.status);
  audit(req.user, 'employee_status', `${e.first_name} ${e.last_name}: ${e.status} → ${req.body.status}`);
  res.json({ ok: true, status: req.body.status });
});
router.delete('/employees/:id', hr, async (req, res) => {
  const e = await load(req, res);
  if (!e) return;
  if (req.user.role !== 'admin') return res.status(403).json({ error: 'Admins only' });
  await pool.query('UPDATE employees SET deleted_at = NOW(), supervisor_id = NULL WHERE id = ?', [e.id]);
  await pool.query('UPDATE employees SET supervisor_id = NULL WHERE supervisor_id = ?', [e.id]);
  audit(req.user, 'employee_deleted', `Employee ${e.first_name} ${e.last_name} (${e.email}) removed`);
  res.json({ ok: true });
});

// Invite: the employee gets a sign-in account (or their existing one is linked) and an email
// ---- the account of an employee, from the Employees page: a new temporary password, and switching two-step sign-in off
// Someone who manages People without being an admin may do this for ordinary employee accounts only, never for staff accounts.
async function accountOf(req, res, e) {
  if (!e.user_id) { res.status(409).json({ error: `${e.first_name} has no account yet: send the invitation first` }); return null; }
  const [[u]] = await pool.query('SELECT id, name, email, role, company_id, twofa_enabled FROM users WHERE id = ? AND company_id = ? AND deleted_at IS NULL', [e.user_id, req.user.company_id]);
  if (!u) { res.status(404).json({ error: 'The account of this employee was not found' }); return null; }
  if (u.role !== 'candidate' && req.user.role !== 'admin') { res.status(403).json({ error: 'Only an admin can do this for a staff account' }); return null; }
  if (u.id === req.user.id) { res.status(400).json({ error: 'Use Settings to change your own password or two-step sign-in' }); return null; }
  return u;
}
router.post('/employees/:id/reset-password', hr, async (req, res) => {
  const e = await load(req, res);
  if (!e) return;
  if (NO_ACCESS.has(e.status)) return res.status(409).json({ error: `${e.first_name} is ${e.status}: set them back to Active first` });
  const u = await accountOf(req, res, e);
  if (!u) return;
  const password = crypto.randomBytes(9).toString('base64url');
  await pool.query('UPDATE users SET password_hash = ?, must_change_password = 1 WHERE id = ?', [await bcrypt.hash(password, 10), u.id]);
  await sendMail({
    companyId: u.company_id, to: u.email,
    subject: L('Signhire — password reset by administrator', 'Signhire : mot de passe réinitialisé par un administrateur'),
    body: L(`Hello ${u.name || ''},\n\nYour password was reset by an administrator.\nTemporary password: ${password}\n\nYou will be asked to change it on next login.`,
      `Bonjour ${u.name || ''},\n\nVotre mot de passe a été réinitialisé par un administrateur.\nMot de passe temporaire : ${password}\n\nVous devrez le changer lors de votre prochaine connexion.`),
  }).catch((err) => console.error('reset password mail failed:', err.message));
  audit(req.user, 'password_reset', `Reset password for ${u.email} (from Employees)`);
  res.json({ ok: true, email: u.email });
});
router.post('/employees/:id/reset-2fa', hr, async (req, res) => {
  const e = await load(req, res);
  if (!e) return;
  const u = await accountOf(req, res, e);
  if (!u) return;
  if (!u.twofa_enabled) return res.status(409).json({ error: `${e.first_name} does not use two-step sign-in` });
  await pool.query('UPDATE users SET twofa_enabled = 0, totp_secret = NULL WHERE id = ?', [u.id]);
  audit(req.user, '2fa_reset', `Reset 2FA for ${u.email} (from Employees)`);
  res.json({ ok: true });
});

router.post('/employees/:id/invite', hr, async (req, res) => {
  const e = await load(req, res);
  if (!e) return;
  // someone suspended or no longer employed is not given a way in
  if (NO_ACCESS.has(e.status)) return res.status(409).json({ error: `${e.first_name} is ${e.status}: set them back to Active before inviting them` });
  const [[company]] = await pool.query('SELECT name FROM companies WHERE id = ?', [req.user.company_id]);
  const org = company?.name || 'Signhire';
  const name = `${e.first_name} ${e.last_name}`;
  const [[existing]] = await pool.query('SELECT id, company_id, deleted_at FROM users WHERE email = ?', [e.email]);
  if (existing && (existing.company_id !== req.user.company_id || existing.deleted_at)) return res.status(409).json({ error: 'This email belongs to an account outside your organisation, or to a deleted one' });
  let created = false, password = null, userId = existing?.id;
  if (!existing) {
    password = crypto.randomBytes(9).toString('base64url');
    const prefix = `C-${String(req.user.company_id).padStart(2, '0')}`;
    const [[mx]] = await pool.query('SELECT MAX(CAST(SUBSTRING(candidate_no, ?) AS UNSIGNED)) AS mx FROM users WHERE company_id = ? AND candidate_no LIKE ?', [prefix.length + 1, req.user.company_id, `${prefix}%`]);
    const [r] = await pool.query(
      "INSERT INTO users (company_id, name, email, phone, password_hash, role, must_change_password, profile_completed, candidate_no, created_by) VALUES (?, ?, ?, ?, ?, 'candidate', 1, 1, ?, ?)",
      [req.user.company_id, name, e.email, e.phone || null, await bcrypt.hash(password, 10), `${prefix}${String((mx.mx || 0) + 1).padStart(4, '0')}`, req.user.id]);
    userId = r.insertId; created = true;
  }
  await pool.query('UPDATE employees SET user_id = ?, invited_at = NOW() WHERE id = ?', [userId, e.id]);
  await sendMail({
    companyId: req.user.company_id, to: e.email, subject: L(`${org}: your employee account`, `${org} : votre compte employé`),
    body: created
      ? L(`Hello ${name},\n\n${org} created your employee account on Signhire. There you find your profile, your documents and, soon, your leave and payslips.\n\nLogin: ${APP_URL}/login\nEmail: ${e.email}\nTemporary password: ${password}\n\nYou will be asked to change this password the first time you sign in.`,
        `Bonjour ${name},\n\n${org} a créé votre compte employé sur Signhire. Vous y trouverez votre profil, vos documents et, bientôt, vos congés et vos bulletins de paie.\n\nConnexion : ${APP_URL}/login\nE-mail : ${e.email}\nMot de passe temporaire : ${password}\n\nVous devrez changer ce mot de passe lors de votre première connexion.`)
      : L(`Hello ${name},\n\n${org} added your employee profile to your Signhire account. Sign in to see your profile and your documents.\n\nLogin: ${APP_URL}/login`,
        `Bonjour ${name},\n\n${org} a ajouté votre profil d'employé à votre compte Signhire. Connectez-vous pour voir votre profil et vos documents.\n\nConnexion : ${APP_URL}/login`),
  }).catch(() => {});
  audit(req.user, 'employee_invited', `${name} (${e.email}) invited${created ? ' with a new account' : ''}`);
  res.json({ ok: true, created, temp_password: password, user_id: userId });
});

// ---- documents of an employee: folders and files
router.get('/employees/:id/documents', hr, async (req, res) => {
  const e = await load(req, res);
  if (e) res.json(await documentsOf(e.id));
});
router.post('/employees/:id/folders', hr, async (req, res) => {
  const e = await load(req, res);
  if (!e) return;
  const name = str(req.body?.name, 80);
  if (!name) return res.status(400).json({ error: 'Give the folder a name' });
  const [[dup]] = await pool.query('SELECT id FROM employee_folders WHERE employee_id = ? AND name = ?', [e.id, name]);
  if (dup) return res.status(409).json({ error: `There is already a folder "${name}"` });
  const [r] = await pool.query('INSERT INTO employee_folders (employee_id, name) VALUES (?, ?)', [e.id, name]);
  res.status(201).json({ id: r.insertId, name });
});
router.put('/employees/:id/folders/:folderId', hr, async (req, res) => {
  const e = await load(req, res);
  if (!e) return;
  const name = str(req.body?.name, 80);
  if (!name) return res.status(400).json({ error: 'Give the folder a name' });
  const [r] = await pool.query('UPDATE employee_folders SET name = ? WHERE id = ? AND employee_id = ?', [name, req.params.folderId, e.id]);
  if (!r.affectedRows) return res.status(404).json({ error: 'Folder not found' });
  res.json({ ok: true });
});
// Deleting a folder keeps its files: they go back to the top level
router.delete('/employees/:id/folders/:folderId', hr, async (req, res) => {
  const e = await load(req, res);
  if (!e) return;
  const [r] = await pool.query('DELETE FROM employee_folders WHERE id = ? AND employee_id = ?', [req.params.folderId, e.id]);
  if (!r.affectedRows) return res.status(404).json({ error: 'Folder not found' });
  await pool.query('UPDATE employee_files SET folder_id = NULL WHERE employee_id = ? AND folder_id = ?', [e.id, req.params.folderId]);
  res.json({ ok: true });
});
const folderOf = async (employeeId, folderId) => {
  if (!folderId) return null;
  const [[f]] = await pool.query('SELECT id FROM employee_folders WHERE id = ? AND employee_id = ?', [folderId, employeeId]);
  if (!f) throw Object.assign(new Error('Folder not found'), { status: 404 });
  return f.id;
};
router.post('/employees/:id/files', hr, async (req, res) => {
  const e = await load(req, res);
  if (!e) return;
  const buffer = decodeFile(req.body?.file);
  if (!buffer?.length) return res.status(400).json({ error: 'Choose a file' });
  if (buffer.length > MAX_CV_BYTES) return res.status(400).json({ error: 'The file is larger than 5 MB' });
  const ext = sniffDoc(buffer, { images: true });
  if (!ext) return res.status(400).json({ error: 'Only PDF, Word, JPG and PNG files can be uploaded' });
  try {
    const folderId = await folderOf(e.id, Number(req.body?.folder_id) || null);
    const name = str(req.body?.name, 190) || `document.${ext}`;
    const rel = await saveUpload({ companyId: req.user.company_id, kind: 'employee-files', buffer, ext });
    const [r] = await pool.query('INSERT INTO employee_files (employee_id, folder_id, name, path, ext, size, source, uploaded_by, uploaded_by_name) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [e.id, folderId, name, rel, ext, buffer.length, 'upload', req.user.id, req.user.name || req.user.email]);
    res.status(201).json({ id: r.insertId, name, ext, size: buffer.length, folder_id: folderId });
  } catch (err) { fail(res, err); }
});
router.put('/employees/:id/files/:fileId', hr, async (req, res) => {
  const e = await load(req, res);
  if (!e) return;
  const [[f]] = await pool.query('SELECT id, name, folder_id FROM employee_files WHERE id = ? AND employee_id = ?', [req.params.fileId, e.id]);
  if (!f) return res.status(404).json({ error: 'File not found' });
  try {
    const name = req.body?.name === undefined ? f.name : str(req.body.name, 190) || f.name;
    const folderId = req.body?.folder_id === undefined ? f.folder_id : await folderOf(e.id, Number(req.body.folder_id) || null);
    await pool.query('UPDATE employee_files SET name = ?, folder_id = ? WHERE id = ?', [name, folderId, f.id]);
    res.json({ ok: true, name, folder_id: folderId });
  } catch (err) { fail(res, err); }
});
router.delete('/employees/:id/files/:fileId', hr, async (req, res) => {
  const e = await load(req, res);
  if (!e) return;
  const [[f]] = await pool.query('SELECT id, path, name FROM employee_files WHERE id = ? AND employee_id = ?', [req.params.fileId, e.id]);
  if (!f) return res.status(404).json({ error: 'File not found' });
  await pool.query('DELETE FROM employee_files WHERE id = ?', [f.id]);
  await deleteUpload(f.path);
  audit(req.user, 'employee_file_deleted', `File "${f.name}" of ${e.first_name} ${e.last_name} deleted`);
  res.json({ ok: true });
});
router.get('/employees/:id/files/:fileId', hr, async (req, res) => {
  const e = await load(req, res);
  if (e) await sendFile(res, e.id, req.params.fileId);
});

export default router;
