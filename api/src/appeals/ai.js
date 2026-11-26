// AI hint for an appeal: reads the appeal, the disputed questions, the
// candidate's answers, marks and feedback, and the marking guide, then gives
// staff a summary, a merit judgement per question, a recommendation and a
// reply draft. It never reaches the candidate by itself: an assessor edits and
// sends it. Skipped when the company's appeals AI switch, the company's AI or
// the server's AI key is off, or the budget is spent.
import { pool } from '../db.js';
import { complete, configured, budgetExceeded, BUDGET_MESSAGE } from '../ai.js';
import { audit } from '../audit.js';

const strip = (s) => String(s || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

function parseAiJson(text) {
  const t = String(text || '').trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  const i = t.indexOf('{'); const k = t.lastIndexOf('}');
  return JSON.parse(i >= 0 && k > i ? t.slice(i, k + 1) : t);
}

export async function appealsAiAllowed(companyId) {
  if (!configured()) return false;
  const [[c]] = await pool.query('SELECT ai_enabled, appeals_ai FROM companies WHERE id = ?', [companyId]);
  return !!(c && c.ai_enabled && c.appeals_ai !== 0);
}

// Everything the hint (and the staff screen) needs about the disputed questions
export async function disputedQuestions(appeal) {
  const ids = Array.isArray(appeal.question_ids) ? appeal.question_ids : JSON.parse(appeal.question_ids || '[]');
  if (!ids.length) return [];
  const [rows] = await pool.query(
    `SELECT eq.position, q.id, q.type, q.prompt, q.marks, q.feedback AS marking_guide,
            a.body, a.selected, a.score, a.feedback, a.ai_score, a.ai_feedback
     FROM exam_questions eq JOIN questions q ON q.id = eq.question_id
     LEFT JOIN answers a ON a.question_id = q.id AND a.attempt_id = ?
     WHERE eq.exam_id = ? AND q.id IN (?) ORDER BY eq.position`,
    [appeal.attempt_id, appeal.exam_id, ids]
  );
  const [options] = rows.length ? await pool.query('SELECT id, question_id, label, is_correct FROM question_options WHERE question_id IN (?) ORDER BY position', [ids]) : [[]];
  return rows.map((q) => {
    const opts = options.filter((o) => o.question_id === q.id);
    const selected = Array.isArray(q.selected) ? q.selected : (q.selected ? JSON.parse(q.selected) : []);
    return {
      ...q, options: opts,
      selected_labels: opts.filter((o) => selected.includes(o.id)).map((o) => o.label),
      correct_labels: opts.filter((o) => o.is_correct).map((o) => o.label),
    };
  });
}

export async function runAppealAi(appealId, actor) {
  const [[ap]] = await pool.query(
    `SELECT a.*, e.code, e.title, u.name AS candidate_name FROM appeals a JOIN exams e ON e.id = a.exam_id JOIN users u ON u.id = a.candidate_id WHERE a.id = ?`, [appealId]
  );
  if (!ap) return null;
  if (!(await appealsAiAllowed(ap.company_id))) return null;
  if (await budgetExceeded()) { await pool.query('UPDATE appeals SET ai_error = ? WHERE id = ?', [BUDGET_MESSAGE.slice(0, 255), ap.id]); return null; }
  const form = typeof ap.form === 'string' ? JSON.parse(ap.form) : ap.form;
  const answers = typeof ap.answers === 'string' ? JSON.parse(ap.answers) : ap.answers;
  const qs = await disputedQuestions(ap);
  const appealText = form.filter((f) => f.type !== 'questions').map((f) => `${f.label}: ${answers[f.key] || '(blank)'}`).join('\n');
  const questionText = qs.map((q) => {
    const answer = q.type === 'essay' ? strip(q.body) : q.type === 'fib' ? strip(q.body) : q.type === 'code' ? String(q.body || '') : q.selected_labels.join(' | ') || '(none)';
    const key = ['mcq', 'multi', 'truefalse', 'fib'].includes(q.type) ? `\nCorrect answer(s): ${q.correct_labels.join(' | ') || '(see marking guide)'}` : '';
    return `--- Q${q.position} (question_id ${q.id}, ${q.type}, ${q.marks} marks, mark given ${q.score ?? 'none'}) ---\nQuestion: ${strip(q.prompt)}${q.marking_guide ? `\nMarking guide: ${strip(q.marking_guide)}` : ''}${key}\nCandidate's answer: ${answer || '(no answer)'}${q.feedback ? `\nFeedback given: ${strip(q.feedback)}` : ''}${q.ai_feedback ? `\nAI marking note: ${strip(q.ai_feedback)}` : ''}`;
  }).join('\n\n');
  const system = `You are an examinations officer reviewing a candidate's appeal against their marks. Be impartial: the candidate may be right or wrong. Judge each disputed question only on the question, the marking guide or correct answer, the candidate's answer and the mark given. Write plainly, without dashes.
Respond ONLY with JSON:
{"summary": "<2 sentences: what the candidate claims>",
 "points": [{"question_id": <int>, "merit": "yes" | "partly" | "no", "why": "<1 to 2 sentences>", "suggested_mark": <int or null>}],
 "recommendation": "upheld" | "partly" | "rejected",
 "reply_draft": "<a courteous reply to the candidate, 3 to 6 sentences, stating the outcome and the reason for each point; do not promise mark changes the assessor has not made>"}`;
  const user = `Exam: ${ap.code} ${ap.title}\nCandidate: ${ap.candidate_name}\n\nAPPEAL\n${appealText}\n\nDISPUTED QUESTIONS\n${questionText || '(none picked)'}`;
  try {
    const msg = await complete({ purpose: 'mark', system, messages: [{ role: 'user', content: user }], maxTokens: 3000, meta: { feature: 'appeal_hint', company_id: ap.company_id, user_id: actor?.id || null } });
    const p = parseAiJson(msg.text);
    const rec = ['upheld', 'partly', 'rejected'].includes(p.recommendation) ? p.recommendation : null;
    const summary = { summary: String(p.summary || '').slice(0, 1000), points: (Array.isArray(p.points) ? p.points : []).slice(0, 20).map((x) => ({ question_id: Number(x.question_id) || null, merit: ['yes', 'partly', 'no'].includes(x.merit) ? x.merit : 'no', why: String(x.why || '').slice(0, 600), suggested_mark: Number.isFinite(Number(x.suggested_mark)) ? Number(x.suggested_mark) : null })) };
    await pool.query('UPDATE appeals SET ai_summary = ?, ai_recommendation = ?, ai_reply = ?, ai_at = NOW(), ai_error = NULL WHERE id = ?',
      [JSON.stringify(summary), rec, String(p.reply_draft || '').slice(0, 4000), ap.id]);
    audit(actor || { id: null, name: 'Appeals AI', company_id: ap.company_id }, 'ai_generate', `AI hint prepared for appeal #${ap.id} (${ap.code}, ${ap.candidate_name})`);
    return { ai_summary: summary, ai_recommendation: rec, ai_reply: String(p.reply_draft || '').slice(0, 4000) };
  } catch (e) {
    await pool.query('UPDATE appeals SET ai_error = ? WHERE id = ?', [String(e.message || e).slice(0, 255), ap.id]);
    throw e;
  }
}
