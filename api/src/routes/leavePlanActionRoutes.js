// The buttons of the "your planned leave is near" email. A plan is not a request:
// shortly before it starts the planner is asked to either send the request or
// cancel the plan. The link is private to one plan (it is the proof of who they
// are, like a password-reset link), so no sign-in is asked.
//
// Reading the link never changes anything: mail programs and security scanners
// open links by themselves. A decision is only ever taken by a POST from the page.
import { Router } from 'express';
import crypto from 'node:crypto';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { pool } from '../db.js';
import { audit } from '../audit.js';
import { getSettings, holidaySet, countDays, balancesFor, today } from '../people/leave.js';
import { createRequest } from './leaveRoutes.js';

const router = Router();
const limiter = rateLimit({
  windowMs: 10 * 60 * 1000, limit: 60, keyGenerator: (req) => ipKeyGenerator(req.ip), standardHeaders: true, legacyHeaders: false,
  message: { error: 'Too many attempts. Please wait a few minutes and try again.' },
});
const hash = (t) => crypto.createHash('sha256').update(t).digest('hex');
const GONE = 'This plan no longer exists: it was already requested, cancelled or removed. Sign in to Signhire and look under My leave.';

async function load(req, res) {
  const token = String(req.params.token || '');
  if (!/^[a-f0-9]{48}$/.test(token)) { res.status(404).json({ error: 'This link is not valid. Sign in to Signhire and look under My leave.' }); return null; }
  const [[p]] = await pool.query(
    `SELECT p.id, p.company_id, p.employee_id, p.type_id, DATE_FORMAT(p.start_date, '%Y-%m-%d') AS start_date, DATE_FORMAT(p.end_date, '%Y-%m-%d') AS end_date, p.note,
            CONCAT(e.first_name, ' ', e.last_name) AS employee, e.user_id, t.name AS type, c.name AS organization, c.people_enabled
     FROM leave_plans p JOIN employees e ON e.id = p.employee_id AND e.deleted_at IS NULL JOIN companies c ON c.id = p.company_id LEFT JOIN leave_types t ON t.id = p.type_id
     WHERE p.token_hash = ?`, [hash(token)]);
  if (!p || !p.people_enabled) { res.status(404).json({ error: GONE }); return null; }
  return p;
}
async function view(p) {
  const settings = await getSettings(p.company_id);
  const year = Number(p.start_date.slice(0, 4));
  // the leave types this person can take, with what is left of each
  const balances = (await balancesFor(p.company_id, [p.employee_id], year, p.start_date > today() ? p.start_date : today())).get(p.employee_id) || [];
  return {
    organization: p.organization, employee: p.employee,
    plan: { type_id: p.type_id, type: p.type, start_date: p.start_date, end_date: p.end_date, note: p.note, days: countDays(p.start_date, p.end_date, settings, await holidaySet(p.company_id, p.start_date, p.end_date)) },
    types: balances.map((b) => ({ id: b.type_id, name: b.type, remaining: b.remaining })),
    passed: p.start_date < today(),
  };
}

router.get('/:token', limiter, async (req, res) => {
  const p = await load(req, res);
  if (p) res.json(await view(p));
});

router.post('/:token', limiter, async (req, res) => {
  const p = await load(req, res);
  if (!p) return;
  const action = req.body?.action === 'cancel' ? 'cancel' : req.body?.action === 'request' ? 'request' : null;
  if (!action) return res.status(400).json({ error: 'Choose to request the leave or to cancel the plan' });
  const actor = { id: p.user_id || null, company_id: p.company_id, role: 'candidate', name: `${p.employee} (from the email)` };
  if (action === 'cancel') {
    await pool.query('DELETE FROM leave_plans WHERE id = ?', [p.id]);
    audit(actor, 'leave_plan', `Cancelled the leave plan from ${p.start_date} to ${p.end_date}`);
    return res.json({ done: 'cancelled', ...(await view(p)) });
  }
  const typeId = Number(req.body?.type_id) || p.type_id;
  if (!typeId) return res.status(400).json({ error: 'Choose the leave type to request', need_type: true });
  try {
    // the same checks as a request made in the app: balance, overlap, rules of the organisation
    const id = await createRequest({ user: actor, me: { id: p.employee_id }, hr: false }, { type_id: typeId, start_date: p.start_date, end_date: p.end_date, reason: p.note });
    await pool.query('DELETE FROM leave_plans WHERE id = ?', [p.id]);
    const [[r]] = await pool.query('SELECT r.status, t.name AS type, r.days FROM leave_requests r JOIN leave_types t ON t.id = r.type_id WHERE r.id = ?', [id]);
    res.json({ done: 'requested', request: { status: r.status, type: r.type, days: Number(r.days) }, ...(await view({ ...p, type_id: typeId, type: r.type })) });
  } catch (e) {
    if (!e.status) throw e;
    res.status(e.status).json({ error: e.message });
  }
});

export default router;
