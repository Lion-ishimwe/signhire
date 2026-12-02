import { Router } from 'express';
import { pool } from '../db.js';
import { audit } from '../audit.js';
import { requireAuth, normalizePerms } from '../auth.js';
import { sendMail, APP_URL, L } from '../mailer.js';
import { companyAiEnabled, noDash, NO_DASH_RULE } from './aiRoutes.js';
import { complete, configured, AIError, budgetExceeded, BUDGET_MESSAGE } from '../ai.js';
import { TEMPLATES, DEFAULT_EMAIL_SUBJECT, DEFAULT_EMAIL_BODY, DEFAULT_EMAIL_SUBJECT_FR, DEFAULT_EMAIL_BODY_FR, DEFAULT_THANKS } from '../surveys/templates.js';
import { aggregate, responseRows, buildWorkbook, loadQuestions, parseValue } from '../surveys/results.js';

// Surveys: questionnaires a company sends to its candidates, or the
// superadmin sends to admins / assessors across companies.
//
// Rules:
//   1. Off for a company until the superadmin enables the module. Platform
//      surveys (superadmin) and answering (/my) work regardless.
//   2. Admins create and send; assessors need the view_surveys or
//      manage_surveys permission granted by an admin.
//   3. Anonymous is decided before sending and locked after. On an anonymous
//      survey no answer is ever linked to a person, and results stay hidden
//      until MIN_ANONYMOUS people have answered.
//   4. Questions freeze once anyone has started answering.
const router = Router();
router.use(requireAuth);

const QUESTION_TYPES = ['single', 'multi', 'scale', 'yesno', 'text', 'longtext', 'section'];
const SCOPES = ['candidates', 'admins', 'assessors'];

async function moduleEnabled(companyId) {
  if (!companyId) return false;
  const [[c]] = await pool.query('SELECT surveys_enabled FROM companies WHERE id = ?', [companyId]);
  return !!c?.surveys_enabled;
}

// What this staff user may do with surveys
async function staffRights(user) {
  if (user.role === 'admin' || user.role === 'superadmin') return { view: true, manage: true };
  if (user.role !== 'assessor') return { view: false, manage: false };
  const [[u]] = await pool.query('SELECT permissions FROM users WHERE id = ?', [user.id]);
  const p = normalizePerms(u?.permissions);
  return { view: p.view_surveys === true || p.manage_surveys === true, manage: p.manage_surveys === true };
}

router.use(async (req, res, next) => {
  if (req.path === '/status' || req.path === '/my' || req.path.startsWith('/my/')) return next();
  if (req.user.role === 'superadmin') return next();
  if (!(await moduleEnabled(req.user.company_id))) return res.status(403).json({ error: 'Surveys are not enabled for your organization' });
  next();
});

// Sub-routers registered BEFORE the "/:id" routes so that "/my/..." and
// "/invites/..." are never mistaken for a survey id.
const my = Router();
const inv = Router();
router.use('/my', my);
router.use('/invites', inv);

const viewer = async (req, res, next) => {
  req.rights = await staffRights(req.user);
  if (!req.rights.view) return res.status(403).json({ error: 'You do not have access to surveys' });
  next();
};
const manager = async (req, res, next) => {
  req.rights = req.rights || (await staffRights(req.user));
  if (!req.rights.manage) return res.status(403).json({ error: 'You do not have permission to manage surveys' });
  next();
};

// Superadmin owns the platform surveys (company_id NULL); everyone else their company's
const ownerWhere = (req) => (req.user.role === 'superadmin'
  ? ['s.company_id IS NULL AND s.deleted_at IS NULL', []]
  : ['s.company_id = ? AND s.deleted_at IS NULL', [req.user.company_id]]);

const isClosedByDate = (s) => !!s.closes_at && new Date(s.closes_at).getTime() < Date.now();
const isOpen = (s) => s.status === 'open' && !isClosedByDate(s);

// ---------------- Status (any role) ----------------
router.get('/status', async (req, res) => {
  const enabled = req.user.role === 'superadmin' ? true : await moduleEnabled(req.user.company_id);
  const rights = ['admin', 'assessor', 'superadmin'].includes(req.user.role) ? await staffRights(req.user) : { view: false, manage: false };
  const mine = await myInvites(req.user.id);
  const pending = mine.filter((m) => m.status !== 'submitted').length;
  res.json({
    enabled,
    can_view: enabled && rights.view,
    can_manage: enabled && rights.manage,
    pending,
    // The "My surveys" entry exists only while there is something to show
    show_my: mine.length > 0,
  });
});

// ---------------- Templates ----------------
// Templates are surveys the superadmin maintains (is_template = 1). A company
// sees the candidate ones when creating a survey; the superadmin sees all.
router.get('/templates', viewer, async (req, res) => {
  const scope = req.user.role === 'superadmin' ? (req.query.scope || null) : 'candidates';
  const [rows] = await pool.query(
    `SELECT s.id, s.title, s.intro, s.scope, s.anonymous,
            (SELECT COUNT(*) FROM survey_questions q WHERE q.survey_id = s.id AND q.type <> 'section') AS question_count
     FROM surveys s WHERE s.is_template = 1 AND s.company_id IS NULL AND s.deleted_at IS NULL ${scope ? 'AND s.scope = ?' : ''} ORDER BY s.title`,
    scope ? [scope] : []
  );
  res.json(rows.map((r) => ({ key: String(r.id), id: r.id, name: r.title, description: r.intro, scope: r.scope, anonymous: !!r.anonymous, question_count: Number(r.question_count) })));
});

// First start: turn the built-in templates into editable superadmin templates
export async function ensureTemplates() {
  const [[n]] = await pool.query('SELECT COUNT(*) AS n FROM surveys WHERE is_template = 1');
  if (n.n > 0) return;
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    for (const t of Object.values(TEMPLATES)) {
      const [r] = await conn.query(
        'INSERT INTO surveys (company_id, scope, is_template, title, intro, thanks_message, email_subject, email_body) VALUES (NULL, ?, 1, ?, ?, ?, ?, ?)',
        [t.scope, t.name, t.description, DEFAULT_THANKS, DEFAULT_EMAIL_SUBJECT, DEFAULT_EMAIL_BODY]
      );
      await insertQuestions(conn, r.insertId, t.questions);
    }
    await conn.commit();
    console.log(`Seeded ${Object.keys(TEMPLATES).length} survey template(s)`);
  } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }
}

