import { Router } from 'express';
import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import { pool } from '../db.js';
import { PLANS, planOf, applyPlan } from '../plans.js';
import { requireAuth, requireRole, signToken } from '../auth.js';
import { audit } from '../audit.js';
import { sendMail, APP_URL, mailStatus, verifyMail, mailReason, resendMail, L } from '../mailer.js';
import { PROVIDER, describe, keyInfo, configured, complete, AIError, billingSettings, saveBillingSettings, monthSpend, DEFAULT_PRICES } from '../ai.js';

const router = Router();
router.use(requireAuth, requireRole('superadmin'));

// ---------------- AI billing gate ----------------
// What the superadmin checks before adding credits: provider and models,
// key status, a live connection test, estimated spend, budget and prices.
router.get('/ai/billing', async (_req, res) => {
  const settings = await billingSettings(true);
  const spend = await monthSpend();
  const [[today]] = await pool.query(
    'SELECT COALESCE(SUM(cost_usd),0) AS usd, COUNT(*) AS calls FROM ai_usage WHERE created_at >= UTC_DATE()'
  );
  const [[tokens]] = await pool.query(
    `SELECT COALESCE(SUM(input_tokens),0) AS input_tokens, COALESCE(SUM(output_tokens),0) AS output_tokens
     FROM ai_usage WHERE created_at >= DATE_FORMAT(UTC_TIMESTAMP(), '%Y-%m-01')`
  );
  const [byCompany] = await pool.query(
    `SELECT c.id, c.name, COUNT(*) AS calls, COALESCE(SUM(u.cost_usd),0) AS usd, SUM(u.input_tokens + u.output_tokens) AS tokens
     FROM ai_usage u LEFT JOIN companies c ON c.id = u.company_id
     WHERE u.created_at >= DATE_FORMAT(UTC_TIMESTAMP(), '%Y-%m-01') GROUP BY c.id, c.name ORDER BY usd DESC, calls DESC`
  );
  const [byFeature] = await pool.query(
    `SELECT feature, model, COUNT(*) AS calls, COALESCE(SUM(cost_usd),0) AS usd, SUM(input_tokens) AS input_tokens, SUM(output_tokens) AS output_tokens
     FROM ai_usage WHERE created_at >= DATE_FORMAT(UTC_TIMESTAMP(), '%Y-%m-01') GROUP BY feature, model ORDER BY usd DESC, calls DESC`
  );
  const [daily] = await pool.query(
    `SELECT DATE(created_at) AS day, COUNT(*) AS calls, COALESCE(SUM(cost_usd),0) AS usd
     FROM ai_usage WHERE created_at >= DATE_SUB(UTC_DATE(), INTERVAL 30 DAY) GROUP BY DATE(created_at) ORDER BY day`
  );
  const [seen] = await pool.query('SELECT DISTINCT model FROM ai_usage');
  // Price rows: the active provider's known models, the configured ones, and
  // anything that already appears in the usage log
  const ownModel = (m) => (PROVIDER === 'openai' ? /^gpt-|^o\d/.test(m) : /^claude-/.test(m));
  const models = [...new Set([...Object.keys(DEFAULT_PRICES).filter(ownModel), ...Object.values(describe().models), ...seen.map((s) => s.model)])];
  res.json({
    ...describe(),
    key: keyInfo(),
    add_credits_url: PROVIDER === 'openai' ? 'https://platform.openai.com/settings/organization/billing/' : 'https://console.anthropic.com/settings/billing',
    settings,
    spend: { month_usd: spend.usd, month_calls: spend.calls, month_unpriced_calls: spend.unpriced, today_usd: Number(today.usd), today_calls: Number(today.calls), month_input_tokens: Number(tokens.input_tokens), month_output_tokens: Number(tokens.output_tokens) },
    budget_reached: !!settings.monthly_budget_usd && spend.usd >= settings.monthly_budget_usd,
    by_company: byCompany.map((r) => ({ ...r, usd: Number(r.usd), name: r.name || 'Platform' })),
    by_feature: byFeature.map((r) => ({ ...r, usd: Number(r.usd) })),
    daily: daily.map((r) => ({ ...r, usd: Number(r.usd) })),
    price_models: models,
  });
});

// Live connection test: one tiny request on the "ask" model
router.post('/ai/test', async (req, res) => {
  if (!configured()) return res.json({ ok: false, error: 'No API key configured for the active provider' });
  const t0 = Date.now();
  try {
    const r = await complete({ purpose: 'ask', system: 'Reply with the single word OK.', messages: [{ role: 'user', content: 'Ping' }], maxTokens: 20, meta: { feature: 'test', user_id: req.user.id } });
    audit(req.user, 'ai_test', `AI connection test OK (${r.model}, ${Date.now() - t0} ms)`);
    res.json({ ok: true, model: r.model, latency_ms: Date.now() - t0, reply: r.text.slice(0, 40) });
  } catch (e) {
    audit(req.user, 'ai_test', `AI connection test failed: ${e.message}`);
    if (e instanceof AIError) return res.json({ ok: false, error: e.message, status: e.status });
    res.json({ ok: false, error: e.message });
  }
});

