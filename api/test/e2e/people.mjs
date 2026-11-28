// People (HRIS), phase 1: the module switch, organisation structure, employees
// (profile, statuses, invite, import), their documents, a hired candidate
// becoming an employee, and what an employee sees of themselves.
import 'dotenv/config';
import zlib from 'node:zlib';
import ExcelJS from 'exceljs';
import { PDFDocument } from 'pdf-lib';
const { pool } = await import('../../src/db.js');
const { saveUpload } = await import('../../src/uploads.js');

const B = (process.env.API_URL || 'http://localhost:4330') + '/api';
let out = [];
const ok = (n, c, x = '') => { out.push(`${c ? 'PASS' : 'FAIL'} ${n}${x && !c ? ' — ' + (typeof x === 'string' ? x : JSON.stringify(x)).slice(0, 400) : ''}`); if (!c) process.exitCode = 1; };
const j = async (path, opts = {}, token, session) => {
  const r = await fetch(B + path, { ...opts, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(session ? { 'X-Sign-Session': session } : {}) }, body: opts.body ? JSON.stringify(opts.body) : undefined });
  let d = null; try { d = await r.json(); } catch { /* not JSON */ }
  return { status: r.status, d };
};
const login = async (email, password) => (await j('/auth/login', { method: 'POST', body: { email, password } })).d?.token;
function png(w = 120, h = 40) {
  const crc = (buf) => { let c, n = ~0; for (const b of buf) { c = (n ^ b) & 0xff; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; n = (n >>> 8) ^ c; } return (~n) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  const rows = Buffer.alloc(h * (1 + w * 4));
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const o = y * (1 + w * 4) + 1 + x * 4; rows[o + 3] = (x * 7 + y * 13) % 11 < 3 ? 255 : 0; }
  return 'data:image/png;base64,' + Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(rows, { level: 0 })), chunk('IEND', Buffer.alloc(0))]).toString('base64');
}
const pdfBuf = async (text = 'A document') => { const d = await PDFDocument.create(); d.addPage([595, 842]).drawText(text, { x: 60, y: 760, size: 16 }); return Buffer.from(await d.save()); };
const dataUrl = (buf, type = 'application/pdf') => `data:${type};base64,${buf.toString('base64')}`;
const stamp = `${Date.now()}`.slice(-7);

const S = await login('super@signhire.local', 'super123');
const A = await login('admin@exam.local', 'admin123');
const AS = await login('assessor@exam.local', 'assess123');
const C = await login('candidate1@exam.local', 'cand1234');
const [[co]] = await pool.query("SELECT id, careers_enabled, people_enabled FROM companies WHERE name = 'Acme Assessments Ltd'");

// ---- the module switch
await j(`/super/companies/${co.id}/people`, { method: 'POST', body: { enabled: false } }, S);
ok('People is off until the superadmin switches it on', (await j('/people/status', {}, A)).d.enabled === false && (await j('/people/employees', {}, A)).status === 403);
ok('only the superadmin can switch it', (await j(`/super/companies/${co.id}/people`, { method: 'POST', body: { enabled: true } }, A)).status === 403);
await j(`/super/companies/${co.id}/people`, { method: 'POST', body: { enabled: true } }, S);
const st = (await j('/people/status', {}, A)).d;
ok('once on, an admin manages employees', st.enabled === true && st.can_manage === true && st.is_employee === false, st);
ok('an assessor needs the permission, a candidate never manages', (await j('/people/employees', {}, AS)).status === 403 && (await j('/people/employees', {}, C)).status === 403 && (await j('/people/status', {}, C)).d.can_manage === false);
ok('People needs a sign-in', (await j('/people/employees')).status === 401);

