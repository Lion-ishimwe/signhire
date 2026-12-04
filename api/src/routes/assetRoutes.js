// Assets (People): what the organisation handed to an employee (a laptop, a phone,
// a vehicle, keys) and the employee's own confirmation that they received it.
// It is a register of who holds what and of what must come back; it is not stock
// keeping: no quantities, no purchase orders, no depreciation.
//
//   pending   assigned, waiting for the employee to confirm
//   accepted  the employee confirmed they received it (with a signature when the organisation asks for one)
//   disputed  the employee says they did not receive it, with a reason
//   returned  it came back, in a stated condition
import crypto from 'node:crypto';
import { Router } from 'express';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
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
// ---- the buttons of the email: a private link per item, for the employee it was assigned to
const hash = (t) => crypto.createHash('sha256').update(t).digest('hex');
const LINK_DAYS = 7;
async function answerLink(assetId) {
  const token = crypto.randomBytes(24).toString('hex');
  await pool.query('INSERT INTO asset_tokens (token_hash, asset_id, expires_at) VALUES (?, ?, DATE_ADD(NOW(), INTERVAL ? DAY))', [hash(token), assetId, LINK_DAYS]);
  return `${APP_URL}/approve/asset/${token}`;
}
async function askEmployee(a) {
  if (!a.employee_user_id) return;
  const link = await answerLink(a.id);
  await notifyUser(a.employee_user_id, 'asset_assigned', {
    subject: L(`An item was assigned to you: ${describe(a)}`, `Un article vous a été attribué : ${describe(a)}`),
    body: L(`${a.assigned_by_name} recorded that you received ${describe(a)} on ${a.given_on}. Open My items to confirm that you received it, or to say that you did not.`,
      `${a.assigned_by_name} a enregistré que vous avez reçu ${describe(a)} le ${a.given_on}. Ouvrez Mes articles pour confirmer la réception, ou pour signaler que vous ne l’avez pas reçu.`),
    emailBody: L(`Hello ${a.employee},\n\n${a.assigned_by_name} recorded that you received this item on ${a.given_on}:\n\n${a.name}${a.serial ? `\nSerial or tag number: ${a.serial}` : ''}\nCondition: ${a.condition_out}${a.note ? `\nNote: ${a.note}` : ''}\n\nPlease confirm that you received it, with the button below. If you did not receive it, say so and the person who assigned it will check.\n\nThese buttons work for ${LINK_DAYS} days and only for you: please do not forward this email. After ${LINK_DAYS} days, sign in to Signhire and open Assets to answer.`,
      `Bonjour ${a.employee},\n\n${a.assigned_by_name} a enregistré que vous avez reçu cet article le ${a.given_on} :\n\n${a.name}${a.serial ? `\nNuméro de série ou d’inventaire : ${a.serial}` : ''}${a.note ? `\nNote : ${a.note}` : ''}\n\nVeuillez confirmer la réception avec le bouton ci-dessous. Si vous ne l’avez pas reçu, indiquez-le et la personne qui l’a attribué vérifiera.\n\nCes boutons fonctionnent pendant ${LINK_DAYS} jours et uniquement pour vous : merci de ne pas transférer cet e-mail. Après ${LINK_DAYS} jours, connectez-vous à Signhire et ouvrez Actifs pour répondre.`),
    link: '/my/assets', companyId: a.company_id,
    buttons: [{ label: L('I received this', 'J’ai reçu ceci'), url: `${link}?do=accept`, kind: 'approve' }, { label: L('I did not receive this', 'Je n’ai pas reçu ceci'), url: `${link}?do=dispute`, kind: 'decline' }, { label: L('View details', 'Voir le détail'), url: `${link}?do=view`, kind: 'plain' }],
  }).catch((e) => console.error('asset notification failed:', e.message));
}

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
router.get('/people', assigner, wrap(async (req, res) => res.json((await employeesFor(req.user.company_id)).map((e) => ({ id: e.id, name: e.name, job_title: e.job_title || null, employee_no: e.employee_no || null, department: e.department || null })))));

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