router.put('/ai/settings', async (req, res) => {
  const { monthly_budget_usd, prices } = req.body || {};
  const saved = await saveBillingSettings({ monthly_budget_usd, prices });
  audit(req.user, 'ai_billing_updated', `AI billing settings updated (budget: ${saved.monthly_budget_usd ?? 'none'})`);
  res.json(saved);
});

const tempPassword = () => crypto.randomBytes(9).toString('base64url');
const LOGIN_URL = APP_URL;

// ---------------- Platform dashboard ----------------
router.get('/dashboard', async (_req, res) => {
  const [[stats]] = await pool.query(
    `SELECT
       (SELECT COUNT(*) FROM companies) AS companies,
       (SELECT COUNT(*) FROM companies WHERE is_active = 1) AS active_companies,
       (SELECT COUNT(*) FROM users WHERE deleted_at IS NULL AND role = 'admin') AS admins,
       (SELECT COUNT(*) FROM users WHERE deleted_at IS NULL AND role = 'assessor') AS assessors,
       (SELECT COUNT(*) FROM users WHERE deleted_at IS NULL AND role = 'candidate') AS candidates,
       (SELECT COUNT(*) FROM users WHERE deleted_at IS NULL AND role = 'guest') AS guests,
       (SELECT COUNT(*) FROM exams WHERE deleted_at IS NULL AND status = 'published') AS active_exams,
       (SELECT COUNT(*) FROM attempts WHERE status IN ('in_progress','grace')) AS live_attempts,
       (SELECT COUNT(*) FROM attempts WHERE submitted_at >= DATE_SUB(CURDATE(), INTERVAL 30 DAY)) AS exams_this_month,
       (SELECT COUNT(*) FROM violations) AS violations`
  );
  // exams running right now, grouped by company
  const [live] = await pool.query(
    `SELECT c.id, c.name, COUNT(*) AS n
     FROM attempts t JOIN exams e ON e.id = t.exam_id JOIN companies c ON c.id = e.company_id
     WHERE t.status IN ('in_progress','grace')
     GROUP BY c.id ORDER BY n DESC`
  );
  const [recent] = await pool.query(
    `SELECT a.action, a.detail, a.user_name, a.created_at, c.name AS company
     FROM audit_logs a LEFT JOIN companies c ON c.id = a.company_id
     ORDER BY a.id DESC LIMIT 12`
  );
  res.json({ stats, live, recent });
});

// ---------------- Companies ----------------
router.get('/companies', async (_req, res) => {
  const [rows] = await pool.query(
    `SELECT c.id, c.name, c.contact_email, c.is_active, c.suspend_reason, c.created_at, c.plan, c.documents_scope,
            c.ai_enabled, c.psychometric_enabled, c.surveys_enabled, c.interviews_enabled, c.documents_enabled, c.careers_enabled, c.people_enabled, c.payroll_enabled,
            (c.logo IS NOT NULL) AS has_logo,
            (SELECT COUNT(*) FROM users u WHERE u.company_id = c.id AND u.deleted_at IS NULL) AS user_count,
            (SELECT COUNT(*) FROM users u WHERE u.company_id = c.id AND u.deleted_at IS NULL AND u.role = 'candidate') AS candidate_count,
            (SELECT COUNT(*) FROM exams e WHERE e.company_id = c.id AND e.deleted_at IS NULL) AS exam_count
     FROM companies c ORDER BY c.id`
  );
  res.json(rows.map((r) => ({ ...r, plan: planOf(r) })));
});

router.post('/companies', async (req, res) => {
  const { name, admin_email, admin_name = '', contact_email = null } = req.body || {};
  if (!name || !admin_email) return res.status(400).json({ error: 'name and admin_email required' });
  // how the organisation recruits: for clients (an HR firm) or for itself (a company, an NGO)
  const mode = req.body?.hiring_mode === undefined ? 'agency' : req.body.hiring_mode;
  if (!['agency', 'own'].includes(mode)) return res.status(400).json({ error: 'Choose how the organisation recruits: for clients, or for itself' });
  const [c] = await pool.query('INSERT INTO companies (name, contact_email, hiring_mode) VALUES (?, ?, ?)', [name, contact_email, mode]);
  const password = tempPassword();
  try {
    await pool.query(
      `INSERT INTO users (company_id, name, email, password_hash, role, must_change_password)
       VALUES (?, ?, ?, ?, 'admin', 1)`,
      [c.insertId, admin_name, admin_email, await bcrypt.hash(password, 10)]
    );
  } catch (e) {
    await pool.query('DELETE FROM companies WHERE id = ?', [c.insertId]);
    if (e.code === 'ER_DUP_ENTRY') return res.status(409).json({ error: 'Admin email already exists' });
    throw e;
  }
  await sendMail({
    companyId: c.insertId, to: admin_email,
    subject: L(`Signhire - ${name} workspace created`, `Signhire - espace de travail ${name} créé`),
    body: L(`Hello ${admin_name},\n\nYour organization "${name}" has been created on Signhire.\n\nLogin: ${LOGIN_URL}/login\nEmail: ${admin_email}\nTemporary password: ${password}\n\nYou will be asked to change this password on first login.`,
      `Bonjour ${admin_name},\n\nVotre organisation « ${name} » a été créée sur Signhire.\n\nConnexion : ${LOGIN_URL}/login\nE-mail : ${admin_email}\nMot de passe temporaire : ${password}\n\nVous devrez changer ce mot de passe lors de votre première connexion.`),
  });
  audit(req.user, 'company_created', `Created company "${name}" (admin ${admin_email}, ${mode === 'own' ? 'hires for itself' : 'recruits for clients'})`);
  res.status(201).json({ id: c.insertId, temp_password: password });
});