// ---------------- Surveys (staff) ----------------
const COUNTS = `(SELECT COUNT(*) FROM survey_questions q WHERE q.survey_id = s.id AND q.type <> 'section') AS question_count,
            (SELECT COUNT(*) FROM survey_invites v WHERE v.survey_id = s.id) AS invite_count,
            (SELECT COUNT(*) FROM survey_invites v WHERE v.survey_id = s.id AND v.status = 'submitted') AS submitted_count`;

router.get('/', viewer, async (req, res) => {
  const [where, params] = ownerWhere(req);
  const [rows] = await pool.query(
    `SELECT s.id, s.title, s.scope, s.status, s.is_template, s.anonymous, s.keep_visible, s.closes_at, s.created_at, s.sent_at, ${COUNTS}
     FROM surveys s WHERE ${where} ORDER BY s.status = 'archived', s.id DESC`, params
  );
  res.json(rows.map((r) => ({ ...r, is_template: !!r.is_template, anonymous: !!r.anonymous, keep_visible: !!r.keep_visible, closed_by_date: isClosedByDate(r) })));
});

async function insertQuestions(conn, surveyId, questions, startPos = 0) {
  let pos = startPos, n = 0;
  for (const q of questions) {
    const type = QUESTION_TYPES.includes(q.type) ? q.type : 'single';
    const prompt = String(q.prompt || '').trim().slice(0, 2000);
    if (!prompt) continue;
    const [r] = await conn.query(
      `INSERT INTO survey_questions (survey_id, type, prompt, help, required, position, scale_min, scale_max, scale_low, scale_high)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [surveyId, type, prompt, q.help ? String(q.help).slice(0, 1000) : null, type === 'section' ? 0 : (q.required === false ? 0 : 1), ++pos,
        clampScale(q.scale_min, 0, 1), clampScale(q.scale_max, 10, 5), q.scale_low ? String(q.scale_low).slice(0, 60) : null, q.scale_high ? String(q.scale_high).slice(0, 60) : null]
    );
    if (type === 'single' || type === 'multi') {
      const labels = (Array.isArray(q.options) ? q.options : []).map((o) => String(typeof o === 'string' ? o : o?.label || '').trim().slice(0, 255)).filter(Boolean);
      for (let i = 0; i < labels.length; i++) await conn.query('INSERT INTO survey_options (question_id, label, position) VALUES (?, ?, ?)', [r.insertId, labels[i], i + 1]);
    }
    n++;
  }
  return n;
}
// Scale bounds live between 0 and 10; anything else falls back to the default
const clampScale = (v, _lim, dflt) => { const n = Number(v); return Number.isInteger(n) && n >= 0 && n <= 10 ? n : dflt; };

router.post('/', viewer, manager, async (req, res) => {
  const { title = '', intro = '', anonymous = false, keep_visible = true, closes_at = null, template = null, scope = 'candidates', thanks_message = '', is_template = false } = req.body || {};
  if (!String(title).trim()) return res.status(400).json({ error: 'Title is required' });
  const isPlatform = req.user.role === 'superadmin';
  const asTemplate = isPlatform && !!is_template;
  // Templates may target any audience; platform surveys go to admins or assessors; companies survey candidates
  const useScope = asTemplate ? (SCOPES.includes(scope) ? scope : 'candidates')
    : isPlatform ? (SCOPES.includes(scope) && scope !== 'candidates' ? scope : 'admins') : 'candidates';
  let tpl = null;
  if (template) {
    const [[row]] = await pool.query('SELECT * FROM surveys WHERE id = ? AND is_template = 1 AND company_id IS NULL AND deleted_at IS NULL', [Number(template) || 0]);
    if (!row) return res.status(404).json({ error: 'Template not found' });
    tpl = { ...row, questions: (await loadQuestions(row.id)).map((q) => ({ ...q, options: q.options.map((o) => o.label) })) };
  }
  const [[org]] = isPlatform ? [[{ name: 'Signhire' }]] : await pool.query('SELECT name FROM companies WHERE id = ?', [req.user.company_id]);
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [r] = await conn.query(
      `INSERT INTO surveys (company_id, scope, is_template, title, intro, thanks_message, anonymous, keep_visible, closes_at, email_subject, email_body, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [isPlatform ? null : req.user.company_id, useScope, asTemplate ? 1 : 0, String(title).trim().slice(0, 190),
        (intro || tpl?.intro) || null, thanks_message || tpl?.thanks_message || DEFAULT_THANKS,
        anonymous ? 1 : 0, keep_visible === false ? 0 : 1, asTemplate ? null : (closes_at ? new Date(closes_at) : null),
        DEFAULT_EMAIL_SUBJECT, DEFAULT_EMAIL_BODY.replace(/\{organization\}/g, org?.name || 'Signhire'), req.user.id]
    );
    if (tpl) await insertQuestions(conn, r.insertId, tpl.questions);
    await conn.commit();
    audit(req.user, 'survey_created', `Created ${asTemplate ? 'survey template' : 'survey'} "${String(title).trim()}"${tpl ? ` from template "${tpl.title}"` : ''}`);
    res.status(201).json({ id: r.insertId });
  } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }
});

async function loadSurvey(req, res) {
  const [where, params] = ownerWhere(req);
  const [[s]] = await pool.query(`SELECT s.* FROM surveys s WHERE s.id = ? AND ${where}`, [req.params.id, ...params]);
  if (!s) { res.status(404).json({ error: 'Survey not found' }); return null; }
  return s;
}

// "Started" = someone opened the questionnaire or saved an answer
async function hasAnswers(surveyId) {
  const [[r]] = await pool.query(
    `SELECT (SELECT COUNT(*) FROM survey_answers WHERE survey_id = ?) + (SELECT COUNT(*) FROM survey_invites WHERE survey_id = ? AND status <> 'sent') AS n`,
    [surveyId, surveyId]
  );
  return r.n > 0;
}
async function assertEditable(survey, res) {
  if (await hasAnswers(survey.id)) {
    res.status(409).json({ error: 'People have started answering, so the questions can no longer be changed. Duplicate the survey to make a new version.' });
    return false;
  }
  return true;
}

