import { Router } from 'express';
import PDFDocument from 'pdfkit';
import { pool } from '../db.js';
import { audit } from '../audit.js';
import { requireAuth, requireRole } from '../auth.js';
import { sendMail, APP_URL, L } from '../mailer.js';
import { companyAiEnabled, noDash, NO_DASH_RULE, xlsxToText } from './aiRoutes.js';
import { complete, configured, AIError, budgetExceeded, BUDGET_MESSAGE } from '../ai.js';
import { labelsFor, scoreResponses, band, round1 } from '../psychometric/scoring.js';
import { parseCsv, rowsToStructure, cleanStructure } from '../psychometric/importing.js';
import { writeNarrative, notifySubmission } from '../psychometric/narrative.js';
import { renderPsychPdf } from '../psychometric/pdf.js';
import { computeNorm, loadActiveNorm, applyNorm, NORM_MIN_N } from '../psychometric/norms.js';
import { templateList, templateStructure } from '../psychometric/templates.js';
import { cleanPeople, ensureTakers } from '../psychometric/outside.js';
import { createRequest, listRequests, requestById, decideRequest, withdrawRequest, takersOf, CURRENCY } from '../psychometric/requests.js';
export { scoreResponses, renderPsychPdf };

// Psychometric assessments: a questionnaire of statements answered on an
// agreement scale, grouped into dimensions (traits). No right or wrong
// answers, no timer, no proctoring. On submit each dimension is scored
// deterministically and, when AI is on for the company, an interpretive
// narrative is written around those scores.
//
// Rules:
//   1. Off unless the superadmin enabled the module for the company.
//   2. Admins create and edit tests; admins and assessors invite candidates
//      and read reports; candidates only ever see the questionnaire.
//   3. The content (dimensions, statements, scale) is the company's own.
const router = Router();
router.use(requireAuth);

async function moduleEnabled(companyId) {
  if (!companyId) return false;
  const [[c]] = await pool.query('SELECT psychometric_enabled FROM companies WHERE id = ?', [companyId]);
  return !!c?.psychometric_enabled;
}

// Assessments are made by the platform owner. An organisation makes its own only where the owner allowed it.
async function mayCreate(companyId) {
  if (!companyId) return false;
  const [[c]] = await pool.query('SELECT psych_own_tests FROM companies WHERE id = ?', [companyId]);
  return !!c?.psych_own_tests;
}

router.use(async (req, res, next) => {
  if (req.path === '/status' || req.user.role === 'superadmin') return next();
  if (!(await moduleEnabled(req.user.company_id))) {
    return res.status(403).json({ error: 'Psychometric assessments are not enabled for your organization' });
  }
  next();
});

router.get('/status', async (req, res) => {
  const enabled = req.user.role === 'superadmin' ? true : await moduleEnabled(req.user.company_id);
  let pending = 0;
  if (enabled && req.user.role === 'candidate') {
    const [[r]] = await pool.query(
      "SELECT COUNT(*) AS n FROM psychometric_invites v JOIN psychometric_tests t ON t.id = v.test_id WHERE v.candidate_id = ? AND v.status <> 'submitted' AND t.deleted_at IS NULL", [req.user.id]
    );
    pending = r.n;
  }
  res.json({ enabled, pending, can_create: req.user.role === 'superadmin' || (req.user.role === 'admin' && await mayCreate(req.user.company_id)) });
});

const staff = requireRole('admin', 'assessor', 'superadmin');
const adminOnly = requireRole('admin', 'superadmin');
const superOnly = requireRole('superadmin');
const isSuper = (req) => req.user.role === 'superadmin';

// Standard instruments (superadmin-owned, company_id NULL) are visible to every
// company once published, but only the superadmin may touch their content.
// Company questionnaires are private to the company.
async function loadTest(req, res) {
  const [[t]] = isSuper(req)
    ? await pool.query('SELECT * FROM psychometric_tests WHERE id = ? AND is_standard = 1 AND company_id IS NULL AND deleted_at IS NULL', [req.params.id])
    : await pool.query(
      `SELECT * FROM psychometric_tests WHERE id = ? AND deleted_at IS NULL
       AND (company_id = ? OR (is_standard = 1 AND company_id IS NULL AND status = 'published'))`, [req.params.id, req.user.company_id]);
  if (!t) { res.status(404).json({ error: 'Assessment not found' }); return null; }
  const editing = req.method !== 'GET' && !/\/(invite|norm-groups)(\/|$)/.test(req.path);
  if (editing && t.is_standard && !isSuper(req)) { res.status(403).json({ error: 'This is a standard instrument maintained by the platform; it cannot be edited here' }); return null; }
  return t;
}

// Structure (dimensions/items) is frozen once anyone has started answering:
// changing statements under a live questionnaire would corrupt the scores.
// A published standard instrument is frozen for good (norms depend on it).
async function assertEditable(test, res) {
  if (test.is_standard && test.locked_at) {
    res.status(409).json({ error: `Version ${test.version} of this standard instrument is published and locked. Create a new version to change its content.` });
    return false;
  }
  const [[r]] = await pool.query(
    "SELECT COUNT(*) AS n FROM psychometric_invites WHERE test_id = ? AND status <> 'sent'", [test.id]
  );
  if (r.n > 0) {
    res.status(409).json({ error: 'This assessment already has responses. Archive it and create a new one to change its content.' });
    return false;
  }
  return true;
}

async function loadStructure(testId) {
  const [dims] = await pool.query(
    'SELECT id, name, description, cluster, position FROM psychometric_dimensions WHERE test_id = ? ORDER BY position, id', [testId]
  );
  const [items] = await pool.query(
    'SELECT id, dimension_id, prompt, reverse, position FROM psychometric_items WHERE test_id = ? ORDER BY position, id', [testId]
  );
  return { dimensions: dims, items };
}

// ---------------- Tests (staff) ----------------
router.get('/tests', staff, async (req, res) => {
  // For a company, invite counts on a standard instrument only count its own candidates
  const cid = req.user.company_id;
  const scope = isSuper(req) ? '' : 'JOIN users u ON u.id = v.candidate_id AND u.company_id = ' + Number(cid);
  const [rows] = await pool.query(
    `SELECT t.id, t.title, t.status, t.scale_points, t.created_at, t.is_standard, t.version, t.locked_at, t.price,
            (SELECT COUNT(*) FROM psychometric_dimensions d WHERE d.test_id = t.id) AS dimension_count,
            (SELECT COUNT(*) FROM psychometric_items i WHERE i.test_id = t.id) AS item_count,
            (SELECT COUNT(*) FROM psychometric_invites v ${scope} WHERE v.test_id = t.id) AS invite_count,
            (SELECT COUNT(*) FROM psychometric_invites v ${scope} WHERE v.test_id = t.id AND v.status = 'submitted') AS submitted_count
     FROM psychometric_tests t
     WHERE t.deleted_at IS NULL AND ${isSuper(req) ? 't.is_standard = 1 AND t.company_id IS NULL' : "(t.company_id = ? OR (t.is_standard = 1 AND t.company_id IS NULL AND t.status = 'published'))"}
     ORDER BY t.is_standard DESC, t.status = 'archived', t.id DESC`,
    isSuper(req) ? [] : [cid]
  );
  // what an organisation learns about a platform assessment: its name, price and its own participants. Not how it is built.
  const closed = (r) => !isSuper(req) && !!r.is_standard;
  res.json(rows.map((r) => ({ ...r, is_standard: !!r.is_standard, currency: CURRENCY,
    ...(closed(r) ? { dimension_count: null, item_count: null, version: null, locked_at: null, scale_points: null, content_hidden: true } : {}) })));
});