// ---- organisation structure
const dep = await j('/people/structure/departments', { method: 'POST', body: { name: `Finance ${stamp}` } }, A);
const br = await j('/people/structure/branches', { method: 'POST', body: { name: `Kigali ${stamp}` } }, A);
ok('departments and branches can be created', dep.status === 201 && br.status === 201 && dep.d.id > 0);
ok('a name is needed, once only', (await j('/people/structure/departments', { method: 'POST', body: { name: '' } }, A)).status === 400 && (await j('/people/structure/departments', { method: 'POST', body: { name: `Finance ${stamp}` } }, A)).status === 409 && (await j('/people/structure/teams', { method: 'POST', body: { name: 'x' } }, A)).status === 404);
const opts = (await j('/people/options', {}, A)).d;
ok('the forms get the fields, statuses, structure and employers', opts.sections.personal.some((f) => f.key === 'rssb_number') && opts.sections.payment.some((f) => f.key === 'bank_name') && opts.statuses.join() === 'active,inactive,suspended,terminated,retired,deceased'
  && opts.departments.some((d) => d.id === dep.d.id) && opts.mode === 'agency' && Array.isArray(opts.employers), { mode: opts.mode, statuses: opts.statuses });

// ---- employees
const mk = (body) => j('/people/employees', { method: 'POST', body }, A);
ok('an employee needs names and a valid email', (await mk({ first_name: 'A', email: 'a@test.invalid' })).status === 400 && (await mk({ first_name: 'A', last_name: 'B', email: 'nope' })).status === 400);
const bossMail = `boss-${stamp}@test.invalid`, empMail = `emp-${stamp}@test.invalid`;
const boss = await mk({ first_name: 'Carol', last_name: 'Boss', email: bossMail, job_title: 'Head of Finance', department_id: dep.d.id });
const emp = await mk({ first_name: 'Eric', last_name: 'Employee', email: empMail.toUpperCase(), phone: '+250780000001', job_title: 'Accountant', department_id: dep.d.id, branch_id: br.d.id, supervisor_id: boss.d.id, joining_date: '2026-02-01',
  personal: { gender: 'Male', marital_status: 'Sideways', date_of_birth: '1990-05-12', rssb_number: 'RS-1', nonsense: 'x' }, work: { contract_type: 'Permanent', salary: 'RWF 900,000', probation_end_date: 'soon' }, payment: { bank_name: 'BK', account_number: '000123' } });
ok('employees are created', boss.status === 201 && emp.status === 201, emp.d);
ok('the same email cannot be added twice', (await mk({ first_name: 'E', last_name: 'Two', email: empMail })).status === 409);
ok('a department or supervisor from nowhere is refused', (await mk({ first_name: 'X', last_name: 'Y', email: `x-${stamp}@test.invalid`, department_id: 99999999 })).status === 400);
let e = (await j(`/people/employees/${emp.d.id}`, {}, A)).d;
ok('the profile holds its four sections, cleaned', e.employee.email === empMail && /^EMP-\d{4}$/.test(e.employee.employee_no) && e.employee.status === 'inactive' && e.employee.department === `Finance ${stamp}` && e.employee.branch === `Kigali ${stamp}` && e.employee.supervisor === 'Carol Boss'
  && e.employee.personal.gender === 'Male' && !('marital_status' in e.employee.personal) && !('nonsense' in e.employee.personal) && e.employee.personal.date_of_birth === '1990-05-12' && e.employee.joining_date === '2026-02-01'
  && e.employee.work.salary === 'RWF 900,000' && !('probation_end_date' in e.employee.work) && e.employee.payment.account_number === '000123' && !!e.employee.employer, e.employee);
ok('the supervisor sees their team', (await j(`/people/employees/${boss.d.id}`, {}, A)).d.team.some((t) => t.id === emp.d.id));
const upd = await j(`/people/employees/${emp.d.id}`, { method: 'PUT', body: { job_title: 'Senior Accountant', personal: { marital_status: 'Married', rssb_number: '' }, identification: { citizenship: 'Rwanda', id_type: 'National ID', id_number: '1199080000000000' } } }, A);
ok('a section is edited without touching the others', upd.d.employee.job_title === 'Senior Accountant' && upd.d.employee.personal.marital_status === 'Married' && !('rssb_number' in upd.d.employee.personal) && upd.d.employee.personal.gender === 'Male'
  && upd.d.employee.identification.id_number === '1199080000000000' && upd.d.employee.payment.bank_name === 'BK', upd.d.employee);