// Company detail
router.get('/companies/:id', async (req, res) => {
  const [[company]] = await pool.query('SELECT id, name, contact_email, logo, is_active, suspend_reason, created_at, ai_enabled, psychometric_enabled, surveys_enabled, interviews_enabled, documents_enabled, careers_enabled, people_enabled, payroll_enabled, hiring_mode, slug, psych_own_tests, plan, documents_scope FROM companies WHERE id = ?', [req.params.id]);
  if (!company) return res.status(404).json({ error: 'Company not found' });
  company.plan = planOf(company);
  const [byRole] = await pool.query(
    "SELECT role, COUNT(*) AS n FROM users WHERE company_id = ? AND deleted_at IS NULL GROUP BY role", [company.id]
  );
  const [admins] = await pool.query(
    "SELECT id, name, email, is_active, twofa_enabled FROM users WHERE company_id = ? AND role = 'admin' ORDER BY id", [company.id]
  );
  const [[{ exam_count }]] = await pool.query('SELECT COUNT(*) AS exam_count FROM exams WHERE company_id = ? AND deleted_at IS NULL', [company.id]);
  const [[{ last_activity }]] = await pool.query(
    'SELECT MAX(created_at) AS last_activity FROM audit_logs WHERE company_id = ?', [company.id]
  );
  res.json({
    company: { ...company, logo: company.logo ? true : false },
    counts: Object.fromEntries(byRole.map((r) => [r.role, r.n])),
    exam_count, admins, last_activity,
  });
});

router.put('/companies/:id', async (req, res) => {
  const { name, logo, contact_email } = req.body || {};
  await pool.query(
    'UPDATE companies SET name = COALESCE(?, name), logo = COALESCE(?, logo), contact_email = COALESCE(?, contact_email) WHERE id = ?',
    [name ?? null, logo ?? null, contact_email ?? null, req.params.id]
  );
  audit(req.user, 'company_updated', `Updated company #${req.params.id}`);
  res.json({ ok: true });
});

router.delete('/companies/:id', async (req, res) => {
  const [[c]] = await pool.query('SELECT name FROM companies WHERE id = ?', [req.params.id]);
  if (!c) return res.status(404).json({ error: 'Company not found' });
  await pool.query('DELETE FROM companies WHERE id = ?', [req.params.id]); // cascades to all their data
  audit(req.user, 'company_deleted', `Deleted company "${c.name}"`);
  res.json({ ok: true });
});

// Put the organisation on a plan: sets every module switch of that plan at once
router.post('/companies/:id/plan', async (req, res) => {
  try {
    if (!(await applyPlan(req.params.id, req.body?.plan))) return res.status(404).json({ error: 'Company not found' });
  } catch (e) { if (!e.status) throw e; return res.status(e.status).json({ error: e.message }); }
  audit(req.user, 'company_updated', `Plan set to ${PLANS[req.body.plan].label} for company #${req.params.id}`);
  res.json({ ok: true, plan: req.body.plan, switches: PLANS[req.body.plan].switches });
});

// Documents for everything, or only for recruitment (offers and contracts)
router.post('/companies/:id/documents-scope', async (req, res) => {
  const scope = req.body?.scope === 'recruitment' ? 'recruitment' : 'full';
  const [r] = await pool.query('UPDATE companies SET documents_scope = ? WHERE id = ?', [scope, req.params.id]);
  if (!r.affectedRows) return res.status(404).json({ error: 'Company not found' });
  audit(req.user, 'company_updated', `Documents ${scope === 'full' ? 'for everything' : 'for recruitment only'} for company #${req.params.id}`);
  res.json({ ok: true, scope });
});

