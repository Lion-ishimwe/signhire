import { Router } from 'express';
import { pool } from '../db.js';
import { audit } from '../audit.js';
import { requireAuth, requireRole } from '../auth.js';
import { complete, chat, configured, describe, AIError, budgetExceeded, BUDGET_MESSAGE } from '../ai.js';
import { stripHtml, NO_DASH_RULE, noDash, parseJson } from '../assistant/text.js';
import { ASK_TOOLS, SUPER_TOOLS, runAskTool, runSuperTool } from '../assistant/askTools.js';
import { userContent, xlsxToText } from '../assistant/attachments.js';
export { NO_DASH_RULE, noDash, xlsxToText };

// AI assistant (Claude) for exam preparation, marking suggestions and
// analysis. Three hard rules:
//   1. Off unless the superadmin enabled AI for the company AND the server
//      has a key for the configured AI provider (see ../ai.js).
//   2. Admins and assessors only — candidates and guests never reach it.
//   3. AI never finalizes anything: generated questions land as drafts the
//      assessor approves, and marking produces suggestions the assessor
//      confirms question by question.
const router = Router();
router.use(requireAuth, requireRole('admin', 'assessor', 'superadmin'));

// The platform superadmin has no organization: Ask AI (with tools that span
// every organization) and chat history only, always on. Drafting, marking
// and bulk jobs stay per organization.
const SUPER_PATHS = /^\/(status|ask|chats(\/\d+)?)$/;
router.use((req, res, next) => {
  if (req.user.role === 'superadmin' && !SUPER_PATHS.test(req.path)) {
    return res.status(403).json({ error: 'Not available to the platform superadmin' });
  }
  next();
});

// Models and provider live in ../ai.js (AI_PROVIDER, AI_MODEL, AI_MARK_MODEL,
// AI_ASK_MODEL). Ask AI is interactive and uses the lighter "ask" model at a
// lighter effort; drafting and marking use the stronger ones.
export async function companyAiEnabled(companyId) {
  const [[c]] = await pool.query('SELECT ai_enabled FROM companies WHERE id = ?', [companyId]);
  return !!c?.ai_enabled;
}

// Everything except /status requires the feature to actually be on
router.use(async (req, res, next) => {
  if (req.path === '/status') return next();
  if (!configured()) {
    return res.status(503).json({ error: 'AI is not configured on this server' });
  }
  if (req.user.role !== 'superadmin' && !(await companyAiEnabled(req.user.company_id))) {
    return res.status(403).json({ error: 'AI is not enabled for your organization' });
  }
  if (await budgetExceeded()) return res.status(503).json({ error: BUDGET_MESSAGE });
  next();
});

router.get('/status', async (req, res) => {
  res.json({
    configured: configured(),
    enabled: req.user.role === 'superadmin' ? true : await companyAiEnabled(req.user.company_id),
    ...describe(),
  });
});

