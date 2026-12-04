// Assets (People): what the organisation handed to an employee (a laptop, a phone,
// a vehicle, keys) and the employee's own confirmation that they received it.
// It is a register of who holds what and of what must come back; it is not stock
// keeping: no quantities, no purchase orders, no depreciation.
//
//   pending   assigned, waiting for the employee to confirm
//   accepted  the employee confirmed they received it (with a signature when the organisation asks for one)
//   disputed  the employee says they did not receive it, with a reason
//   returned  it came back, in a stated condition
import { Router } from 'express';
import ExcelJS from 'exceljs';
import { pool } from '../db.js';
import { requireAuth } from '../auth.js';
import { audit } from '../audit.js';
import { notifyUser } from '../notify.js';
import { APP_URL, L } from '../mailer.js';
import { moduleEnabled, canManage, employeeOfUser, str, day, json } from '../people/core.js';
import { employeesFor, today } from '../people/leave.js';

const router = Router();
const fail = (status, message) => Object.assign(new Error(message), { status });
const wrap = (fn) => async (req, res) => { try { await fn(req, res); } catch (e) { if (!e.status) throw e; res.status(e.status).json({ error: e.message }); } };
export const CATEGORIES = ['laptop', 'desktop', 'phone', 'tablet', 'sim', 'vehicle', 'keys', 'badge', 'tools', 'furniture', 'other'];
const STATUSES = ['pending', 'accepted', 'disputed', 'returned'];
const CONDITIONS = ['new', 'good', 'fair', 'damaged'];
const RETURN_CONDITIONS = ['good', 'damaged', 'lost'];
const isImage = (v, max) => typeof v === 'string' && /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(v) && v.length <= max;