const shape = (s) => ({
  ...s, is_template: !!s.is_template, anonymous: !!s.anonymous, keep_visible: !!s.keep_visible,
  target_companies: parseValue(s.target_companies), closed_by_date: isClosedByDate(s), open_now: isOpen(s),
});

router.get('/:id', viewer, async (req, res) => {
  const s = await loadSurvey(req, res);
  if (!s) return;
  const questions = await loadQuestions(s.id);
  const [[c]] = await pool.query(
    `SELECT (SELECT COUNT(*) FROM survey_invites WHERE survey_id = ?) AS invite_count,
            (SELECT COUNT(*) FROM survey_invites WHERE survey_id = ? AND status = 'submitted') AS submitted_count,
            (SELECT COUNT(*) FROM exams WHERE feedback_survey_id = ? AND deleted_at IS NULL) AS feedback_for`, [s.id, s.id, s.id]
  );
  res.json({ ...shape(s), ...c, feedback_for: Number(c.feedback_for), locked: await hasAnswers(s.id), questions, can_manage: req.rights.manage });
});

router.put('/:id', viewer, manager, async (req, res) => {
  const s = await loadSurvey(req, res);
  if (!s) return;
  const b = req.body || {};
  const updates = [], params = [];
  const set = (col, val) => { updates.push(`${col} = ?`); params.push(val); };
  if (b.title !== undefined) { if (!String(b.title).trim()) return res.status(400).json({ error: 'Title is required' }); set('title', String(b.title).trim().slice(0, 190)); }
  if (b.intro !== undefined) set('intro', b.intro || null);
  if (b.thanks_message !== undefined) set('thanks_message', String(b.thanks_message || '').slice(0, 4000) || null);
  if (b.email_subject !== undefined) set('email_subject', String(b.email_subject || '').slice(0, 255) || DEFAULT_EMAIL_SUBJECT);
  if (b.email_body !== undefined) set('email_body', String(b.email_body || '').slice(0, 8000) || DEFAULT_EMAIL_BODY);
  if (b.keep_visible !== undefined) {
    // Exam feedback is the organisation's evaluation: candidates never see it again once answered
    const [[fb]] = await pool.query('SELECT 1 AS used FROM exams WHERE feedback_survey_id = ? LIMIT 1', [s.id]);
    set('keep_visible', b.keep_visible && !fb ? 1 : 0);
  }
  if (b.closes_at !== undefined) set('closes_at', b.closes_at ? new Date(b.closes_at) : null);
  if (b.anonymous !== undefined && !!b.anonymous !== !!s.anonymous) {
    if (s.sent_at) return res.status(409).json({ error: 'Anonymity is locked once the survey has been sent' });
    set('anonymous', b.anonymous ? 1 : 0);
  }
  if (b.target_companies !== undefined && req.user.role === 'superadmin') {
    const ids = Array.isArray(b.target_companies) ? b.target_companies.map(Number).filter(Number.isInteger) : null;
    set('target_companies', ids && ids.length ? JSON.stringify(ids) : null);
  }
  if (b.scope !== undefined && s.is_template && req.user.role === 'superadmin' && SCOPES.includes(b.scope)) set('scope', b.scope);
  if (b.scope !== undefined && req.user.role === 'superadmin' && !s.is_template) {
    if (!['admins', 'assessors'].includes(b.scope)) return res.status(400).json({ error: 'Invalid audience' });
    if (s.sent_at) return res.status(409).json({ error: 'The audience is locked once the survey has been sent' });
    set('scope', b.scope);
  }
  if (b.status !== undefined && s.is_template) return res.status(400).json({ error: 'A template has no status. Create a survey from it to send it.' });
  if (b.status !== undefined) {
    if (!['draft', 'open', 'closed', 'archived'].includes(b.status)) return res.status(400).json({ error: 'Invalid status' });
    if (b.status === 'open') {
      const [[n]] = await pool.query("SELECT COUNT(*) AS n FROM survey_questions WHERE survey_id = ? AND type <> 'section'", [s.id]);
      if (!n.n) return res.status(400).json({ error: 'Add at least one question before opening the survey' });
    }
    if (b.status === 'draft' && s.sent_at) return res.status(409).json({ error: 'A survey that has been sent cannot go back to draft. Close or archive it instead.' });
    set('status', b.status);
  }
  if (!updates.length) return res.json({ ok: true });
  params.push(s.id);
  await pool.query(`UPDATE surveys SET ${updates.join(', ')} WHERE id = ?`, params);
  audit(req.user, 'survey_updated', `Updated survey #${s.id}${b.status ? ` (${b.status})` : ''}`);
  res.json({ ok: true });
});

router.delete('/:id', viewer, manager, async (req, res) => {
  const s = await loadSurvey(req, res);
  if (!s) return;
  // Soft delete: the survey and its responses stay in the database and can
  // be restored (or purged) by the superadmin from the Deleted tab.
  await pool.query(
    'UPDATE surveys SET deleted_at = NOW(), deleted_by = ?, deleted_by_name = ?, deleted_by_role = ? WHERE id = ?',
    [req.user.id, req.user.name || req.user.email, req.user.role, s.id]
  );
  audit(req.user, 'survey_deleted', `Deleted ${s.is_template ? 'survey template' : 'survey'} "${s.title}"`);
  res.json({ ok: true });
});

// A fresh draft with the same settings and questions, no recipients
router.post('/:id/duplicate', viewer, manager, async (req, res) => {
  const s = await loadSurvey(req, res);
  if (!s) return;
  const questions = await loadQuestions(s.id);
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [r] = await conn.query(
      `INSERT INTO surveys (company_id, scope, is_template, title, intro, thanks_message, anonymous, keep_visible, closes_at, email_subject, email_body, target_companies, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?)`,
      [s.company_id, s.scope, s.is_template ? 1 : 0, `${s.title} (copy)`.slice(0, 190), s.intro, s.thanks_message, s.anonymous, s.keep_visible, s.email_subject, s.email_body, s.target_companies, req.user.id]
    );
    await insertQuestions(conn, r.insertId, questions.map((q) => ({ ...q, options: q.options.map((o) => o.label) })));
    await conn.commit();
    audit(req.user, 'survey_created', `Duplicated survey "${s.title}"`);
    res.status(201).json({ id: r.insertId });
  } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }
});