ok('nobody is their own supervisor', (await j(`/people/employees/${emp.d.id}`, { method: 'PUT', body: { supervisor_id: emp.d.id } }, A)).status === 400);
const list = (await j(`/people/employees?department_id=${dep.d.id}`, {}, A)).d;
ok('the directory filters by department and counts by status', list.employees.length === 2 && list.counts.inactive >= 2 && (await j(`/people/employees?q=Senior%20Acc`, {}, A)).d.employees.length === 1 && (await j(`/people/employees?status=active&department_id=${dep.d.id}`, {}, A)).d.employees.length === 0, list.counts);
ok('a department in use cannot be deleted', (await j(`/people/structure/departments/${dep.d.id}`, { method: 'DELETE' }, A)).status === 409);

// ---- invite, the employee's own view, and statuses closing access
const inv = await j(`/people/employees/${emp.d.id}/invite`, { method: 'POST' }, A);
ok('inviting creates the sign-in account and emails it', inv.status === 200 && inv.d.created === true && !!inv.d.temp_password
  && (await pool.query('SELECT COUNT(*) AS n FROM mail_outbox WHERE to_email = ? AND subject LIKE ?', [empMail, '%your employee account']))[0][0].n === 1, inv.d);
const t0 = await login(empMail, inv.d.temp_password);
await j('/auth/change-password', { method: 'POST', body: { current_password: inv.d.temp_password, new_password: `Emp-${stamp}-Pass1` } }, t0);
const E = await login(empMail, `Emp-${stamp}-Pass1`);
ok('the employee is told they are one', (await j('/people/status', {}, E)).d.is_employee === true && (await j('/people/status', {}, E)).d.can_manage === false);
const mine = await j('/people/me', {}, E);
ok('they see their own profile, and become Active on their first visit', mine.status === 200 && mine.d.employee.id === emp.d.id && mine.d.folders.length === 3 && (await j(`/people/employees/${emp.d.id}`, {}, A)).d.employee.status === 'active', mine.d.employee?.status);
const selfEdit = await j('/people/me', { method: 'PUT', body: { phone: '+250780000009', personal: { address: 'KG 1 Ave' }, payment: { bank_name: 'Equity' }, work: { salary: 'RWF 9,999,999' }, job_title: 'CEO' } }, E);
ok('they correct their own details, never their job or pay', selfEdit.d.employee.phone === '+250780000009' && selfEdit.d.employee.personal.address === 'KG 1 Ave' && selfEdit.d.employee.payment.bank_name === 'Equity' && selfEdit.d.employee.work.salary === 'RWF 900,000' && selfEdit.d.employee.job_title === 'Senior Accountant', selfEdit.d.employee);
ok('they can save their signature', (await j('/people/me/signature', { method: 'PUT', body: { signature: png() } }, E)).status === 200 && (await j('/people/me/signature', { method: 'PUT', body: { signature: 'hello' } }, E)).status === 400 && !!(await j('/people/me', {}, E)).d.employee.signature);
ok('they cannot open the directory or anyone else', (await j('/people/employees', {}, E)).status === 403 && (await j(`/people/employees/${boss.d.id}`, {}, E)).status === 403);
ok('someone who is not an employee has no profile', (await j('/people/me', {}, C)).status === 404);
ok('an unknown status is refused', (await j(`/people/employees/${emp.d.id}/status`, { method: 'POST', body: { status: 'vanished' } }, A)).status === 400);
await j(`/people/employees/${emp.d.id}/status`, { method: 'POST', body: { status: 'suspended' } }, A);
ok('a suspended employee cannot sign in', !(await login(empMail, `Emp-${stamp}-Pass1`)));
await j(`/people/employees/${emp.d.id}/status`, { method: 'POST', body: { status: 'active' } }, A);
ok('and can again once reactivated', !!(await login(empMail, `Emp-${stamp}-Pass1`)));

