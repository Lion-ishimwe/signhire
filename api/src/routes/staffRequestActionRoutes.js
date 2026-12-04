// The buttons of the request approval email. Each approver gets a private link
// per request (the link is the proof of who they are): it shows the request and
// lets them approve or decline without signing in, while it is still their turn.
// Reading the link never changes anything; a decision is only taken by a POST.
import { Router } from 'express';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { pool } from '../db.js';
import { uploadPath, MIME } from '../uploads.js';
import { requestById, shape, tokenRow, decide } from '../people/requests.js';

const router = Router();
const limiter = rateLimit({
  windowMs: 10 * 60 * 1000, limit: 60, keyGenerator: (req) => ipKeyGenerator(req.ip), standardHeaders: true, legacyHeaders: false,
  message: { error: 'Too many attempts. Please wait a few minutes and try again.' },
});

async function load(req, res) {
  const t = await tokenRow(req.params.token);
  if (!t) { res.status(404).json({ error: 'This link is not valid. Open Signhire and look under Requests.' }); return null; }
  const r = await requestById(t.request_id);
  const [[approver]] = await pool.query("SELECT id, user_id, company_id, CONCAT(first_name, ' ', last_name) AS name FROM employees WHERE id = ? AND deleted_at IS NULL", [t.employee_id]);
  if (!r || !approver || approver.company_id !== r.company_id) { res.status(404).json({ error: 'This request no longer exists.' }); return null; }
  const [[org]] = await pool.query('SELECT name, people_enabled FROM companies WHERE id = ?', [r.company_id]);
  if (!org?.people_enabled) { res.status(404).json({ error: 'This request no longer exists.' }); return null; }
  const expired = new Date(t.expires_at) < new Date();
  return { t, r, approver, expired, view: shape(r, { employeeId: approver.id }), organization: org.name || 'Signhire' };
}
const summary = ({ r, approver, expired, view, organization }) => ({
  organization, approver: approver.name,
  request: { employee: r.employee, job_title: r.job_title, type: r.type, title: r.title, values: view.values, amount: view.amount, status: r.status, created_at: r.created_at,
    decided_by_name: r.decided_by_name, decline_reason: r.decline_reason, waiting_on: view.waiting_on, attachment_name: r.attachment_name || null, chain: view.chain.map((c) => ({ name: c.name, order: c.order, status: c.status })) },
  can_decide: view.can_decide && !expired, expired,
});

router.get('/:token', limiter, async (req, res) => {
  const x = await load(req, res);
  if (x) res.json(summary(x));
});
// the approver opens the supporting file from the same private link, while it is theirs to decide or they are on the chain
router.get('/:token/attachment', limiter, async (req, res) => {
  const x = await load(req, res);
  if (!x) return;
  if (x.expired || !x.view.chain.some((c) => c.employee_id === x.approver.id)) return res.status(403).json({ error: 'This link has expired. Open Signhire and look under Requests.' });
  const [[a]] = await pool.query('SELECT attachment_path, attachment_name, attachment_ext FROM staff_requests WHERE id = ?', [x.r.id]);
  if (!a?.attachment_path) return res.status(404).json({ error: 'No attachment' });
  res.setHeader('Content-Type', MIME[a.attachment_ext] || 'application/octet-stream');
  res.setHeader('Content-Disposition', `attachment; filename="${String(a.attachment_name).replace(/[^\w.\- ]+/g, '_')}"`);
  res.sendFile(uploadPath(a.attachment_path), (err) => { if (err && !res.headersSent) res.status(404).json({ error: 'The file is missing on the server' }); });
});

router.post('/:token', limiter, async (req, res) => {
  const x = await load(req, res);
  if (!x) return;
  const action = req.body?.action === 'decline' ? 'decline' : req.body?.action === 'approve' ? 'approve' : null;
  if (!action) return res.status(400).json({ error: 'Choose to approve or to decline' });
  if (x.expired) return res.status(410).json({ error: 'This link has expired. Open Signhire and look under Requests.' });
  try {
    await decide({ r: x.r, action, reason: req.body?.reason, viewer: { employeeId: x.approver.id }, who: x.approver.name,
      user: { id: x.approver.user_id, company_id: x.r.company_id, role: 'candidate', name: `${x.approver.name} (from the email)` } });
    await pool.query('UPDATE staff_request_tokens SET used_at = NOW() WHERE id = ?', [x.t.id]);
    res.json(summary(await load(req, res)));
  } catch (e) {
    if (!e.status) throw e;
    res.status(e.status).json({ error: e.message });
  }
});

export default router;