// ---------------- Exam preparation ----------------
// The assessor describes the position and wants a draft paper. The result is
// a list of DRAFT questions for them to review, edit and save to the bank.
router.post('/generate-exam', async (req, res) => {
  const {
    job_title = '', description = '', types = ['mcq'], count = 10,
    total_marks = 100, proposed = '', language = 'English',
  } = req.body || {};
  if (!job_title.trim()) return res.status(400).json({ error: 'job_title required' });
  const n = Math.min(60, Math.max(1, Number(count) || 10));
  const total = Math.min(1000, Math.max(n, Number(total_marks) || 100));
  const wanted = ['mcq', 'multi', 'truefalse', 'fib', 'essay'].filter((t) => types.includes(t));
  if (!wanted.length) return res.status(400).json({ error: 'Pick at least one question type' });

  const system = `You are an examination designer for a professional recruitment platform.
You write competence-based questions that test the knowledge and skills needed for a specific job position — general capacity for the role, never trivia about one employer.
Question types and their JSON shapes:
- "mcq": one best answer; 4-5 options, exactly one with "is_correct": true, distractors plausible.
- "multi": several correct; 4-6 options, 2+ correct.
- "truefalse": options exactly [{"label":"True","is_correct":...},{"label":"False","is_correct":...}].
- "fib": fill-in-the-blank; prompt contains "______"; options are the accepted answers, all "is_correct": true.
- "essay": open written answer; "options" must be [] and include a "feedback" field with a short marking guide for the assessor.
Respond ONLY with a JSON array (no markdown fences, no commentary) of question objects:
[{"type": "...", "prompt": "...", "marks": <int>, "difficulty": "easy"|"medium"|"hard", "options": [{"label": "...", "is_correct": true|false}], "feedback": "..."}]
Write the questions in ${language}. ${NO_DASH_RULE}`;

  const user = `Job title: ${job_title}
Job description / responsibilities: ${description || '(none provided)'}
Number of questions: ${n}
Allowed types (mix them sensibly): ${wanted.join(', ')}
Total exam marks: ${total} — propose marks per question so the marks of ALL questions sum to EXACTLY ${total}. Weight questions by demand: quick knowledge checks low, analytical questions middle, essays/case work highest.
${proposed ? `The assessor proposed these ideas or draft questions — improve and incorporate them where they are good:\n${proposed}` : ''}`;

  let msg;
  try { msg = await complete({ purpose: 'draft', system, messages: [{ role: 'user', content: user }], maxTokens: 32000, meta: { feature: 'exam_draft', company_id: req.user.company_id, user_id: req.user.id } }); }
  catch (e) { if (e instanceof AIError) return res.status(e.status).json({ error: e.message }); throw e; }
  const text = msg.text;
  let questions;
  try { questions = parseJson(text); } catch (e) {
    return res.status(502).json({ error: `AI returned an unreadable draft — try again (${e.message})` });
  }
  if (!Array.isArray(questions)) return res.status(502).json({ error: 'AI draft was not a list — try again' });
  // sanitize: keep only well-formed drafts
  const clean = questions
    .filter((q) => q && wanted.includes(q.type) && typeof q.prompt === 'string' && q.prompt.trim())
    .slice(0, n)
    .map((q) => ({
      type: q.type,
      prompt: noDash(String(q.prompt).trim()),
      marks: Math.min(total, Math.max(1, Number(q.marks) || 1)),
      difficulty: ['easy', 'medium', 'hard'].includes(q.difficulty) ? q.difficulty : 'medium',
      feedback: q.feedback ? noDash(String(q.feedback).slice(0, 500)) : null,
      options: Array.isArray(q.options)
        ? q.options.slice(0, 8).map((o) => ({ label: noDash(String(o.label || '').slice(0, 500)), is_correct: !!o.is_correct }))
        : [],
    }));
  audit(req.user, 'ai_generate', `AI drafted ${clean.length} question(s) for "${job_title}"`);
  res.json({ questions: clean, model: msg.model, usage: msg.usage });
});

// ---------------- Marking suggestions ----------------
// Suggest scores + feedback for the written answers of one attempt. Stored in
// ai_score / ai_feedback — the assessor approves (or overrides) each one in
// the normal marking screen; nothing is final until they save.
const httpError = (status, message) => Object.assign(new Error(message), { status });