// Ready-made assessments to start from, for whoever may create one
router.get('/templates', adminOnly, async (req, res) => {
  if (!isSuper(req) && !(await mayCreate(req.user.company_id))) return res.json([]);
  res.json(templateList());
});

router.post('/tests', adminOnly, async (req, res) => {
  if (!isSuper(req) && !(await mayCreate(req.user.company_id))) return res.status(403).json({ error: 'Assessments are provided by the platform. Choose one from the list.' });
  const { title = '', intro = '', scale_points = 5, scale_labels = null } = req.body || {};
  // started from a template: its dimensions and statements are copied in, and can be edited afterwards
  const tpl = req.body?.template ? templateStructure(String(req.body.template)) : null;
  if (req.body?.template && !tpl) return res.status(400).json({ error: 'That template does not exist' });
  if (!title.trim()) return res.status(400).json({ error: 'Title is required' });
  const points = Math.min(10, Math.max(2, Number(scale_points) || 5));
  const labels = Array.isArray(scale_labels) && scale_labels.length === points
    ? scale_labels.map((l) => String(l).slice(0, 60)) : null;
  const [r] = await pool.query(
    'INSERT INTO psychometric_tests (company_id, is_standard, title, intro, scale_points, scale_labels, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [isSuper(req) ? null : req.user.company_id, isSuper(req) ? 1 : 0, title.trim().slice(0, 190), intro || tpl?.intro || null, points, labels ? JSON.stringify(labels) : null, req.user.id]
  );
  let copied = 0;
  if (tpl) {
    let dpos = 0, ipos = 0;
    for (const d of tpl.dimensions) {
      const [dr] = await pool.query('INSERT INTO psychometric_dimensions (test_id, name, description, cluster, position) VALUES (?, ?, ?, ?, ?)', [r.insertId, d.name, d.description, d.cluster, ++dpos]);
      await pool.query('INSERT INTO psychometric_items (test_id, dimension_id, prompt, reverse, position) VALUES ?', [d.items.map((it) => [r.insertId, dr.insertId, it.prompt, it.reverse ? 1 : 0, ++ipos])]);
      copied += d.items.length;
    }
  }
  audit(req.user, 'psych_test_created', `Created ${isSuper(req) ? 'standard instrument' : 'psychometric assessment'} "${title.trim()}"${tpl ? ` from the template "${tpl.name}" (${copied} statements)` : ''}`);
  res.status(201).json({ id: r.insertId, statements: copied });
});

router.get('/tests/template', staff, (req, res) => {
  const csv = [
    'dimension,dimension_description,statement,reverse,cluster',
    '"Emotional stability","Staying calm and composed under pressure","I stay calm when things go wrong at work",no,"Work style"',
    '"Emotional stability","","I find it hard to relax after a stressful day",yes,"Work style"',
    '"Team orientation","Preference for working with and supporting others","I enjoy working as part of a team",no,"Interpersonal"',
    '"Team orientation","","I prefer to work alone rather than with colleagues",yes,"Interpersonal"',
  ].join('\r\n');
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="talent-insights-template.csv"');
  res.send(csv);
});

router.get('/tests/:id', staff, async (req, res) => {
  const test = await loadTest(req, res);
  if (!test) return;
  const { dimensions, items } = await loadStructure(test.id);
  const [[locked]] = await pool.query(
    "SELECT COUNT(*) AS n FROM psychometric_invites WHERE test_id = ? AND status <> 'sent'", [test.id]
  );
  const [groups] = await pool.query('SELECT id, name, description, active, provisional, n_last, computed_at FROM psychometric_norm_groups WHERE test_id = ? ORDER BY position, id', [test.id]);
  res.json({
    ...test,
    is_standard: !!test.is_standard,
    currency: CURRENCY,
    scale_labels: labelsFor(test),
    locked: locked.n > 0 || !!(test.is_standard && test.locked_at),
    can_edit: isSuper(req) ? !!test.is_standard : (req.user.role === 'admin' && !test.is_standard),
    norm_groups: groups.map((g) => ({ ...g, active: !!g.active, provisional: !!g.provisional })),
    // An organisation sends the platform's assessments but does not see how they are built: no statements,
    // no dimensions, no counts, no version. All of that stays with the platform owner.
    ...(!isSuper(req) && test.is_standard
      ? { content_hidden: true, item_count: null, dimensions: [], version: null, locked_at: null, scale_points: null, scale_labels: null, intro: null }
      : { content_hidden: false, item_count: items.length, dimensions: dimensions.map((d) => ({ ...d, items: items.filter((i) => i.dimension_id === d.id) })) }),
  });
});

router.put('/tests/:id', adminOnly, async (req, res) => {
  const test = await loadTest(req, res);
  if (!test) return;
  const { title, intro, status, scale_points, scale_labels, price } = req.body || {};
  const updates = [];
  const params = [];
  // The price per taker belongs to the platform owner, on the platform's own assessments
  if (price !== undefined) {
    if (!isSuper(req) || !test.is_standard) return res.status(403).json({ error: 'Only the platform owner sets the price of an assessment' });
    const p = Math.round(Number(price));
    if (!Number.isFinite(p) || p < 0 || p > 100000000) return res.status(400).json({ error: 'Enter the price per taker as a whole number, or 0 for free' });
    updates.push('price = ?'); params.push(p);
  }
  if (title !== undefined) {
    if (!String(title).trim()) return res.status(400).json({ error: 'Title is required' });
    updates.push('title = ?'); params.push(String(title).trim().slice(0, 190));
  }
  if (intro !== undefined) { updates.push('intro = ?'); params.push(intro || null); }
  if (scale_points !== undefined || scale_labels !== undefined) {
    if (!(await assertEditable(test, res))) return;
    const points = Math.min(10, Math.max(2, Number(scale_points ?? test.scale_points) || 5));
    const labels = Array.isArray(scale_labels) && scale_labels.length === points
      ? scale_labels.map((l) => String(l).slice(0, 60)) : null;
    updates.push('scale_points = ?', 'scale_labels = ?'); params.push(points, labels ? JSON.stringify(labels) : null);
  }
  if (status !== undefined) {
    if (!['draft', 'published', 'archived'].includes(status)) return res.status(400).json({ error: 'Invalid status' });
    if (status === 'published') {
      const [[n]] = await pool.query('SELECT COUNT(*) AS n FROM psychometric_items WHERE test_id = ?', [test.id]);
      if (!n.n) return res.status(400).json({ error: 'Add at least one statement before publishing' });
      // Publishing a standard instrument freezes it: norms will refer to this exact content
      if (test.is_standard && !test.locked_at) { updates.push('locked_at = NOW()'); }
    }
    if (status === 'draft' && test.is_standard && test.locked_at) return res.status(409).json({ error: 'A published standard instrument cannot go back to draft. Create a new version instead.' });
    updates.push('status = ?'); params.push(status);
  }
  if (!updates.length) return res.json({ ok: true });
  params.push(test.id);
  await pool.query(`UPDATE psychometric_tests SET ${updates.join(', ')} WHERE id = ?`, params);
  audit(req.user, 'psych_test_updated', `Updated psychometric assessment #${test.id}${status ? ` (${status})` : ''}`);
  res.json({ ok: true });
});

