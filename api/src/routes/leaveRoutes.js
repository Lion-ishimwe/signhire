// Leave (People, phase 2): settings, requests and approvals, balances,
// adjustments, carried days, import and export. See people/leave.js for the rules.
import { Router } from 'express';
import ExcelJS from 'exceljs';
import { pool } from '../db.js';
import { requireAuth } from '../auth.js';
import { audit } from '../audit.js';
import { REQ, shape, notifyApprovers, decide } from '../people/leaveFlow.js';
import { passOver } from '../people/away.js';
import { sendLeaveReminders, sendPlanReminders } from '../people/leaveReminders.js';
import { decodeFile, sniffDoc, saveUpload, uploadPath, MIME, MAX_CV_BYTES } from '../uploads.js';
import { moduleEnabled, canManage, employeeOfUser, str } from '../people/core.js';
import {
  fail, today, getSettings, saveSettings, listTypes, cleanType, holidaySet, countDays, balancesFor, ensureCarried,
  listApprovers, chainFor, parseChain, employeesFor, cleanDay, resetCarried, statementFor, forecastFor,
} from '../people/leave.js';

const router = Router();
router.use(requireAuth);
// everyone in an organisation with People on may use leave; HR manages it
router.use(async (req, res, next) => {
  if (!req.user.company_id || !(await moduleEnabled(req.user.company_id))) return res.status(403).json({ error: 'The People module is not enabled for your organisation' });
  req.hr = await canManage(req.user);
  req.me = await employeeOfUser(req.user.id);
  next();
});
const hr = (req, res, next) => (req.hr ? next() : res.status(403).json({ error: 'You do not have access to People' }));
const wrap = (fn) => async (req, res) => { try { await fn(req, res); } catch (e) { if (!e.status) throw e; res.status(e.status).json({ error: e.message }); } };
const thisYear = () => Number(today().slice(0, 4));
const yearOf = (v) => { const y = parseInt(v, 10); return y >= 2000 && y <= 2100 ? y : thisYear(); };
const xlsx = (res, name, wb) => wb.xlsx.writeBuffer().then((b) => {
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
  res.send(Buffer.from(b));
});
const headRow = (ws) => ws.getRow(1).eachCell((c) => { c.font = { bold: true, color: { argb: 'FFFFFFFF' } }; c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0055FF' } }; });
const cellText = (v) => {
  if (v == null) return '';
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === 'object') return String(v.text ?? v.result ?? (Array.isArray(v.richText) ? v.richText.map((x) => x.text).join('') : ''));
  return String(v).trim();
};
async function readSheet(req) {
  const buffer = decodeFile(req.body?.file);
  if (!buffer?.length) throw fail(400, 'Choose the Excel file');
  if (buffer.length > MAX_CV_BYTES) throw fail(400, 'The file is larger than 5 MB');
  const wb = new ExcelJS.Workbook();
  try { await wb.xlsx.load(buffer); } catch { throw fail(400, 'This is not an Excel (.xlsx) file'); }
  const ws = wb.worksheets[0];
  if (!ws) throw fail(400, 'The file has no sheet');
  const head = Array.from(ws.getRow(1).values).slice(1).map((h) => cellText(h).toLowerCase().replace(/\s*\(.*\)|\s*\*/g, '')); // Array.from: a blank header cell is a hole
  const rows = [];
  for (let n = 2; n <= Math.min(ws.rowCount, 5001); n++) {
    const o = Object.fromEntries(head.map((h, i) => [h, cellText(ws.getRow(n).getCell(i + 1).value)]));
    if (Object.values(o).some(Boolean)) rows.push({ n, ...o });
  }
  return rows;
}

const viewerOf = (req) => ({ hr: req.hr, employeeId: req.me?.id || null });

// Who is out today and in the next 30 days
async function whoIsOut(companyId) {
  const [rows] = await pool.query(`${REQ} WHERE r.company_id = ? AND r.status = 'approved' AND r.end_date >= CURDATE() AND r.start_date <= DATE_ADD(CURDATE(), INTERVAL 30 DAY) ORDER BY r.start_date`, [companyId]);
  const t = today();
  const lite = (r) => ({ id: r.id, employee_id: r.employee_id, employee: r.employee, job_title: r.job_title, type: r.type, start_date: r.start_date, end_date: r.end_date, days: Number(r.days), backup: r.backup });
  return { today: rows.filter((r) => r.start_date <= t).map(lite), upcoming: rows.filter((r) => r.start_date > t).map(lite) };
}

// ================= everyone: my leave =================
router.get('/me', wrap(async (req, res) => {
  const year = yearOf(req.query.year);
  const cid = req.user.company_id;
  let balances = [], requests = [];
  if (req.me) {
    if (year === thisYear()) await ensureCarried(cid, [req.me.id], year);
    balances = (await balancesFor(cid, [req.me.id], year)).get(req.me.id) || [];
    const [mine] = await pool.query(`${REQ} WHERE r.company_id = ? AND r.employee_id = ? AND (YEAR(r.start_date) = ? OR r.status = 'pending') ORDER BY r.start_date DESC, r.id DESC`, [cid, req.me.id, year]);
    requests = mine.map((r) => shape(r, viewerOf(req)));
  }
  // what waits for my decision: my step in someone's chain
  const [pending] = req.me ? await pool.query(`${REQ} WHERE r.company_id = ? AND r.status = 'pending' AND r.employee_id <> ? ORDER BY r.created_at`, [cid, req.me.id]) : [[]];
  const approvals = pending.map((r) => shape(r, { employeeId: req.me?.id })).filter((r) => r.can_decide);
  const people = req.me ? (await employeesFor(cid)).filter((p) => p.id !== req.me.id && p.status === 'active').map((p) => ({ id: p.id, name: p.name })) : [];
  const { custom } = await getSettings(cid);
  // who is away is for the organisation's own people: not for outside candidates or guests
  const out = req.me || req.hr ? await whoIsOut(cid) : { today: [], upcoming: [] };
  res.json({ is_employee: !!req.me, employee_id: req.me?.id || null, hr: req.hr, year, balances, requests, approvals, out, people,
    rules: { past_requests: custom.past_requests, negative: custom.negative, borrow_days: custom.borrow_days, min_service_months: custom.min_service_months } });
}));

// Preview: how many working days between two dates
router.get('/days', wrap(async (req, res) => {
  const a = cleanDay(req.query.from), b = cleanDay(req.query.to);
  if (!a || !b || b < a) return res.json({ days: 0 });
  const n = countDays(a, b, await getSettings(req.user.company_id), await holidaySet(req.user.company_id, a, b));
  res.json({ days: req.query.half === '1' && a === b && n === 1 ? 0.5 : n });
}));

export async function createRequest(req, body, { imported = false } = {}) {
  const cid = req.user.company_id;
  const forOther = body.employee_id && Number(body.employee_id) !== req.me?.id;
  if (forOther && !req.hr) throw fail(403, 'Only HR can request leave for someone else');
  const employeeId = forOther ? Number(body.employee_id) : req.me?.id;
  if (!employeeId) throw fail(400, 'You have no employee profile to request leave with');
  const [employee] = await employeesFor(cid, [employeeId]);
  if (!employee) throw fail(404, 'Employee not found');
  const type = (await listTypes(cid)).find((t) => t.id === Number(body.type_id) && t.active);
  if (!type) throw fail(400, 'Choose a leave type');
  const start = cleanDay(body.start_date), end = cleanDay(body.end_date);
  if (!start || !end) throw fail(400, 'Give the first and the last day of leave');
  if (end < start) throw fail(400, 'The last day cannot be before the first day');
  if (start.slice(0, 4) !== end.slice(0, 4)) throw fail(400, 'A request cannot run over two years: make one request per year');
  const settings = await getSettings(cid);
  const rules = settings.custom;
  // an employee asks for the future, unless the organisation allows requests in the past; HR may always record leave already taken
  if (!req.hr && start < today() && !rules.past_requests) throw fail(400, 'Leave cannot start in the past. Ask HR to record leave already taken.');
  // a minimum time worked before leave can be requested
  if (!req.hr && rules.min_service_months > 0 && employee.joining_date) {
    const from = new Date(`${employee.joining_date}T00:00:00Z`); from.setUTCMonth(from.getUTCMonth() + rules.min_service_months);
    const earliest = from.toISOString().slice(0, 10);
    if (start < earliest) throw fail(400, `Leave can be requested after ${rules.min_service_months} month${rules.min_service_months === 1 ? '' : 's'} of service: from ${earliest}`);
  }
  let days = countDays(start, end, settings, await holidaySet(cid, start, end));
  if (!days) throw fail(400, 'There is no working day between these dates');
  const half = !!body.half_day && start === end;
  if (half) days = 0.5;
  const [[clash]] = await pool.query("SELECT id FROM leave_requests WHERE employee_id = ? AND status IN ('pending','approved') AND start_date <= ? AND end_date >= ? LIMIT 1", [employeeId, end, start]);
  if (clash) throw fail(409, 'These dates overlap leave that was already requested');
  const year = Number(start.slice(0, 4));
  if (year === thisYear()) await ensureCarried(cid, [employeeId], year);
  // judged as of the day the leave starts, so leave earned over time can be booked ahead
  const bal = (await balancesFor(cid, [employeeId], year, start > today() ? start : today())).get(employeeId)?.find((b) => b.type_id === type.id);
  if (!bal) throw fail(400, `${type.name} does not apply to ${forOther ? employee.name : 'you'}`);
  // an employee cannot ask for more than they have, or than they may borrow; HR can (it shows as a negative balance)
  const floor = rules.negative ? -rules.borrow_days : 0;
  if (!req.hr && bal.remaining - bal.pending - days < floor) {
    throw fail(400, `Not enough days: ${Math.max(0, bal.remaining - bal.pending)} left of ${type.name}${rules.negative ? `, and up to ${rules.borrow_days} can be borrowed` : ''}; ${days} asked`);
  }
  let backupId = Number(body.backup_id) || null;
  if (backupId) { const [bk] = await employeesFor(cid, [backupId]); if (!bk || bk.id === employeeId) backupId = null; }
  let att = { path: null, name: null, ext: null };
  if (body.attachment?.data) {
    const buffer = decodeFile(body.attachment.data);
    if (!buffer?.length || buffer.length > MAX_CV_BYTES) throw fail(400, 'The attachment must be under 5 MB');
    const ext = sniffDoc(buffer, { images: true });
    if (!ext) throw fail(400, 'Attach a PDF, Word, JPG or PNG file');
    att = { path: await saveUpload({ companyId: cid, kind: 'leave', buffer, ext }), name: str(body.attachment.name, 190) || `attachment.${ext}`, ext };
  } else if (type.needs_attachment && !imported && !req.hr) throw fail(400, `${type.name} needs a supporting document`);
  // imported history and leave recorded by HR are approved as they stand
  const direct = imported || (req.hr && forOther && body.approved === true);
  const chain = direct ? [] : await chainFor(cid, employee);
  // an approver who is on leave today: their cover is asked, or the step is passed over
  const step = !direct && rules.skip_away && chain.length ? (await passOver({ companyId: cid, chain, step: 1, requesterId: employeeId })).step : 1;
  const [r] = await pool.query(
    `INSERT INTO leave_requests (company_id, employee_id, type_id, start_date, end_date, half_day, days, backup_id, reason, attachment_path, attachment_name, attachment_ext, status, chain, current_step,
                                 requested_by, requested_by_name, source, decided_by_name, decided_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [cid, employeeId, type.id, start, end, half ? 1 : 0, days, backupId, str(body.reason, 1000) || null, att.path, att.name, att.ext, direct ? 'approved' : 'pending', JSON.stringify(chain), step,
      req.user.id, req.user.name || req.user.email, imported ? 'import' : forOther ? 'hr' : 'request', direct ? (req.user.name || req.user.email) : null, direct ? new Date() : null]);
  if (!direct) await notifyApprovers({ id: r.insertId, company_id: cid, employee: employee.name, type: type.name, days, start_date: start, end_date: end, reason: str(body.reason, 1000), backup: null }, chain.filter((c) => c.order === step && c.status === 'waiting'));
  if (direct) await resetCarried(cid, employeeId, year); // leave recorded for a past year changes what was carried
  return r.insertId;
}
router.post('/requests', wrap(async (req, res) => {
  const id = await createRequest(req, req.body || {});
  const [[row]] = await pool.query(`${REQ} WHERE r.id = ?`, [id]);
  res.status(201).json(shape(row, viewerOf(req)));
}));

async function loadRequest(req) {
  const [[r]] = await pool.query(`${REQ} WHERE r.id = ? AND r.company_id = ?`, [req.params.id, req.user.company_id]);
  if (!r) throw fail(404, 'Leave request not found');
  return r;
}
router.post('/requests/:id/approve', wrap(async (req, res) => {
  const r = await loadRequest(req);
  res.json(await decide({ r, action: 'approve', viewer: viewerOf(req), who: req.user.name || req.user.email, user: req.user }));
}));
router.post('/requests/:id/decline', wrap(async (req, res) => {
  const r = await loadRequest(req);
  await decide({ r, action: 'decline', reason: req.body?.reason, viewer: viewerOf(req), who: req.user.name || req.user.email, user: req.user });
  res.json({ ok: true });
}));
router.post('/requests/:id/cancel', wrap(async (req, res) => {
  const r = await loadRequest(req);
  if (!shape(r, viewerOf(req)).can_cancel) throw fail(r.employee_id === req.me?.id || req.hr ? 409 : 403, 'This request can no longer be cancelled');
  const [saved] = await pool.query("UPDATE leave_requests SET status = 'cancelled', decided_by_name = ?, decided_at = NOW() WHERE id = ? AND status = ?", [req.user.name || req.user.email, r.id, r.status]);
  if (!saved.affectedRows) throw fail(409, 'This request changed a moment ago. Refresh to see where it stands.');
  if (r.status === 'approved') await resetCarried(req.user.company_id, r.employee_id, Number(r.start_date.slice(0, 4)));
  audit(req.user, 'leave_cancelled', `${r.type} of ${r.employee} (${r.start_date} to ${r.end_date}) cancelled`);
  res.json({ ok: true });
}));
router.get('/requests/:id/attachment', wrap(async (req, res) => {
  const [[r]] = await pool.query('SELECT employee_id, chain, attachment_path, attachment_name, attachment_ext FROM leave_requests WHERE id = ? AND company_id = ?', [req.params.id, req.user.company_id]);
  const allowed = r && (req.hr || r.employee_id === req.me?.id || parseChain(r.chain).some((c) => c.employee_id === req.me?.id));
  if (!allowed || !r.attachment_path) throw fail(404, 'No attachment');
  res.setHeader('Content-Type', MIME[r.attachment_ext] || 'application/octet-stream');
  res.setHeader('Content-Disposition', `attachment; filename="${String(r.attachment_name).replace(/[^\w.\- ]+/g, '_')}"`);
  res.sendFile(uploadPath(r.attachment_path), (err) => { if (err && !res.headersSent) res.status(404).json({ error: 'The file is missing on the server' }); });
}));

// ================= everyone: leave plans =================
// A plan is leave someone intends to take. It is not a request: nobody approves it
// and it takes no days. Who sees the plans of others is a setting; HR always does.
const PLAN = `SELECT p.id, p.employee_id, p.type_id, DATE_FORMAT(p.start_date, '%Y-%m-%d') AS start_date, DATE_FORMAT(p.end_date, '%Y-%m-%d') AS end_date, p.note, p.created_at,
    CONCAT(e.first_name, ' ', e.last_name) AS employee, d.name AS department, t.name AS type
  FROM leave_plans p JOIN employees e ON e.id = p.employee_id AND e.deleted_at IS NULL LEFT JOIN departments d ON d.id = e.department_id LEFT JOIN leave_types t ON t.id = p.type_id`;
async function cleanPlan(req) {
  const b = req.body || {};
  const start = cleanDay(b.start_date), end = cleanDay(b.end_date);
  if (!start || !end) throw fail(400, 'Choose the first and the last day');
  if (end < start) throw fail(400, 'The last day cannot be before the first day');
  if (end < today()) throw fail(400, 'A plan is for leave that is still to come');
  if ((new Date(end) - new Date(start)) / 86400000 > 366) throw fail(400, 'A plan cannot be longer than a year');
  let typeId = null;
  if (Number(b.type_id) > 0) {
    const [[t]] = await pool.query('SELECT id FROM leave_types WHERE id = ? AND company_id = ? AND active = 1', [Number(b.type_id), req.user.company_id]);
    if (!t) throw fail(400, 'That leave type is not in use');
    typeId = t.id;
  }
  return { start, end, typeId, note: str(b.note, 300) || null };
}
// Whose plans may this person see: HR all; everyone when switched on; a chosen person all;
// a supervisor the people under them (at any depth); and always their own.
async function planSeer(req, rule) {
  if (req.hr || rule.everyone || (!!req.me && rule.people.includes(req.me.id))) return () => true;
  const under = new Set();
  if (req.me && rule.supervisors) {
    const people = await employeesFor(req.user.company_id);
    const boss = new Map(people.map((p) => [p.id, p.supervisor_id]));
    for (const p of people) { let up = boss.get(p.id), hops = 0; while (up && hops++ < 20) { if (up === req.me.id) { under.add(p.id); break; } up = boss.get(up); } }
  }
  return (employeeId) => employeeId === req.me?.id || under.has(employeeId);
}
// One month as a calendar: a line per person, with their plans and the leave they already requested
router.get('/plans/calendar', wrap(async (req, res) => {
  const cid = req.user.company_id;
  const settings = await getSettings(cid);
  const rule = settings.custom.plans;
  const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(String(req.query.month)) ? req.query.month : today().slice(0, 7);
  const [y, m] = month.split('-').map(Number);
  const count = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const first = `${month}-01`, last = `${month}-${String(count).padStart(2, '0')}`;
  const holidays = await holidaySet(cid, first, last);
  const days = Array.from({ length: count }, (_, i) => { const date = `${month}-${String(i + 1).padStart(2, '0')}`; return { date, off: !settings.working_days.includes(new Date(`${date}T00:00:00Z`).getUTCDay()) || holidays.has(date) }; });
  if (!rule.enabled || (!req.me && !req.hr)) return res.json({ enabled: rule.enabled, month, today: today(), days, people: [] });
  const can = await planSeer(req, rule);
  const [plans] = await pool.query(`${PLAN} WHERE p.company_id = ? AND p.start_date <= ? AND p.end_date >= ? ORDER BY p.start_date LIMIT 3000`, [cid, last, first]);
  const [leave] = await pool.query(
    `SELECT r.id, r.employee_id, r.status, DATE_FORMAT(r.start_date, '%Y-%m-%d') AS start_date, DATE_FORMAT(r.end_date, '%Y-%m-%d') AS end_date, t.name AS type,
            CONCAT(e.first_name, ' ', e.last_name) AS employee, d.name AS department
     FROM leave_requests r JOIN employees e ON e.id = r.employee_id AND e.deleted_at IS NULL JOIN leave_types t ON t.id = r.type_id LEFT JOIN departments d ON d.id = e.department_id
     WHERE r.company_id = ? AND r.status IN ('pending', 'approved') AND r.start_date <= ? AND r.end_date >= ? ORDER BY r.start_date LIMIT 3000`, [cid, last, first]);
  const people = new Map();
  const put = (row, kind) => {
    if (!can(row.employee_id)) return;
    if (!people.has(row.employee_id)) people.set(row.employee_id, { id: row.employee_id, name: row.employee, department: row.department || null, mine: row.employee_id === req.me?.id, items: [] });
    people.get(row.employee_id).items.push({ kind, id: row.id, type: row.type || null, start_date: row.start_date, end_date: row.end_date });
  };
  for (const p of plans) put(p, 'plan');
  for (const r of leave) put(r, r.status);
  res.json({ enabled: true, month, today: today(), days, people: [...people.values()].sort((a, b) => (a.mine === b.mine ? a.name.localeCompare(b.name) : a.mine ? -1 : 1)) });
}));
router.get('/plans', wrap(async (req, res) => {
  const cid = req.user.company_id;
  const settings = await getSettings(cid);
  const rule = settings.custom.plans;
  const types = (await listTypes(cid)).filter((t) => t.active).map((t) => ({ id: t.id, name: t.name }));
  const seen_by = rule.everyone ? 'everyone' : rule.supervisors && rule.people.length ? 'supervisors_people' : rule.supervisors ? 'supervisors' : rule.people.length ? 'people' : 'hr';
  if (!rule.enabled || (!req.me && !req.hr)) return res.json({ enabled: rule.enabled, is_employee: !!req.me, hr: req.hr, seen_by, types, mine: [], others: [] });
  const [rows] = await pool.query(`${PLAN} WHERE p.company_id = ? AND p.end_date >= CURDATE() ORDER BY p.start_date, p.id LIMIT 2000`, [cid]);
  const can = await planSeer(req, rule);
  const visible = rows.filter((p) => can(p.employee_id));
  const holidays = visible.length ? await holidaySet(cid, visible[0].start_date, visible.reduce((m, p) => (p.end_date > m ? p.end_date : m), visible[0].end_date)) : new Set();
  const shapePlan = (p) => ({ id: p.id, employee_id: p.employee_id, employee: p.employee, department: p.department, type_id: p.type_id, type: p.type, start_date: p.start_date, end_date: p.end_date, note: p.note, days: countDays(p.start_date, p.end_date, settings, holidays) });
  res.json({ enabled: true, is_employee: !!req.me, hr: req.hr, seen_by, types,
    mine: visible.filter((p) => p.employee_id === req.me?.id).map(shapePlan), others: visible.filter((p) => p.employee_id !== req.me?.id).map(shapePlan) });
}));
const plansOn = async (req) => { if (!(await getSettings(req.user.company_id)).custom.plans.enabled) throw fail(403, 'Leave plans are switched off for your organisation'); };
router.post('/plans', wrap(async (req, res) => {
  await plansOn(req);
  if (!req.me) throw fail(403, 'You have no employee profile to plan leave with');
  const p = await cleanPlan(req);
  const [[clash]] = await pool.query('SELECT id FROM leave_plans WHERE employee_id = ? AND start_date <= ? AND end_date >= ? LIMIT 1', [req.me.id, p.end, p.start]);
  if (clash) throw fail(409, 'You already have a plan on these dates');
  const [r] = await pool.query('INSERT INTO leave_plans (company_id, employee_id, type_id, start_date, end_date, note) VALUES (?, ?, ?, ?, ?, ?)', [req.user.company_id, req.me.id, p.typeId, p.start, p.end, p.note]);
  audit(req.user, 'leave_plan', `Planned leave from ${p.start} to ${p.end}`);
  res.status(201).json({ id: r.insertId });
}));
router.put('/plans/:id', wrap(async (req, res) => {
  await plansOn(req);
  const [[cur]] = await pool.query('SELECT id, employee_id FROM leave_plans WHERE id = ? AND company_id = ?', [req.params.id, req.user.company_id]);
  if (!cur || cur.employee_id !== req.me?.id) throw fail(404, 'Plan not found');
  const p = await cleanPlan(req);
  const [[clash]] = await pool.query('SELECT id FROM leave_plans WHERE employee_id = ? AND id <> ? AND start_date <= ? AND end_date >= ? LIMIT 1', [cur.employee_id, cur.id, p.end, p.start]);
  if (clash) throw fail(409, 'You already have a plan on these dates');
  // dates that move are asked about again when their own time comes
  await pool.query('UPDATE leave_plans SET reminded_at = IF(start_date = ?, reminded_at, NULL), type_id = ?, start_date = ?, end_date = ?, note = ? WHERE id = ?', [p.start, p.typeId, p.start, p.end, p.note, cur.id]);
  res.json({ ok: true });
}));
// The owner removes their plan; HR may remove any
router.delete('/plans/:id', wrap(async (req, res) => {
  const [[cur]] = await pool.query('SELECT id, employee_id FROM leave_plans WHERE id = ? AND company_id = ?', [req.params.id, req.user.company_id]);
  if (!cur || (cur.employee_id !== req.me?.id && !req.hr)) throw fail(404, 'Plan not found');
  await pool.query('DELETE FROM leave_plans WHERE id = ?', [cur.id]);
  audit(req.user, 'leave_plan', `Removed leave plan #${cur.id}`);
  res.json({ ok: true });
}));