// Mark one attempt's written answers; used by the single button and the
// per-exam bulk run. Throws an error carrying .status for HTTP callers.
export async function markAttemptWithAI(attemptId, companyId, actor) {
  const [[attempt]] = await pool.query(
    `SELECT t.id, t.exam_id, e.code, e.title, e.company_id, u.name AS candidate_name
     FROM attempts t JOIN exams e ON e.id = t.exam_id JOIN users u ON u.id = t.candidate_id
     WHERE t.id = ? AND e.company_id = ? AND t.status IN ('submitted','marked')`,
    [attemptId, companyId]
  );
  if (!attempt) throw httpError(404, 'Attempt not found');
  const [essays] = await pool.query(
    `SELECT q.id, q.prompt, q.marks, q.feedback AS marking_guide, p.prompt AS section_prompt, a.body
     FROM exam_questions eq
     JOIN questions q ON q.id = eq.question_id AND q.type = 'essay'
     LEFT JOIN questions p ON p.id = q.parent_id
     LEFT JOIN answers a ON a.question_id = q.id AND a.attempt_id = ?
     WHERE eq.exam_id = ? ORDER BY eq.position`,
    [attempt.id, attempt.exam_id]
  );
  if (!essays.length) throw httpError(400, 'This attempt has no written answers to mark');

  const system = `You are an examination marker. Mark strictly but fairly against the question, its marking guide and the mark ceiling. An empty or irrelevant answer scores 0.
Respond ONLY with a JSON array (no markdown, no commentary):
[{"question_id": <int>, "score": <int, 0..max marks for that question>, "feedback": "<2-3 sentences the candidate could learn from>"}]
${NO_DASH_RULE}`;

  const user = `Exam: ${attempt.code} — ${attempt.title}
Mark the following written answers.\n\n` + essays.map((q, i) =>
    `--- Question ${i + 1} (question_id ${q.id}, max ${q.marks} marks) ---
${q.section_prompt ? `Scenario: ${stripHtml(q.section_prompt)}\n` : ''}Question: ${stripHtml(q.prompt)}
${q.marking_guide ? `Marking guide: ${stripHtml(q.marking_guide)}\n` : ''}Candidate answer: ${stripHtml(q.body) || '(no answer given)'}`
  ).join('\n\n');

  const msg = await complete({ purpose: 'mark', system, messages: [{ role: 'user', content: user }], maxTokens: 16000, meta: { feature: 'marking', company_id: companyId, user_id: actor?.id } });
  const text = msg.text;
  let marks;
  try { marks = parseJson(text); } catch (e) {
    throw httpError(502, `AI marking failed to parse, try again (${e.message})`);
  }
  const byId = new Map(essays.map((q) => [q.id, q]));
  const applied = [];
  for (const m of Array.isArray(marks) ? marks : []) {
    const q = byId.get(Number(m.question_id));
    if (!q) continue;
    const score = Math.min(q.marks, Math.max(0, Math.round(Number(m.score) || 0)));
    const feedback = noDash(String(m.feedback || '').slice(0, 1000));
    await pool.query(
      `INSERT INTO answers (attempt_id, question_id, ai_score, ai_feedback)
       VALUES (?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE ai_score = VALUES(ai_score), ai_feedback = VALUES(ai_feedback)`,
      [attempt.id, q.id, score, feedback]
    );
    applied.push({ question_id: q.id, score, feedback });
  }
  await pool.query('UPDATE attempts SET ai_marked_at = NOW(), ai_auto_error = NULL WHERE id = ?', [attempt.id]);
  audit(actor, 'ai_marked', `AI suggested marks for attempt #${attempt.id} (${attempt.candidate_name}, ${attempt.code}), pending assessor approval`);
  return { suggestions: applied, model: msg.model, usage: msg.usage };
}

router.post('/mark/:attemptId', async (req, res) => {
  try {
    res.json(await markAttemptWithAI(req.params.attemptId, req.user.company_id, req.user));
  } catch (e) {
    if (e.status) return res.status(e.status).json({ error: e.message });
    throw e;
  }
});

// ---- Bulk: suggest marks for every submitted attempt of one exam ----
// Runs in the background (a few attempts at a time); the page polls the job.
// Only attempts still awaiting marking, with written answers that have no
// AI suggestion yet, are picked up. Nothing is finalized: the assessor still
// opens each submission and approves or overrides.
const bulkJobs = new Map(); // exam_id -> job
const BULK_CONCURRENCY = 2;

router.get('/mark-exam/:examId', async (req, res) => {
  const job = bulkJobs.get(Number(req.params.examId));
  if (!job || job.company_id !== req.user.company_id) return res.json({ job: null });
  const { company_id, ...pub } = job;
  res.json({ job: pub });
});