// Per-company AI feature switch (exam drafting, marking suggestions, Ask AI)
router.post('/companies/:id/ai', async (req, res) => {
  const enabled = req.body?.enabled ? 1 : 0;
  const [r] = await pool.query('UPDATE companies SET ai_enabled = ? WHERE id = ?', [enabled, req.params.id]);
  if (!r.affectedRows) return res.status(404).json({ error: 'Company not found' });
  audit(req.user, 'company_updated', `AI ${enabled ? 'enabled' : 'disabled'} for company #${req.params.id}`);
  res.json({ ok: true });
});

// May this organisation make its own psychometric assessments (off: it uses the platform's)
router.post('/companies/:id/psychometric-own', async (req, res) => {
  const enabled = req.body?.enabled ? 1 : 0;
  const [r] = await pool.query('UPDATE companies SET psych_own_tests = ? WHERE id = ?', [enabled, req.params.id]);
  if (!r.affectedRows) return res.status(404).json({ error: 'Company not found' });
  audit(req.user, 'company_updated', `Own psychometric assessments ${enabled ? 'allowed' : 'not allowed'} for company #${req.params.id}`);
  res.json({ ok: true });
});

// Per-company psychometric assessment module switch
router.post('/companies/:id/psychometric', async (req, res) => {
  const enabled = req.body?.enabled ? 1 : 0;
  const [r] = await pool.query('UPDATE companies SET psychometric_enabled = ? WHERE id = ?', [enabled, req.params.id]);
  if (!r.affectedRows) return res.status(404).json({ error: 'Company not found' });
  audit(req.user, 'company_updated', `Psychometric assessments ${enabled ? 'enabled' : 'disabled'} for company #${req.params.id}`);
  res.json({ ok: true });
});

// Per-company survey module switch
router.post('/companies/:id/surveys', async (req, res) => {
  const enabled = req.body?.enabled ? 1 : 0;
  const [r] = await pool.query('UPDATE companies SET surveys_enabled = ? WHERE id = ?', [enabled, req.params.id]);
  if (!r.affectedRows) return res.status(404).json({ error: 'Company not found' });
  audit(req.user, 'company_updated', `Surveys ${enabled ? 'enabled' : 'disabled'} for company #${req.params.id}`);
  res.json({ ok: true });
});

// Per-company interview module switch
router.post('/companies/:id/interviews', async (req, res) => {
  const enabled = req.body?.enabled ? 1 : 0;
  const [r] = await pool.query('UPDATE companies SET interviews_enabled = ? WHERE id = ?', [enabled, req.params.id]);
  if (!r.affectedRows) return res.status(404).json({ error: 'Company not found' });
  audit(req.user, 'company_updated', `Interviews ${enabled ? 'enabled' : 'disabled'} for company #${req.params.id}`);
  res.json({ ok: true });
});

// Per-company Documents switch (sending documents for signature)
router.post('/companies/:id/documents', async (req, res) => {
  const enabled = req.body?.enabled ? 1 : 0;
  const [r] = await pool.query('UPDATE companies SET documents_enabled = ? WHERE id = ?', [enabled, req.params.id]);
  if (!r.affectedRows) return res.status(404).json({ error: 'Company not found' });
  audit(req.user, 'company_updated', `Documents ${enabled ? 'enabled' : 'disabled'} for company #${req.params.id}`);
  res.json({ ok: true });
});

// Per-company careers add-on switch (public jobs / talent pages)
router.post('/companies/:id/people', async (req, res) => {
  const enabled = req.body?.enabled ? 1 : 0;
  const [r] = await pool.query('UPDATE companies SET people_enabled = ? WHERE id = ?', [enabled, req.params.id]);
  if (!r.affectedRows) return res.status(404).json({ error: 'Company not found' });
  audit(req.user, 'company_updated', `People (employees) ${enabled ? 'enabled' : 'disabled'} for company #${req.params.id}`);
  res.json({ ok: true });
});

// Payroll: in development, a Gold feature. Its own switch, and only where People is on.
router.post('/companies/:id/payroll', async (req, res) => {
  const enabled = req.body?.enabled ? 1 : 0;
  const [[c]] = await pool.query('SELECT people_enabled FROM companies WHERE id = ?', [req.params.id]);
  if (!c) return res.status(404).json({ error: 'Company not found' });
  if (enabled && !c.people_enabled) return res.status(400).json({ error: 'Payroll is part of People: turn People on first (Gold plan)' });
  await pool.query('UPDATE companies SET payroll_enabled = ? WHERE id = ?', [enabled, req.params.id]);
  audit(req.user, 'company_updated', `Payroll ${enabled ? 'enabled' : 'disabled'} for company #${req.params.id}`);
  res.json({ ok: true });
});

router.post('/companies/:id/careers', async (req, res) => {
  const enabled = req.body?.enabled ? 1 : 0;
  const [r] = await pool.query('UPDATE companies SET careers_enabled = ? WHERE id = ?', [enabled, req.params.id]);
  if (!r.affectedRows) return res.status(404).json({ error: 'Company not found' });
  audit(req.user, 'company_updated', `Careers ${enabled ? 'enabled' : 'disabled'} for company #${req.params.id}`);
  res.json({ ok: true });
});

