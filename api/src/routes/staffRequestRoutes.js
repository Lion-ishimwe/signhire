// Requests (People): fuel, purchases, travel, advances and the other things staff
// ask for day to day. See people/requests.js for the rules.
import { Router } from 'express';
import ExcelJS from 'exceljs';
import { pool } from '../db.js';
import { requireAuth } from '../auth.js';
import { audit } from '../audit.js';
import { moduleEnabled, canManage, employeeOfUser, str, day } from '../people/core.js';
import { employeesFor } from '../people/leave.js';
import { decodeFile, sniffDoc, saveUpload, uploadPath, MIME, MAX_CV_BYTES } from '../uploads.js';
import { fail, FIELD_TYPES, getSettings, cleanValues, listTypes, cleanType, REQ, shape, requestById, createRequest, decide, cancel, fulfil, passOverRequests } from '../people/requests.js';
import { passOverLeave } from '../people/leaveFlow.js';

const router = Router();
router.use(requireAuth);
// everyone in an organisation with People on may send requests; HR manages the types and sees everything
router.use(async (req, res, next) => {
  if (!req.user.company_id || !(await moduleEnabled(req.user.company_id))) return res.status(403).json({ error: 'The People module is not enabled for your organisation' });
  req.hr = await canManage(req.user);
  req.me = await employeeOfUser(req.user.id);
  next();
});
const hr = (req, res, next) => (req.hr ? next() : res.status(403).json({ error: 'You do not have access to People' }));
const wrap = (fn) => async (req, res) => { try { await fn(req, res); } catch (e) { if (!e.status) throw e; res.status(e.status).json({ error: e.message }); } };
const viewerOf = (req) => ({ hr: req.hr, employeeId: req.me?.id || null });
const STATUSES = ['pending', 'approved', 'declined', 'cancelled', 'issued'];

router.get('/status', wrap(async (req, res) => res.json({ hr: req.hr, is_employee: !!req.me, field_types: FIELD_TYPES, ...(await getSettings(req.user.company_id)) })));
// ---- settings (Settings, Requests)
router.get('/settings', hr, wrap(async (req, res) => res.json(await getSettings(req.user.company_id))));
router.put('/settings', hr, wrap(async (req, res) => {
  const b = req.body || {};
  const given = [['attachments', 'request_attachments', 'Attachments on requests'], ['amount_rules', 'request_amount_rules', 'Amount-based approval of requests'], ['skip_away', 'request_skip_away', 'Passing over approvers who are on leave (requests)']].filter(([k]) => k in b);
  if (!given.length || given.some(([k]) => typeof b[k] !== 'boolean')) throw fail(400, 'Say whether the setting is on or off');
  for (const [k, col, label] of given) {
    await pool.query(`UPDATE companies SET ${col} = ? WHERE id = ?`, [b[k] ? 1 : 0, req.user.company_id]);
    audit(req.user, 'request_settings_saved', `${label} switched ${b[k] ? 'on' : 'off'}`);
  }
  res.json(await getSettings(req.user.company_id));
}));

// the hourly check for approvers whose leave has started, run now (HR)
router.post('/pass-over/run', hr, wrap(async (req, res) => res.json({ requests: await passOverRequests(req.user.company_id), leave: await passOverLeave(req.user.company_id) })));

