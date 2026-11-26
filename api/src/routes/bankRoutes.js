import express, { Router } from 'express';
import { pool } from '../db.js';
import { audit } from '../audit.js';
import { requireAuth, requireRole } from '../auth.js';
import { cleanCodeConfig } from '../codeQuestions.js';
import { buildQuestionTemplate, questionsFromFile } from '../questionImport.js';

const router = Router();
router.use(requireAuth, requireRole('admin', 'assessor'));

const TYPES = ['mcq', 'multi', 'truefalse', 'fib', 'essay', 'code'];
// 'section' = case study: a scenario stem whose sub-questions (parent_id set)
// are the real questions. Sub-questions may be any of TYPES.
const ALL_TYPES = [...TYPES, 'section'];
// An essay may also have sub-questions (a, b, c ...), each a written answer with
// its own marks. It is stored as a stem too (type 'section', stem_kind 'essay')
// so exams, marking and results treat it exactly like a case study; the bank
// shows it as an essay.
export const hasParts = (b) => b?.type === 'section' || (b?.type === 'essay' && Array.isArray(b.subs) && b.subs.length > 0);
const subOf = (body, sub) => ({
  ...sub, subs: undefined, topic_id: body.topic_id,
  type: body.type === 'essay' ? 'essay' : sub.type,
  options: body.type === 'essay' ? [] : sub.options,
});
const DIFFICULTIES = ['easy', 'medium', 'hard'];

// Normalize tags to a clean array: max 10 tags, each ≤ 30 chars
function cleanTags(raw) {
  if (!Array.isArray(raw)) return null;
  const tags = [...new Set(raw.map((x) => String(x).trim().slice(0, 30)).filter(Boolean))].slice(0, 10);
  return tags.length ? JSON.stringify(tags) : null;
}

// --- Topics ---
router.get('/topics', async (_req, res) => {
  const [rows] = await pool.query(
    `SELECT t.*, COUNT(q.id) AS question_count
     FROM topics t LEFT JOIN questions q ON q.topic_id = t.id
     WHERE t.company_id = ?
     GROUP BY t.id ORDER BY t.name`,
    [_req.user.company_id]
  );
  res.json(rows);
});

router.post('/topics', async (req, res) => {
  const { name } = req.body || {};
  if (!name) return res.status(400).json({ error: 'name required' });
  try {
    const [r] = await pool.query('INSERT INTO topics (company_id, name) VALUES (?, ?)', [req.user.company_id, name.trim()]);
    res.status(201).json({ id: r.insertId, name: name.trim() });
  } catch (e) {
    if (e.code === 'ER_DUP_ENTRY') return res.status(409).json({ error: 'Topic already exists' });
    throw e;
  }
});

router.delete('/topics/:id', requireRole('admin'), async (req, res) => {
  await pool.query('DELETE FROM topics WHERE id = ? AND company_id = ?', [req.params.id, req.user.company_id]);
  res.json({ ok: true });
});