router.delete('/tests/:id', adminOnly, async (req, res) => {
  const test = await loadTest(req, res);
  if (!test) return;
  // Soft delete: restorable (or purged) by the superadmin from the Deleted tab
  await pool.query(
    'UPDATE psychometric_tests SET deleted_at = NOW(), deleted_by = ?, deleted_by_name = ?, deleted_by_role = ? WHERE id = ?',
    [req.user.id, req.user.name || req.user.email, req.user.role, test.id]
  );
  audit(req.user, 'psych_test_deleted', `Deleted psychometric assessment "${test.title}"`);
  res.json({ ok: true });
});

// ---- Dimensions & items ----
router.post('/tests/:id/dimensions', adminOnly, async (req, res) => {
  const test = await loadTest(req, res);
  if (!test) return;
  if (!(await assertEditable(test, res))) return;
  const { name = '', description = '', cluster = '' } = req.body || {};
  if (!name.trim()) return res.status(400).json({ error: 'Dimension name is required' });
  const [[pos]] = await pool.query('SELECT COALESCE(MAX(position), 0) + 1 AS p FROM psychometric_dimensions WHERE test_id = ?', [test.id]);
  const [r] = await pool.query(
    'INSERT INTO psychometric_dimensions (test_id, name, description, cluster, position) VALUES (?, ?, ?, ?, ?)',
    [test.id, name.trim().slice(0, 190), description || null, cluster.trim().slice(0, 120) || null, pos.p]
  );
  res.status(201).json({ id: r.insertId });
});

router.put('/tests/:id/dimensions/:dimId', adminOnly, async (req, res) => {
  const test = await loadTest(req, res);
  if (!test) return;
  const { name, description, cluster } = req.body || {};
  if (name !== undefined && !String(name).trim()) return res.status(400).json({ error: 'Dimension name is required' });
  const [r] = await pool.query(
    `UPDATE psychometric_dimensions SET name = COALESCE(?, name), description = COALESCE(?, description), cluster = COALESCE(?, cluster)
     WHERE id = ? AND test_id = ?`,
    [name != null ? String(name).trim().slice(0, 190) : null, description ?? null, cluster != null ? String(cluster).trim().slice(0, 120) : null, req.params.dimId, test.id]
  );
  if (!r.affectedRows) return res.status(404).json({ error: 'Dimension not found' });
  res.json({ ok: true });
});

router.delete('/tests/:id/dimensions/:dimId', adminOnly, async (req, res) => {
  const test = await loadTest(req, res);
  if (!test) return;
  if (!(await assertEditable(test, res))) return;
  await pool.query('DELETE FROM psychometric_dimensions WHERE id = ? AND test_id = ?', [req.params.dimId, test.id]);
  res.json({ ok: true });
});

router.post('/tests/:id/items', adminOnly, async (req, res) => {
  const test = await loadTest(req, res);
  if (!test) return;
  if (!(await assertEditable(test, res))) return;
  const { dimension_id, prompt = '', reverse = false } = req.body || {};
  if (!prompt.trim()) return res.status(400).json({ error: 'Statement text is required' });
  const [[dim]] = await pool.query('SELECT id FROM psychometric_dimensions WHERE id = ? AND test_id = ?', [dimension_id, test.id]);
  if (!dim) return res.status(404).json({ error: 'Dimension not found' });
  const [[pos]] = await pool.query('SELECT COALESCE(MAX(position), 0) + 1 AS p FROM psychometric_items WHERE test_id = ?', [test.id]);
  const [r] = await pool.query(
    'INSERT INTO psychometric_items (test_id, dimension_id, prompt, reverse, position) VALUES (?, ?, ?, ?, ?)',
    [test.id, dim.id, prompt.trim(), reverse ? 1 : 0, pos.p]
  );
  res.status(201).json({ id: r.insertId });
});

router.put('/tests/:id/items/:itemId', adminOnly, async (req, res) => {
  const test = await loadTest(req, res);
  if (!test) return;
  if (!(await assertEditable(test, res))) return;
  const { prompt, reverse } = req.body || {};
  if (prompt !== undefined && !String(prompt).trim()) return res.status(400).json({ error: 'Statement text is required' });
  const [r] = await pool.query(
    'UPDATE psychometric_items SET prompt = COALESCE(?, prompt), reverse = COALESCE(?, reverse) WHERE id = ? AND test_id = ?',
    [prompt != null ? String(prompt).trim() : null, reverse != null ? (reverse ? 1 : 0) : null, req.params.itemId, test.id]
  );
  if (!r.affectedRows) return res.status(404).json({ error: 'Statement not found' });
  res.json({ ok: true });
});

router.delete('/tests/:id/items/:itemId', adminOnly, async (req, res) => {
  const test = await loadTest(req, res);
  if (!test) return;
  if (!(await assertEditable(test, res))) return;
  await pool.query('DELETE FROM psychometric_items WHERE id = ? AND test_id = ?', [req.params.itemId, test.id]);
  res.json({ ok: true });
});

// Accepts a CSV (text), an .xlsx (base64 data) or a ready structure
// (dimensions: [{name, description, cluster, items: [{prompt, reverse}]}]).
router.post('/tests/:id/upload', adminOnly, async (req, res) => {
  const test = await loadTest(req, res);
  if (!test) return;
  if (!(await assertEditable(test, res))) return;
  const { name = '', text, data, dimensions, replace = true } = req.body || {};
  let structure;
  try {
    if (Array.isArray(dimensions)) structure = cleanStructure(dimensions);
    else {
      let rows;
      if (typeof text === 'string') rows = parseCsv(text);
      else if (typeof data === 'string' && /\.xlsx$/i.test(name)) {
        // xlsxToText gives "Sheet N:\n<csv lines>" per sheet; use the first sheet
        const first = xlsxToText(data).split(/\n\n(?=Sheet \d+:)/)[0].replace(/^Sheet \d+:\n/, '');
        rows = parseCsv(first);
      } else return res.status(400).json({ error: 'Upload a .csv or .xlsx file' });
      structure = rowsToStructure(rows);
    }
  } catch (e) {
    return res.status(400).json({ error: `Could not read the content: ${e.message}` });
  }

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    if (replace) await conn.query('DELETE FROM psychometric_dimensions WHERE test_id = ?', [test.id]);
    const [[dp]] = await conn.query('SELECT COALESCE(MAX(position), 0) AS p FROM psychometric_dimensions WHERE test_id = ?', [test.id]);
    const [[ip]] = await conn.query('SELECT COALESCE(MAX(position), 0) AS p FROM psychometric_items WHERE test_id = ?', [test.id]);
    let dpos = dp.p, ipos = ip.p, itemCount = 0;
    for (const d of structure) {
      const [r] = await conn.query(
        'INSERT INTO psychometric_dimensions (test_id, name, description, cluster, position) VALUES (?, ?, ?, ?, ?)',
        [test.id, d.name, d.description, d.cluster, ++dpos]
      );
      for (const it of d.items) {
        await conn.query(
          'INSERT INTO psychometric_items (test_id, dimension_id, prompt, reverse, position) VALUES (?, ?, ?, ?, ?)',
          [test.id, r.insertId, it.prompt, it.reverse ? 1 : 0, ++ipos]
        );
        itemCount++;
      }
    }
    await conn.commit();
    audit(req.user, 'psych_test_updated', `Imported ${structure.length} dimension(s), ${itemCount} statement(s) into psychometric assessment #${test.id}`);
    res.json({ dimensions: structure.length, items: itemCount });
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally { conn.release(); }
});