// How the organisation recruits. Changing it only shows or hides screens: nothing is moved.
// An organisation with positions under real clients cannot become "hires for itself":
// those positions would disappear from its menus.
router.post('/companies/:id/hiring-mode', async (req, res) => {
  const mode = req.body?.mode;
  if (!['agency', 'own'].includes(mode)) return res.status(400).json({ error: 'Choose how the organisation recruits: for clients, or for itself' });
  const [[company]] = await pool.query('SELECT id, name, hiring_mode FROM companies WHERE id = ?', [req.params.id]);
  if (!company) return res.status(404).json({ error: 'Company not found' });
  if (mode === 'own') {
    const [busy] = await pool.query(
      `SELECT cl.name, COUNT(j.id) AS positions FROM clients cl JOIN jobs j ON j.client_id = cl.id AND j.deleted_at IS NULL
       WHERE cl.company_id = ? AND cl.deleted_at IS NULL AND COALESCE(cl.is_default, 0) = 0 GROUP BY cl.id, cl.name ORDER BY cl.name`, [company.id]);
    if (busy.length) {
      return res.status(409).json({
        error: `This organisation still has positions under ${busy.length === 1 ? 'a client' : 'clients'}: ${busy.map((b) => `${b.name} (${b.positions})`).join(', ')}. Move or delete those positions first.`,
        clients: busy,
      });
    }
  }
  await pool.query('UPDATE companies SET hiring_mode = ? WHERE id = ?', [mode, company.id]);
  audit(req.user, 'company_updated', `${company.name} (#${company.id}) now ${mode === 'own' ? 'hires for itself' : 'recruits for clients'}`);
  res.json({ ok: true, hiring_mode: mode });
});

router.post('/companies/:id/activate', async (req, res) => {
  await pool.query('UPDATE companies SET is_active = 1, suspend_reason = NULL WHERE id = ?', [req.params.id]);
  audit(req.user, 'company_activated', `Reactivated company #${req.params.id}`);
  res.json({ ok: true });
});

router.post('/companies/:id/disable', async (req, res) => {
  const reason = String(req.body?.reason ?? '').slice(0, 255) || null;
  await pool.query('UPDATE companies SET is_active = 0, suspend_reason = ? WHERE id = ?', [reason, req.params.id]);
  audit(req.user, 'company_suspended', `Suspended company #${req.params.id}${reason ? ` (${reason})` : ''}`);
  res.json({ ok: true });
});

// Add an admin to a company (recovery when an admin is locked out)
router.post('/companies/:id/admins', async (req, res) => {
  const { email, name = '' } = req.body || {};
  if (!email) return res.status(400).json({ error: 'email required' });
  const [[c]] = await pool.query('SELECT id, name FROM companies WHERE id = ?', [req.params.id]);
  if (!c) return res.status(404).json({ error: 'Company not found' });
  const password = tempPassword();
  try {
    await pool.query(
      `INSERT INTO users (company_id, name, email, password_hash, role, must_change_password)
       VALUES (?, ?, ?, ?, 'admin', 1)`,
      [c.id, name, email, await bcrypt.hash(password, 10)]
    );
  } catch (e) {
    if (e.code === 'ER_DUP_ENTRY') return res.status(409).json({ error: 'Email already exists' });
    throw e;
  }
  await sendMail({
    companyId: c.id, to: email,
    subject: L(`Signhire - admin access to ${c.name}`, `Signhire - accès administrateur à ${c.name}`),
    body: L(`Hello ${name},\n\nYou have been granted admin access to "${c.name}".\n\nLogin: ${LOGIN_URL}/login\nEmail: ${email}\nTemporary password: ${password}\n\nYou will be asked to change it on first login.`,
      `Bonjour ${name},\n\nVous avez reçu un accès administrateur à « ${c.name} ».\n\nConnexion : ${LOGIN_URL}/login\nE-mail : ${email}\nMot de passe temporaire : ${password}\n\nVous devrez le changer lors de votre première connexion.`),
  });
  audit(req.user, 'admin_added', `Added admin ${email} to "${c.name}"`);
  res.status(201).json({ ok: true, temp_password: password });
});

// Company data export (exams + results) as JSON
router.get('/companies/:id/export', async (req, res) => {
  const [[company]] = await pool.query('SELECT id, name FROM companies WHERE id = ?', [req.params.id]);
  if (!company) return res.status(404).json({ error: 'Company not found' });
  const [exams] = await pool.query('SELECT id, code, title, pass_mark, status FROM exams WHERE company_id = ?', [company.id]);
  const [results] = await pool.query(
    `SELECT e.code AS exam, u.name AS candidate, u.candidate_no, u.email, t.status, t.total_score, t.submitted_at
     FROM attempts t JOIN exams e ON e.id = t.exam_id JOIN users u ON u.id = t.candidate_id
     WHERE e.company_id = ? ORDER BY e.code, u.name`,
    [company.id]
  );
  audit(req.user, 'company_exported', `Exported data for "${company.name}"`);
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Content-Disposition', `attachment; filename="${company.name.replace(/[^\w]+/g, '_')}-export.json"`);
  res.send(JSON.stringify({ company: company.name, exported_at: new Date(), exams, results }, null, 2));
});