// ================= leave history of an employee =================
// Every leave of a year, whatever became of it. HR reads anyone's and everyone their own;
// supervisors (the people under them) and chosen people only when Leave settings allow it.
router.get('/history/people', wrap(async (req, res) => {
  const rule = (await getSettings(req.user.company_id)).custom.history;
  if (!req.me && !req.hr) return res.json({ people: [] });
  const can = await planSeer(req, { everyone: false, supervisors: rule.supervisors, people: rule.people });
  const people = (await employeesFor(req.user.company_id)).filter((p) => p.id !== req.me?.id && can(p.id));
  res.json({ people: people.map((p) => ({ id: p.id, name: p.name, employee_no: p.employee_no || null, department: p.department || null })) });
}));
// The employee whose history is asked for, when this person may read it
async function historyOf(req) {
  const cid = req.user.company_id;
  const id = Number(req.params.employeeId);
  const rule = (await getSettings(cid)).custom.history;
  const can = await planSeer(req, { everyone: false, supervisors: rule.supervisors, people: rule.people });
  const [[e]] = Number.isInteger(id) ? await pool.query(
    `SELECT e.id, e.employee_no, e.job_title, CONCAT(e.first_name, ' ', e.last_name) AS name, d.name AS department
     FROM employees e LEFT JOIN departments d ON d.id = e.department_id WHERE e.id = ? AND e.company_id = ? AND e.deleted_at IS NULL`, [id, cid]) : [[]];
  // someone who may not look is told the same as for a person who does not exist
  if (!e || !can(e.id)) throw fail(404, 'Leave history not found');
  return e;
}
// What the balances would be on a later day, up to the end of next year
router.get('/history/:employeeId/forecast', wrap(async (req, res) => {
  const e = await historyOf(req);
  const date = cleanDay(req.query.date);
  if (!date || date < today() || date > `${thisYear() + 1}-12-31`) throw fail(400, `Choose a day between today and 31 December ${thisYear() + 1}`);
  await ensureCarried(req.user.company_id, [e.id], thisYear());
  res.json({ date, estimate: Number(date.slice(0, 4)) > thisYear(), types: await forecastFor(req.user.company_id, e.id, date) });
}));
router.get('/history/:employeeId', wrap(async (req, res) => {
  const cid = req.user.company_id;
  const e = await historyOf(req);
  const [yrs] = await pool.query('SELECT DISTINCT YEAR(start_date) AS y FROM leave_requests WHERE company_id = ? AND employee_id = ? ORDER BY y DESC', [cid, e.id]);
  const years = [...new Set([thisYear(), ...yrs.map((r) => r.y)])].sort((a, b) => b - a);
  const year = years.includes(Number(req.query.year)) ? Number(req.query.year) : thisYear();
  if (year === thisYear()) await ensureCarried(cid, [e.id], year);
  const balances = (await balancesFor(cid, [e.id], year)).get(e.id) || [];
  const [rows] = await pool.query(`${REQ} WHERE r.company_id = ? AND r.employee_id = ? AND YEAR(r.start_date) = ? ORDER BY r.start_date DESC, r.id DESC`, [cid, e.id, year]);
  const requests = rows.map((r) => ({ id: r.id, type: r.type, start_date: r.start_date, end_date: r.end_date, days: Number(r.days), status: r.status, reason: r.reason, source: r.source,
    requested_by_name: r.requested_by_name, decided_by_name: r.decided_by_name, decided_at: r.decided_at, decline_reason: r.decline_reason }));
  const sum = (status) => Math.round(requests.filter((r) => r.status === status).reduce((a, r) => a + r.days, 0) * 100) / 100;
  res.json({ employee: e, year, years, balances, requests, totals: { taken: sum('approved'), pending: sum('pending') }, statement: await statementFor(cid, e.id, year), today: today() });
}));