// ---- AI drafting ----
// The admin describes the role and what the assessment should measure; the
// model proposes dimensions with statements (about a third reverse-worded).
// Nothing is saved: the admin reviews the draft and adds what they keep.
router.post('/tests/:id/ai-draft', adminOnly, async (req, res) => {
  const test = await loadTest(req, res);
  if (!test) return;
  if (!configured() || (!isSuper(req) && !(await companyAiEnabled(req.user.company_id)))) {
    return res.status(403).json({ error: 'AI is not enabled for your organization' });
  }
  const {
    job_title = '', description = '', focus = '', dimensions_count = 5,
    items_per_dimension = 4, language = 'English',
  } = req.body || {};
  if (!job_title.trim() && !focus.trim()) return res.status(400).json({ error: 'Describe the role or what to measure' });
  const nDims = Math.min(15, Math.max(1, Number(dimensions_count) || 5));
  const nItems = Math.min(10, Math.max(2, Number(items_per_dimension) || 4));
  const labels = labelsFor(test);

  const system = `You are an occupational psychologist designing a workplace personality and work-style questionnaire for a recruitment platform.
Design ORIGINAL dimensions (traits) relevant to the role, each measured by first-person statements that a candidate rates on a ${test.scale_points}-point agreement scale (${labels.join(' / ')}).
Rules for statements: one idea per statement, plain everyday language, present tense, about work behaviour, no double negatives, no jargon, no leading or socially obvious wording. Roughly one third of each dimension's statements must be reverse-worded (agreeing indicates LESS of the trait) and flagged "reverse": true.
Do not copy items from any published copyrighted instrument.
Group dimensions into 2 to 4 short clusters. Write everything in ${language}. ${NO_DASH_RULE}
Respond ONLY with a JSON object (no markdown fences, no commentary):
{"dimensions": [{"name": "...", "description": "<one sentence: what a high score says about the person (say 'the person', never 'the candidate')>", "cluster": "...", "items": [{"prompt": "...", "reverse": true|false}]}]}`;
  const user = `Role / job title: ${job_title || '(not specified)'}
Role description: ${description || '(none provided)'}
What the assessment should measure: ${focus || 'the personality and work-style traits that matter most for this role'}
Number of dimensions: ${nDims}
Statements per dimension: ${nItems}`;

  let msg;
  if (await budgetExceeded()) return res.status(503).json({ error: BUDGET_MESSAGE });
  try { msg = await complete({ purpose: 'draft', system, messages: [{ role: 'user', content: user }], maxTokens: 16000, meta: { feature: 'talent_draft', company_id: req.user.company_id, user_id: req.user.id } }); }
  catch (e) { if (e instanceof AIError) return res.status(e.status).json({ error: e.message }); throw e; }
  const text = msg.text;
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  let parsed;
  try { parsed = JSON.parse(text.slice(start, end + 1)); }
  catch { return res.status(502).json({ error: 'AI returned an unreadable draft, try again' }); }
  const dims = (Array.isArray(parsed.dimensions) ? parsed.dimensions : []).slice(0, nDims).map((d) => ({
    name: noDash(String(d.name || '').trim().slice(0, 190)),
    description: noDash(String(d.description || '').trim().slice(0, 500)) || null,
    cluster: noDash(String(d.cluster || '').trim().slice(0, 120)) || null,
    items: (Array.isArray(d.items) ? d.items : []).slice(0, nItems)
      .map((it) => ({ prompt: noDash(String(it.prompt || '').trim().slice(0, 500)), reverse: !!it.reverse }))
      .filter((it) => it.prompt),
  })).filter((d) => d.name && d.items.length);
  if (!dims.length) return res.status(502).json({ error: 'AI draft was empty, try again' });
  audit(req.user, 'ai_generate', `AI drafted ${dims.length} dimension(s) for psychometric assessment "${test.title}"`);
  res.json({ dimensions: dims, model: msg.model, usage: msg.usage });
});

// ---------------- Invites (staff) ----------------
router.get('/tests/:id/invites', staff, async (req, res) => {
  const test = await loadTest(req, res);
  if (!test) return;
  const [rows] = await pool.query(
    `SELECT v.id, v.candidate_id, v.status, v.invited_at, v.started_at, v.submitted_at, v.share_report, v.reminded_at, v.norm_group_id,
            u.name, u.email, u.candidate_no, c.name AS company, g.name AS norm_group,
            r.narrative_status,
            (SELECT COUNT(*) FROM psychometric_responses pr WHERE pr.invite_id = v.id) AS answered
     FROM psychometric_invites v
     JOIN users u ON u.id = v.candidate_id
     LEFT JOIN companies c ON c.id = u.company_id
     LEFT JOIN psychometric_norm_groups g ON g.id = v.norm_group_id
     LEFT JOIN psychometric_results r ON r.invite_id = v.id
     WHERE v.test_id = ? ${isSuper(req) ? '' : 'AND u.company_id = ?'}
     ORDER BY v.status = 'submitted' DESC, v.submitted_at DESC, v.id DESC`,
    isSuper(req) ? [test.id] : [test.id, req.user.company_id]
  );
  res.json(rows);
});

router.post('/tests/:id/invite', staff, async (req, res) => {
  const test = await loadTest(req, res);
  if (!test) return;
  if (test.status !== 'published') return res.status(400).json({ error: 'Publish the assessment before inviting candidates' });
  if (isSuper(req)) return res.status(403).json({ error: 'Organizations invite their own participants to a standard instrument' });
  if (test.is_standard && test.price > 0) return res.status(402).json({ error: 'This assessment is paid. Send a request with the dates and the participants; they are invited once it is approved.' });
  const ids = (Array.isArray(req.body?.candidate_ids) ? req.body.candidate_ids : [req.body?.candidate_id])
    .map(Number).filter(Number.isInteger);
  // people outside the system: a name and an email. They get a candidate account and its details by email.
  let outside, problems = [];
  try { outside = cleanPeople(req.body?.people); } catch (e) { return res.status(e.status || 400).json({ error: e.message }); }
  if (!ids.length && !outside.length) return res.status(400).json({ error: 'Pick at least one candidate' });
  if (outside.length) {
    const made = await ensureTakers({ companyId: req.user.company_id, people: outside, actor: req.user, welcomeNow: true });
    problems = made.problems;
    for (const u of made.users) ids.push(u.id);
    if (!ids.length) return res.status(400).json({ error: problems.join('. ') });
  }
  // Standard instruments: the invite carries the norm group the participants belong to
  let normGroupId = null;
  if (test.is_standard) {
    const [groups] = await pool.query('SELECT id FROM psychometric_norm_groups WHERE test_id = ?', [test.id]);
    const wanted = Number(req.body?.norm_group_id);
    if (groups.length && !groups.some((g) => g.id === wanted)) return res.status(400).json({ error: 'Choose the norm group these participants belong to' });
    normGroupId = groups.length ? wanted : null;
  }
  const [cands] = await pool.query(
    "SELECT id, name, email FROM users WHERE id IN (?) AND company_id = ? AND role = 'candidate' AND deleted_at IS NULL",
    [ids, req.user.company_id]
  );
  let invited = 0;
  for (const c of cands) {
    try {
      await pool.query(
        'INSERT INTO psychometric_invites (test_id, candidate_id, invited_by, norm_group_id) VALUES (?, ?, ?, ?)', [test.id, c.id, req.user.id, normGroupId]
      );
      invited++;
      await sendMail({
        companyId: req.user.company_id, to: c.email,
        subject: L(`Assessment invitation: ${test.title}`, `Invitation à une évaluation : ${test.title}`),
        body: L(`Hello ${c.name || ''},\n\nYou have been invited to complete the assessment "${test.title}".\n\nThere are no right or wrong answers and no time limit. Answer each statement honestly, based on how you usually think and behave.${test.is_standard ? '\n\nYour anonymised answers also help calibrate this assessment for future participants.' : ''}\n\nSign in and open "Assessments" to begin: ${APP_URL}/login`,
          `Bonjour ${c.name || ''},\n\nNous vous invitons à passer l'évaluation « ${test.title} ».\n\nIl n'y a pas de bonnes ou de mauvaises réponses, ni de limite de temps. Répondez honnêtement à chaque affirmation, selon votre façon habituelle de penser et d'agir.${test.is_standard ? '\n\nVos réponses anonymisées contribuent aussi à étalonner cette évaluation pour les futurs participants.' : ''}\n\nConnectez-vous et ouvrez « Évaluations psychométriques » pour commencer : ${APP_URL}/login`),
      });
    } catch (e) {
      if (e.code !== 'ER_DUP_ENTRY') throw e;
    }
  }
  audit(req.user, 'psych_invited', `Invited ${invited} candidate(s) to psychometric assessment "${test.title}"`);
  res.status(201).json({ invited, skipped: ids.length - invited, problems });
});