// --- Question bank ---
router.get('/questions', async (req, res) => {
  const { topic_id, type, q, difficulty } = req.query;
  const where = ['qu.company_id = ?', 'qu.parent_id IS NULL'];
  const params = [req.user.company_id];
  if (topic_id) { where.push('qu.topic_id = ?'); params.push(topic_id); }
  if (type === 'essay') where.push("(qu.type = 'essay' OR (qu.type = 'section' AND qu.stem_kind = 'essay'))");
  else if (type === 'section') where.push("qu.type = 'section' AND qu.stem_kind IS NULL");
  else if (type && ALL_TYPES.includes(type)) { where.push('qu.type = ?'); params.push(type); }
  if (difficulty && DIFFICULTIES.includes(difficulty)) { where.push('qu.difficulty = ?'); params.push(difficulty); }
  if (q) { where.push('qu.prompt LIKE ?'); params.push(`%${q}%`); }
  const [rows] = await pool.query(
    `SELECT qu.*, t.name AS topic_name,
            cu.name AS created_by_name, uu.name AS updated_by_name,
            (SELECT COUNT(*) FROM exam_questions eq JOIN questions qq ON qq.id = eq.question_id
              WHERE qq.id = qu.id OR qq.parent_id = qu.id) AS used_in
     FROM questions qu
     LEFT JOIN topics t ON t.id = qu.topic_id
     LEFT JOIN users cu ON cu.id = qu.created_by
     LEFT JOIN users uu ON uu.id = qu.updated_by
     WHERE ${where.join(' AND ')}
     ORDER BY qu.id DESC LIMIT 500`,
    params
  );
  const ids = rows.map((r) => r.id);
  let options = [];
  let subs = [];
  if (ids.length) {
    [options] = await pool.query(
      'SELECT * FROM question_options WHERE question_id IN (?) ORDER BY position', [ids]
    );
    // Sub-questions of case studies and of essays with parts, with their own options
    [subs] = await pool.query(
      'SELECT * FROM questions WHERE parent_id IN (?) ORDER BY id', [ids]
    );
    if (subs.length) {
      const [subOpts] = await pool.query(
        'SELECT * FROM question_options WHERE question_id IN (?) ORDER BY position',
        [subs.map((s) => s.id)]
      );
      subs = subs.map((s) => ({ ...s, options: subOpts.filter((o) => o.question_id === s.id) }));
    }
  }
  res.json(rows.map((r) => ({
    ...r,
    type: r.type === 'section' && r.stem_kind === 'essay' ? 'essay' : r.type,
    options: options.filter((o) => o.question_id === r.id),
    subs: r.type === 'section' ? subs.filter((s) => s.parent_id === r.id) : undefined,
  })));
});

export async function saveOptions(questionId, options) {
  await pool.query('DELETE FROM question_options WHERE question_id = ?', [questionId]);
  let pos = 1;
  for (const o of options || []) {
    if (!o.label?.trim()) continue;
    await pool.query(
      'INSERT INTO question_options (question_id, position, label, is_correct) VALUES (?, ?, ?, ?)',
      [questionId, pos++, o.label.trim(), o.is_correct ? 1 : 0]
    );
  }
}

export function validateQuestion(body) {
  const { type, prompt, options } = body;
  if (!prompt?.trim()) return 'prompt required';
  if (hasParts(body)) {
    const essay = type === 'essay';
    const subs = Array.isArray(body.subs) ? body.subs : [];
    if (!subs.length) return 'a case study needs at least one sub-question';
    if (subs.length > 20) return `${essay ? 'an essay' : 'a case study'} can hold at most 20 sub-questions`;
    for (let i = 0; i < subs.length; i++) {
      const s = subs[i] || {};
      if (s.type === 'section') return 'sub-questions cannot be case studies';
      if (essay && s.type && s.type !== 'essay') return 'the sub-questions of an essay are written answers — use a case study to mix question types';
      const err = validateQuestion({ ...s, type: essay ? 'essay' : s.type, subs: undefined });
      if (err) return `sub-question ${i + 1}: ${err}`;
    }
    return null;
  }
  if (!TYPES.includes(type)) return 'invalid type';
  if (type === 'code') {
    const c = cleanCodeConfig(body.code_config);
    if (!c || !c.tests.length) return 'a code question needs at least one test with an expected output';
    return null;
  }
  if (type !== 'essay') {
    const opts = (options || []).filter((o) => o.label?.trim());
    const correct = opts.filter((o) => o.is_correct);
    if (type === 'fib' && correct.length < 1) return 'fill-in-blank needs at least one accepted answer';
    if (['mcq', 'truefalse'].includes(type) && (opts.length < 2 || correct.length !== 1))
      return 'choice questions need 2+ options with exactly one correct';
    if (type === 'multi' && (opts.length < 2 || correct.length < 1))
      return 'multiple-response needs 2+ options with at least one correct';
  }
  return null;
}