// ---------------- Impersonation (support) ----------------
router.post('/companies/:id/impersonate', async (req, res) => {
  const [[admin]] = await pool.query(
    "SELECT * FROM users WHERE company_id = ? AND role = 'admin' AND is_active = 1 ORDER BY id LIMIT 1",
    [req.params.id]
  );
  if (!admin) return res.status(404).json({ error: 'This company has no active admin to impersonate' });
  const token = signToken(admin, { impersonated_by: req.user.id, impersonator_name: req.user.name });
  audit(req.user, 'impersonation', `Entered "${admin.email}" workspace as support`);
  res.json({
    token,
    user: { id: admin.id, name: admin.name, email: admin.email, role: admin.role, company_id: admin.company_id },
    impersonating: true,
  });
});

// ---------------- Cross-tenant users ----------------
router.get('/users', async (req, res) => {
  const q = String(req.query.q || '').trim();
  if (q.length < 2) return res.json([]);
  const [rows] = await pool.query(
    `SELECT u.id, u.name, u.email, u.role, u.is_active, u.twofa_enabled, u.candidate_no,
            c.name AS company
     FROM users u LEFT JOIN companies c ON c.id = u.company_id
     WHERE u.email LIKE ? OR u.name LIKE ?
     ORDER BY u.id DESC LIMIT 50`,
    [`%${q}%`, `%${q}%`]
  );
  res.json(rows);
});

// ---------------- Superadmin accounts ----------------
router.get('/superadmins', async (_req, res) => {
  const [rows] = await pool.query(
    "SELECT id, name, email, is_active, twofa_enabled FROM users WHERE role = 'superadmin' ORDER BY id"
  );
  res.json(rows);
});

router.post('/superadmins', async (req, res) => {
  const { email, name = '' } = req.body || {};
  if (!email) return res.status(400).json({ error: 'email required' });
  const password = tempPassword();
  try {
    await pool.query(
      `INSERT INTO users (company_id, name, email, password_hash, role, must_change_password)
       VALUES (NULL, ?, ?, ?, 'superadmin', 1)`,
      [name, email, await bcrypt.hash(password, 10)]
    );
  } catch (e) {
    if (e.code === 'ER_DUP_ENTRY') return res.status(409).json({ error: 'Email already exists' });
    throw e;
  }
  audit(req.user, 'superadmin_created', `Created superadmin ${email}`);
  res.status(201).json({ ok: true, temp_password: password });
});

// ---------------- Deleted items (soft-deleted users, exams, surveys, assessments) ----------------
// Tables imported from the previous host carry utf8mb4_0900_ai_ci while newer
// tables use utf8mb4_unicode_ci; a UNION across them needs one explicit collation.
const C = 'COLLATE utf8mb4_unicode_ci';
// Superadmins see every soft-deleted item across all companies, with who
// deleted it and when, and can restore.
router.get('/deleted', async (req, res) => {
  const where = [];
  const params = [];
  if (req.query.company_id) { where.push('x.company_id = ?'); params.push(Number(req.query.company_id)); }
  if (/^\d{4}-\d{2}-\d{2}$/.test(req.query.from || '')) { where.push('x.deleted_at >= ?'); params.push(`${req.query.from} 00:00:00`); }
  if (/^\d{4}-\d{2}-\d{2}$/.test(req.query.to || '')) { where.push('x.deleted_at <= ?'); params.push(`${req.query.to} 23:59:59`); }
  const [rows] = await pool.query(
    `SELECT * FROM (
       SELECT 'user' ${C} AS type, u.id, COALESCE(NULLIF(u.name, ''), u.email) ${C} AS label, u.email ${C} AS detail,
              u.role ${C} AS sub, u.deleted_at, u.deleted_by_name ${C} AS deleted_by_name, u.deleted_by_role ${C} AS deleted_by_role, u.company_id, c.name ${C} AS company
       FROM users u LEFT JOIN companies c ON c.id = u.company_id
       WHERE u.deleted_at IS NOT NULL
       UNION ALL
       SELECT 'exam' ${C}, e.id, e.title ${C}, e.code ${C}, e.status ${C}, e.deleted_at, e.deleted_by_name ${C}, e.deleted_by_role ${C}, e.company_id, c.name ${C}
       FROM exams e LEFT JOIN companies c ON c.id = e.company_id
       WHERE e.deleted_at IS NOT NULL
       UNION ALL
       SELECT 'survey' ${C}, s.id, s.title ${C}, (CASE WHEN s.is_template = 1 THEN 'template' ELSE s.scope END) ${C}, s.status ${C}, s.deleted_at, s.deleted_by_name ${C}, s.deleted_by_role ${C}, s.company_id, c.name ${C}
       FROM surveys s LEFT JOIN companies c ON c.id = s.company_id
       WHERE s.deleted_at IS NOT NULL
       UNION ALL
       SELECT 'assessment' ${C}, t.id, t.title ${C}, NULL, t.status ${C}, t.deleted_at, t.deleted_by_name ${C}, t.deleted_by_role ${C}, t.company_id, c.name ${C}
       FROM psychometric_tests t LEFT JOIN companies c ON c.id = t.company_id
       WHERE t.deleted_at IS NOT NULL
       UNION ALL
       SELECT 'interview' ${C}, n.id, n.title ${C}, (CASE WHEN n.is_template = 1 THEN 'template' ELSE n.mode END) ${C}, n.status ${C}, n.deleted_at, n.deleted_by_name ${C}, n.deleted_by_role ${C}, n.company_id, c.name ${C}
       FROM interviews n LEFT JOIN companies c ON c.id = n.company_id
       WHERE n.deleted_at IS NOT NULL
     ) x
     ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
     ORDER BY x.deleted_at DESC LIMIT 300`,
    params
  );
  res.json(rows);
});