// Email reminder to a participant who has not submitted yet
router.post('/invites/:inviteId/remind', staff, async (req, res) => {
  const [[v]] = await pool.query(
    `SELECT v.id, v.status, v.reminded_at, t.title, u.company_id, u.name, u.email,
            (SELECT COUNT(*) FROM psychometric_items i WHERE i.test_id = t.id) AS item_count,
            (SELECT COUNT(*) FROM psychometric_responses r WHERE r.invite_id = v.id) AS answered
     FROM psychometric_invites v JOIN psychometric_tests t ON t.id = v.test_id JOIN users u ON u.id = v.candidate_id
     WHERE v.id = ? AND u.company_id = ? AND t.deleted_at IS NULL`, [req.params.inviteId, req.user.company_id]
  );
  if (!v) return res.status(404).json({ error: 'Invitation not found' });
  if (v.status === 'submitted') return res.status(409).json({ error: 'This participant has already submitted' });
  const progress = v.answered > 0
    ? `You have answered ${v.answered} of ${v.item_count} statements; your answers are saved and you can continue where you left off.`
    : `There are ${v.item_count} statements, no right or wrong answers and no time limit.`;
  const progressFr = v.answered > 0
    ? `Vous avez répondu à ${v.answered} affirmations sur ${v.item_count} ; vos réponses sont enregistrées et vous pouvez reprendre là où vous en étiez.`
    : `Il y a ${v.item_count} affirmations, pas de bonnes ou de mauvaises réponses et pas de limite de temps.`;
  await sendMail({
    companyId: req.user.company_id, to: v.email,
    subject: L(`Reminder: ${v.title}`, `Rappel : ${v.title}`),
    body: L(`Hello ${v.name || ''},\n\nThis is a reminder to complete the assessment "${v.title}".\n\n${progress}\n\nSign in and open "Psychometric assessments" to continue: ${APP_URL}/login`,
      `Bonjour ${v.name || ''},\n\nNous vous rappelons de terminer l'évaluation « ${v.title} ».\n\n${progressFr}\n\nConnectez-vous et ouvrez « Évaluations psychométriques » pour continuer : ${APP_URL}/login`),
  });
  await pool.query('UPDATE psychometric_invites SET reminded_at = NOW() WHERE id = ?', [v.id]);
  audit(req.user, 'psych_reminder', `Reminder sent to ${v.email} for "${v.title}"`);
  res.json({ ok: true, reminded_at: new Date().toISOString() });
});

router.delete('/invites/:inviteId', staff, async (req, res) => {
  const [[v]] = await pool.query(
    `SELECT v.id, v.status FROM psychometric_invites v JOIN psychometric_tests t ON t.id = v.test_id JOIN users u ON u.id = v.candidate_id
     WHERE v.id = ? AND u.company_id = ? AND t.deleted_at IS NULL`, [req.params.inviteId, req.user.company_id]
  );
  if (!v) return res.status(404).json({ error: 'Invitation not found' });
  if (v.status === 'submitted' && req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Only an admin can delete a submitted assessment' });
  }
  await pool.query('DELETE FROM psychometric_invites WHERE id = ?', [v.id]);
  audit(req.user, 'psych_invite_deleted', `Removed psychometric invitation #${v.id} (${v.status})`);
  res.json({ ok: true });
});

// ---------------- Reports (staff) ----------------
export const INVITE_ROW = `SELECT v.*, t.title, t.intro, t.scale_points, t.scale_labels, t.is_standard, t.version, u.company_id,
            u.name AS candidate_name, u.email AS candidate_email, u.candidate_no,
            r.scores, r.narrative, r.narrative_status, r.model, r.notes, r.created_at AS scored_at
     FROM psychometric_invites v
     JOIN psychometric_tests t ON t.id = v.test_id
     JOIN users u ON u.id = v.candidate_id
     LEFT JOIN psychometric_results r ON r.invite_id = v.id`;

async function loadInviteForStaff(req, res) {
  const [[v]] = isSuper(req)
    ? await pool.query(`${INVITE_ROW} WHERE v.id = ? AND t.is_standard = 1 AND t.deleted_at IS NULL`, [req.params.inviteId])
    : await pool.query(`${INVITE_ROW} WHERE v.id = ? AND u.company_id = ? AND t.deleted_at IS NULL`, [req.params.inviteId, req.user.company_id]);
  if (!v) { res.status(404).json({ error: 'Report not found' }); return null; }
  if (v.status !== 'submitted') { res.status(409).json({ error: 'This assessment has not been submitted yet' }); return null; }
  return v;
}

// The summary an organisation gets of a platform assessment: the overall written profile, the average
// score and its own comments. How the assessment is built stays with the platform owner, so no dimension
// names, no score per dimension, no graph or table, no counts, no version.
export function summaryOnly(r) {
  return {
    invite_id: r.invite_id, limited: true,
    test: { id: r.test.id, title: r.test.title, is_standard: true, scale_points: null, version: null },
    norm: null, participant: r.participant, company: r.company, submitted_at: r.submitted_at,
    items: null, answered: null, narrative_status: r.narrative_status, model: null, share_report: r.share_report, notes: r.notes,
    indicators: { average: r.indicators.average, highest: [], lowest: [], clusters: [] },
    overall: r.overall, dimensions: [],
  };
}
// The report as this viewer may read it: the platform owner in full, everyone else the summary of a platform assessment
const reportFor = async (req, v, opts) => { const r = await buildReport(v, opts); return v.is_standard && !isSuper(req) ? summaryOnly(r) : r; };