// ================= HR =================
// ---- settings
const settingsOf = async (cid) => {
  const [holidays] = await pool.query("SELECT id, DATE_FORMAT(day, '%Y-%m-%d') AS day, name FROM leave_holidays WHERE company_id = ? ORDER BY day", [cid]);
  const [departments] = await pool.query('SELECT id, name FROM departments WHERE company_id = ? ORDER BY name', [cid]);
  const [branches] = await pool.query('SELECT id, name FROM branches WHERE company_id = ? ORDER BY name', [cid]);
  return { ...(await getSettings(cid)), types: await listTypes(cid), holidays, approvers: await listApprovers(cid), departments, branches,
    people: (await employeesFor(cid)).map((p) => ({ id: p.id, name: p.name, employee_no: p.employee_no || null, department: p.department || null })) };
};
router.get('/settings', hr, wrap(async (req, res) => { res.json(await settingsOf(req.user.company_id)); }));
router.put('/settings', hr, wrap(async (req, res) => {
  await saveSettings(req.user.company_id, req.body);
  audit(req.user, 'leave_settings', `Leave settings changed (${Object.keys(req.body || {}).join(', ') || 'nothing'})`);
  res.json(await settingsOf(req.user.company_id));
}));
// Send the reminders of upcoming leave now (they also go out by themselves, every hour)
router.post('/reminders/run', hr, wrap(async (req, res) => { res.json({ sent: await sendLeaveReminders(req.user.company_id), plans: await sendPlanReminders(req.user.company_id) }); }));
router.post('/types', hr, wrap(async (req, res) => {
  const t = cleanType(req.body);
  const [[dup]] = await pool.query('SELECT id FROM leave_types WHERE company_id = ? AND name = ? AND employee_group = ?', [req.user.company_id, t.name, t.employee_group]);
  if (dup) throw fail(409, `${t.name} already exists for this group`);
  const [r] = await pool.query('INSERT INTO leave_types (company_id, name, accrual, employee_group, days, frequency, carry_over, needs_attachment, active, color, icon) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [req.user.company_id, t.name, t.accrual, t.employee_group, t.days, t.frequency, t.carry_over, t.needs_attachment, t.active, t.color, t.icon]);
  audit(req.user, 'leave_type', `Leave type "${t.name}" added`);
  res.status(201).json({ id: r.insertId });
}));
router.put('/types/:id', hr, wrap(async (req, res) => {
  const t = cleanType(req.body);
  const [r] = await pool.query('UPDATE leave_types SET name = ?, accrual = ?, employee_group = ?, days = ?, frequency = ?, carry_over = ?, needs_attachment = ?, active = ?, color = ?, icon = ? WHERE id = ? AND company_id = ?',
    [t.name, t.accrual, t.employee_group, t.days, t.frequency, t.carry_over, t.needs_attachment, t.active, t.color, t.icon, req.params.id, req.user.company_id]);
  if (!r.affectedRows) throw fail(404, 'Leave type not found');
  audit(req.user, 'leave_type', `Leave type "${t.name}" changed`);
  res.json({ ok: true });
}));
// A type that was used is kept (switched off), so past requests keep their meaning
router.delete('/types/:id', hr, wrap(async (req, res) => {
  const [[t]] = await pool.query('SELECT id, name FROM leave_types WHERE id = ? AND company_id = ?', [req.params.id, req.user.company_id]);
  if (!t) throw fail(404, 'Leave type not found');
  const [[used]] = await pool.query('SELECT (SELECT COUNT(*) FROM leave_requests WHERE type_id = ?) + (SELECT COUNT(*) FROM leave_entries WHERE type_id = ?) AS n', [t.id, t.id]);
  if (used.n) await pool.query('UPDATE leave_types SET active = 0 WHERE id = ?', [t.id]); else await pool.query('DELETE FROM leave_types WHERE id = ?', [t.id]);
  audit(req.user, 'leave_type', `Leave type "${t.name}" ${used.n ? 'switched off' : 'deleted'}`);
  res.json({ ok: true, deactivated: !!used.n });
}));
router.post('/holidays', hr, wrap(async (req, res) => {
  const d = cleanDay(req.body?.day), name = str(req.body?.name, 120);
  if (!d || !name) throw fail(400, 'Give the date and the name of the holiday');
  await pool.query('INSERT INTO leave_holidays (company_id, day, name) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE name = VALUES(name)', [req.user.company_id, d, name]);
  res.status(201).json({ ok: true });
}));
router.delete('/holidays/:id', hr, wrap(async (req, res) => {
  await pool.query('DELETE FROM leave_holidays WHERE id = ? AND company_id = ?', [req.params.id, req.user.company_id]);
  res.json({ ok: true });
}));
async function cleanApprover(cid, body) {
  const kind = body?.kind === 'supervisor' ? 'supervisor' : 'person';
  const scope = ['company', 'department', 'branch', 'employee'].includes(body?.scope) ? body.scope : 'company';
  let approverId = null;
  if (kind === 'person') {
    const [p] = await employeesFor(cid, [Number(body?.approver_id) || 0]);
    if (!p) throw fail(400, 'Choose the person who approves');
    approverId = p.id;
  }
  let ids = [];
  if (scope !== 'company') {
    ids = [...new Set((Array.isArray(body?.scope_ids) ? body.scope_ids : []).map(Number).filter((n) => n > 0))];
    if (!ids.length) throw fail(400, `Choose at least one ${scope}`);
    const table = scope === 'department' ? 'departments' : scope === 'branch' ? 'branches' : 'employees';
    const [found] = await pool.query(`SELECT id FROM ${table} WHERE company_id = ? AND id IN (?)`, [cid, ids]);
    if (found.length !== ids.length) throw fail(400, `Unknown ${scope}`);
  }
  return { kind, approverId, scope, ids, step: Math.max(1, Math.min(9, parseInt(body?.step, 10) || 1)) };
}
router.post('/approvers', hr, wrap(async (req, res) => {
  const a = await cleanApprover(req.user.company_id, req.body);
  const [r] = await pool.query('INSERT INTO leave_approvers (company_id, kind, approver_id, scope, scope_ids, step) VALUES (?, ?, ?, ?, ?, ?)', [req.user.company_id, a.kind, a.approverId, a.scope, JSON.stringify(a.ids), a.step]);
  audit(req.user, 'leave_approver', 'Leave approver added');
  res.status(201).json({ id: r.insertId });
}));
router.put('/approvers/:id', hr, wrap(async (req, res) => {
  const a = await cleanApprover(req.user.company_id, req.body);
  const [r] = await pool.query('UPDATE leave_approvers SET kind = ?, approver_id = ?, scope = ?, scope_ids = ?, step = ? WHERE id = ? AND company_id = ?', [a.kind, a.approverId, a.scope, JSON.stringify(a.ids), a.step, req.params.id, req.user.company_id]);
  if (!r.affectedRows) throw fail(404, 'Approver not found');
  res.json({ ok: true });
}));
router.delete('/approvers/:id', hr, wrap(async (req, res) => {
  await pool.query('DELETE FROM leave_approvers WHERE id = ? AND company_id = ?', [req.params.id, req.user.company_id]);
  res.json({ ok: true });
}));

// ---- overview and all requests
router.get('/overview', hr, wrap(async (req, res) => {
  const cid = req.user.company_id;
  const [pending] = await pool.query(`${REQ} WHERE r.company_id = ? AND r.status = 'pending' ORDER BY r.created_at`, [cid]);
  const [[n]] = await pool.query("SELECT SUM(status = 'approved' AND YEAR(start_date) = YEAR(CURDATE())) AS approved, SUM(status = 'declined' AND YEAR(start_date) = YEAR(CURDATE())) AS declined, COALESCE(SUM(IF(status = 'approved' AND YEAR(start_date) = YEAR(CURDATE()), days, 0)), 0) AS days FROM leave_requests WHERE company_id = ?", [cid]);
  res.json({ pending: pending.map((r) => shape(r, viewerOf(req))), out: await whoIsOut(cid), stats: { approved: Number(n.approved) || 0, declined: Number(n.declined) || 0, days: Number(n.days) || 0 } });
}));
async function requestRows(req) {
  const where = ['r.company_id = ?'], params = [req.user.company_id];
  if (['pending', 'approved', 'declined', 'cancelled'].includes(req.query.status)) { where.push('r.status = ?'); params.push(req.query.status); }
  for (const k of ['employee_id', 'type_id']) if (Number(req.query[k]) > 0) { where.push(`r.${k} = ?`); params.push(Number(req.query[k])); }
  if (Number(req.query.department_id) > 0) { where.push('e.department_id = ?'); params.push(Number(req.query.department_id)); }
  if (cleanDay(req.query.from)) { where.push('r.end_date >= ?'); params.push(req.query.from); }
  if (cleanDay(req.query.to)) { where.push('r.start_date <= ?'); params.push(req.query.to); }
  const [rows] = await pool.query(`${REQ} WHERE ${where.join(' AND ')} ORDER BY r.start_date DESC, r.id DESC LIMIT 3000`, params);
  return withBalance(req.user.company_id, rows);
}
// Each request with the employee number, the department and what the employee has left of that
// leave type: for the year of the request when it is this year or later, otherwise for this year.
async function withBalance(cid, rows) {
  if (!rows.length) return rows;
  const ids = [...new Set(rows.map((r) => r.employee_id))];
  const [emps] = await pool.query('SELECT e.id, e.employee_no, d.name AS department FROM employees e LEFT JOIN departments d ON d.id = e.department_id WHERE e.company_id = ? AND e.id IN (?)', [cid, ids]);
  const who = new Map(emps.map((e) => [e.id, e]));
  const now = thisYear();
  const yearFor = (r) => Math.max(now, Number(r.start_date.slice(0, 4)));
  const byYear = new Map();
  for (const y of new Set(rows.map(yearFor))) {
    const mine = [...new Set(rows.filter((r) => yearFor(r) === y).map((r) => r.employee_id))];
    if (y === now) await ensureCarried(cid, mine, y);
    byYear.set(y, await balancesFor(cid, mine, y));
  }
  return rows.map((r) => {
    const b = byYear.get(yearFor(r))?.get(r.employee_id)?.find((x) => x.type_id === r.type_id);
    return { ...r, employee_no: who.get(r.employee_id)?.employee_no || null, department: who.get(r.employee_id)?.department || null, remaining: b ? b.remaining : null, balance_year: yearFor(r) };
  });
}
router.get('/requests', hr, wrap(async (req, res) => { res.json((await requestRows(req)).map((r) => shape(r, viewerOf(req)))); }));
// What the list can be narrowed by
router.get('/requests/filters', hr, wrap(async (req, res) => {
  const cid = req.user.company_id;
  const [departments] = await pool.query('SELECT id, name FROM departments WHERE company_id = ? ORDER BY name', [cid]);
  res.json({ types: (await listTypes(cid)).map((t) => ({ id: t.id, name: t.name, active: !!t.active })), departments });
}));
router.get('/requests/export', hr, wrap(async (req, res) => {
  const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet('Leave requests', { views: [{ state: 'frozen', ySplit: 1 }] });
  ws.columns = [['Employee', 26], ['Employee No', 14], ['Department', 20], ['Leave type', 22], ['From', 13], ['To', 13], ['Days', 8], ['Remaining balance', 18], ['Status', 12], ['Backup person', 22], ['Reason', 34], ['Requested by', 22], ['Decided by', 22], ['Decline reason', 30]].map(([header, width]) => ({ header, width }));
  const rows = await requestRows(req);
  for (const r of rows) ws.addRow([r.employee, r.employee_no, r.department, r.type, r.start_date, r.end_date, Number(r.days), r.remaining, r.status, r.backup, r.reason, r.requested_by_name, r.decided_by_name, r.decline_reason]);
  if ((await getSettings(req.user.company_id)).custom.signature_on_report) {
    // the signature of the last person who approved, taken from their employee profile
    const col = ws.columnCount + 1;
    ws.getColumn(col).width = 24; ws.getRow(1).getCell(col).value = 'Approver signature';
    const last = rows.map((r) => (r.status === 'approved' ? parseChain(r.chain).filter((c) => c.status === 'approved' && c.employee_id).at(-1)?.employee_id : null));
    const ids = [...new Set(last.filter(Boolean))];
    const [sigs] = ids.length ? await pool.query('SELECT id, signature FROM employees WHERE id IN (?) AND signature IS NOT NULL', [ids]) : [[]];
    const images = new Map();
    for (const sg of sigs) {
      const m = /^data:image\/(png|jpeg);base64,(.+)$/.exec(sg.signature || '');
      if (m) images.set(sg.id, wb.addImage({ base64: m[2], extension: m[1] }));
    }
    last.forEach((id, i) => { if (images.has(id)) { ws.getRow(i + 2).height = 34; ws.addImage(images.get(id), { tl: { col: col - 1 + 0.1, row: i + 1 + 0.1 }, ext: { width: 110, height: 38 } }); } });
  }
  headRow(ws);
  await xlsx(res, `leave-requests-${today()}.xlsx`, wb);
}));
// Bulk import of leave history: every line is recorded as approved leave
router.get('/requests/template', hr, wrap(async (req, res) => {
  const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet('Leave history');
  ws.columns = [['Employee email *', 30], ['Leave type *', 24], ['From (YYYY-MM-DD) *', 20], ['To (YYYY-MM-DD) *', 20], ['Reason', 30]].map(([header, width]) => ({ header, width }));
  ws.addRow(['aline.uwase@example.com', 'Annual leave', '2026-03-02', '2026-03-06', 'Family visit']);
  headRow(ws);
  await xlsx(res, 'leave-history-template.xlsx', wb);
}));
const byEmail = async (cid) => { const [rows] = await pool.query('SELECT id, email FROM employees WHERE company_id = ? AND deleted_at IS NULL', [cid]); return new Map(rows.map((r) => [r.email.toLowerCase(), r.id])); };
router.post('/requests/import', hr, wrap(async (req, res) => {
  const rows = await readSheet(req);
  const emails = await byEmail(req.user.company_id), types = await listTypes(req.user.company_id);
  let created = 0; const skipped = [];
  for (const row of rows) {
    try {
      const employeeId = emails.get(String(row['employee email'] || '').toLowerCase());
      if (!employeeId) throw fail(400, 'No employee with this email');
      const type = types.find((t) => t.name.toLowerCase() === String(row['leave type'] || '').toLowerCase());
      if (!type) throw fail(400, `Unknown leave type "${row['leave type'] || ''}"`);
      await createRequest(req, { employee_id: employeeId, type_id: type.id, start_date: row.from, end_date: row.to, reason: row.reason }, { imported: true });
      created++;
    } catch (e) { if (!e.status) throw e; skipped.push({ row: row.n, name: row['employee email'] || '', reason: e.message }); }
  }
  audit(req.user, 'leave_imported', `${created} leave request(s) imported${skipped.length ? `, ${skipped.length} skipped` : ''}`);
  res.json({ created, skipped });
}));

// ---- balances
async function allBalances(req) {
  const year = yearOf(req.query.year);
  const cid = req.user.company_id;
  const ids = Number(req.params.id) > 0 ? [Number(req.params.id)] : null;
  if (year === thisYear()) await ensureCarried(cid, ids, year);
  const people = (await employeesFor(cid, ids)).filter((p) => ids || !['terminated', 'deceased', 'retired'].includes(p.status));
  const map = await balancesFor(cid, people.map((p) => p.id), year);
  return { year, types: (await listTypes(cid)).filter((t) => t.active), employees: people.map((p) => ({ id: p.id, name: p.name, department: p.department, group: p.employee_group || null, balances: map.get(p.id) || [] })) };
}
router.get('/balances', hr, wrap(async (req, res) => { res.json(await allBalances(req)); }));
router.get('/employees/:id/balances', hr, wrap(async (req, res) => {
  const d = await allBalances(req);
  if (!d.employees.length) throw fail(404, 'Employee not found');
  res.json({ year: d.year, balances: d.employees[0].balances });
}));
// One sheet per leave type
router.get('/balances/export', hr, wrap(async (req, res) => {
  const d = await allBalances(req);
  const wb = new ExcelJS.Workbook();
  for (const t of d.types) {
    const ws = wb.addWorksheet(`${t.name}${t.employee_group !== 'all' ? ` (${t.employee_group})` : ''}`.replace(/[\\/*?:[\]]/g, ' ').slice(0, 31), { views: [{ state: 'frozen', ySplit: 1 }] });
    ws.columns = [['Employee', 28], ['Department', 22], ['Entitlement', 13], ['Carried', 10], ['Adjustments', 13], ['Taken', 9], ['Pending', 9], ['Remaining', 11]].map(([header, width]) => ({ header, width }));
    for (const e of d.employees) { const b = e.balances.find((x) => x.type_id === t.id); if (b) ws.addRow([e.name, e.department, b.entitlement, b.carried, b.adjustments, b.used, b.pending, b.remaining]); }
    headRow(ws);
  }
  if (!d.types.length) wb.addWorksheet('Balances');
  await xlsx(res, `leave-balances-${d.year}.xlsx`, wb);
}));

// ---- add / deduct
async function addAdjustment(req, body) {
  const cid = req.user.company_id;
  const [employee] = await employeesFor(cid, [Number(body.employee_id) || 0]);
  if (!employee) throw fail(400, 'Choose an employee');
  const type = (await listTypes(cid)).find((t) => t.id === Number(body.type_id));
  if (!type) throw fail(400, 'Choose a leave type');
  const days = Number(body.days);
  if (!Number.isFinite(days) || days <= 0 || days > 366) throw fail(400, 'Days must be a number above 0');
  const kind = body.direction === 'deduct' ? 'deduct' : 'add';
  const [r] = await pool.query('INSERT INTO leave_entries (company_id, employee_id, type_id, year, kind, days, recurring, reason, created_by, created_by_name) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [cid, employee.id, type.id, yearOf(body.year), kind, Math.round(days * 100) / 100, body.recurring ? 1 : 0, str(body.reason, 300) || null, req.user.id, req.user.name || req.user.email]);
  await resetCarried(cid, employee.id, yearOf(body.year));
  return { id: r.insertId, employee: employee.name, type: type.name, kind, days };
}
router.get('/adjustments', hr, wrap(async (req, res) => {
  const [rows] = await pool.query(
    `SELECT x.id, x.employee_id, x.type_id, x.year, x.kind, x.days, x.recurring, x.reason, x.created_by_name, x.created_at, CONCAT(e.first_name, ' ', e.last_name) AS employee, t.name AS type
     FROM leave_entries x JOIN employees e ON e.id = x.employee_id JOIN leave_types t ON t.id = x.type_id
     WHERE x.company_id = ? AND x.kind IN ('add','deduct') AND x.year = ? ORDER BY x.id DESC LIMIT 2000`, [req.user.company_id, yearOf(req.query.year)]);
  res.json(rows.map((r) => ({ ...r, days: Number(r.days), recurring: !!r.recurring })));
}));
router.post('/adjustments', hr, wrap(async (req, res) => {
  const a = await addAdjustment(req, req.body || {});
  audit(req.user, 'leave_adjusted', `${a.days} day(s) ${a.kind === 'add' ? 'added to' : 'deducted from'} the ${a.type} of ${a.employee}`);
  res.status(201).json(a);
}));
router.delete('/adjustments/:id', hr, wrap(async (req, res) => {
  const [r] = await pool.query("DELETE FROM leave_entries WHERE id = ? AND company_id = ? AND kind IN ('add','deduct')", [req.params.id, req.user.company_id]);
  if (!r.affectedRows) throw fail(404, 'Adjustment not found');
  audit(req.user, 'leave_adjusted', 'A leave adjustment was removed');
  res.json({ ok: true });
}));
router.get('/adjustments/template', hr, wrap(async (req, res) => {
  const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet('Add or deduct');
  ws.columns = [['Employee email *', 30], ['Leave type *', 24], ['Days *', 10], ['Added or deducted *', 22], ['Reason', 34]].map(([header, width]) => ({ header, width }));
  ws.addRow(['aline.uwase@example.com', 'Annual leave', 4, 'Added', 'Balance before joining Signhire']);
  headRow(ws);
  await xlsx(res, 'leave-adjustments-template.xlsx', wb);
}));
router.post('/adjustments/import', hr, wrap(async (req, res) => {
  const rows = await readSheet(req);
  const emails = await byEmail(req.user.company_id), types = await listTypes(req.user.company_id);
  let created = 0; const skipped = [];
  for (const row of rows) {
    try {
      const employeeId = emails.get(String(row['employee email'] || '').toLowerCase());
      if (!employeeId) throw fail(400, 'No employee with this email');
      const type = types.find((t) => t.name.toLowerCase() === String(row['leave type'] || '').toLowerCase());
      if (!type) throw fail(400, `Unknown leave type "${row['leave type'] || ''}"`);
      await addAdjustment(req, { employee_id: employeeId, type_id: type.id, days: row.days, direction: /deduct/i.test(row['added or deducted'] || '') ? 'deduct' : 'add', reason: row.reason, year: req.body?.year });
      created++;
    } catch (e) { if (!e.status) throw e; skipped.push({ row: row.n, name: row['employee email'] || '', reason: e.message }); }
  }
  audit(req.user, 'leave_adjusted', `${created} leave adjustment(s) imported`);
  res.json({ created, skipped });
}));

// ---- carried days: what each employee brought over, year by year
router.get('/carried', hr, wrap(async (req, res) => {
  const cid = req.user.company_id;
  await ensureCarried(cid, null, thisYear());
  const [rows] = await pool.query(
    `SELECT x.employee_id, x.year, x.days, DATE_FORMAT(x.expires_on, '%Y-%m-%d') AS expires_on, CONCAT(e.first_name, ' ', e.last_name) AS employee, t.name AS type
     FROM leave_entries x JOIN employees e ON e.id = x.employee_id AND e.deleted_at IS NULL JOIN leave_types t ON t.id = x.type_id
     WHERE x.company_id = ? AND x.kind = 'carried' AND x.days > 0 ORDER BY e.first_name, e.last_name, x.year DESC`, [cid]);
  const t = today();
  res.json({ carry: (await getSettings(cid)).carry, rows: rows.map((r) => ({ ...r, days: Number(r.days), from_year: r.year - 1, expired: !!r.expires_on && r.expires_on < t })) });
}));

export default router;