const DELETABLE = { user: 'users', exam: 'exams', survey: 'surveys', assessment: 'psychometric_tests', interview: 'interviews' };

router.post('/restore', async (req, res) => {
  const { type, id } = req.body || {};
  if (!DELETABLE[type] || !Number.isInteger(Number(id))) {
    return res.status(400).json({ error: 'type (user|exam|survey|assessment) and id required' });
  }
  const table = DELETABLE[type];
  const [r] = await pool.query(
    `UPDATE ${table} SET deleted_at = NULL, deleted_by = NULL, deleted_by_name = NULL, deleted_by_role = NULL
       ${type === 'user' ? ', is_active = 1' : ''}
     WHERE id = ? AND deleted_at IS NOT NULL`,
    [id]
  );
  if (!r.affectedRows) return res.status(404).json({ error: 'Nothing to restore' });
  audit(req.user, 'restored', `Restored deleted ${type} #${id}`);
  res.json({ ok: true });
});

// ---------------- Attempt rescue ----------------
// Every answer autosaves server-side, so a dead laptop loses nothing — but if
// the clock lapses before the candidate is back, the attempt auto-submits.
// These endpoints let a superadmin see recent attempts (counts and times ONLY,
// never answer content) and restore one with fresh time on the clock.
router.get('/attempts/recent', async (req, res) => {
  const [rows] = await pool.query(
    `SELECT a.id, a.status, a.started_at, a.ends_at, a.submitted_at,
            (SELECT MAX(an2.updated_at) FROM answers an2 WHERE an2.attempt_id = a.id) AS last_activity,
            a.reopened_at,
            u.name AS candidate_name, u.candidate_no, u.email,
            e.code AS exam_code, e.title AS exam_title, c.name AS company,
            (SELECT COUNT(*) FROM answers an WHERE an.attempt_id = a.id
               AND (an.body IS NOT NULL AND an.body <> '' OR an.selected IS NOT NULL)) AS answers_saved
     FROM attempts a
     JOIN users u ON u.id = a.candidate_id
     JOIN exams e ON e.id = a.exam_id
     LEFT JOIN companies c ON c.id = e.company_id
     WHERE a.started_at >= DATE_SUB(NOW(), INTERVAL 48 HOUR)
        OR a.status IN ('in_progress', 'grace')
     ORDER BY a.started_at DESC LIMIT 100`
  );
  res.json(rows);
});

router.post('/attempts/:id/reopen', async (req, res) => {
  const minutes = Math.min(480, Math.max(1, Number(req.body?.minutes) || 15));
  const [[a]] = await pool.query(
    `SELECT a.id, a.status, u.name AS candidate_name, e.code
     FROM attempts a JOIN users u ON u.id = a.candidate_id JOIN exams e ON e.id = a.exam_id
     WHERE a.id = ?`,
    [req.params.id]
  );
  if (!a) return res.status(404).json({ error: 'Attempt not found' });
  if (a.status === 'marked') {
    return res.status(409).json({ error: 'Already marked by an assessor — reopening would discard grading' });
  }
  await pool.query(
    `UPDATE attempts SET status = 'in_progress', submitted_at = NULL, grace_ends_at = NULL,
       ends_at = DATE_ADD(NOW(), INTERVAL ? MINUTE), reopened_at = NOW(), reopened_by = ?
     WHERE id = ?`,
    [minutes, req.user.id, a.id]
  );
  audit(req.user, 'attempt_reopened', `Restored attempt #${a.id} (${a.candidate_name}, ${a.code}) with ${minutes} min`);
  res.json({ ok: true, minutes });
});

