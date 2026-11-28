// The buttons of the leave approval email. Each approver gets a private link
// per request (the link is the proof of who they are, like a password-reset
// link): it shows the request and lets them approve or decline without signing
// in. It works only while the request is still waiting for that person.
//
// Reading the link never changes anything: mail programs and security scanners
// open links by themselves. A decision is only ever taken by a POST from the page.
import { Router } from 'express';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { pool } from '../db.js';
import { requestById, shape, tokenRow, decide } from '../people/leaveFlow.js';

const router = Router();
const limiter = rateLimit({
  windowMs: 10 * 60 * 1000, limit: 60, keyGenerator: (req) => ipKeyGenerator(req.ip), standardHeaders: true, legacyHeaders: false,
  message: { error: 'Too many attempts. Please wait a few minutes and try again.' },
});

async function load(req, res) {
  const t = await tokenRow(req.params.token);
  if (!t) { res.status(404).json({ error: 'This link is not valid. Open Signhire and look under My leave.' }); return null; }
  const r = await requestById(t.request_id);
  const [[approver]] = await pool.query("SELECT id, user_id, company_id, CONCAT(first_name, ' ', last_name) AS name FROM employees WHERE id = ? AND deleted_at IS NULL", [t.employee_id]);
  if (!r || !approver || approver.company_id !== r.company_id) { res.status(404).json({ error: 'This leave request no longer exists.' }); return null; }
  const expired = new Date(t.expires_at) < new Date();
  const [[org]] = await pool.query('SELECT name FROM companies WHERE id = ?', [r.company_id]);
  const view = shape(r, { employeeId: approver.id });
  return { t, r, approver, expired, view, organization: org?.name || 'Signhire' };
}
const summary = ({ r, approver, expired, view, organization }) => ({
  organization, approver: approver.name,
  request: { employee: r.employee, job_title: r.job_title, type: r.type, start_date: r.start_date, end_date: r.end_date, days: Number(r.days), half_day: !!r.half_day, reason: r.reason, backup: r.backup, status: r.status,
    decided_by_name: r.decided_by_name, decline_reason: r.decline_reason, waiting_on: view.waiting_on },
  can_decide: view.can_decide && !expired, expired,
});

router.get('/:token', limiter, async (req, res) => {
  const x = await load(req, res);
  if (x) res.json(summary(x));
});

router.post('/:token', limiter, async (req, res) => {
  const x = await load(req, res);
  if (!x) return;
  const action = req.body?.action === 'decline' ? 'decline' : req.body?.action === 'approve' ? 'approve' : null;
  if (!action) return res.status(400).json({ error: 'Choose to approve or to decline' });
  if (x.expired) return res.status(410).json({ error: 'This link has expired. Open Signhire and look under My leave.' });
  try {
    await decide({
      r: x.r, action, reason: req.body?.reason, viewer: { employeeId: x.approver.id }, who: x.approver.name,
      user: { id: x.approver.user_id, company_id: x.r.company_id, role: 'candidate', name: `${x.approver.name} (from the email)` },
    });
    await pool.query('UPDATE leave_action_tokens SET used_at = NOW() WHERE id = ?', [x.t.id]);
    res.json(summary(await load(req, res)));
  } catch (e) {
    if (!e.status) throw e;
    res.status(e.status).json({ error: e.message });
  }
});

export default router;