// ---- Questions ----
router.post('/:id/questions', viewer, manager, async (req, res) => {
  const s = await loadSurvey(req, res);
  if (!s) return;
  if (!(await assertEditable(s, res))) return;
  const list = Array.isArray(req.body?.questions) ? req.body.questions : [req.body];
  if (!list.length || !list.some((q) => String(q?.prompt || '').trim())) return res.status(400).json({ error: 'Question text is required' });
  for (const q of list) {
    if ((q.type === 'single' || q.type === 'multi') && (!Array.isArray(q.options) || q.options.filter((o) => String(typeof o === 'string' ? o : o?.label || '').trim()).length < 2)) {
      return res.status(400).json({ error: 'Choice questions need at least two options' });
    }
  }
  const [[pos]] = await pool.query('SELECT COALESCE(MAX(position), 0) AS p FROM survey_questions WHERE survey_id = ?', [s.id]);
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const n = await insertQuestions(conn, s.id, list, pos.p);
    await conn.commit();
    res.status(201).json({ added: n });
  } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }
});

router.put('/:id/questions/:qid', viewer, manager, async (req, res) => {
  const s = await loadSurvey(req, res);
  if (!s) return;
  if (!(await assertEditable(s, res))) return;
  const [[q]] = await pool.query('SELECT * FROM survey_questions WHERE id = ? AND survey_id = ?', [req.params.qid, s.id]);
  if (!q) return res.status(404).json({ error: 'Question not found' });
  const b = req.body || {};
  const type = QUESTION_TYPES.includes(b.type) ? b.type : q.type;
  const prompt = b.prompt !== undefined ? String(b.prompt).trim().slice(0, 2000) : q.prompt;
  if (!prompt) return res.status(400).json({ error: 'Question text is required' });
  const labels = (type === 'single' || type === 'multi')
    ? (Array.isArray(b.options) ? b.options : null)?.map((o) => String(typeof o === 'string' ? o : o?.label || '').trim().slice(0, 255)).filter(Boolean)
    : null;
  if ((type === 'single' || type === 'multi') && labels && labels.length < 2) return res.status(400).json({ error: 'Choice questions need at least two options' });
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    await conn.query(
      `UPDATE survey_questions SET type = ?, prompt = ?, help = ?, required = ?, scale_min = ?, scale_max = ?, scale_low = ?, scale_high = ? WHERE id = ?`,
      [type, prompt, b.help !== undefined ? (b.help ? String(b.help).slice(0, 1000) : null) : q.help,
        type === 'section' ? 0 : (b.required !== undefined ? (b.required ? 1 : 0) : q.required),
        b.scale_min !== undefined ? clampScale(b.scale_min, 0, 1) : q.scale_min, b.scale_max !== undefined ? clampScale(b.scale_max, 10, 5) : q.scale_max,
        b.scale_low !== undefined ? (b.scale_low ? String(b.scale_low).slice(0, 60) : null) : q.scale_low,
        b.scale_high !== undefined ? (b.scale_high ? String(b.scale_high).slice(0, 60) : null) : q.scale_high, q.id]
    );
    if (labels) {
      await conn.query('DELETE FROM survey_options WHERE question_id = ?', [q.id]);
      for (let i = 0; i < labels.length; i++) await conn.query('INSERT INTO survey_options (question_id, label, position) VALUES (?, ?, ?)', [q.id, labels[i], i + 1]);
    } else if (type !== 'single' && type !== 'multi') {
      await conn.query('DELETE FROM survey_options WHERE question_id = ?', [q.id]);
    }
    await conn.commit();
    res.json({ ok: true });
  } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }
});

router.delete('/:id/questions/:qid', viewer, manager, async (req, res) => {
  const s = await loadSurvey(req, res);
  if (!s) return;
  if (!(await assertEditable(s, res))) return;
  await pool.query('DELETE FROM survey_questions WHERE id = ? AND survey_id = ?', [req.params.qid, s.id]);
  res.json({ ok: true });
});

router.put('/:id/order', viewer, manager, async (req, res) => {
  const s = await loadSurvey(req, res);
  if (!s) return;
  const ids = (Array.isArray(req.body?.ids) ? req.body.ids : []).map(Number).filter(Number.isInteger);
  for (let i = 0; i < ids.length; i++) await pool.query('UPDATE survey_questions SET position = ? WHERE id = ? AND survey_id = ?', [i + 1, ids[i], s.id]);
  res.json({ ok: true });
});