router.post('/mark-exam/:examId', async (req, res) => {
  const examId = Number(req.params.examId);
  const [[exam]] = await pool.query(
    'SELECT id, code FROM exams WHERE id = ? AND company_id = ? AND deleted_at IS NULL', [examId, req.user.company_id]
  );
  if (!exam) return res.status(404).json({ error: 'Exam not found' });
  const running = bulkJobs.get(examId);
  if (running && running.status === 'running') return res.json({ job: running, already_running: true });

  const [targets] = await pool.query(
    `SELECT t.id FROM attempts t
     WHERE t.exam_id = ? AND t.status = 'submitted'
       AND EXISTS (SELECT 1 FROM exam_questions eq JOIN questions q ON q.id = eq.question_id
                   WHERE eq.exam_id = t.exam_id AND q.type = 'essay')
       AND NOT EXISTS (SELECT 1 FROM answers a JOIN questions q ON q.id = a.question_id
                       WHERE a.attempt_id = t.id AND q.type = 'essay' AND a.ai_score IS NOT NULL)
     ORDER BY t.submitted_at`,
    [examId]
  );
  const job = {
    exam_id: examId, company_id: req.user.company_id, status: targets.length ? 'running' : 'done',
    total: targets.length, done: 0, failed: 0, errors: [],
    started_at: new Date().toISOString(), finished_at: targets.length ? null : new Date().toISOString(),
  };
  bulkJobs.set(examId, job);
  audit(req.user, 'ai_marked', `AI bulk marking started for ${exam.code}: ${targets.length} submission(s)`);

  const queue = targets.map((t) => t.id);
  const worker = async () => {
    while (queue.length && job.status === 'running') {
      const id = queue.shift();
      try { await markAttemptWithAI(id, req.user.company_id, req.user); }
      catch (e) {
        job.failed++;
        if (job.errors.length < 20) job.errors.push({ attempt_id: id, error: e.message });
      }
      job.done++;
    }
  };
  if (targets.length) {
    Promise.all(Array.from({ length: Math.min(BULK_CONCURRENCY, targets.length) }, worker))
      .then(() => { job.status = 'done'; job.finished_at = new Date().toISOString(); })
      .catch((e) => { job.status = 'failed'; job.errors.push({ error: e.message }); job.finished_at = new Date().toISOString(); });
  }
  const { company_id, ...pub } = job;
  res.status(202).json({ job: pub });
});

// ---- Chats: each user keeps a history of Ask AI conversations ----
router.get('/chats', async (req, res) => {
  const [rows] = await pool.query(
    'SELECT id, title, updated_at FROM ai_chats WHERE user_id = ? ORDER BY updated_at DESC LIMIT 50',
    [req.user.id]
  );
  res.json(rows);
});

router.get('/chats/:id', async (req, res) => {
  const [[chat]] = await pool.query(
    'SELECT id, title FROM ai_chats WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]
  );
  if (!chat) return res.status(404).json({ error: 'Chat not found' });
  const [messages] = await pool.query(
    'SELECT role, content, created_at FROM ai_chat_messages WHERE chat_id = ? ORDER BY id', [chat.id]
  );
  res.json({ ...chat, messages });
});