// ---- request types
router.get('/types', wrap(async (req, res) => res.json(await listTypes(req.user.company_id, { all: req.hr && req.query.all === '1' }))));
router.get('/people', hr, wrap(async (req, res) => res.json((await employeesFor(req.user.company_id)).map((e) => ({ id: e.id, name: e.name, job_title: e.job_title || null })))));
router.post('/types', hr, wrap(async (req, res) => {
  const t = await cleanType(req.user.company_id, req.body);
  try {
    const [r] = await pool.query('INSERT INTO request_types (company_id, name, description, fields, steps, fulfil, fulfil_ids, active, needs_attachment, payroll_kind) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [req.user.company_id, t.name, t.description, JSON.stringify(t.fields), JSON.stringify(t.steps), t.fulfil, JSON.stringify(t.fulfil_ids), t.active, t.needs_attachment, t.payroll_kind]);
    audit(req.user, 'request_type_saved', `Request type ${t.name} added`);
    res.status(201).json({ id: r.insertId });
  } catch (e) { if (e.code === 'ER_DUP_ENTRY') throw fail(409, 'There is already a request type with this name'); throw e; }
}));
router.put('/types/:id', hr, wrap(async (req, res) => {
  const t = await cleanType(req.user.company_id, req.body);
  try {
    const [r] = await pool.query('UPDATE request_types SET name = ?, description = ?, fields = ?, steps = ?, fulfil = ?, fulfil_ids = ?, active = ?, needs_attachment = ?, payroll_kind = ? WHERE id = ? AND company_id = ?',
      [t.name, t.description, JSON.stringify(t.fields), JSON.stringify(t.steps), t.fulfil, JSON.stringify(t.fulfil_ids), t.active, t.needs_attachment, t.payroll_kind, req.params.id, req.user.company_id]);
    if (!r.affectedRows) throw fail(404, 'Request type not found');
    audit(req.user, 'request_type_saved', `Request type ${t.name} changed`);
    res.json({ ok: true });
  } catch (e) { if (e.code === 'ER_DUP_ENTRY') throw fail(409, 'There is already a request type with this name'); throw e; }
}));
// a type that was used is kept for the record and only switched off
router.delete('/types/:id', hr, wrap(async (req, res) => {
  const [[t]] = await pool.query('SELECT id, name, (SELECT COUNT(*) FROM staff_requests r WHERE r.type_id = request_types.id) AS used FROM request_types WHERE id = ? AND company_id = ?', [req.params.id, req.user.company_id]);
  if (!t) throw fail(404, 'Request type not found');
  if (t.used) await pool.query('UPDATE request_types SET active = 0 WHERE id = ?', [t.id]);
  else await pool.query('DELETE FROM request_types WHERE id = ?', [t.id]);
  audit(req.user, 'request_type_removed', `Request type ${t.name} ${t.used ? 'switched off' : 'deleted'}`);
  res.json({ ok: true, deactivated: !!t.used });
}));

// ---- lists
router.get('/mine', wrap(async (req, res) => {
  if (!req.me) return res.json([]);
  const [rows] = await pool.query(`${REQ} WHERE r.company_id = ? AND r.employee_id = ? ORDER BY r.id DESC LIMIT 300`, [req.user.company_id, req.me.id]);
  res.json(rows.map((r) => shape(r, viewerOf(req))));
}));
// what waits for me: requests at my step, and approved ones I am to hand over. HR sees its own list under "All requests".
router.get('/inbox', wrap(async (req, res) => {
  if (!req.me) return res.json({ to_approve: [], to_issue: [] });
  const [rows] = await pool.query(`${REQ} WHERE r.company_id = ? AND r.status IN ('pending', 'approved') ORDER BY r.id DESC LIMIT 1000`, [req.user.company_id]);
  const v = { hr: false, employeeId: req.me.id };
  const shaped = rows.map((r) => shape(r, v));
  res.json({ to_approve: shaped.filter((r) => r.can_decide), to_issue: shaped.filter((r) => r.can_fulfil) });
}));
function filters(req) {
  const where = ['r.company_id = ?'], params = [req.user.company_id];
  if (STATUSES.includes(req.query.status)) { where.push('r.status = ?'); params.push(req.query.status); }
  if (Number(req.query.type_id)) { where.push('r.type_id = ?'); params.push(Number(req.query.type_id)); }
  if (day(req.query.from)) { where.push('r.created_at >= ?'); params.push(`${req.query.from} 00:00:00`); }
  if (day(req.query.to)) { where.push('r.created_at <= ?'); params.push(`${req.query.to} 23:59:59`); }
  const q = str(req.query.q, 80);
  if (q) { where.push("(CONCAT(e.first_name, ' ', e.last_name) LIKE ? OR r.title LIKE ? OR e.employee_no LIKE ?)"); params.push(...Array(3).fill(`%${q}%`)); }
  return { where: where.join(' AND '), params };
}
router.get('/all', hr, wrap(async (req, res) => {
  const f = filters(req);
  const [rows] = await pool.query(`${REQ} WHERE ${f.where} ORDER BY r.id DESC LIMIT 1000`, f.params);
  const [counts] = await pool.query('SELECT status, COUNT(*) AS n FROM staff_requests WHERE company_id = ? GROUP BY status', [req.user.company_id]);
  res.json({ requests: rows.map((r) => shape(r, viewerOf(req))), counts: Object.fromEntries(STATUSES.map((s) => [s, counts.find((c) => c.status === s)?.n || 0])) });
}));
router.get('/export', hr, wrap(async (req, res) => {
  const f = filters(req);
  const [rows] = await pool.query(`${REQ} WHERE ${f.where} ORDER BY r.id DESC LIMIT 5000`, f.params);
  const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet('Requests');
  ws.columns = [['No', 8], ['Date', 12], ['Employee', 26], ['Employee no', 14], ['Department', 20], ['Type', 22], ['Request', 36], ['Details', 60], ['Amount', 14], ['Status', 12], ['Approvals', 50], ['Decided by', 22], ['Decline reason', 30], ['Issued by', 22], ['Issued on', 12]]
    .map(([header, width]) => ({ header, width }));
  for (const r of rows.map((x) => shape(x, {}))) {
    ws.addRow([r.id, new Date(r.created_at).toISOString().slice(0, 10), r.employee, r.employee_no, r.department, r.type, r.title, r.values.map((v) => `${v.label}: ${v.value}`).join('; '), r.amount, r.status[0].toUpperCase() + r.status.slice(1),
      r.chain.map((c) => `${c.order}. ${c.name}: ${c.status}`).join('; '), r.decided_by_name, r.decline_reason, r.fulfilled_by_name, r.fulfilled_at ? new Date(r.fulfilled_at).toISOString().slice(0, 10) : null]);
  }
  ws.getRow(1).eachCell((c) => { c.font = { bold: true, color: { argb: 'FFFFFFFF' } }; c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0055FF' } }; });
  const b = await wb.xlsx.writeBuffer();
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', 'attachment; filename="requests.xlsx"');
  res.send(Buffer.from(b));
}));

// ---- one request
router.post('/', wrap(async (req, res) => {
  if (!req.me) throw fail(403, 'You have no employee profile to send requests with');
  const type = (await listTypes(req.user.company_id)).find((t) => t.id === Number(req.body?.type_id));
  if (!type) throw fail(400, 'Choose what you are asking for');
  const [[employee]] = await pool.query('SELECT id, supervisor_id FROM employees WHERE id = ?', [req.me.id]);
  if (!str(req.body?.title, 190)) throw fail(400, 'Say in a few words what you are asking for');
  cleanValues(type, req.body?.values);
  // one supporting file, when the organisation allows it; a type may insist on it
  const { attachments } = await getSettings(req.user.company_id);
  let attachment = null;
  if (attachments && req.body?.attachment?.data) {
    const buffer = decodeFile(req.body.attachment.data);
    if (!buffer?.length || buffer.length > MAX_CV_BYTES) throw fail(400, 'The attachment must be under 5 MB');
    const ext = sniffDoc(buffer, { images: true });
    if (!ext) throw fail(400, 'Attach a PDF, Word, JPG or PNG file');
    attachment = { buffer, ext, name: str(req.body.attachment.name, 190) || `attachment.${ext}` };
  } else if (attachments && type.needs_attachment) throw fail(400, `${type.name} needs a supporting document`);
  if (attachment) attachment.path = await saveUpload({ companyId: req.user.company_id, kind: 'request', buffer: attachment.buffer, ext: attachment.ext });
  const r = await createRequest({ companyId: req.user.company_id, employee, type, title: req.body?.title, values: req.body?.values, user: req.user, attachment });
  res.status(201).json(shape(r, viewerOf(req)));
}));
async function load(req) {
  const r = await requestById(req.params.id, req.user.company_id);
  if (!r) throw fail(404, 'Request not found');
  const view = shape(r, viewerOf(req));
  // HR, the requester, the people on its chain and the people who hand it over may see it
  const onIt = req.me && (view.mine || view.chain.some((c) => c.employee_id === req.me.id) || view.can_fulfil);
  if (!req.hr && !onIt) throw fail(403, 'You cannot see this request');
  return r;
}
const act = (fn) => wrap(async (req, res) => {
  const r = await load(req);
  const out = await fn({ r, viewer: viewerOf(req), who: req.user.name, user: req.user, body: req.body || {} });
  res.json(shape(out, viewerOf(req)));
});
router.get('/:id', wrap(async (req, res) => res.json(shape(await load(req), viewerOf(req)))));
// whoever may see the request may open its file
router.get('/:id/attachment', wrap(async (req, res) => {
  await load(req);
  const [[a]] = await pool.query('SELECT attachment_path, attachment_name, attachment_ext FROM staff_requests WHERE id = ?', [req.params.id]);
  if (!a?.attachment_path) throw fail(404, 'No attachment');
  res.setHeader('Content-Type', MIME[a.attachment_ext] || 'application/octet-stream');
  res.setHeader('Content-Disposition', `attachment; filename="${String(a.attachment_name).replace(/[^\w.\- ]+/g, '_')}"`);
  res.sendFile(uploadPath(a.attachment_path), (err) => { if (err && !res.headersSent) res.status(404).json({ error: 'The file is missing on the server' }); });
}));
router.post('/:id/approve', act((x) => decide({ ...x, action: 'approve', reason: x.body.note })));
router.post('/:id/decline', act((x) => decide({ ...x, action: 'decline', reason: x.body.reason })));
router.post('/:id/cancel', act((x) => cancel(x)));
router.post('/:id/issue', act((x) => fulfil({ ...x, note: x.body.note })));

export default router;