// ---- the employee's answer: the same from the signed-in page and from the link of the email
async function byId(id) {
  const [[a]] = await pool.query(`${SEL} WHERE a.id = ?`, [id]);
  return a || null;
}
// who: the name written on the confirmation; user: for the audit log
async function acceptAsset(a, { settings, signature = null, useSaved = false, who, user }) {
  if (a.status !== 'pending') throw fail(409, a.status === 'accepted' ? 'You already confirmed this item' : 'This item is not waiting for your confirmation');
  let sig = null;
  if (settings.signature) {
    if (useSaved === true) { const [[e]] = await pool.query('SELECT signature FROM employees WHERE id = ?', [a.employee_id]); sig = e?.signature || null; } else sig = signature || null;
    if (!isImage(sig, 600_000)) throw fail(400, 'Sign to confirm that you received the item');
  }
  const snapshot = { name: a.name, category: a.category, serial: a.serial, condition_out: a.condition_out, value: a.value == null ? null : Number(a.value), given_on: a.given_on, note: a.note, assigned_by_name: a.assigned_by_name };
  const [saved] = await pool.query("UPDATE employee_assets SET status = 'accepted', ack_at = NOW(), ack_name = ?, ack_signature = ?, snapshot = ? WHERE id = ? AND status = 'pending'", [who, sig, JSON.stringify(snapshot), a.id]);
  if (!saved.affectedRows) throw fail(409, 'This item changed a moment ago. Refresh to see where it stands.');
  await tell(a.assigned_by_user, 'asset_answered', a, L(`${a.employee} confirmed receiving ${describe(a)}`, `${a.employee} a confirmé la réception de ${describe(a)}`), L('The confirmation is kept on the item.', 'La confirmation est conservée sur l’article.'), L('Open Assets', 'Ouvrir Actifs'));
  audit(user, 'asset_accepted', `${a.employee} confirmed receiving ${describe(a)}${sig ? ' (signed)' : ''}`);
}
async function disputeAsset(a, { reason, user }) {
  if (a.status !== 'pending') throw fail(409, 'This item is not waiting for your confirmation');
  const why = str(reason, 500);
  if (!why) throw fail(400, 'Say why, so the person who assigned it can check');
  const [saved] = await pool.query("UPDATE employee_assets SET status = 'disputed', dispute_reason = ? WHERE id = ? AND status = 'pending'", [why, a.id]);
  if (!saved.affectedRows) throw fail(409, 'This item changed a moment ago. Refresh to see where it stands.');
  await tell(a.assigned_by_user, 'asset_answered', a, L(`${a.employee} says they did not receive ${describe(a)}`, `${a.employee} indique ne pas avoir reçu ${describe(a)}`), L(`Their reason: ${why}`, `Son motif : ${why}`), L('Open Assets', 'Ouvrir Actifs'));
  audit(user, 'asset_disputed', `${a.employee} says they did not receive ${describe(a)}: ${why}`);
}
router.post('/:id/accept', wrap(async (req, res) => {
  const a = await load(req);
  if (a.employee_id !== req.me?.id) throw fail(403, 'Only the person the item was assigned to can confirm it');
  await acceptAsset(a, { settings: req.settings, signature: req.body?.signature, useSaved: req.body?.use_saved, who: req.user.name || a.employee, user: req.user });
  res.json(shape(await load(req), viewerOf(req)));
}));
router.post('/:id/dispute', wrap(async (req, res) => {
  const a = await load(req);
  if (a.employee_id !== req.me?.id) throw fail(403, 'Only the person the item was assigned to can answer');
  await disputeAsset(a, { reason: req.body?.reason, user: req.user });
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

// ---- the link of the email (no sign-in: the link is the proof of who they are). Reading it changes nothing; an answer is a POST from the page.
export const assetPublicRoutes = Router();
const limiter = rateLimit({
  windowMs: 10 * 60 * 1000, limit: 60, keyGenerator: (req) => ipKeyGenerator(req.ip), standardHeaders: true, legacyHeaders: false,
  message: { error: 'Too many attempts. Please wait a few minutes and try again.' },
});
async function fromLink(req, res) {
  const token = String(req.params.token || '');
  const [[t]] = /^[a-f0-9]{48}$/.test(token) ? await pool.query('SELECT id, asset_id, expires_at FROM asset_tokens WHERE token_hash = ?', [hash(token)]) : [[]];
  if (!t) { res.status(404).json({ error: 'This link is not valid. Open Signhire and look under Assets.' }); return null; }
  const a = await byId(t.asset_id);
  const [[org]] = a ? await pool.query('SELECT name, people_enabled FROM companies WHERE id = ?', [a.company_id]) : [[]];
  if (!a || !org?.people_enabled) { res.status(404).json({ error: 'This item no longer exists.' }); return null; }
  return { t, a, expired: new Date(t.expires_at) < new Date(), organization: org.name || 'Signhire', settings: await assetSettings(a.company_id) };
}
const summary = ({ a, expired, organization, settings }) => ({
  organization, employee: a.employee, signature: settings.signature,
  item: { name: a.name, category: a.category, serial: a.serial, condition_out: a.condition_out, value: a.value == null ? null : Number(a.value), given_on: a.given_on, note: a.note, assigned_by_name: a.assigned_by_name,
    status: a.status, ack_at: a.ack_at, dispute_reason: a.dispute_reason, returned_on: a.returned_on },
  can_answer: a.status === 'pending' && !expired, expired,
});
assetPublicRoutes.get('/:token', limiter, async (req, res) => { const x = await fromLink(req, res); if (x) res.json(summary(x)); });
assetPublicRoutes.post('/:token', limiter, async (req, res) => {
  const x = await fromLink(req, res);
  if (!x) return;
  const action = ['accept', 'dispute'].includes(req.body?.action) ? req.body.action : null;
  if (!action) return res.status(400).json({ error: 'Choose to confirm, or to say you did not receive it' });
  if (x.expired) return res.status(410).json({ error: 'This link has expired. Open Signhire and look under Assets.' });
  const user = { id: x.a.employee_user_id, company_id: x.a.company_id, role: 'candidate', name: `${x.a.employee} (from the email)` };
  try {
    if (action === 'accept') await acceptAsset(x.a, { settings: x.settings, signature: req.body?.signature, who: x.a.employee, user });
    else await disputeAsset(x.a, { reason: req.body?.reason, user });
    await pool.query('UPDATE asset_tokens SET used_at = NOW() WHERE id = ?', [x.t.id]);
    res.json(summary(await fromLink(req, res)));
  } catch (e) {
    if (!e.status) throw e;
    res.status(e.status).json({ error: e.message });
  }
});

export default router;