// Permanently remove a soft-deleted item. Cascades take related rows with it
// (attempts, assignments, exam links, …) — there is no undo.
router.post('/purge', async (req, res) => {
  const { type, id } = req.body || {};
  if (!DELETABLE[type] || !Number.isInteger(Number(id))) {
    return res.status(400).json({ error: 'type (user|exam|survey|assessment) and id required' });
  }
  const table = DELETABLE[type];
  const [r] = await pool.query(
    `DELETE FROM ${table} WHERE id = ? AND deleted_at IS NOT NULL`, [id]
  );
  if (!r.affectedRows) return res.status(404).json({ error: 'Nothing to delete' });
  audit(req.user, 'purged', `Permanently deleted ${type} #${id}`);
  res.json({ ok: true });
});

// ---------------- Platform-wide audit ----------------
router.get('/audit', async (req, res) => {
  const where = [];
  const params = [];
  if (req.query.company_id) { where.push('a.company_id = ?'); params.push(req.query.company_id); }
  if (/^\d{4}-\d{2}-\d{2}$/.test(req.query.from || '')) { where.push('a.created_at >= ?'); params.push(`${req.query.from} 00:00:00`); }
  if (/^\d{4}-\d{2}-\d{2}$/.test(req.query.to || '')) { where.push('a.created_at <= ?'); params.push(`${req.query.to} 23:59:59`); }
  const [rows] = await pool.query(
    `SELECT a.id, a.user_name, a.action, a.detail, a.created_at, c.name AS company
     FROM audit_logs a LEFT JOIN companies c ON c.id = a.company_id
     ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
     ORDER BY a.id DESC LIMIT 300`,
    params
  );
  res.json(rows);
});

// ---------------- Broadcast to all tenant admins ----------------
// Delivered in-app: the message lands in each admin's notification bell and
// pops up on their dashboard until they close it. No email is sent.
router.post('/broadcast', async (req, res) => {
  const { subject, body } = req.body || {};
  if (!subject || !body) return res.status(400).json({ error: 'subject and body required' });
  await pool.query('INSERT INTO broadcasts (subject, body, created_by) VALUES (?, ?, ?)',
    [String(subject).slice(0, 255), body, req.user.id]);
  const [[{ n }]] = await pool.query(
    `SELECT COUNT(*) AS n FROM users u JOIN companies c ON c.id = u.company_id
     WHERE u.role = 'admin' AND u.is_active = 1 AND c.is_active = 1`
  );
  audit(req.user, 'broadcast', `Broadcast "${subject}" to ${n} admin(s)`);
  res.json({ ok: true, sent: n });
});

// ---- Email: is sending set up, a test, what went out and what did not
router.get('/mail', async (_req, res) => {
  const [counts] = await pool.query('SELECT status, COUNT(*) AS n FROM mail_outbox WHERE created_at > DATE_SUB(NOW(), INTERVAL 7 DAY) GROUP BY status');
  const [recent] = await pool.query(
    `SELECT m.id, m.to_email, m.subject, m.status, m.error, m.created_at, c.name AS company
     FROM mail_outbox m LEFT JOIN companies c ON c.id = m.company_id ORDER BY m.id DESC LIMIT 60`);
  res.json({ ...mailStatus(), week: Object.fromEntries(counts.map((c) => [c.status, c.n])), recent });
});
router.post('/mail/test', async (req, res) => {
  const to = String(req.body?.to || '').trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to)) return res.status(400).json({ error: 'Enter the address to send the test to' });
  // first sign in to the mail server, so a wrong password is reported as such
  try { await verifyMail(); } catch (e) { return res.json({ delivered: false, error: mailReason(e) }); }
  const r = await sendMail({ to, subject: L('Signhire: test email', 'Signhire : e-mail de test'), body: L(`This is a test email from Signhire.\n\nIf you are reading it, sending works: candidates, employees and signers will receive their emails.\n\nSent from ${mailStatus().from} on ${new Date().toUTCString()}.`, `Ceci est un e-mail de test de Signhire.\n\nSi vous le lisez, l'envoi fonctionne : les candidats, les employés et les signataires recevront leurs e-mails.\n\nEnvoyé depuis ${mailStatus().from} le ${new Date().toUTCString()}.`) });
  audit(req.user, 'mail_test', `Test email to ${to}: ${r.delivered ? 'sent' : 'failed'}`);
  res.json({ delivered: !!r.delivered, error: r.error || null });
});
router.post('/mail/:id/resend', async (req, res) => {
  try { res.json(await resendMail(req.params.id)); }
  catch (e) { if (!e.status) throw e; res.status(e.status).json({ error: e.message }); }
});

router.get('/outbox', async (_req, res) => {
  const [rows] = await pool.query('SELECT * FROM mail_outbox ORDER BY id DESC LIMIT 100');
  res.json(rows);
});

export default router;