// ---- AI drafting: proposes questions, nothing is saved ----
router.post('/:id/ai-draft', viewer, manager, async (req, res) => {
  const s = await loadSurvey(req, res);
  if (!s) return;
  const aiOn = configured() && (req.user.role === 'superadmin' || (await companyAiEnabled(req.user.company_id)));
  if (!aiOn) return res.status(403).json({ error: 'AI is not enabled for your organization' });
  const { goal = '', audience = '', count = 8, language = 'English' } = req.body || {};
  if (!String(goal).trim()) return res.status(400).json({ error: 'Describe what the survey should find out' });
  const n = Math.min(25, Math.max(3, Number(count) || 8));
  const system = `You design short, respectful feedback surveys for a recruitment and assessment platform.
Write ORIGINAL questions in ${language}. Use a mix of types: "scale" (1 to 5 agreement, give scale_low and scale_high labels), "single" (one choice, 3 to 5 options), "multi" (several choices), "yesno", "text" (short), "longtext" (open comment, usually optional). Add at most two "section" headings to group questions. One idea per question, plain language, no leading wording, no double negatives. ${NO_DASH_RULE}
Respond ONLY with a JSON object: {"questions": [{"type": "...", "prompt": "...", "help": "<optional>", "required": true|false, "options": ["..."], "scale_min": 1, "scale_max": 5, "scale_low": "...", "scale_high": "..."}]}`;
  const user = `Survey title: ${s.title}\nAudience: ${audience || s.scope}\nWhat we want to find out: ${goal}\nNumber of questions (excluding section headings): ${n}`;
  if (await budgetExceeded()) return res.status(503).json({ error: BUDGET_MESSAGE });
  let msg;
  try { msg = await complete({ purpose: 'draft', system, messages: [{ role: 'user', content: user }], maxTokens: 8000, meta: { feature: 'survey_draft', company_id: s.company_id, user_id: req.user.id } }); }
  catch (e) { if (e instanceof AIError) return res.status(e.status).json({ error: e.message }); throw e; }
  const text = msg.text;
  let parsed;
  try { parsed = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)); }
  catch { return res.status(502).json({ error: 'AI returned an unreadable draft, try again' }); }
  const questions = (Array.isArray(parsed.questions) ? parsed.questions : []).slice(0, n + 2).map((q) => ({
    type: QUESTION_TYPES.includes(q.type) ? q.type : 'single',
    prompt: noDash(String(q.prompt || '').trim().slice(0, 500)),
    help: q.help ? noDash(String(q.help).trim().slice(0, 300)) : '',
    required: q.required !== false,
    options: (Array.isArray(q.options) ? q.options : []).map((o) => noDash(String(o).trim().slice(0, 120))).filter(Boolean),
    scale_min: Number.isInteger(q.scale_min) ? q.scale_min : 1, scale_max: Number.isInteger(q.scale_max) ? q.scale_max : 5,
    scale_low: q.scale_low ? noDash(String(q.scale_low).slice(0, 60)) : '', scale_high: q.scale_high ? noDash(String(q.scale_high).slice(0, 60)) : '',
  })).filter((q) => q.prompt && (!(q.type === 'single' || q.type === 'multi') || q.options.length >= 2));
  if (!questions.length) return res.status(502).json({ error: 'AI draft was empty, try again' });
  audit(req.user, 'ai_generate', `AI drafted ${questions.length} question(s) for survey "${s.title}"`);
  res.json({ questions, model: msg.model, usage: msg.usage });
});

// ---- Recipients ----
// Who can receive this survey: the company's active candidates, or for a
// platform survey every active admin / assessor (optionally in some companies)
async function audienceOf(s, examId = null) {
  if (s.company_id) {
    // "Took an exam": candidates with a finished attempt (submitted or marked) on that exam
    if (examId) {
      const [rows] = await pool.query(
        `SELECT u.id, u.name, u.email, u.candidate_no, NULL AS company
         FROM users u JOIN attempts a ON a.candidate_id = u.id
         JOIN exams e ON e.id = a.exam_id
         WHERE u.company_id = ? AND u.role = 'candidate' AND u.is_active = 1 AND u.deleted_at IS NULL
           AND a.exam_id = ? AND a.status IN ('submitted','marked','grace') AND e.company_id = ?
         GROUP BY u.id, u.name, u.email, u.candidate_no ORDER BY u.name, u.email`,
        [s.company_id, examId, s.company_id]
      );
      return rows;
    }
    const [rows] = await pool.query(
      "SELECT id, name, email, candidate_no, NULL AS company FROM users WHERE company_id = ? AND role = 'candidate' AND is_active = 1 AND deleted_at IS NULL ORDER BY name, email",
      [s.company_id]
    );
    return rows;
  }
  const role = s.scope === 'assessors' ? 'assessor' : 'admin';
  const targets = parseValue(s.target_companies);
  const [rows] = await pool.query(
    `SELECT u.id, u.name, u.email, NULL AS candidate_no, c.name AS company FROM users u JOIN companies c ON c.id = u.company_id
     WHERE u.role = ? AND u.is_active = 1 AND u.deleted_at IS NULL AND c.is_active = 1 ${Array.isArray(targets) && targets.length ? 'AND u.company_id IN (?)' : ''}
     ORDER BY c.name, u.name, u.email`,
    Array.isArray(targets) && targets.length ? [role, targets] : [role]
  );
  return rows;
}

// Exams the user may target with a survey: the company's exams, scoped to an
// assessor's assigned exams. Each row carries how many candidates finished it.
router.get('/:id/exams', viewer, async (req, res) => {
  const s = await loadSurvey(req, res);
  if (!s) return;
  if (!s.company_id) return res.json([]); // platform surveys go to admins/assessors, not exam takers
  const assessorScope = req.user.role === 'assessor' ? 'AND e.id IN (SELECT exam_id FROM assessor_exams WHERE assessor_id = ?)' : '';
  const [rows] = await pool.query(
    `SELECT e.id, e.code, e.title,
            (SELECT COUNT(*) FROM attempts a WHERE a.exam_id = e.id AND a.status IN ('submitted','marked','grace')) AS finished
     FROM exams e
     WHERE e.company_id = ? AND e.deleted_at IS NULL ${assessorScope}
     ORDER BY e.id DESC`,
    req.user.role === 'assessor' ? [s.company_id, req.user.id] : [s.company_id]
  );
  res.json(rows.filter((r) => r.finished > 0));
});

// Validate an exam belongs to the company and, for an assessor, is assigned to them
async function examAllowed(req, s, examId) {
  if (!examId || !s.company_id) return null;
  const [[e]] = await pool.query('SELECT id FROM exams WHERE id = ? AND company_id = ? AND deleted_at IS NULL', [examId, s.company_id]);
  if (!e) return 'notfound';
  if (req.user.role === 'assessor') {
    const [[a]] = await pool.query('SELECT 1 AS ok FROM assessor_exams WHERE exam_id = ? AND assessor_id = ?', [examId, req.user.id]);
    if (!a) return 'forbidden';
  }
  return null;
}

router.get('/:id/audience', viewer, async (req, res) => {
  const s = await loadSurvey(req, res);
  if (!s) return;
  const examId = Number(req.query.exam_id) || null;
  if (examId) {
    const err = await examAllowed(req, s, examId);
    if (err === 'notfound') return res.status(404).json({ error: 'Exam not found' });
    if (err === 'forbidden') return res.status(403).json({ error: 'You are not assigned to that exam' });
  }
  const [invited] = await pool.query('SELECT user_id FROM survey_invites WHERE survey_id = ?', [s.id]);
  const done = new Set(invited.map((r) => r.user_id));
  res.json((await audienceOf(s, examId)).map((u) => ({ ...u, invited: done.has(u.id) })));
});

