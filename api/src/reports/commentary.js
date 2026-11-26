// Optional AI commentary on an intelligent report. The AI receives the fact
// pack produced by insights.js (aggregates only: no candidate names, no
// answers) and returns a short interpretation. Gated by the organisation's AI
// switch and the platform budget; cached per scope/period/language and only
// regenerated when the facts changed or the user asks.
import { createHash } from 'node:crypto';
import { pool } from '../db.js';
import { complete, configured, budgetExceeded, BUDGET_MESSAGE, AIError } from '../ai.js';
import { audit } from '../audit.js';

const inflight = new Map(); // key -> Promise, so two clicks never pay twice

const keyOf = ({ companyId, examId, from, to, lang }) => `${companyId}:${examId || 0}:${from || ''}|${to || ''}:${lang}`;
const rangeKey = (from, to) => `${from || ''}|${to || ''}`;

// Facts the model may see: numbers and question wording, never people.
function factPack(ins) {
  const cmp = ins.comparison ? { kind: ins.comparison.kind, n: ins.comparison.n, mean_percent: ins.comparison.mean, pass_rate_percent: ins.comparison.pass_rate, from: ins.comparison.from, to: ins.comparison.to } : null;
  const base = { scope: ins.scope, period: ins.range, units: 'mean, median, min, max, pass_rate, participation and topic percent are percentages of the maximum; sd is in percentage points; facility/correct_rate/unanswered_rate are fractions 0..1; discrimination is a difference of fractions', summary: ins.summary, findings: ins.findings.map((f) => ({ severity: f.severity, text: f.text })), recommendations: ins.recommendations.map((r) => r.text) };
  if (ins.scope === 'exam') {
    return {
      ...base,
      exam: { code: ins.exam.code, title: ins.exam.title, pass_mark: ins.exam.pass_mark, duration_minutes: ins.exam.duration_minutes, questions: ins.exam.question_count },
      scores: ins.scores, topics: ins.topics.map((t) => ({ topic: t.label, percent: t.percent, questions: t.questions })),
      items: ins.items.map((i) => ({ q: i.position, type: i.type, topic: i.topic, marks: i.marks, prompt: String(i.prompt || '').slice(0, 200), correct_rate: i.correct_rate, facility: i.facility, discrimination: i.discrimination, unanswered_rate: i.unanswered_rate, verdict: i.verdict, distractor: i.distractor })),
      timing: ins.timing, integrity: { total: ins.integrity.total, per_submission: ins.integrity.per_submission, types: ins.integrity.types, suspicious_count: ins.integrity.suspicious.length },
      appeals: ins.appeals, marking: ins.marking, comparison: cmp, participation: ins.participation,
    };
  }
  return {
    ...base, totals: ins.totals, comparison: cmp,
    exams: ins.exams.map((e) => ({ code: e.code, title: e.title, pass_mark: e.pass_mark, submitted: e.submitted, marked: e.marked, pending: e.pending, mean: e.mean, pass_rate: e.pass_rate, violations_per_submission: e.violations_per_submission, participation: e.participation, appeals: e.appeals, appeals_upheld: e.appeals_upheld })),
    topics: ins.topics.map((t) => ({ topic: t.label, percent: t.percent, questions: t.questions })),
  };
}

export const factsHash = (ins) => createHash('sha1').update(JSON.stringify(factPack(ins))).digest('hex');

export async function companyAiOn(companyId) {
  const [[c]] = await pool.query('SELECT ai_enabled FROM companies WHERE id = ?', [companyId]);
  return !!c?.ai_enabled;
}

// Availability for the UI: configured on the server + switched on for the organisation
export async function commentaryAvailability(companyId) {
  const on = configured() && await companyAiOn(companyId);
  return { available: on, reason: !configured() ? 'not_configured' : !on ? 'disabled' : null };
}

export async function getCommentary({ companyId, examId, from, to, lang }, ins) {
  const [[row]] = await pool.query(
    'SELECT id, content, model, facts_hash, created_at, created_by_name FROM report_commentaries WHERE company_id = ? AND exam_id = ? AND range_key = ? AND lang = ?',
    [companyId, examId || 0, rangeKey(from, to), lang]
  );
  if (!row) return null;
  const content = typeof row.content === 'string' ? JSON.parse(row.content) : row.content;
  return { ...content, model: row.model, created_at: row.created_at, created_by_name: row.created_by_name, stale: ins ? row.facts_hash !== factsHash(ins) : false };
}

function parseJson(text) {
  const m = /\{[\s\S]*\}/.exec(String(text || ''));
  if (!m) throw new AIError(502, 'The AI did not return a readable commentary');
  return JSON.parse(m[0]);
}

export async function generateCommentary({ companyId, examId, from, to, lang }, ins, actor) {
  if (!configured()) throw new AIError(503, 'AI is not configured on this server');
  if (!(await companyAiOn(companyId))) throw new AIError(403, 'AI is not enabled for your organization');
  if (await budgetExceeded()) throw new AIError(503, BUDGET_MESSAGE);
  const key = keyOf({ companyId, examId, from, to, lang });
  if (inflight.has(key)) return inflight.get(key);
  const p = (async () => {
    const facts = factPack(ins);
    const language = lang === 'fr' ? 'French' : 'English';
    const system = `You are an assessment analyst writing for the managers of an organisation that runs exams on Signhire.
You receive a fact pack: every number in it was computed by the system and is correct. Your job is to interpret, connect and prioritise, not to recompute or invent.
Rules: never state a number that is not in the facts; never name or describe individual candidates; treat AI-provisional marks as provisional; when the sample is small say so; stay concrete and practical.
Write in ${language}. Return ONLY a JSON object: {"summary": string (max 120 words, an executive paragraph), "interpretation": [up to 6 short strings connecting the signals], "recommendations": [up to 6 short, actionable strings], "caveats": [up to 4 short strings on data limits]}. Plain text inside strings: no markdown, no bullets, no dashes as punctuation.`;
    const user = `Fact pack (${ins.scope === 'exam' ? 'one exam' : 'whole organisation'}):\n${JSON.stringify(facts)}`;
    const r = await complete({ purpose: 'draft', system, messages: [{ role: 'user', content: user }], maxTokens: 1800, meta: { feature: 'report_commentary', company_id: companyId, user_id: actor?.id || null } });
    const p = parseJson(r.text);
    const arr = (x, n) => (Array.isArray(x) ? x : []).slice(0, n).map((s) => String(s).slice(0, 600));
    const content = { summary: String(p.summary || '').slice(0, 1500), interpretation: arr(p.interpretation, 6), recommendations: arr(p.recommendations, 6), caveats: arr(p.caveats, 4) };
    await pool.query(
      `INSERT INTO report_commentaries (company_id, exam_id, range_key, lang, facts_hash, content, model, created_by, created_by_name)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE facts_hash = VALUES(facts_hash), content = VALUES(content), model = VALUES(model), created_by = VALUES(created_by), created_by_name = VALUES(created_by_name), created_at = CURRENT_TIMESTAMP`,
      [companyId, examId || 0, rangeKey(from, to), lang, factsHash(ins), JSON.stringify(content), r.model || null, actor?.id || null, actor?.name || null]
    );
    if (actor) audit(actor, 'ai_generate', `AI commentary prepared for the intelligent report (${ins.scope === 'exam' ? ins.exam.code : 'organisation'}${from || to ? `, ${from || '…'} to ${to || '…'}` : ''})`);
    return { ...content, model: r.model || null, created_at: new Date(), created_by_name: actor?.name || null, stale: false };
  })();
  inflight.set(key, p);
  try { return await p; } finally { inflight.delete(key); }
}