// ---- an employee record never locks a staff account, nor reopens one that was disabled elsewhere
ok('someone suspended is not invited', (await j(`/people/employees/${emp.d.id}/status`, { method: 'POST', body: { status: 'suspended' } }, A)).status === 200 && (await j(`/people/employees/${emp.d.id}/invite`, { method: 'POST' }, A)).status === 409);
await j(`/people/employees/${emp.d.id}/status`, { method: 'POST', body: { status: 'active' } }, A);
const [[empAcct]] = await pool.query('SELECT id FROM users WHERE email = ?', [empMail]);
await pool.query('UPDATE users SET is_active = 0 WHERE id = ?', [empAcct.id]); // as if an admin disabled the account in Settings -> Users
await j(`/people/employees/${emp.d.id}/status`, { method: 'POST', body: { status: 'inactive' } }, A);
await j(`/people/employees/${emp.d.id}/status`, { method: 'POST', body: { status: 'active' } }, A);
ok('an account disabled in Settings is not reopened by an employee status', (await pool.query('SELECT is_active FROM users WHERE id = ?', [empAcct.id]))[0][0].is_active === 0);
await pool.query('UPDATE users SET is_active = 1 WHERE id = ?', [empAcct.id]);
const adminEmp = await mk({ first_name: 'Alice', last_name: 'Admin', email: 'admin@exam.local' });
const linked = await j(`/people/employees/${adminEmp.d.id}/invite`, { method: 'POST' }, A);
await j(`/people/employees/${adminEmp.d.id}/status`, { method: 'POST', body: { status: 'terminated' } }, A);
ok('an admin with an employee record is never locked out through it', linked.d.created === false && (await pool.query("SELECT is_active FROM users WHERE email = 'admin@exam.local'"))[0][0].is_active === 1 && (await j('/people/status', {}, A)).status === 200);
await j(`/people/employees/${adminEmp.d.id}`, { method: 'DELETE' }, A);

// ---- documents
const D = `/people/employees/${emp.d.id}`;
let docs = (await j(`${D}/documents`, {}, A)).d;
ok('an employee starts with the three default folders', docs.folders.map((f) => f.name).sort().join() === 'Contracts,Personal,Recruitment' && docs.files.length === 0, docs.folders);
const folder = await j(`${D}/folders`, { method: 'POST', body: { name: 'Training' } }, A);
ok('folders are created, renamed, and unique', folder.status === 201 && (await j(`${D}/folders`, { method: 'POST', body: { name: 'Training' } }, A)).status === 409 && (await j(`${D}/folders/${folder.d.id}`, { method: 'PUT', body: { name: 'Certificates' } }, A)).status === 200);
const up = await j(`${D}/files`, { method: 'POST', body: { file: dataUrl(await pdfBuf('Certificate')), name: 'First aid.pdf', folder_id: folder.d.id } }, A);
ok('a file is uploaded into a folder', up.status === 201 && up.d.ext === 'pdf' && up.d.folder_id === folder.d.id, up.d);
ok('only documents and images are accepted', (await j(`${D}/files`, { method: 'POST', body: { file: dataUrl(Buffer.from('just text'), 'text/plain'), name: 'x.txt' } }, A)).status === 400 && (await j(`${D}/files`, { method: 'POST', body: { name: 'x' } }, A)).status === 400);
const contracts = docs.folders.find((f) => f.name === 'Contracts');
const moved = await j(`${D}/files/${up.d.id}`, { method: 'PUT', body: { folder_id: contracts.id, name: 'First aid certificate.pdf' } }, A);
ok('a file is moved and renamed', moved.d.folder_id === contracts.id && moved.d.name === 'First aid certificate.pdf' && (await j(`${D}/files/${up.d.id}`, { method: 'PUT', body: { folder_id: 99999999 } }, A)).status === 404);
const dl = await fetch(`${B}${D}/files/${up.d.id}`, { headers: { Authorization: `Bearer ${A}` } });
ok('HR downloads it', dl.status === 200 && Buffer.from(await dl.arrayBuffer()).subarray(0, 4).toString() === '%PDF');
const own = await fetch(`${B}/people/me/files/${up.d.id}`, { headers: { Authorization: `Bearer ${await login(empMail, `Emp-${stamp}-Pass1`)}` } }); // a fresh sign-in: the earlier session was replaced
ok('the employee downloads their own file, nobody else\'s', own.status === 200 && (await fetch(`${B}/people/me/files/${up.d.id}`, { headers: { Authorization: `Bearer ${C}` } })).status === 404);
await j(`${D}/folders/${contracts.id}`, { method: 'DELETE' }, A);
docs = (await j(`${D}/documents`, {}, A)).d;
ok('deleting a folder keeps its files', docs.files.length === 1 && docs.files[0].folder_id === null && !docs.folders.some((f) => f.id === contracts.id), docs);
ok('a file is deleted', (await j(`${D}/files/${up.d.id}`, { method: 'DELETE' }, A)).status === 200 && (await j(`${D}/documents`, {}, A)).d.files.length === 0);