function fillTemplate(text, vars) {
  return String(text || '').replace(/\{(name|survey|organization|closing_date|closing_line|link)\}/g, (_, k) => vars[k] ?? '');
}
async function mailVars(s, user) {
  const [[org]] = s.company_id ? await pool.query('SELECT name FROM companies WHERE id = ?', [s.company_id]) : [[{ name: 'Signhire' }]];
  const closing = s.closes_at ? new Date(s.closes_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }) : '';
  return {
    name: (user.name || '').trim() || 'there', survey: s.title, organization: org?.name || 'Signhire',
    closing_date: closing, closing_line: closing ? ` Please complete it by ${closing}.` : '', link: `${APP_URL}/login`,
  };
}
// The same values for a French email. Names, titles and the link are data and stay as they are.
function frVars(s, user, vars) {
  const name = (user.name || '').trim();
  const closing = s.closes_at ? new Date(s.closes_at).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' }) : '';
  return { ...vars, name, hello: name ? `Bonjour ${name},` : 'Bonjour,', closing_date: closing, closing_line: closing ? ` Veuillez y répondre avant le ${closing}.` : '' };
}
// The invitation as it is sent. An organisation's own wording goes out as written;
// the standard wording also has a French version, for people who read French.
const sameText = (a, b) => String(a || '').replace(/\r\n/g, '\n').trim() === String(b || '').replace(/\r\n/g, '\n').trim();
function inviteMail(s, user, vars) {
  const subject = fillTemplate(s.email_subject || DEFAULT_EMAIL_SUBJECT, vars);
  const body = fillTemplate(s.email_body || DEFAULT_EMAIL_BODY, vars);
  if (!sameText(subject, fillTemplate(DEFAULT_EMAIL_SUBJECT, vars)) || !sameText(body, fillTemplate(DEFAULT_EMAIL_BODY, vars))) return { subject, body };
  const fr = frVars(s, user, vars);
  return { subject: L(subject, fillTemplate(DEFAULT_EMAIL_SUBJECT_FR, fr)), body: L(body, fillTemplate(DEFAULT_EMAIL_BODY_FR, fr).replace(/^Bonjour ,/, 'Bonjour,')) };
}

// Preview of the invitation email with sample values
router.get('/:id/email-preview', viewer, async (req, res) => {
  const s = await loadSurvey(req, res);
  if (!s) return;
  const vars = await mailVars(s, { name: req.user.name || 'Aline' });
  res.json({ subject: fillTemplate(s.email_subject || DEFAULT_EMAIL_SUBJECT, vars), body: fillTemplate(s.email_body || DEFAULT_EMAIL_BODY, vars) });
});

