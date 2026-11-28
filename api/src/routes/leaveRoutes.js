// Leave (People, phase 2): settings, requests and approvals, balances,
// adjustments, carried days, import and export. See people/leave.js for the rules.
import { Router } from 'express';
import ExcelJS from 'exceljs';
import { pool } from '../db.js';
import { requireAuth } from '../auth.js';
import { audit } from '../audit.js';
import { notifyUser } from '../notify.js';
import { sendLeaveReminders } from '../people/leaveReminders.js';
import { decodeFile, sniffDoc, saveUpload, uploadPath, MIME, MAX_CV_BYTES } from '../uploads.js';
import { moduleEnabled, canManage, employeeOfUser, str } from '../people/core.js';
import {
  fail, today, getSettings, saveSettings, listTypes, cleanType, holidaySet, countDays, balancesFor, ensureCarried,
  listApprovers, chainFor, parseChain, employeesFor, cleanDay, resetCarried,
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

const REQ = `SELECT r.id, r.employee_id, r.type_id, DATE_FORMAT(r.start_date, '%Y-%m-%d') AS start_date, DATE_FORMAT(r.end_date, '%Y-%m-%d') AS end_date, r.half_day, r.days, r.backup_id, r.reason,
         r.attachment_name, r.status, r.chain, r.current_step, r.requested_by, r.requested_by_name, r.source, r.decided_by_name, r.decided_at, r.decline_reason, r.created_at,
         CONCAT(e.first_name, ' ', e.last_name) AS employee, e.job_title, e.user_id AS employee_user_id, t.name AS type, CONCAT(b.first_name, ' ', b.last_name) AS backup
  FROM leave_requests r JOIN employees e ON e.id = r.employee_id JOIN leave_types t ON t.id = r.type_id LEFT JOIN employees b ON b.id = r.backup_id`;
function shape(r, viewer = {}) {
  const chain = parseChain(r.chain);
  const waiting = r.status === 'pending' ? chain.filter((c) => c.order === r.current_step && c.status === 'waiting') : [];
  const { chain: _c, employee_user_id, requested_by, ...rest } = r;
  return {
    ...rest, days: Number(r.days), half_day: !!r.half_day, has_attachment: !!r.attachment_name, chain,
    waiting_on: r.status === 'pending' ? (waiting.length ? waiting.map((c) => c.name) : ['HR']) : [],
    // may the viewer decide it now: their step, or HR (who can always step in); never one's own request
    can_decide: r.status === 'pending' && viewer.employeeId !== r.employee_id && (viewer.hr || waiting.some((c) => c.employee_id === viewer.employeeId)),
    can_cancel: ['pending', 'approved'].includes(r.status) && (viewer.hr || (viewer.employeeId === r.employee_id && (r.status === 'pending' || r.start_date > today()))),
  };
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

async function createRequest(req, body, { imported = false } = {}) {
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
  const [r] = await pool.query(
    `INSERT INTO leave_requests (company_id, employee_id, type_id, start_date, end_date, half_day, days, backup_id, reason, attachment_path, attachment_name, attachment_ext, status, chain, current_step,
                                 requested_by, requested_by_name, source, decided_by_name, decided_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [cid, employeeId, type.id, start, end, half ? 1 : 0, days, backupId, str(body.reason, 1000) || null, att.path, att.name, att.ext, direct ? 'approved' : 'pending', JSON.stringify(chain), 1,
      req.user.id, req.user.name || req.user.email, imported ? 'import' : forOther ? 'hr' : 'request', direct ? (req.user.name || req.user.email) : null, direct ? new Date() : null]);
  if (!direct) {
    const first = chain.filter((c) => c.order === 1);
    for (const c of first) if (c.user_id) await notifyUser(c.user_id, 'leave_to_approve', { subject: `${employee.name} asked for ${type.name}`, body: `${days} day${days === 1 ? '' : 's'}, from ${start} to ${end}. Open My leave to approve or decline.`, link: '/my/leave', companyId: cid }).catch(() => {});
  }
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
const tellRequester = (r, subject, body) => (r.employee_user_id ? notifyUser(r.employee_user_id, 'leave_decided', { subject, body, link: '/my/leave', companyId: r.company_id }).catch(() => {}) : null);

router.post('/requests/:id/approve', wrap(async (req, res) => {
  const r = await loadRequest(req);
  const view = shape(r, viewerOf(req));
  if (!view.can_decide) throw fail(r.status === 'pending' ? 403 : 409, r.status !== 'pending' ? 'This request was already decided' : r.employee_id === req.me?.id ? 'You cannot approve your own leave' : 'It is not your turn to approve this request');
  const chain = view.chain;
  const mine = chain.find((c) => c.order === r.current_step && c.employee_id === req.me?.id && c.status === 'waiting');
  const who = req.user.name || req.user.email;
  let done = true, next = r.current_step;
  if (mine) {
    mine.status = 'approved'; mine.decided_at = new Date().toISOString();
    // one approval is enough for a step; the others on it are no longer asked
    for (const c of chain) if (c.order === r.current_step && c.status === 'waiting') c.status = 'skipped';
    const later = chain.filter((c) => c.order > r.current_step).map((c) => c.order);
    if (later.length) { done = false; next = Math.min(...later); }
  } else {
    // HR stepping in settles the request whatever the chain says
    for (const c of chain) if (c.status === 'waiting') c.status = 'skipped';
    chain.push({ employee_id: req.me?.id || null, name: `${who} (HR)`, order: r.current_step, via: 'hr', status: 'approved', decided_at: new Date().toISOString() });
  }
  const [saved] = await pool.query("UPDATE leave_requests SET chain = ?, current_step = ?, status = ?, decided_by_name = ?, decided_at = ? WHERE id = ? AND status = 'pending' AND current_step = ?",
    [JSON.stringify(chain), next, done ? 'approved' : 'pending', done ? who : null, done ? new Date() : null, r.id, r.current_step]);
  if (!saved.affectedRows) throw fail(409, 'This request was decided or withdrawn a moment ago. Refresh to see where it stands.');
  if (done) await resetCarried(req.user.company_id, r.employee_id, Number(r.start_date.slice(0, 4)));
  if (done) {
    await tellRequester({ ...r, company_id: req.user.company_id }, `Your ${r.type} was approved`, `${Number(r.days)} day(s), from ${r.start_date} to ${r.end_date}. Approved by ${who}.`);
  } else {
    for (const c of chain.filter((x) => x.order === next)) if (c.user_id) await notifyUser(c.user_id, 'leave_to_approve', { subject: `${r.employee} asked for ${r.type}`, body: `${Number(r.days)} day(s), from ${r.start_date} to ${r.end_date}. Already approved by ${who}. Open My leave to approve or decline.`, link: '/my/leave', companyId: req.user.company_id }).catch(() => {});
  }
  audit(req.user, 'leave_approved', `${r.type} of ${r.employee} (${r.start_date} to ${r.end_date}) ${done ? 'approved' : 'approved at step ' + r.current_step}`);
  res.json(shape((await pool.query(`${REQ} WHERE r.id = ?`, [r.id]))[0][0], viewerOf(req)));
}));
router.post('/requests/:id/decline', wrap(async (req, res) => {
  const r = await loadRequest(req);
  const view = shape(r, viewerOf(req));
  if (!view.can_decide) throw fail(r.status === 'pending' ? 403 : 409, r.status !== 'pending' ? 'This request was already decided' : 'It is not your turn to decide this request');
  const reason = str(req.body?.reason, 500);
  const who = req.user.name || req.user.email;
  const chain = view.chain;
  const mine = chain.find((c) => c.order === r.current_step && c.employee_id === req.me?.id && c.status === 'waiting');
  if (mine) { mine.status = 'declined'; mine.decided_at = new Date().toISOString(); } else chain.push({ employee_id: req.me?.id || null, name: `${who} (HR)`, order: r.current_step, via: 'hr', status: 'declined', decided_at: new Date().toISOString() });
  for (const c of chain) if (c.status === 'waiting') c.status = 'skipped';
  const [saved] = await pool.query("UPDATE leave_requests SET chain = ?, status = 'declined', decided_by_name = ?, decided_at = NOW(), decline_reason = ? WHERE id = ? AND status = 'pending'", [JSON.stringify(chain), who, reason || null, r.id]);
  if (!saved.affectedRows) throw fail(409, 'This request was decided or withdrawn a moment ago. Refresh to see where it stands.');
  await tellRequester({ ...r, company_id: req.user.company_id }, `Your ${r.type} was declined`, `${r.start_date} to ${r.end_date}. Declined by ${who}.${reason ? ` Reason: ${reason}` : ''}`);
  audit(req.user, 'leave_declined', `${r.type} of ${r.employee} (${r.start_date} to ${r.end_date}) declined`);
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

// ================= HR =================
// ---- settings
const settingsOf = async (cid) => {
  const [holidays] = await pool.query("SELECT id, DATE_FORMAT(day, '%Y-%m-%d') AS day, name FROM leave_holidays WHERE company_id = ? ORDER BY day", [cid]);
  const [departments] = await pool.query('SELECT id, name FROM departments WHERE company_id = ? ORDER BY name', [cid]);
  const [branches] = await pool.query('SELECT id, name FROM branches WHERE company_id = ? ORDER BY name', [cid]);
  return { ...(await getSettings(cid)), types: await listTypes(cid), holidays, approvers: await listApprovers(cid), departments, branches,
    people: (await employeesFor(cid)).map((p) => ({ id: p.id, name: p.name })) };
};
router.get('/settings', hr, wrap(async (req, res) => { res.json(await settingsOf(req.user.company_id)); }));
router.put('/settings', hr, wrap(async (req, res) => {
  await saveSettings(req.user.company_id, req.body);
  audit(req.user, 'leave_settings', `Leave settings changed (${Object.keys(req.body || {}).join(', ') || 'nothing'})`);
  res.json(await settingsOf(req.user.company_id));
}));
// Send the reminders of upcoming leave now (they also go out by themselves, every hour)
router.post('/reminders/run', hr, wrap(async (req, res) => { res.json({ sent: await sendLeaveReminders(req.user.company_id) }); }));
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
  if (cleanDay(req.query.from)) { where.push('r.end_date >= ?'); params.push(req.query.from); }
  if (cleanDay(req.query.to)) { where.push('r.start_date <= ?'); params.push(req.query.to); }
  const [rows] = await pool.query(`${REQ} WHERE ${where.join(' AND ')} ORDER BY r.start_date DESC, r.id DESC LIMIT 3000`, params);
  return rows;
}
router.get('/requests', hr, wrap(async (req, res) => { res.json((await requestRows(req)).map((r) => shape(r, viewerOf(req)))); }));
router.get('/requests/export', hr, wrap(async (req, res) => {
  const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet('Leave requests', { views: [{ state: 'frozen', ySplit: 1 }] });
  ws.columns = [['Employee', 26], ['Leave type', 22], ['From', 13], ['To', 13], ['Days', 8], ['Status', 12], ['Backup person', 22], ['Reason', 34], ['Requested by', 22], ['Decided by', 22], ['Decline reason', 30]].map(([header, width]) => ({ header, width }));
  const rows = await requestRows(req);
  for (const r of rows) ws.addRow([r.employee, r.type, r.start_date, r.end_date, Number(r.days), r.status, r.backup, r.reason, r.requested_by_name, r.decided_by_name, r.decline_reason]);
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