// ---- bulk import
const tpl = await fetch(`${B}/people/employees/template`, { headers: { Authorization: `Bearer ${A}` } });
const wbT = new ExcelJS.Workbook(); await wbT.xlsx.load(Buffer.from(await tpl.arrayBuffer()));
const headers = wbT.worksheets[0].getRow(1).values.slice(1);
ok('the import template has the columns', tpl.status === 200 && headers[0] === 'First name *' && headers.includes('Department') && headers.includes('RSSB number'), headers);
const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet('Employees'); ws.addRow(headers);
const row = (o) => ws.addRow(headers.map((h) => o[h] ?? ''));
row({ 'First name *': 'Ines', 'Last name *': 'Import', 'Email *': `ines-${stamp}@test.invalid`, 'Job title': 'Officer', Department: `Imported ${stamp}`, Branch: `Kigali ${stamp}`, 'Joining date (YYYY-MM-DD)': new Date('2026-03-02T00:00:00Z'), Gender: 'Female', 'RSSB number': 'RS-77', Salary: 'RWF 500,000', 'Bank name': 'BK' });
row({ 'First name *': 'Dup', 'Last name *': 'Licate', 'Email *': empMail });
row({ 'First name *': 'No', 'Last name *': '', 'Email *': `noname-${stamp}@test.invalid` });
row({});
const imp = await j('/people/employees/import', { method: 'POST', body: { file: dataUrl(Buffer.from(await wb.xlsx.writeBuffer()), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet') } }, A);
ok('good lines are imported, bad lines are reported with their reason', imp.status === 200 && imp.d.created === 1 && imp.d.skipped.length === 2 && imp.d.skipped[0].row === 3 && /already an employee/.test(imp.d.skipped[0].reason) && imp.d.skipped[1].row === 4, imp.d);
const ines = (await j(`/people/employees?q=ines-${stamp}`, {}, A)).d.employees[0];
const inesFull = (await j(`/people/employees/${ines.id}`, {}, A)).d.employee;
ok('an imported employee has their details, and new departments are created', ines.department === `Imported ${stamp}` && ines.branch === `Kigali ${stamp}` && ines.joining_date === '2026-03-02' && inesFull.personal.gender === 'Female' && inesFull.personal.rssb_number === 'RS-77' && inesFull.work.salary === 'RWF 500,000' && inesFull.payment.bank_name === 'BK', inesFull);
ok('a file that is not Excel is refused', (await j('/people/employees/import', { method: 'POST', body: { file: dataUrl(await pdfBuf()) } }, A)).status === 400);

// ---- a hired candidate becomes an employee
await j(`/super/companies/${co.id}/careers`, { method: 'POST', body: { enabled: true } }, S);
await j(`/super/companies/${co.id}/documents`, { method: 'POST', body: { enabled: true } }, S);
const job = (await j('/careers/jobs', { method: 'POST', body: { title: `Nurse ${stamp}`, description: 'Cares for patients.' } }, A)).d;
const stages = (await j('/careers/stages', {}, A)).d;
const first = stages.find((s) => s.kind === 'open'), hiredStage = stages.find((s) => s.kind === 'hired');
const cvPath = await saveUpload({ companyId: co.id, kind: 'cv', buffer: await pdfBuf('Curriculum vitae'), ext: 'pdf' });
const degreePath = await saveUpload({ companyId: co.id, kind: 'cv', buffer: await pdfBuf('Degree'), ext: 'pdf' });
const hMail = `hired-${stamp}@test.invalid`;
const [ins] = await pool.query(
  "INSERT INTO applicants (company_id, job_id, source, name, email, phone, status, applied_at, stage_id, stage_changed_at, consent_at, cv_path, cv_name, cv_ext, files, answers, record) VALUES (?, ?, 'job', 'Hana Hired Uwase', ?, '+250780000077', 'new', NOW(), ?, NOW(), NOW(), ?, 'Hana CV.pdf', 'pdf', ?, ?, ?)",
  [co.id, job.id, hMail, first.id, cvPath, JSON.stringify([{ key: 'diploma_file', label: 'Diploma', name: 'Degree.pdf', ext: 'pdf', size: 900, path: degreePath }]),
    JSON.stringify({ gender: 'Female', date_of_birth: '1995-07-21', nationality: 'Rwandan', address: 'Kigali', diploma: 'BSc Nursing' }), JSON.stringify({ start_date: '2027-01-11', probation_end_date: '2027-04-11' })]);
ok('someone not hired yet cannot be converted', (await j(`/people/convert/${ins.insertId}`, { method: 'POST' }, A)).status === 409 && (await j(`/people/convert/${ins.insertId}`, {}, A)).d.employee_id === null);
// a signed contract on file
const docId = (await j('/documents', { method: 'POST', body: { file: (await pdfBuf('Contract')).toString('base64'), file_name: 'Employment contract.pdf' } }, A)).d.id;
await j(`/documents/${docId}`, { method: 'PUT', body: { signers: [{ name: 'Hana Hired Uwase', email: hMail, level: 1 }], fields: [{ signer: 0, type: 'signature', page: 1, x: 0.1, y: 0.8, w: 0.3, h: 0.06 }] } }, A);
await j(`/documents/${docId}/send`, { method: 'POST' }, A);
const [[sg]] = await pool.query('SELECT token FROM sign_signers WHERE document_id = ?', [docId]);
await j(`/sign/${sg.token}/code`, { method: 'POST' });
const [[cm]] = await pool.query("SELECT subject FROM mail_outbox WHERE to_email = ? AND subject LIKE '% is your Signhire code' ORDER BY id DESC LIMIT 1", [hMail]);
const sess = (await j(`/sign/${sg.token}/verify`, { method: 'POST', body: { code: cm.subject.slice(0, 6) } })).d.session;
await j(`/sign/${sg.token}/sign`, { method: 'POST', body: { consent: true, signature: png() } }, null, sess);
await pool.query("INSERT INTO offers (company_id, applicant_id, job_id, document_id, kind, salary, start_date) VALUES (?, ?, ?, ?, 'contract', 'RWF 650,000 per month', '2027-02-01')", [co.id, ins.insertId, job.id, docId]);
await j(`/careers/applicants/${ins.insertId}/stage`, { method: 'PUT', body: { stage_id: hiredStage.id } }, A);
const conv = await j(`/people/convert/${ins.insertId}`, { method: 'POST' }, A);
ok('a hired candidate becomes an employee with one click', conv.status === 201 && conv.d.employee_id > 0 && conv.d.files === 3, conv.d);
const h = (await j(`/people/employees/${conv.d.employee_id}`, {}, A)).d.employee;
const [[acct]] = await pool.query('SELECT id, role FROM users WHERE email = ?', [hMail]);
ok('the profile is filled in from the application, their details and the contract', h.first_name === 'Hana' && h.last_name === 'Hired Uwase' && h.email === hMail && h.phone === '+250780000077' && h.job_title === job.title && h.status === 'active'
  && h.joining_date === '2027-01-11' && h.personal.gender === 'Female' && h.personal.date_of_birth === '1995-07-21' && h.personal.education_level === 'BSc Nursing' && h.identification.citizenship === 'Rwandan'
  && h.work.salary === 'RWF 650,000 per month' && h.work.probation_end_date === '2027-04-11' && h.applicant_id === ins.insertId, h);
ok('it is the same sign-in account', h.user_id === acct.id && acct.role === 'candidate');
const hd = (await j(`/people/employees/${conv.d.employee_id}/documents`, {}, A)).d;
const inFolder = (name) => hd.files.filter((f) => f.folder_id === hd.folders.find((x) => x.name === name)?.id);
ok('CV and diploma are filed under Recruitment, the signed contract under Contracts', inFolder('Recruitment').map((f) => f.name).sort().join() === 'Degree.pdf,Hana CV.pdf' && inFolder('Contracts').length === 1 && /Employment contract \(signed\)\.pdf/.test(inFolder('Contracts')[0].name) && inFolder('Contracts')[0].source === 'contract', hd.files);
const again = await j(`/people/convert/${ins.insertId}`, { method: 'POST' }, A);
ok('converting twice is refused and points at the employee', again.status === 409 && again.d.employee_id === conv.d.employee_id && (await j(`/people/convert/${ins.insertId}`, {}, A)).d.employee_id === conv.d.employee_id, again.d);
ok('an unknown applicant is not found', (await j('/people/convert/99999999', { method: 'POST' }, A)).status === 404);

// ---- who may, removing, and leaving things tidy
const [[asr]] = await pool.query("SELECT id, permissions FROM users WHERE email = 'assessor@exam.local'");
const perms = typeof asr.permissions === 'string' ? JSON.parse(asr.permissions || '{}') : (asr.permissions || {});
await pool.query('UPDATE users SET permissions = ? WHERE id = ?', [JSON.stringify({ ...perms, manage_people: true }), asr.id]);
ok('an assessor with the permission manages employees, but only an admin removes one', (await j('/people/employees', {}, AS)).status === 200 && (await j(`/people/employees/${ines.id}`, { method: 'DELETE' }, AS)).status === 403);
await pool.query('UPDATE users SET permissions = ? WHERE id = ?', [asr.permissions == null ? null : (typeof asr.permissions === 'string' ? asr.permissions : JSON.stringify(asr.permissions)), asr.id]);
ok('an admin removes an employee', (await j(`/people/employees/${ines.id}`, { method: 'DELETE' }, A)).status === 200 && (await j(`/people/employees/${ines.id}`, {}, A)).status === 404);
await j(`/people/employees/${boss.d.id}`, { method: 'DELETE' }, A);
ok('removing a supervisor leaves their team without one', (await j(`/people/employees/${emp.d.id}`, {}, A)).d.employee.supervisor_id === null);

for (const id of [emp.d.id, conv.d.employee_id]) await j(`/people/employees/${id}`, { method: 'DELETE' }, A);
await pool.query('DELETE FROM applicants WHERE id = ?', [ins.insertId]);
if (!co.careers_enabled) await j(`/super/companies/${co.id}/careers`, { method: 'POST', body: { enabled: false } }, S);
await j(`/super/companies/${co.id}/people`, { method: 'POST', body: { enabled: !!co.people_enabled } }, S);
console.log(out.join('\n'));
await pool.end();