export async function assetSettings(companyId) {
  const [[c]] = await pool.query('SELECT asset_settings FROM companies WHERE id = ?', [companyId]);
  const s = json(c?.asset_settings);
  return { signature: s.signature === true, assigners: [...new Set((Array.isArray(s.assigners) ? s.assigners : []).map(Number).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 100) };
}

router.use(requireAuth);
// HR manages assets; the people named under Settings may assign and take back too; every employee sees their own
router.use(async (req, res, next) => {
  if (!req.user.company_id || !(await moduleEnabled(req.user.company_id))) return res.status(403).json({ error: 'The People module is not enabled for your organisation' });
  req.hr = await canManage(req.user);
  req.me = await employeeOfUser(req.user.id);
  req.settings = await assetSettings(req.user.company_id);
  req.assigner = req.hr || (!!req.me && req.settings.assigners.includes(req.me.id));
  next();
});
const hr = (req, res, next) => (req.hr ? next() : res.status(403).json({ error: 'You do not have access to People' }));
const assigner = (req, res, next) => (req.assigner ? next() : res.status(403).json({ error: 'You are not one of the people who assign items' }));

const SEL = `SELECT a.id, a.company_id, a.employee_id, a.name, a.category, a.serial, a.condition_out, a.value, a.note, DATE_FORMAT(a.given_on, '%Y-%m-%d') AS given_on, a.status,
         a.assigned_by_name, a.assigned_by_user, a.ack_at, a.ack_name, a.ack_signature IS NOT NULL AS signed, a.snapshot, a.dispute_reason,
         DATE_FORMAT(a.returned_on, '%Y-%m-%d') AS returned_on, a.return_condition, a.return_note, a.returned_by_name, a.created_at,
         CONCAT(e.first_name, ' ', e.last_name) AS employee, e.employee_no, e.job_title, e.status AS employee_status, e.user_id AS employee_user_id, d.name AS department
  FROM employee_assets a JOIN employees e ON e.id = a.employee_id LEFT JOIN departments d ON d.id = e.department_id`;
// viewer: { assigner, employeeId }
function shape(a, viewer) {
  const { company_id, employee_user_id, assigned_by_user, snapshot, ...rest } = a;
  const mine = viewer.employeeId === a.employee_id;
  return {
    ...rest, value: a.value == null ? null : Number(a.value), signed: !!a.signed, mine,
    // what the employee agreed to, as it stood when they confirmed
    acknowledged: a.status === 'accepted' || a.status === 'returned' ? json(snapshot) : null,
    can_answer: mine && a.status === 'pending',
    can_edit: !!viewer.assigner && (a.status === 'pending' || a.status === 'disputed'),
    can_return: !!viewer.assigner && a.status === 'accepted',
  };
}
const viewerOf = (req) => ({ assigner: req.assigner, employeeId: req.me?.id || null });
async function load(req) {
  const [[a]] = await pool.query(`${SEL} WHERE a.id = ? AND a.company_id = ?`, [req.params.id, req.user.company_id]);
  if (!a) throw fail(404, 'Item not found');
  if (!req.assigner && a.employee_id !== req.me?.id) throw fail(403, 'You cannot see this item');
  return a;
}
function clean(body) {
  const name = str(body?.name, 150);
  if (!name) throw fail(400, 'Say what the item is');
  const given = body?.given_on ? day(body.given_on) : today();
  if (!given) throw fail(400, 'The date given is not a valid date');
  let value = null;
  if (body?.value !== undefined && body.value !== null && String(body.value).trim() !== '') {
    value = Number(String(body.value).replace(/[\s,]/g, ''));
    if (!Number.isFinite(value) || value < 0 || value > 1e12) throw fail(400, 'The value must be a number of zero or more');
    value = Math.round(value * 100) / 100;
  }
  return { name, category: CATEGORIES.includes(body?.category) ? body.category : 'other', serial: str(body?.serial, 120) || null, condition_out: CONDITIONS.includes(body?.condition_out) ? body.condition_out : 'good', value, note: str(body?.note, 500) || null, given_on: given };
}
const describe = (a) => `${a.name}${a.serial ? ` (${a.serial})` : ''}`;
const tell = (userId, key, a, subject, body, button) => (userId
  ? notifyUser(userId, key, { subject, body, link: '/my/assets', companyId: a.company_id, buttons: [{ label: button, url: `${APP_URL}/my/assets`, kind: 'primary' }] }).catch((e) => console.error('asset notification failed:', e.message))
  : null);
const askEmployee = (a) => tell(a.employee_user_id, 'asset_assigned', a,
  L(`An item was assigned to you: ${describe(a)}`, `Un article vous a été attribué : ${describe(a)}`),
  L(`${a.assigned_by_name} recorded that you received ${describe(a)} on ${a.given_on}. Open My items to confirm that you received it, or to say that you did not.`,
    `${a.assigned_by_name} a enregistré que vous avez reçu ${describe(a)} le ${a.given_on}. Ouvrez Mes articles pour confirmer la réception, ou pour signaler que vous ne l’avez pas reçu.`),
  L('Open My items', 'Ouvrir Mes articles'));

router.get('/status', wrap(async (req, res) => {
  let saved = false;
  if (req.me) { const [[e]] = await pool.query('SELECT signature IS NOT NULL AS s FROM employees WHERE id = ?', [req.me.id]); saved = !!e?.s; }
  res.json({ hr: req.hr, can_assign: req.assigner, is_employee: !!req.me, signature: req.settings.signature, has_saved_signature: saved, categories: CATEGORIES, conditions: CONDITIONS, return_conditions: RETURN_CONDITIONS });
}));

// ---- settings (Settings, Assets)
router.get('/settings', hr, wrap(async (req, res) => {
  const names = new Map((req.settings.assigners.length ? await employeesFor(req.user.company_id, req.settings.assigners) : []).map((e) => [e.id, e.name]));
  res.json({ signature: req.settings.signature, assigners: req.settings.assigners.filter((id) => names.has(id)), assigner_names: req.settings.assigners.filter((id) => names.has(id)).map((id) => names.get(id)) });
}));
router.put('/settings', hr, wrap(async (req, res) => {
  const b = req.body || {}, cur = req.settings;
  if ('signature' in b) { if (typeof b.signature !== 'boolean') throw fail(400, 'Say whether a signature is asked'); cur.signature = b.signature; }
  if ('assigners' in b) {
    const ids = [...new Set((Array.isArray(b.assigners) ? b.assigners : []).map(Number).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 100);
    const found = new Set((ids.length ? await employeesFor(req.user.company_id, ids) : []).map((e) => e.id));
    if (ids.some((id) => !found.has(id))) throw fail(400, 'One of these people is not an employee of this organisation');
    cur.assigners = ids;
  }
  await pool.query('UPDATE companies SET asset_settings = ? WHERE id = ?', [JSON.stringify(cur), req.user.company_id]);
  audit(req.user, 'asset_settings_saved', `Asset settings changed: signature ${cur.signature ? 'asked' : 'not asked'}, ${cur.assigners.length} extra assigner(s)`);
  res.json({ signature: cur.signature, assigners: cur.assigners });
}));
router.get('/people', assigner, wrap(async (req, res) => res.json((await employeesFor(req.user.company_id)).map((e) => ({ id: e.id, name: e.name, job_title: e.job_title || null, employee_no: e.employee_no || null })))));

// ---- lists
router.get('/mine', wrap(async (req, res) => {
  if (!req.me) return res.json([]);
  const [rows] = await pool.query(`${SEL} WHERE a.company_id = ? AND a.employee_id = ? ORDER BY FIELD(a.status, 'pending', 'disputed', 'accepted', 'returned'), a.id DESC LIMIT 500`, [req.user.company_id, req.me.id]);
  res.json(rows.map((a) => shape(a, viewerOf(req))));
}));
function filters(req) {
  const where = ['a.company_id = ?'], params = [req.user.company_id];
  if (STATUSES.includes(req.query.status)) { where.push('a.status = ?'); params.push(req.query.status); }
  if (CATEGORIES.includes(req.query.category)) { where.push('a.category = ?'); params.push(req.query.category); }
  if (Number(req.query.employee_id)) { where.push('a.employee_id = ?'); params.push(Number(req.query.employee_id)); }
  // still held by someone who has left: what HR must get back
  if (req.query.left === '1') where.push("a.status IN ('pending', 'accepted') AND e.status IN ('terminated', 'retired', 'deceased', 'suspended')");
  const q = str(req.query.q, 80);
  if (q) { where.push("(CONCAT(e.first_name, ' ', e.last_name) LIKE ? OR a.name LIKE ? OR a.serial LIKE ? OR e.employee_no LIKE ?)"); params.push(...Array(4).fill(`%${q}%`)); }
  return { where: where.join(' AND '), params };
}
router.get('/all', assigner, wrap(async (req, res) => {
  const f = filters(req);
  const [rows] = await pool.query(`${SEL} WHERE ${f.where} ORDER BY a.id DESC LIMIT 2000`, f.params);
  const [counts] = await pool.query('SELECT status, COUNT(*) AS n FROM employee_assets WHERE company_id = ? GROUP BY status', [req.user.company_id]);
  const [[left]] = await pool.query("SELECT COUNT(*) AS n FROM employee_assets a JOIN employees e ON e.id = a.employee_id WHERE a.company_id = ? AND a.status IN ('pending', 'accepted') AND e.status IN ('terminated', 'retired', 'deceased', 'suspended')", [req.user.company_id]);
  res.json({ items: rows.map((a) => shape(a, viewerOf(req))), counts: Object.fromEntries(STATUSES.map((s) => [s, counts.find((c) => c.status === s)?.n || 0])), held_by_leavers: left.n });
}));
router.get('/export', assigner, wrap(async (req, res) => {
  const f = filters(req);
  const [rows] = await pool.query(`${SEL} WHERE ${f.where} ORDER BY e.first_name, e.last_name, a.id LIMIT 10000`, f.params);
  const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet('Assets');
  ws.columns = [['Employee', 26], ['Employee no', 14], ['Department', 20], ['Item', 30], ['Category', 12], ['Serial or tag', 20], ['Condition given', 14], ['Value', 14], ['Given on', 12], ['Assigned by', 22], ['Status', 12],
    ['Confirmed by', 22], ['Confirmed on', 18], ['Signed', 8], ['Reason not received', 30], ['Returned on', 12], ['Condition returned', 16], ['Taken back by', 22], ['Note', 30]].map(([header, width]) => ({ header, width }));
  for (const a of rows) {
    ws.addRow([a.employee, a.employee_no, a.department, a.name, a.category, a.serial, a.condition_out, a.value == null ? null : Number(a.value), a.given_on, a.assigned_by_name, a.status[0].toUpperCase() + a.status.slice(1),
      a.ack_name, a.ack_at ? new Date(a.ack_at).toISOString().slice(0, 16).replace('T', ' ') : null, a.signed ? 'Yes' : '', a.dispute_reason, a.returned_on, a.return_condition, a.returned_by_name, a.note]);
  }
  ws.getRow(1).eachCell((c) => { c.font = { bold: true, color: { argb: 'FFFFFFFF' } }; c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0055FF' } }; });
  const b = await wb.xlsx.writeBuffer();
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', 'attachment; filename="assets.xlsx"');
  res.send(Buffer.from(b));
}));

// ---- assigning
router.post('/', assigner, wrap(async (req, res) => {
  const [e] = Number(req.body?.employee_id) ? await employeesFor(req.user.company_id, [Number(req.body.employee_id)]) : [];
  if (!e) throw fail(400, 'Choose the employee who receives the item');
  const c = clean(req.body);
  const [r] = await pool.query('INSERT INTO employee_assets (company_id, employee_id, name, category, serial, condition_out, value, note, given_on, assigned_by_name, assigned_by_user) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [req.user.company_id, e.id, c.name, c.category, c.serial, c.condition_out, c.value, c.note, c.given_on, req.user.name || req.user.email, req.user.id]);
  req.params.id = r.insertId;
  const a = await load(req);
  await askEmployee(a);
  audit(req.user, 'asset_assigned', `${describe(a)} assigned to ${a.employee}`);
  res.status(201).json(shape(a, viewerOf(req)));
}));
// an item can be corrected until the employee has confirmed it; correcting a disputed one asks them again
router.put('/:id', assigner, wrap(async (req, res) => {
  const a = await load(req);
  if (!['pending', 'disputed'].includes(a.status)) throw fail(409, 'This item was already confirmed by the employee, so it can no longer be changed. Take it back and assign it again.');
  const c = clean(req.body);
  await pool.query("UPDATE employee_assets SET name = ?, category = ?, serial = ?, condition_out = ?, value = ?, note = ?, given_on = ?, status = 'pending', dispute_reason = NULL WHERE id = ?", [c.name, c.category, c.serial, c.condition_out, c.value, c.note, c.given_on, a.id]);
  const now = await load(req);
  if (a.status === 'disputed') await askEmployee(now);
  audit(req.user, 'asset_changed', `${describe(now)} of ${now.employee} corrected`);
  res.json(shape(now, viewerOf(req)));
}));
router.delete('/:id', assigner, wrap(async (req, res) => {
  const a = await load(req);
  if (!['pending', 'disputed'].includes(a.status)) throw fail(409, 'This item was confirmed by the employee: it stays on record. Mark it as returned instead.');
  await pool.query('DELETE FROM employee_assets WHERE id = ?', [a.id]);
  audit(req.user, 'asset_removed', `${describe(a)} of ${a.employee} removed before it was confirmed`);
  res.json({ ok: true });
}));

// ---- the employee's answer
router.post('/:id/accept', wrap(async (req, res) => {
  const a = await load(req);
  if (a.employee_id !== req.me?.id) throw fail(403, 'Only the person the item was assigned to can confirm it');
  if (a.status !== 'pending') throw fail(409, a.status === 'accepted' ? 'You already confirmed this item' : 'This item is not waiting for your confirmation');
  let signature = null;
  if (req.settings.signature) {
    if (req.body?.use_saved === true) { const [[e]] = await pool.query('SELECT signature FROM employees WHERE id = ?', [req.me.id]); signature = e?.signature || null; } else signature = req.body?.signature || null;
    if (!isImage(signature, 600_000)) throw fail(400, 'Sign to confirm that you received the item');
  }
  const snapshot = { name: a.name, category: a.category, serial: a.serial, condition_out: a.condition_out, value: a.value == null ? null : Number(a.value), given_on: a.given_on, note: a.note, assigned_by_name: a.assigned_by_name };
  const [saved] = await pool.query("UPDATE employee_assets SET status = 'accepted', ack_at = NOW(), ack_name = ?, ack_signature = ?, snapshot = ? WHERE id = ? AND status = 'pending'", [req.user.name || a.employee, signature, JSON.stringify(snapshot), a.id]);
  if (!saved.affectedRows) throw fail(409, 'This item changed a moment ago. Refresh to see where it stands.');
  await tell(a.assigned_by_user, 'asset_answered', a, L(`${a.employee} confirmed receiving ${describe(a)}`, `${a.employee} a confirmé la réception de ${describe(a)}`), L('The confirmation is kept on the item.', 'La confirmation est conservée sur l’article.'), L('Open Assets', 'Ouvrir Actifs'));
  audit(req.user, 'asset_accepted', `${a.employee} confirmed receiving ${describe(a)}${signature ? ' (signed)' : ''}`);
  res.json(shape(await load(req), viewerOf(req)));
}));
router.post('/:id/dispute', wrap(async (req, res) => {
  const a = await load(req);
  if (a.employee_id !== req.me?.id) throw fail(403, 'Only the person the item was assigned to can answer');
  if (a.status !== 'pending') throw fail(409, 'This item is not waiting for your confirmation');
  const why = str(req.body?.reason, 500);
  if (!why) throw fail(400, 'Say why, so the person who assigned it can check');
  await pool.query("UPDATE employee_assets SET status = 'disputed', dispute_reason = ? WHERE id = ? AND status = 'pending'", [why, a.id]);
  await tell(a.assigned_by_user, 'asset_answered', a, L(`${a.employee} says they did not receive ${describe(a)}`, `${a.employee} indique ne pas avoir reçu ${describe(a)}`), L(`Their reason: ${why}`, `Son motif : ${why}`), L('Open Assets', 'Ouvrir Actifs'));
  audit(req.user, 'asset_disputed', `${a.employee} says they did not receive ${describe(a)}: ${why}`);
  res.json(shape(await load(req), viewerOf(req)));
}));

// ---- taking it back
router.post('/:id/return', assigner, wrap(async (req, res) => {
  const a = await load(req);
  if (a.status !== 'accepted') throw fail(409, a.status === 'returned' ? 'This item was already returned' : 'Only an item the employee confirmed can be marked as returned');
  const cond = RETURN_CONDITIONS.includes(req.body?.condition) ? req.body.condition : null;
  if (!cond) throw fail(400, 'Say in what condition it came back: good, damaged or lost');
  const on = req.body?.returned_on ? day(req.body.returned_on) : today();
  if (!on || on < a.given_on) throw fail(400, 'The return date cannot be before the day it was given');
  await pool.query("UPDATE employee_assets SET status = 'returned', returned_on = ?, return_condition = ?, return_note = ?, returned_by_name = ? WHERE id = ? AND status = 'accepted'", [on, cond, str(req.body?.note, 500) || null, req.user.name || req.user.email, a.id]);
  await tell(a.employee_user_id, 'asset_assigned', a, L(`${describe(a)} is no longer assigned to you`, `${describe(a)} ne vous est plus attribué`),
    L(`${req.user.name || 'HR'} recorded it as ${cond === 'lost' ? 'lost' : `returned, ${cond}`} on ${on}.`, `${req.user.name || 'RH'} l’a enregistré comme ${cond === 'lost' ? 'perdu' : cond === 'good' ? 'rendu, en bon état' : 'rendu, endommagé'} le ${on}.`), L('Open My items', 'Ouvrir Mes articles'));
  audit(req.user, 'asset_returned', `${describe(a)} of ${a.employee} recorded as ${cond === 'lost' ? 'lost' : `returned (${cond})`}`);
  res.json(shape(await load(req), viewerOf(req)));
}));

// one item, with the signature it was confirmed with
router.get('/:id', wrap(async (req, res) => {
  const a = await load(req);
  const [[s]] = await pool.query('SELECT ack_signature FROM employee_assets WHERE id = ?', [a.id]);
  res.json({ ...shape(a, viewerOf(req)), signature: s?.ack_signature || null });
}));

export default router;
