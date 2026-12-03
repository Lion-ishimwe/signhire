// Settings -> Career -> Email templates: the organisation's own emails, which a
// pipeline stage can send to candidates who enter it or are dropped from it.
// Staff with access to Careers read them; admins write them.
import { Router } from 'express';
import { pool } from '../db.js';
import { audit } from '../audit.js';
import { requireAuth, requireRole } from '../auth.js';
import { listTemplates, PLACEHOLDERS, fillTemplate } from '../careers/emailTemplates.js';

const router = Router();
const staff = requireRole('admin', 'assessor');
const adminOnly = requireRole('admin');
const str = (v, max) => String(v ?? '').trim().slice(0, max);
const MAX_TEMPLATES = 60;

function clean(body) {
  const name = str(body?.name, 120), subject = str(body?.subject, 200), text = String(body?.body ?? '').replace(/\r\n/g, '\n').trim().slice(0, 8000);
  if (!name) return { error: 'Give the template a name' };
  if (!subject) return { error: 'Write the subject of the email' };
  if (text.length < 10) return { error: 'Write the text of the email' };
  return { name, subject, body: text };
}
const SAMPLE = { candidate_name: 'Aline Uwimana', job_position_name: 'Finance Officer', stage_name: 'Interview' };

router.get('/email-templates', requireAuth, staff, async (req, res) => {
  const [[c]] = await pool.query('SELECT name FROM companies WHERE id = ?', [req.user.company_id]);
  res.json({ templates: await listTemplates(req.user.company_id), placeholders: PLACEHOLDERS.map(([key, what]) => ({ key, what })), sample: { ...SAMPLE, company_name: c?.name || 'Your organisation' } });
});

// How a text reads once the words in braces are filled in (with a made-up candidate)
router.post('/email-templates/preview', requireAuth, staff, async (req, res) => {
  const [[c]] = await pool.query('SELECT name FROM companies WHERE id = ?', [req.user.company_id]);
  const vars = { ...SAMPLE, company_name: c?.name || 'Your organisation' };
  res.json({ subject: fillTemplate(str(req.body?.subject, 200), vars), body: fillTemplate(String(req.body?.body ?? '').slice(0, 8000), vars) });
});

router.post('/email-templates', requireAuth, staff, adminOnly, async (req, res) => {
  const t = clean(req.body);
  if (t.error) return res.status(400).json({ error: t.error });
  const [[n]] = await pool.query('SELECT COUNT(*) AS n FROM email_templates WHERE company_id = ?', [req.user.company_id]);
  if (n.n >= MAX_TEMPLATES) return res.status(400).json({ error: `An organisation can keep up to ${MAX_TEMPLATES} templates. Delete one you no longer use.` });
  const [[dup]] = await pool.query('SELECT id FROM email_templates WHERE company_id = ? AND LOWER(name) = ? LIMIT 1', [req.user.company_id, t.name.toLowerCase()]);
  if (dup) return res.status(409).json({ error: 'There is already a template with this name' });
  const [r] = await pool.query('INSERT INTO email_templates (company_id, name, subject, body, created_by, created_by_name) VALUES (?, ?, ?, ?, ?, ?)', [req.user.company_id, t.name, t.subject, t.body, req.user.id, req.user.name || req.user.email]);
  audit(req.user, 'email_template', `Email template "${t.name}" created`);
  res.status(201).json({ id: r.insertId });
});

router.put('/email-templates/:id', requireAuth, staff, adminOnly, async (req, res) => {
  const [[cur]] = await pool.query('SELECT id FROM email_templates WHERE id = ? AND company_id = ?', [req.params.id, req.user.company_id]);
  if (!cur) return res.status(404).json({ error: 'Template not found' });
  const t = clean(req.body);
  if (t.error) return res.status(400).json({ error: t.error });
  const [[dup]] = await pool.query('SELECT id FROM email_templates WHERE company_id = ? AND LOWER(name) = ? AND id <> ? LIMIT 1', [req.user.company_id, t.name.toLowerCase(), cur.id]);
  if (dup) return res.status(409).json({ error: 'There is already a template with this name' });
  await pool.query('UPDATE email_templates SET name = ?, subject = ?, body = ?, updated_at = NOW() WHERE id = ?', [t.name, t.subject, t.body, cur.id]);
  audit(req.user, 'email_template', `Email template "${t.name}" changed`);
  res.json({ ok: true });
});

// A stage that used the template goes back to its standard behaviour
router.delete('/email-templates/:id', requireAuth, staff, adminOnly, async (req, res) => {
  const [[cur]] = await pool.query('SELECT id, name FROM email_templates WHERE id = ? AND company_id = ?', [req.params.id, req.user.company_id]);
  if (!cur) return res.status(404).json({ error: 'Template not found' });
  await pool.query('UPDATE pipeline_stages SET enter_template_id = NULL WHERE company_id = ? AND enter_template_id = ?', [req.user.company_id, cur.id]);
  await pool.query('UPDATE pipeline_stages SET drop_template_id = NULL WHERE company_id = ? AND drop_template_id = ?', [req.user.company_id, cur.id]);
  await pool.query('DELETE FROM email_templates WHERE id = ?', [cur.id]);
  audit(req.user, 'email_template', `Email template "${cur.name}" deleted`);
  res.json({ ok: true });
});

export default router;