export async function buildReport(v, { forParticipant = false } = {}) {
  const [dims] = await pool.query(
    'SELECT id, name, description, cluster, position FROM psychometric_dimensions WHERE test_id = ? ORDER BY position, id', [v.test_id]
  );
  const [[counts]] = await pool.query(
    `SELECT (SELECT COUNT(*) FROM psychometric_items WHERE test_id = ?) AS items,
            (SELECT COUNT(*) FROM psychometric_responses WHERE invite_id = ?) AS answered`, [v.test_id, v.id]
  );
  const scores = typeof v.scores === 'string' ? JSON.parse(v.scores) : (v.scores || {});
  let narrative = null;
  if (v.narrative) { try { narrative = typeof v.narrative === 'string' ? JSON.parse(v.narrative) : v.narrative; } catch { narrative = null; } }
  const [[company]] = await pool.query('SELECT name, logo FROM companies WHERE id = ?', [v.company_id]);
  // Standard instrument with an active norm: percentile, sten and a band read from the reference group
  const norm = v.is_standard ? await loadActiveNorm(v.test_id, v.norm_group_id) : null;
  const normed = applyNorm(norm, scores);
  const dimensions = dims.map((d) => ({
    ...d,
    ...(scores[d.id] || { raw: null, score10: null, pct: null, answered: 0 }),
    band: normed?.[d.id] ? normed[d.id].band : band(scores[d.id]?.score10),
    percentile: normed?.[d.id]?.percentile ?? null,
    sten: normed?.[d.id]?.sten ?? null,
    interpretation: narrative?.dimensions?.[d.id] || null,
  }));
  // Indicators: the profile at a glance (average, extremes, group averages)
  const scored = dimensions.filter((d) => d.score10 != null);
  const sorted = [...scored].sort((a, b) => b.score10 - a.score10);
  const pick = (d) => ({ id: d.id, name: d.name, score10: d.score10, band: d.band });
  const clusters = [];
  for (const d of scored) {
    let c = clusters.find((x) => x.name === (d.cluster || ''));
    if (!c) { c = { name: d.cluster || '', sum: 0, n: 0 }; clusters.push(c); }
    c.sum += d.score10; c.n++;
  }
  return {
    invite_id: v.id,
    test: { id: v.test_id, title: v.title, scale_points: v.scale_points, is_standard: !!v.is_standard, version: v.version },
    norm: norm ? norm.group : null,
    participant: { id: v.candidate_id, name: v.candidate_name, email: v.candidate_email, candidate_no: v.candidate_no },
    company: { name: company?.name || null, logo: company?.logo || null },
    submitted_at: v.submitted_at,
    items: counts.items, answered: counts.answered,
    narrative_status: v.narrative_status || 'skipped',
    model: v.model,
    share_report: !!v.share_report,
    notes: forParticipant ? undefined : (v.notes || ''),
    indicators: {
      average: scored.length ? round1(scored.reduce((s, d) => s + d.score10, 0) / scored.length) : null,
      highest: sorted.slice(0, 3).map(pick),
      lowest: sorted.slice(-3).reverse().map(pick),
      clusters: clusters.map((c) => ({ name: c.name, avg: round1(c.sum / c.n), count: c.n })),
    },
    overall: narrative?.overall || null,
    dimensions,
  };
}

router.get('/invites/:inviteId/report', staff, async (req, res) => {
  const v = await loadInviteForStaff(req, res);
  if (!v) return;
  res.json(await reportFor(req, v));
});

// Re-run the AI narrative (e.g. AI was off at submission, or the call failed)
router.post('/invites/:inviteId/narrative', staff, async (req, res) => {
  const v = await loadInviteForStaff(req, res);
  if (!v) return;
  if (!configured() || (!isSuper(req) && !v.is_standard && !(await companyAiEnabled(req.user.company_id)))) {
    return res.status(403).json({ error: 'AI is not enabled for your organization' });
  }
  try {
    await writeNarrative(v.id);
    audit(req.user, 'psych_report', `Regenerated AI narrative for psychometric report #${v.id}`);
    const [[fresh]] = await pool.query('SELECT narrative, narrative_status, model FROM psychometric_results WHERE invite_id = ?', [v.id]);
    res.json(await reportFor(req, { ...v, ...fresh }));
  } catch (e) {
    await pool.query("UPDATE psychometric_results SET narrative_status = 'failed' WHERE invite_id = ?", [v.id]);
    res.status(502).json({ error: `AI report failed: ${e.message}` });
  }
});

// Let the participant see their own report (off by default)
router.post('/invites/:inviteId/share', staff, async (req, res) => {
  const v = await loadInviteForStaff(req, res);
  if (!v) return;
  const enabled = req.body?.enabled ? 1 : 0;
  await pool.query('UPDATE psychometric_invites SET share_report = ? WHERE id = ?', [enabled, v.id]);
  audit(req.user, 'psych_report', `${enabled ? 'Enabled' : 'Disabled'} participant access to psychometric report #${v.id}`);
  res.json({ ok: true, share_report: !!enabled });
});

// Assessor's own comments on the profile (internal, never shown to the participant)
router.put('/invites/:inviteId/notes', staff, async (req, res) => {
  const v = await loadInviteForStaff(req, res);
  if (!v) return;
  const notes = String(req.body?.notes || '').slice(0, 20000);
  await pool.query('UPDATE psychometric_results SET notes = ? WHERE invite_id = ?', [notes || null, v.id]);
  res.json({ ok: true });
});

router.get('/invites/:inviteId/report.pdf', staff, async (req, res) => {
  const v = await loadInviteForStaff(req, res);
  if (!v) return;
  const r = await reportFor(req, v);
  const doc = new PDFDocument({ size: 'A4', margins: { top: 40, bottom: 46, left: 40, right: 40 }, bufferPages: true });
  res.setHeader('Content-Type', 'application/pdf');
  const safe = String(r.participant.name || 'participant').replace(/[^\w.-]+/g, '_');
  res.setHeader('Content-Disposition', `attachment; filename="assessment-${safe}.pdf"`);
  doc.pipe(res);
  renderPsychPdf(doc, r);
  doc.end();
});

// ---------------- Standard instruments: versions, norm groups, norms (superadmin) ----------------
// A new version copies the frozen content into a fresh draft; the old version
// keeps its norms and its reports.
router.post('/tests/:id/new-version', superOnly, async (req, res) => {
  const test = await loadTest(req, res);
  if (!test) return;
  const { dimensions, items } = await loadStructure(test.id);
  const [groups] = await pool.query('SELECT name, description, position FROM psychometric_norm_groups WHERE test_id = ? ORDER BY position, id', [test.id]);
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [r] = await conn.query(
      'INSERT INTO psychometric_tests (company_id, is_standard, version, title, intro, scale_points, scale_labels, created_by) VALUES (NULL, 1, ?, ?, ?, ?, ?, ?)',
      [test.version + 1, test.title, test.intro, test.scale_points, test.scale_labels ? JSON.stringify(typeof test.scale_labels === 'string' ? JSON.parse(test.scale_labels) : test.scale_labels) : null, req.user.id]
    );
    for (const d of dimensions) {
      const [dr] = await conn.query('INSERT INTO psychometric_dimensions (test_id, name, description, cluster, position) VALUES (?, ?, ?, ?, ?)', [r.insertId, d.name, d.description, d.cluster, d.position]);
      for (const it of items.filter((i) => i.dimension_id === d.id)) {
        await conn.query('INSERT INTO psychometric_items (test_id, dimension_id, prompt, reverse, position) VALUES (?, ?, ?, ?, ?)', [r.insertId, dr.insertId, it.prompt, it.reverse, it.position]);
      }
    }
    for (const g of groups) await conn.query('INSERT INTO psychometric_norm_groups (test_id, name, description, position) VALUES (?, ?, ?, ?)', [r.insertId, g.name, g.description, g.position]);
    await conn.commit();
    audit(req.user, 'psych_test_created', `Created version ${test.version + 1} of standard instrument "${test.title}"`);
    res.status(201).json({ id: r.insertId, version: test.version + 1 });
  } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }
});