// Insert one question row (shared by standalone questions and sub-questions)
async function insertQuestion(req, body, parentId = null) {
  const { topic_id = null, prompt, marks = 10, feedback = null, options = [],
    difficulty = 'medium', tags = null, code_config = null } = body;
  // A question with sub-questions is stored as a stem: its parts carry the marks
  const stem = parentId == null && hasParts(body);
  const type = stem ? 'section' : body.type;
  const stemKind = stem && body.type === 'essay' ? 'essay' : null;
  const cfg = type === 'code' ? cleanCodeConfig(code_config) : null;
  const [r] = await pool.query(
    `INSERT INTO questions (company_id, topic_id, type, stem_kind, prompt, marks, feedback, difficulty, tags, created_by, parent_id, code_config)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [req.user.company_id, topic_id || null, type, stemKind, prompt.trim(),
     type === 'section' ? 0 : marks, feedback,
     DIFFICULTIES.includes(difficulty) ? difficulty : 'medium', cleanTags(tags), req.user.id, parentId,
     cfg ? JSON.stringify(cfg) : null]
  );
  if (type !== 'section' && type !== 'code') await saveOptions(r.insertId, options);
  return r.insertId;
}

router.post('/questions', async (req, res) => {
  const err = validateQuestion(req.body || {});
  if (err) return res.status(400).json({ error: err });
  const body = req.body;
  const id = await insertQuestion(req, body);
  if (hasParts(body)) {
    for (const sub of body.subs) {
      await insertQuestion(req, subOf(body, sub), id);
    }
    audit(req.user, 'question_created',
      `Created ${body.type === 'essay' ? 'essay' : 'case study'} #${id} with ${body.subs.length} sub-question(s): ${body.prompt.trim().slice(0, 60)}`);
  } else {
    audit(req.user, 'question_created', `Created ${body.type} question #${id}: ${body.prompt.trim().slice(0, 80)}`);
  }
  res.status(201).json({ id });
});

// Duplicate a question (with its options) — handy for making variants
router.post('/questions/:id/duplicate', async (req, res) => {
  const [[q]] = await pool.query(
    'SELECT * FROM questions WHERE id = ? AND company_id = ?', [req.params.id, req.user.company_id]
  );
  if (!q) return res.status(404).json({ error: 'Question not found' });
  const [r] = await pool.query(
    `INSERT INTO questions (company_id, topic_id, type, stem_kind, prompt, marks, feedback, difficulty, tags, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [q.company_id, q.topic_id, q.type, q.stem_kind || null, `${q.prompt} (copy)`, q.marks, q.feedback, q.difficulty,
     typeof q.tags === 'string' ? q.tags : q.tags ? JSON.stringify(q.tags) : null, req.user.id]
  );
  const copyOptions = async (fromId, toId) => {
    const [opts] = await pool.query(
      'SELECT position, label, is_correct FROM question_options WHERE question_id = ? ORDER BY position', [fromId]
    );
    for (const o of opts) {
      await pool.query(
        'INSERT INTO question_options (question_id, position, label, is_correct) VALUES (?, ?, ?, ?)',
        [toId, o.position, o.label, o.is_correct]
      );
    }
  };
  await copyOptions(q.id, r.insertId);
  // Case study: bring the sub-questions along
  const [kids] = await pool.query('SELECT * FROM questions WHERE parent_id = ? ORDER BY id', [q.id]);
  for (const k of kids) {
    const [kr] = await pool.query(
      `INSERT INTO questions (company_id, topic_id, type, prompt, marks, feedback, difficulty, tags, created_by, parent_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [k.company_id, k.topic_id, k.type, k.prompt, k.marks, k.feedback, k.difficulty,
       typeof k.tags === 'string' ? k.tags : k.tags ? JSON.stringify(k.tags) : null, req.user.id, r.insertId]
    );
    await copyOptions(k.id, kr.insertId);
  }
  audit(req.user, 'question_created', `Duplicated question #${q.id} as #${r.insertId}`);
  res.status(201).json({ id: r.insertId });
});