router.delete('/chats/:id', async (req, res) => {
  await pool.query('DELETE FROM ai_chats WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]);
  res.json({ ok: true });
});

router.post('/ask', async (req, res) => {
  const prompt = String(req.body?.prompt || '').trim().slice(0, 4000);
  if (!prompt) return res.status(400).json({ error: 'prompt required' });
  let content;
  try { content = userContent(prompt, req.body?.attachment); }
  catch (e) { return res.status(e.status || 400).json({ error: e.message }); }

  // Resolve or create the chat this question belongs to
  let chatId = Number(req.body?.chat_id) || null;
  if (chatId) {
    const [[chat]] = await pool.query(
      'SELECT id FROM ai_chats WHERE id = ? AND user_id = ?', [chatId, req.user.id]
    );
    if (!chat) return res.status(404).json({ error: 'Chat not found' });
  } else {
    const [r] = await pool.query(
      'INSERT INTO ai_chats (user_id, title) VALUES (?, ?)',
      [req.user.id, prompt.slice(0, 100)]
    );
    chatId = r.insertId;
  }
  // Server-side history: the last exchanges of this chat
  const [past] = await pool.query(
    'SELECT role, content FROM ai_chat_messages WHERE chat_id = ? ORDER BY id DESC LIMIT 12', [chatId]
  );
  const messages = [
    ...past.reverse().map((m) => ({ role: m.role, content: m.content.slice(0, 4000) })),
    { role: 'user', content },
  ];

  const isSuper = req.user.role === 'superadmin';
  const who = isSuper
    ? `talking to the platform superadmin, who oversees every organization on the platform.
You have read access to the whole platform through the tools: get_platform_overview for the big picture, list_organizations to find an organization, and every organization-scoped tool (exams, results, candidates, staff, Psychometric assessments) which takes the organization's name or id. Always look up real data before answering; never invent results. When the user does not say which organization they mean and there are several, ask, unless the question is clearly platform-wide.`
    : `talking to an ${req.user.role} of one organization.
You have read access to the whole organization through the tools: exams, every attempt and result, candidates, staff, Psychometric assessments assessments and reports, and an organization dashboard. Always look up real data before answering; never invent results or say data is out of reach before trying the tools. Data is scoped to the user's own organization.`;
  const system = `You are the built-in assistant of Signhire, a secure online examination platform, ${who}
How to work: when the user names a position, role or exam, call list_exams to find the exam, then list_exam_results to get every candidate's result in one call (it already contains scores, AI-suggested totals, percentages and violations for all attempts; there is no need to look candidates up one by one). Use get_attempt_detail only when the user wants a specific candidate's answers. Marks that are only AI-suggested are provisional until an assessor confirms them: say so when you rely on them.
Be concise and practical. When ranking or shortlisting, give a clear list with name, candidate number, score, percentage and violations. When analyzing a candidate, cover performance per question, strengths and weaknesses, and note any proctoring violations. Amounts are marks, not percentages, unless stated.

FORMATTING — your answer is shown to the user exactly as written, with NO markdown rendering:
- Write clean plain text. Never use markdown syntax: no #, no **, no backticks, no tables, no hyphen or asterisk lists.
- For lists, start each line with the bullet character "•" followed by a space.
- A section heading is a short sentence ending with a colon on its own line.
- Do not use dashes as punctuation; use commas or colons. No decorative symbols or emoji.
- Keep paragraphs short. Professional tone throughout.
${NO_DASH_RULE}`;

  try {
    const response = await chat({
      purpose: 'ask', system, messages, tools: isSuper ? SUPER_TOOLS : ASK_TOOLS, maxTokens: 8000, maxIterations: 12,
      effort: 'medium', // lighter reasoning for snappy chat
      meta: { feature: 'ask', company_id: isSuper ? null : req.user.company_id, user_id: req.user.id },
      runTool: (name, input) => (isSuper ? runSuperTool(name, input) : runAskTool(name, input, req.user.company_id)),
    });
    const answer = noDash(response.text);
    // Persist the exchange so the user can return to this chat later. The
    // stored user line carries the attachment name for display, not its data.
    const attName = req.body?.attachment?.name ? `[${String(req.body.attachment.name).slice(0, 120)}]\n` : '';
    await pool.query(
      'INSERT INTO ai_chat_messages (chat_id, role, content) VALUES (?, ?, ?), (?, ?, ?)',
      [chatId, 'user', (attName + prompt).slice(0, 60000), chatId, 'assistant', (answer || '(no answer)').slice(0, 60000)]
    );
    await pool.query('UPDATE ai_chats SET updated_at = NOW() WHERE id = ?', [chatId]);
    audit(req.user, 'ai_ask', `Asked AI: ${prompt.slice(0, 120)}`);
    res.json({ answer: answer || '(no answer)', chat_id: chatId, model: response.model, usage: response.usage });
  } catch (e) {
    if (e instanceof AIError) return res.status(e.status).json({ error: e.message });
    throw e;
  }
});

export { runAskTool, runSuperTool, ASK_TOOLS, SUPER_TOOLS };

// Background automatic marking: queue length, running jobs, pauses (Submissions page banner)
router.get('/auto-mark/status', async (req, res) => {
  const { autoMarkStatus } = await import('../autoMark.js');
  res.json(autoMarkStatus());
});

export default router;