router.get('/tests/:id/norm-groups', staff, async (req, res) => {
  const test = await loadTest(req, res);
  if (!test) return;
  const [groups] = await pool.query(
    `SELECT g.id, g.name, g.description, g.position, g.active, g.provisional, g.n_last, g.computed_at,
            (SELECT COUNT(*) FROM psychometric_invites v WHERE v.norm_group_id = g.id AND v.status = 'submitted') AS submitted
     FROM psychometric_norm_groups g WHERE g.test_id = ? ORDER BY g.position, g.id`, [test.id]
  );
  res.json(groups.map((g) => ({ ...g, active: !!g.active, provisional: !!g.provisional, min_n: NORM_MIN_N })));
});

router.post('/tests/:id/norm-groups', superOnly, async (req, res) => {
  const test = await loadTest(req, res);
  if (!test) return;
  const name = String(req.body?.name || '').trim().slice(0, 120);
  if (!name) return res.status(400).json({ error: 'Group name is required' });
  const [[pos]] = await pool.query('SELECT COALESCE(MAX(position), 0) + 1 AS p FROM psychometric_norm_groups WHERE test_id = ?', [test.id]);
  const [r] = await pool.query('INSERT INTO psychometric_norm_groups (test_id, name, description, position) VALUES (?, ?, ?, ?)',
    [test.id, name, String(req.body?.description || '').trim().slice(0, 255) || null, pos.p]);
  audit(req.user, 'psych_test_updated', `Added norm group "${name}" to "${test.title}"`);
  res.status(201).json({ id: r.insertId });
});

router.put('/tests/:id/norm-groups/:gid', superOnly, async (req, res) => {
  const test = await loadTest(req, res);
  if (!test) return;
  const [[g]] = await pool.query('SELECT * FROM psychometric_norm_groups WHERE id = ? AND test_id = ?', [req.params.gid, test.id]);
  if (!g) return res.status(404).json({ error: 'Norm group not found' });
  const b = req.body || {};
  if (b.name !== undefined || b.description !== undefined) {
    await pool.query('UPDATE psychometric_norm_groups SET name = COALESCE(?, name), description = ? WHERE id = ?',
      [b.name != null ? String(b.name).trim().slice(0, 120) || null : null, b.description !== undefined ? (String(b.description || '').trim().slice(0, 255) || null) : g.description, g.id]);
  }
  if (b.active !== undefined) {
    if (b.active) {
      const [[n]] = await pool.query('SELECT COUNT(*) AS n FROM psychometric_norms WHERE norm_group_id = ?', [g.id]);
      if (!n.n) return res.status(409).json({ error: 'Compute the norm before switching it on' });
      const provisional = g.n_last < NORM_MIN_N;
      if (provisional && !b.force) return res.status(409).json({ error: `Only ${g.n_last} responses; ${NORM_MIN_N} are needed for a reliable norm. Activate anyway to mark it provisional.`, n: g.n_last, min_n: NORM_MIN_N });
      await pool.query('UPDATE psychometric_norm_groups SET active = 1, provisional = ? WHERE id = ?', [provisional ? 1 : 0, g.id]);
      audit(req.user, 'psych_test_updated', `Norm "${g.name}" activated${provisional ? ' (provisional)' : ''} on "${test.title}" (n=${g.n_last})`);
    } else {
      await pool.query('UPDATE psychometric_norm_groups SET active = 0 WHERE id = ?', [g.id]);
      audit(req.user, 'psych_test_updated', `Norm "${g.name}" deactivated on "${test.title}"`);
    }
  }
  res.json({ ok: true });
});

router.delete('/tests/:id/norm-groups/:gid', superOnly, async (req, res) => {
  const test = await loadTest(req, res);
  if (!test) return;
  const [[used]] = await pool.query('SELECT COUNT(*) AS n FROM psychometric_invites WHERE norm_group_id = ?', [req.params.gid]);
  if (used.n) return res.status(409).json({ error: 'Participants are already classified in this group; it cannot be deleted' });
  await pool.query('DELETE FROM psychometric_norm_groups WHERE id = ? AND test_id = ?', [req.params.gid, test.id]);
  res.json({ ok: true });
});

router.post('/tests/:id/norm-groups/:gid/compute', superOnly, async (req, res) => {
  const test = await loadTest(req, res);
  if (!test) return;
  const [[g]] = await pool.query('SELECT id, name FROM psychometric_norm_groups WHERE id = ? AND test_id = ?', [req.params.gid, test.id]);
  if (!g) return res.status(404).json({ error: 'Norm group not found' });
  const r = await computeNorm(test.id, g.id);
  audit(req.user, 'psych_test_updated', `Norm computed for "${g.name}" on "${test.title}" (n=${r.n})`);
  res.json({ ...r, min_n: NORM_MIN_N });
});

// Norm tables per group and dimension (superadmin view)
router.get('/tests/:id/norms', superOnly, async (req, res) => {
  const test = await loadTest(req, res);
  if (!test) return;
  const [rows] = await pool.query(
    `SELECT n.norm_group_id, n.dimension_id, d.name AS dimension, n.n, n.mean, n.sd, n.dist, n.computed_at
     FROM psychometric_norms n JOIN psychometric_dimensions d ON d.id = n.dimension_id
     WHERE n.test_id = ? ORDER BY n.norm_group_id, d.position, d.id`, [test.id]
  );
  res.json(rows.map((r) => ({ ...r, mean: r.mean == null ? null : Number(r.mean), sd: r.sd == null ? null : Number(r.sd), dist: typeof r.dist === 'string' ? JSON.parse(r.dist) : r.dist })));
});

// ---------------- Candidate side ----------------
// ---------------- Requests to use a paid assessment ----------------
router.post('/tests/:id/request', staff, async (req, res) => {
  if (isSuper(req)) return res.status(403).json({ error: 'Organizations send their own requests' });
  try {
    const b = req.body || {};
    const made = await createRequest({
      user: req.user, testId: Number(req.params.id),
      candidateIds: Array.isArray(b.candidate_ids) ? b.candidate_ids : [], applicantIds: Array.isArray(b.applicant_ids) ? b.applicant_ids : [], people: b.people,
      startsOn: b.starts_on, endsOn: b.ends_on, normGroupId: b.norm_group_id, paidConfirmed: b.paid_confirmed === true, paymentRef: b.payment_ref,
    });
    res.status(201).json(made);
  } catch (e) { if (!e.status) throw e; res.status(e.status).json({ error: e.message }); }
});

router.get('/requests', staff, async (req, res) => {
  res.json(await listRequests(isSuper(req) ? {} : { companyId: req.user.company_id }));
});

router.get('/requests/:id', staff, async (req, res) => {
  const r = await requestById(req.params.id);
  if (!r || (!isSuper(req) && r.company_id !== req.user.company_id)) return res.status(404).json({ error: 'Request not found' });
  res.json({ takers_list: (await takersOf(r.id)).map((k) => ({ name: k.name, email: k.email })) });
});

for (const action of ['approve', 'decline']) {
  router.post(`/requests/:id/${action}`, superOnly, async (req, res) => {
    const r = await requestById(req.params.id);
    if (!r) return res.status(404).json({ error: 'Request not found' });
    try { res.json(await decideRequest({ r, action, reason: req.body?.reason, by: req.user.name || req.user.email, user: req.user })); }
    catch (e) { if (!e.status) throw e; res.status(e.status).json({ error: e.message }); }
  });
}