router.post('/:id/send', viewer, manager, async (req, res) => {
  const s = await loadSurvey(req, res);
  if (!s) return;
  if (s.is_template) return res.status(400).json({ error: 'This is a template. Create a survey from it to send it.' });
  if (s.status === 'archived' || s.status === 'closed') return res.status(400).json({ error: 'Reopen the survey before sending it' });
  const [[n]] = await pool.query("SELECT COUNT(*) AS n FROM survey_questions WHERE survey_id = ? AND type <> 'section'", [s.id]);
  if (!n.n) return res.status(400).json({ error: 'Add at least one question before sending' });
  if (isClosedByDate(s)) return res.status(400).json({ error: 'The closing date has passed. Move it before sending.' });
  const examId = Number(req.body?.exam_id) || null;
  if (examId) {
    const err = await examAllowed(req, s, examId);
    if (err === 'notfound') return res.status(404).json({ error: 'Exam not found' });
    if (err === 'forbidden') return res.status(403).json({ error: 'You are not assigned to that exam' });
  }
  const audience = await audienceOf(s, examId);
  let targets = audience;
  if (!req.body?.all) {
    const ids = new Set((Array.isArray(req.body?.user_ids) ? req.body.user_ids : []).map(Number));
    targets = audience.filter((u) => ids.has(u.id));
    if (!targets.length) return res.status(400).json({ error: 'Pick at least one recipient' });
  }
  if (examId && req.body?.all && !targets.length) return res.status(400).json({ error: 'Nobody has finished that exam yet' });
  if (s.status === 'draft') await pool.query("UPDATE surveys SET status = 'open' WHERE id = ?", [s.id]);
  let sent = 0;
  for (const u of targets) {
    try {
      await pool.query('INSERT INTO survey_invites (survey_id, user_id, invited_by) VALUES (?, ?, ?)', [s.id, u.id, req.user.id]);
    } catch (e) { if (e.code === 'ER_DUP_ENTRY') continue; throw e; }
    sent++;
    const vars = await mailVars(s, u);
    await sendMail({ companyId: s.company_id, to: u.email, ...inviteMail(s, u, vars) });
  }
  await pool.query('UPDATE surveys SET sent_at = COALESCE(sent_at, NOW()) WHERE id = ?', [s.id]);
  audit(req.user, 'survey_sent', `Sent survey "${s.title}" to ${sent} recipient(s)${examId ? ` (took exam #${examId})` : ''}`);
  res.status(201).json({ sent, skipped: targets.length - sent });
});

router.get('/:id/invites', viewer, async (req, res) => {
  const s = await loadSurvey(req, res);
  if (!s) return;
  const [rows] = await pool.query(
    `SELECT v.id, v.user_id, v.status, v.invited_at, v.started_at, v.submitted_at, v.reminded_at,
            u.name, u.email, u.candidate_no, c.name AS company,
            (SELECT COUNT(*) FROM survey_answers a WHERE a.invite_id = v.id AND a.response_id IS NULL) AS answered
     FROM survey_invites v JOIN users u ON u.id = v.user_id LEFT JOIN companies c ON c.id = u.company_id
     WHERE v.survey_id = ? ORDER BY v.status = 'submitted' DESC, v.submitted_at DESC, v.id DESC`, [s.id]
  );
  res.json(rows);
});

async function remindInvite(s, v) {
  const vars = await mailVars(s, v);
  const body = `Hello ${vars.name},

This is a friendly reminder that the survey "${s.title}" from ${vars.organization} is still waiting for your answers.${vars.closing_line}

It only takes a few minutes. Sign in and the survey will open on your dashboard: ${vars.link}

Thank you for your time.

${vars.organization}`;
  const fr = frVars(s, v, vars);
  const bodyFr = `${fr.hello}

Nous vous rappelons que l'enquête « ${s.title} » de ${vars.organization} attend toujours vos réponses.${fr.closing_line}

Elle ne prend que quelques minutes. Connectez-vous et l'enquête s'ouvrira sur votre tableau de bord : ${vars.link}

Merci pour votre temps.

${vars.organization}`;
  await sendMail({ companyId: s.company_id, to: v.email, subject: L(`Reminder: ${s.title}`, `Rappel : ${s.title}`), body: L(body, bodyFr) });
  await pool.query('UPDATE survey_invites SET reminded_at = NOW() WHERE id = ?', [v.id]);
}

// Remind everyone who has not submitted
router.post('/:id/remind', viewer, manager, async (req, res) => {
  const s = await loadSurvey(req, res);
  if (!s) return;
  const [rows] = await pool.query(
    "SELECT v.id, u.name, u.email FROM survey_invites v JOIN users u ON u.id = v.user_id WHERE v.survey_id = ? AND v.status <> 'submitted' AND u.is_active = 1 AND u.deleted_at IS NULL", [s.id]
  );
  for (const v of rows) await remindInvite(s, v);
  audit(req.user, 'survey_reminder', `Reminders sent to ${rows.length} recipient(s) of "${s.title}"`);
  res.json({ reminded: rows.length });
});

async function loadInviteForStaff(req, res) {
  const [where, params] = ownerWhere(req);
  const [[v]] = await pool.query(
    `SELECT v.*, u.name, u.email, s.title, s.company_id, s.closes_at, s.email_subject, s.email_body
     FROM survey_invites v JOIN surveys s ON s.id = v.survey_id JOIN users u ON u.id = v.user_id
     WHERE v.id = ? AND ${where}`, [req.params.inviteId, ...params]
  );
  if (!v) { res.status(404).json({ error: 'Recipient not found' }); return null; }
  return v;
}

inv.post('/:inviteId/remind', viewer, manager, async (req, res) => {
  const v = await loadInviteForStaff(req, res);
  if (!v) return;
  if (v.status === 'submitted') return res.status(409).json({ error: 'This person has already submitted' });
  await remindInvite({ id: v.survey_id, title: v.title, company_id: v.company_id, closes_at: v.closes_at }, v);
  audit(req.user, 'survey_reminder', `Reminder sent to ${v.email} for "${v.title}"`);
  res.json({ ok: true, reminded_at: new Date().toISOString() });
});

inv.delete('/:inviteId', viewer, manager, async (req, res) => {
  const v = await loadInviteForStaff(req, res);
  if (!v) return;
  if (v.status === 'submitted' && req.user.role === 'assessor') return res.status(403).json({ error: 'Only an admin can remove a submitted response' });
  await pool.query('DELETE FROM survey_invites WHERE id = ?', [v.id]);
  audit(req.user, 'survey_invite_deleted', `Removed ${v.email} from survey "${v.title}" (${v.status})`);
  res.json({ ok: true });
});

// ---- Results ----
router.get('/:id/results', viewer, async (req, res) => {
  const s = await loadSurvey(req, res);
  if (!s) return;
  res.json({ survey: shape(s), ...(await aggregate(s)) });
});

router.get('/:id/responses', viewer, async (req, res) => {
  const s = await loadSurvey(req, res);
  if (!s) return;
  const agg = await aggregate(s);
  if (agg.hidden) return res.json({ hidden: true, min_anonymous: agg.min_anonymous, questions: [], rows: [] });
  res.json({ hidden: false, ...(await responseRows(s)) });
});

router.get('/:id/results.xlsx', viewer, async (req, res) => {
  const s = await loadSurvey(req, res);
  if (!s) return;
  const [[org]] = s.company_id ? await pool.query('SELECT name FROM companies WHERE id = ?', [s.company_id]) : [[null]];
  const wb = await buildWorkbook(s, org?.name);
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="survey-${s.id}-results.xlsx"`);
  await wb.xlsx.write(res);
  res.end();
});

// ---------------- Respondent side (candidate, or admin / assessor for platform surveys) ----------------
async function myInvites(userId) {
  const [rows] = await pool.query(
    `SELECT v.id, v.status, v.invited_at, v.submitted_at, s.id AS survey_id, s.title, s.intro, s.anonymous, s.keep_visible, s.closes_at, s.status AS survey_status,
            (SELECT COUNT(*) FROM survey_questions q WHERE q.survey_id = s.id AND q.type <> 'section') AS question_count,
            (SELECT COUNT(*) FROM survey_answers a WHERE a.invite_id = v.id AND a.response_id IS NULL) AS answered
     FROM survey_invites v JOIN surveys s ON s.id = v.survey_id
     WHERE v.user_id = ? AND s.status <> 'archived' AND s.deleted_at IS NULL ORDER BY v.status = 'submitted', v.id DESC`, [userId]
  );
  // Pending only while the survey is open; completed only when the sender kept it visible
  return rows
    .filter((r) => (r.status !== 'submitted' ? isOpen({ status: r.survey_status, closes_at: r.closes_at }) : !!r.keep_visible))
    .map((r) => ({ ...r, anonymous: !!r.anonymous, keep_visible: !!r.keep_visible, question_count: Number(r.question_count), answered: Number(r.answered) }));
}

my.get('/', async (req, res) => {
  res.json(await myInvites(req.user.id));
});

async function loadMyInvite(req, res) {
  const [[v]] = await pool.query(
    `SELECT v.*, s.title, s.intro, s.thanks_message, s.anonymous, s.keep_visible, s.closes_at, s.status AS survey_status
     FROM survey_invites v JOIN surveys s ON s.id = v.survey_id WHERE v.id = ? AND v.user_id = ? AND s.deleted_at IS NULL`, [req.params.inviteId, req.user.id]
  );
  if (!v) { res.status(404).json({ error: 'Survey not found' }); return null; }
  return v;
}

const publicQuestion = (q) => ({
  id: q.id, type: q.type, prompt: q.prompt, help: q.help, required: q.required, position: q.position,
  scale_min: q.scale_min, scale_max: q.scale_max, scale_low: q.scale_low, scale_high: q.scale_high,
  options: q.options.map((o) => ({ id: o.id, label: o.label })),
});

my.get('/:inviteId', async (req, res) => {
  const v = await loadMyInvite(req, res);
  if (!v) return;
  if (v.status === 'submitted') return res.status(409).json({ error: 'You have already submitted this survey' });
  if (!isOpen({ status: v.survey_status, closes_at: v.closes_at })) return res.status(410).json({ error: 'This survey is closed' });
  if (v.status === 'sent') await pool.query("UPDATE survey_invites SET status = 'in_progress', started_at = NOW() WHERE id = ?", [v.id]);
  const questions = await loadQuestions(v.survey_id);
  const [answers] = await pool.query('SELECT question_id, value FROM survey_answers WHERE invite_id = ? AND response_id IS NULL', [v.id]);
  res.json({
    id: v.id, title: v.title, intro: v.intro, anonymous: !!v.anonymous, closes_at: v.closes_at,
    questions: questions.map(publicQuestion),
    answers: Object.fromEntries(answers.map((a) => [a.question_id, parseValue(a.value)])),
  });
});

function validateAnswer(q, raw) {
  if (q.type === 'section') return { error: 'This item has no answer' };
  if (raw == null || raw === '') return { value: null };
  if (q.type === 'single') { const id = Number(raw); return q.options.some((o) => o.id === id) ? { value: id } : { error: 'Invalid option' }; }
  if (q.type === 'multi') {
    const ids = (Array.isArray(raw) ? raw : [raw]).map(Number);
    return ids.every((id) => q.options.some((o) => o.id === id)) ? { value: [...new Set(ids)] } : { error: 'Invalid option' };
  }
  if (q.type === 'scale') { const n = Number(raw); return Number.isInteger(n) && n >= q.scale_min && n <= q.scale_max ? { value: n } : { error: 'Invalid value' }; }
  if (q.type === 'yesno') return raw === 'yes' || raw === 'no' ? { value: raw } : { error: 'Answer yes or no' };
  const text = String(raw).trim().slice(0, q.type === 'text' ? 500 : 5000);
  return { value: text || null };
}

my.put('/:inviteId/answer/:qid', async (req, res) => {
  const v = await loadMyInvite(req, res);
  if (!v) return;
  if (v.status === 'submitted') return res.status(409).json({ error: 'Already submitted' });
  if (!isOpen({ status: v.survey_status, closes_at: v.closes_at })) return res.status(410).json({ error: 'This survey is closed' });
  const q = (await loadQuestions(v.survey_id)).find((x) => x.id === Number(req.params.qid));
  if (!q) return res.status(404).json({ error: 'Question not found' });
  const { value, error } = validateAnswer(q, req.body?.value);
  if (error) return res.status(400).json({ error });
  if (value == null) await pool.query('DELETE FROM survey_answers WHERE invite_id = ? AND question_id = ? AND response_id IS NULL', [v.id, q.id]);
  else {
    await pool.query(
      'INSERT INTO survey_answers (survey_id, question_id, invite_id, value) VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE value = VALUES(value)',
      [v.survey_id, q.id, v.id, JSON.stringify(value)]
    );
  }
  if (v.status === 'sent') await pool.query("UPDATE survey_invites SET status = 'in_progress', started_at = COALESCE(started_at, NOW()) WHERE id = ?", [v.id]);
  res.json({ ok: true });
});

my.post('/:inviteId/submit', async (req, res) => {
  const v = await loadMyInvite(req, res);
  if (!v) return;
  if (v.status === 'submitted') return res.status(409).json({ error: 'Already submitted' });
  if (!isOpen({ status: v.survey_status, closes_at: v.closes_at })) return res.status(410).json({ error: 'This survey is closed' });
  const questions = (await loadQuestions(v.survey_id)).filter((q) => q.type !== 'section');
  const [answers] = await pool.query('SELECT question_id FROM survey_answers WHERE invite_id = ? AND response_id IS NULL', [v.id]);
  const have = new Set(answers.map((a) => a.question_id));
  const missing = questions.filter((q) => q.required && !have.has(q.id));
  if (missing.length) return res.status(400).json({ error: `Please answer every required question (${missing.length} left)`, missing: missing.map((q) => q.id) });
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [r] = await conn.query('INSERT INTO survey_responses (survey_id, invite_id) VALUES (?, ?)', [v.survey_id, v.anonymous ? null : v.id]);
    // Anonymous: the answers lose their link to the invite for good
    await conn.query(
      v.anonymous
        ? 'UPDATE survey_answers SET response_id = ?, invite_id = NULL WHERE invite_id = ? AND response_id IS NULL'
        : 'UPDATE survey_answers SET response_id = ? WHERE invite_id = ? AND response_id IS NULL',
      [r.insertId, v.id]
    );
    await conn.query("UPDATE survey_invites SET status = 'submitted', submitted_at = NOW() WHERE id = ?", [v.id]);
    await conn.commit();
  } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }
  audit(req.user, 'survey_submitted', `Submitted survey "${v.title}" (invite #${v.id})`);
  res.json({ ok: true, thanks_message: v.thanks_message || DEFAULT_THANKS, keep_visible: !!v.keep_visible });
});

// A completed survey, when the sender kept it visible. Identified surveys
// show the person's own answers; anonymous ones only the questions.
my.get('/:inviteId/view', async (req, res) => {
  const v = await loadMyInvite(req, res);
  if (!v) return;
  if (v.status !== 'submitted') return res.status(409).json({ error: 'Not submitted yet' });
  if (!v.keep_visible) return res.status(403).json({ error: 'This survey is no longer available' });
  const questions = await loadQuestions(v.survey_id);
  let answers = {};
  if (!v.anonymous) {
    const [rows] = await pool.query(
      'SELECT a.question_id, a.value FROM survey_answers a JOIN survey_responses r ON r.id = a.response_id WHERE r.invite_id = ?', [v.id]
    );
    answers = Object.fromEntries(rows.map((a) => [a.question_id, parseValue(a.value)]));
  }
  res.json({ id: v.id, title: v.title, intro: v.intro, anonymous: !!v.anonymous, submitted_at: v.submitted_at, questions: questions.map(publicQuestion), answers });
});

export default router;