// Move a question to another topic (or clear it) without a full edit
router.post('/questions/:id/topic', async (req, res) => {
  const [[q]] = await pool.query(
    'SELECT id FROM questions WHERE id = ? AND company_id = ?', [req.params.id, req.user.company_id]
  );
  if (!q) return res.status(404).json({ error: 'Question not found' });
  const topicId = req.body?.topic_id || null;
  if (topicId) {
    const [[topic]] = await pool.query(
      'SELECT id FROM topics WHERE id = ? AND company_id = ?', [topicId, req.user.company_id]
    );
    if (!topic) return res.status(404).json({ error: 'Topic not found' });
  }
  await pool.query(
    'UPDATE questions SET topic_id = ?, updated_at = NOW(), updated_by = ? WHERE id = ?',
    [topicId, req.user.id, q.id]
  );
  audit(req.user, 'question_updated', `Moved question #${q.id} to ${topicId ? `topic #${topicId}` : 'no topic'}`);
  res.json({ ok: true });
});

router.put('/questions/:id', async (req, res) => {
  const err = validateQuestion(req.body || {});
  if (err) return res.status(400).json({ error: err });
  // Verify the question belongs to this company BEFORE touching its options —
  // saveOptions is not company-scoped on its own.
  const [[owned]] = await pool.query(
    'SELECT id, type, stem_kind FROM questions WHERE id = ? AND company_id = ?', [req.params.id, req.user.company_id]
  );
  if (!owned) return res.status(404).json({ error: 'Question not found' });
  const { topic_id = null, type, prompt, marks = 10, feedback = null, options = [], difficulty = 'medium', tags = null } = req.body;
  // What the author sees: an essay with sub-questions is still an essay
  const wasStem = owned.type === 'section';
  const wasType = wasStem && owned.stem_kind === 'essay' ? 'essay' : owned.type;
  const isStem = hasParts(req.body);
  if ((wasType === 'section') !== (type === 'section')) {
    return res.status(400).json({ error: 'A question cannot change to or from a case study' });
  }
  if (wasStem !== isStem && !(wasType === 'essay' && type === 'essay')) {
    return res.status(400).json({ error: 'Only an essay can gain or lose sub-questions' });
  }
  if (wasStem || isStem) {
    // Sub-questions are replaced wholesale — but never while the question is
    // part of an exam (that would corrupt attempts and scores).
    const what = type === 'essay' ? 'essay' : 'case study';
    const [[{ used }]] = await pool.query(
      `SELECT COUNT(*) AS used FROM exam_questions eq
       JOIN questions q ON q.id = eq.question_id WHERE q.parent_id = ? OR q.id = ?`,
      [req.params.id, req.params.id]
    );
    if (used > 0) return res.status(409).json({ error: `This ${what} is used in an exam — remove it there before editing its sub-questions` });
    await pool.query(
      `UPDATE questions SET topic_id = ?, type = ?, stem_kind = ?, marks = ?, prompt = ?, feedback = ?, difficulty = ?, tags = ?,
              updated_at = NOW(), updated_by = ? WHERE id = ?`,
      [topic_id || null, isStem ? 'section' : 'essay', isStem && type === 'essay' ? 'essay' : null, isStem ? 0 : marks,
       prompt.trim(), feedback,
       DIFFICULTIES.includes(difficulty) ? difficulty : 'medium', cleanTags(tags), req.user.id, req.params.id]
    );
    await pool.query('DELETE FROM questions WHERE parent_id = ?', [req.params.id]);
    for (const sub of (isStem ? req.body.subs : [])) {
      await insertQuestion(req, subOf({ ...req.body, topic_id }, sub), Number(req.params.id));
    }
    audit(req.user, 'question_updated', `Updated ${what} #${req.params.id}: ${prompt.trim().slice(0, 60)}`);
    return res.json({ ok: true });
  }
  const cfg = type === 'code' ? cleanCodeConfig(req.body.code_config) : null;
  await pool.query(
    `UPDATE questions SET topic_id = ?, type = ?, prompt = ?, marks = ?, feedback = ?,
            difficulty = ?, tags = ?, code_config = ?, updated_at = NOW(), updated_by = ?
     WHERE id = ? AND company_id = ?`,
    [topic_id || null, type, prompt.trim(), marks, feedback,
     DIFFICULTIES.includes(difficulty) ? difficulty : 'medium', cleanTags(tags), cfg ? JSON.stringify(cfg) : null, req.user.id,
     req.params.id, req.user.company_id]
  );
  if (type !== 'code') await saveOptions(req.params.id, options);
  audit(req.user, 'question_updated', `Updated question #${req.params.id}: ${prompt.trim().slice(0, 80)}`);
  res.json({ ok: true });
});

// --- Bulk upload: the Excel template, and reading a filled-in file ---
router.get('/question-template.xlsx', async (_req, res) => {
  const file = await buildQuestionTemplate();
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', 'attachment; filename="question-template.xlsx"');
  res.send(file);
});

// The file is only read here, nothing is saved: the page then sends the
// questions one by one, so the author sees each of them go in.
router.post('/question-file', express.raw({ type: () => true, limit: '6mb' }), async (req, res) => {
  res.json(await questionsFromFile(Buffer.isBuffer(req.body) ? req.body : null));
});

// Bulk delete: removes every selected question that is not used in an exam;
// used ones are skipped and reported back, not silently dropped.
router.post('/questions/bulk-delete', async (req, res) => {
  const ids = (Array.isArray(req.body?.ids) ? req.body.ids : []).map(Number).filter(Number.isInteger);
  if (!ids.length) return res.status(400).json({ error: 'ids required' });
  const [used] = await pool.query(
    `SELECT DISTINCT COALESCE(q.parent_id, q.id) AS question_id
     FROM exam_questions eq JOIN questions q ON q.id = eq.question_id
     WHERE q.id IN (?) OR q.parent_id IN (?)`,
    [ids, ids]
  );
  const usedIds = new Set(used.map((r) => r.question_id));
  const deletable = ids.filter((id) => !usedIds.has(id));
  let deleted = 0;
  if (deletable.length) {
    await pool.query(
      `DELETE c FROM questions c JOIN questions p ON p.id = c.parent_id
       WHERE p.id IN (?) AND p.company_id = ?`,
      [deletable, req.user.company_id]
    );
    const [r] = await pool.query(
      'DELETE FROM questions WHERE id IN (?) AND company_id = ?', [deletable, req.user.company_id]
    );
    deleted = r.affectedRows;
    if (deleted) audit(req.user, 'question_deleted', `Bulk-deleted ${deleted} question(s): #${deletable.join(', #')}`);
  }
  res.json({ deleted, skipped: ids.filter((id) => usedIds.has(id)) });
});

router.delete('/questions/:id', async (req, res) => {
  const [[{ used }]] = await pool.query(
    `SELECT COUNT(*) AS used FROM exam_questions eq
     JOIN questions q ON q.id = eq.question_id
     WHERE q.id = ? OR q.parent_id = ?`,
    [req.params.id, req.params.id]
  );
  if (used > 0) return res.status(409).json({ error: 'Question is used in an exam remove it there first' });
  const [[owned]] = await pool.query(
    'SELECT id FROM questions WHERE id = ? AND company_id = ?', [req.params.id, req.user.company_id]
  );
  if (!owned) return res.status(404).json({ error: 'Question not found' });
  await pool.query('DELETE FROM questions WHERE parent_id = ?', [owned.id]);
  const [r] = await pool.query('DELETE FROM questions WHERE id = ?', [owned.id]);
  if (r.affectedRows) audit(req.user, 'question_deleted', `Deleted question #${req.params.id}`);
  res.json({ ok: true });
});

export default router;