router.delete('/requests/:id', staff, async (req, res) => {
  if (isSuper(req)) return res.status(403).json({ error: 'Decline the request instead' });
  try { await withdrawRequest({ id: Number(req.params.id), user: req.user }); res.json({ ok: true }); }
  catch (e) { if (!e.status) throw e; res.status(e.status).json({ error: e.message }); }
});

const candidateOnly = requireRole('candidate');

router.get('/my', candidateOnly, async (req, res) => {
  const [rows] = await pool.query(
    `SELECT v.id, v.status, v.invited_at, v.submitted_at, v.share_report, t.title, t.intro,
            DATE_FORMAT(v.opens_on, '%Y-%m-%d') AS opens_on, DATE_FORMAT(v.closes_on, '%Y-%m-%d') AS closes_on,
            (SELECT COUNT(*) FROM psychometric_items i WHERE i.test_id = t.id) AS item_count,
            (SELECT COUNT(*) FROM psychometric_responses r WHERE r.invite_id = v.id) AS answered
     FROM psychometric_invites v JOIN psychometric_tests t ON t.id = v.test_id
     WHERE v.candidate_id = ? AND t.status <> 'archived' AND t.deleted_at IS NULL
     ORDER BY v.status = 'submitted', v.id DESC`,
    [req.user.id]
  );
  res.json(rows);
});

async function loadMyInvite(req, res) {
  const [[v]] = await pool.query(
    `SELECT v.*, t.title, t.intro, t.scale_points, t.scale_labels, t.is_standard, t.status AS test_status,
            (v.opens_on IS NOT NULL AND CURDATE() < v.opens_on) AS not_open, (v.closes_on IS NOT NULL AND CURDATE() > v.closes_on) AS closed,
            DATE_FORMAT(v.opens_on, '%e %M %Y') AS opens_text, DATE_FORMAT(v.closes_on, '%e %M %Y') AS closes_text
     FROM psychometric_invites v JOIN psychometric_tests t ON t.id = v.test_id
     WHERE v.id = ? AND v.candidate_id = ? AND t.deleted_at IS NULL`, [req.params.inviteId, req.user.id]
  );
  if (!v) { res.status(404).json({ error: 'Assessment not found' }); return null; }
  // A paid assessment is open only on the dates the organisation requested
  if (v.status !== 'submitted' && v.not_open) { res.status(403).json({ error: `This assessment opens on ${v.opens_text}` }); return null; }
  if (v.status !== 'submitted' && v.closed) { res.status(410).json({ error: `This assessment closed on ${v.closes_text}` }); return null; }
  return v;
}

router.get('/my/:inviteId', candidateOnly, async (req, res) => {
  const v = await loadMyInvite(req, res);
  if (!v) return;
  if (v.status === 'submitted') return res.status(409).json({ error: 'You have already submitted this assessment' });
  if (v.test_status === 'archived') return res.status(410).json({ error: 'This assessment is no longer available' });
  if (v.status === 'sent') {
    await pool.query("UPDATE psychometric_invites SET status = 'in_progress', started_at = NOW() WHERE id = ?", [v.id]);
  }
  // Candidates see the statements only: no dimension names, no reverse flags
  const [items] = await pool.query(
    'SELECT id, prompt FROM psychometric_items WHERE test_id = ? ORDER BY position, id', [v.test_id]
  );
  const [responses] = await pool.query('SELECT item_id, value FROM psychometric_responses WHERE invite_id = ?', [v.id]);
  res.json({
    id: v.id, title: v.title, intro: v.intro,
    scale_points: v.scale_points, scale_labels: labelsFor(v),
    items,
    responses: Object.fromEntries(responses.map((r) => [r.item_id, r.value])),
  });
});

router.put('/my/:inviteId/answer/:itemId', candidateOnly, async (req, res) => {
  const v = await loadMyInvite(req, res);
  if (!v) return;
  if (v.status === 'submitted') return res.status(409).json({ error: 'Already submitted' });
  const value = Number(req.body?.value);
  if (!Number.isInteger(value) || value < 1 || value > v.scale_points) return res.status(400).json({ error: 'Invalid answer' });
  const [[item]] = await pool.query('SELECT id FROM psychometric_items WHERE id = ? AND test_id = ?', [req.params.itemId, v.test_id]);
  if (!item) return res.status(404).json({ error: 'Statement not found' });
  await pool.query(
    'INSERT INTO psychometric_responses (invite_id, item_id, value) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE value = VALUES(value)',
    [v.id, item.id, value]
  );
  if (v.status === 'sent') {
    await pool.query("UPDATE psychometric_invites SET status = 'in_progress', started_at = COALESCE(started_at, NOW()) WHERE id = ?", [v.id]);
  }
  res.json({ ok: true });
});

// The participant's own report, only once staff enabled it for this invite
router.get('/my/:inviteId/report', candidateOnly, async (req, res) => {
  const [[v]] = await pool.query(`${INVITE_ROW} WHERE v.id = ? AND v.candidate_id = ? AND t.deleted_at IS NULL`, [req.params.inviteId, req.user.id]);
  if (!v || v.status !== 'submitted') return res.status(404).json({ error: 'Report not found' });
  if (!v.share_report) return res.status(403).json({ error: 'Your report has not been shared with you' });
  res.json(await reportFor(req, v, { forParticipant: true }));
});

router.post('/my/:inviteId/submit', candidateOnly, async (req, res) => {
  const v = await loadMyInvite(req, res);
  if (!v) return;
  if (v.status === 'submitted') return res.status(409).json({ error: 'Already submitted' });
  const { dimensions, items } = await loadStructure(v.test_id);
  const [responses] = await pool.query('SELECT item_id, value FROM psychometric_responses WHERE invite_id = ?', [v.id]);
  const missing = items.length - responses.length;
  if (missing > 0) return res.status(400).json({ error: `Please answer every statement (${missing} left)`, missing });

  const scores = scoreResponses(v, dimensions, items, responses);
  // the written profile of a platform assessment is part of what the organisation paid for: it does not depend on its own AI switch
  const aiOn = configured() && (!!v.is_standard || (await companyAiEnabled(req.user.company_id))) && !(await budgetExceeded());
  await pool.query(
    'INSERT INTO psychometric_results (invite_id, scores, narrative_status) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE scores = VALUES(scores), narrative_status = VALUES(narrative_status), narrative = NULL',
    [v.id, JSON.stringify(scores), aiOn ? 'pending' : 'skipped']
  );
  await pool.query("UPDATE psychometric_invites SET status = 'submitted', submitted_at = NOW() WHERE id = ?", [v.id]);
  audit(req.user, 'psych_submitted', `Submitted psychometric assessment "${v.title}" (invite #${v.id})`);
  res.json({ ok: true });

  // The candidate is done; the narrative and the notifications happen in the
  // background so the submit never waits on the AI.
  (async () => {
    if (aiOn) {
      try { await writeNarrative(v.id); }
      catch (e) {
        console.error(`Psychometric narrative failed for invite ${v.id}:`, e.message);
        await pool.query("UPDATE psychometric_results SET narrative_status = 'failed' WHERE invite_id = ?", [v.id]).catch(() => {});
      }
    }
    try { await notifySubmission(v.id); } catch (e) { console.error('Psychometric notify failed:', e.message); }
  })();
});

export default router;
