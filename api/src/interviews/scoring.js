import { pool } from '../db.js';
import { complete, transcribe, canTranscribe, budgetExceeded, configured, AIError } from '../ai.js';
import { noDash, NO_DASH_RULE } from '../routes/aiRoutes.js';

// AI review of a self-recorded interview. Two steps, both best-effort:
//   1. transcribe any audio answers that have no transcript yet;
//   2. score each competency 1..5 against the JOB DESCRIPTION, the competency
//      definitions and the interview's rating scale, with evidence per
//      competency, and propose a recommendation.
// The result is stored as an 'ai' scorecard — a PROPOSAL. A human reviewer
// confirms or changes every score before it means anything.

export const RECS = ['strong_yes', 'yes', 'maybe', 'no'];

// The default 1..5 rating scale. Stored per interview (scale_labels) so admins
// can reword it; AI and humans always score against the same anchors.
export const DEFAULT_SCALE = [
  { value: 5, label: 'Excellent', description: 'Far exceeds expectations' },
  { value: 4, label: 'Strong', description: 'Exceeds expectations' },
  { value: 3, label: 'Meets expectations', description: 'Satisfactory performance' },
  { value: 2, label: 'Below expectations', description: 'Some gaps in performance' },
  { value: 1, label: 'Poor', description: 'Does not meet expectations' },
];

export function parseJson(v) {
  if (v == null) return null;
  if (typeof v === 'object') return v;
  try { return JSON.parse(v); } catch { return null; }
}

export function scaleOf(iv) {
  const s = parseJson(iv?.scale_labels);
  if (!Array.isArray(s) || s.length !== 5) return DEFAULT_SCALE;
  return [5, 4, 3, 2, 1].map((v) => {
    const row = s.find((x) => Number(x.value) === v) || {};
    const d = DEFAULT_SCALE.find((x) => x.value === v);
    return { value: v, label: String(row.label || d.label).slice(0, 60), description: String(row.description || d.description).slice(0, 160) };
  });
}

// Weighted score on the 1..5 scale. Weights are percentages per competency;
// unrated competencies are left out and the result is flagged incomplete
// (a live interview may legitimately not reach every competency).
export function weightedScore(comps, scores) {
  const val = (c) => Number(scores?.[c.id] ?? scores?.[String(c.id)]);
  const rated = comps.filter((c) => Number.isFinite(val(c)) && val(c) > 0);
  if (!rated.length) return { score: null, pct: null, complete: false, rated: 0, of: comps.length };
  const w = (c) => (Number(c.weight) > 0 ? Number(c.weight) : 0);
  const sumW = rated.reduce((s, c) => s + w(c), 0);
  const score = sumW > 0
    ? rated.reduce((s, c) => s + w(c) * val(c), 0) / sumW
    : rated.reduce((s, c) => s + val(c), 0) / rated.length;
  return { score: Math.round(score * 10) / 10, pct: Math.round((score / 5) * 100), complete: rated.length === comps.length, rated: rated.length, of: comps.length };
}

async function setStatus(inviteId, s) {
  await pool.query('UPDATE interview_invites SET ai_status = ? WHERE id = ?', [s, inviteId]);
}

// Fill in transcripts for audio answers missing one. Throws on credit / rate
// problems so the caller can stop; logs and continues on other errors.
export async function transcribeAnswers(inviteId, meta) {
  if (!canTranscribe()) return { transcribed: 0, skipped: true };
  const [rows] = await pool.query(
    "SELECT id, audio_data, audio_mime FROM interview_answers WHERE invite_id = ? AND audio_data IS NOT NULL AND (transcript IS NULL OR transcript = '')",
    [inviteId]
  );
  let n = 0;
  for (const a of rows) {
    try {
      const { text } = await transcribe({ dataUrl: a.audio_data, mime: a.audio_mime || 'audio/webm', meta: { ...meta, feature: 'interview_stt' } });
      await pool.query('UPDATE interview_answers SET transcript = ? WHERE id = ?', [text || '', a.id]);
      n++;
    } catch (e) {
      if (e instanceof AIError && (e.status === 503 || e.status === 429)) throw e;
      console.error('interview transcription failed:', e.message);
    }
  }
  return { transcribed: n, skipped: false };
}

function answerText(a) {
  const t = (a?.text_answer || '').trim();
  if (t) return t;
  const tr = (a?.transcript || '').trim();
  if (tr) return `[Spoken answer, transcribed] ${tr}`;
  return a?.audio_data ? '[Audio answer, transcript not available]' : '[No answer given]';
}

// Job context for the evaluator: the stored analysis when there is one, else
// the raw job description (trimmed), else just the title.
export function jobContext(iv) {
  const a = parseJson(iv.jd_analysis);
  const lines = [];
  if (iv.job_title) lines.push(`Job title: ${iv.job_title}${iv.department ? ` (${iv.department})` : ''}`);
  if (a) {
    if (a.summary) lines.push(`Role summary: ${a.summary}`);
    if (Array.isArray(a.responsibilities) && a.responsibilities.length) lines.push(`Key responsibilities:\n- ${a.responsibilities.join('\n- ')}`);
    if (Array.isArray(a.skills) && a.skills.length) lines.push(`Required skills: ${a.skills.join(', ')}`);
    if (Array.isArray(a.evaluation_criteria) && a.evaluation_criteria.length) lines.push(`Evaluation criteria:\n- ${a.evaluation_criteria.join('\n- ')}`);
  } else if (iv.job_description) {
    lines.push(`Job description:\n${String(iv.job_description).slice(0, 6000)}`);
  }
  return lines.length ? lines.join('\n\n') : 'No job description was provided; judge against the competencies only.';
}

// Score one submission and store the AI scorecard. Assumes budget already checked.
export async function scoreInterview(inviteId, meta) {
  const [[inv]] = await pool.query(
    `SELECT v.*, i.title, i.company_id, i.job_title, i.department, i.job_description, i.jd_analysis, i.scale_labels
     FROM interview_invites v JOIN interviews i ON i.id = v.interview_id WHERE v.id = ?`, [inviteId]
  );
  if (!inv) return { ok: false, reason: 'not_found' };
  const [comps] = await pool.query('SELECT id, name, description, weight FROM interview_competencies WHERE interview_id = ? ORDER BY position, id', [inv.interview_id]);
  // The questions as this candidate saw them: retired ones only if they answered
  // them, and each answer's own wording (questions may have been edited since).
  const [questions] = await pool.query(
    `SELECT id, prompt, competency_id FROM interview_questions
     WHERE interview_id = ? AND (retired_at IS NULL OR id IN (SELECT question_id FROM interview_answers WHERE invite_id = ?))
     ORDER BY position, id`, [inv.interview_id, inviteId]
  );
  const [answers] = await pool.query('SELECT question_id, text_answer, transcript, audio_data, prompt_snapshot FROM interview_answers WHERE invite_id = ?', [inviteId]);
  const byQ = new Map(answers.map((a) => [a.question_id, a]));
  const scale = scaleOf(inv);

  const script = questions.map((q, i) => {
    const comp = comps.find((c) => c.id === q.competency_id);
    return `Q${i + 1}${comp ? ` [${comp.name}]` : ''}: ${byQ.get(q.id)?.prompt_snapshot || q.prompt}\nAnswer: ${answerText(byQ.get(q.id))}`;
  }).join('\n\n');
  const compList = comps.map((c) => `- id ${c.id} — ${c.name}${Number(c.weight) > 0 ? ` (weight ${c.weight}%)` : ''}${c.description ? `: ${c.description}` : ''}`).join('\n');
  const scaleList = scale.map((s) => `${s.value} = ${s.label}: ${s.description}`).join('\n');

  const system = `You are an impartial hiring assistant evaluating a candidate's interview answers for a specific job.
You are NOT the decision maker: a human reviewer confirms or changes every score, so be fair, evidence-based and concise.
Judge each competency ONLY on what the answers show, in light of the job description and the competency definitions. Never infer age, gender, ethnicity, religion, nationality, disability or any other protected characteristic, and never let such factors affect a score.
Use exactly this rating scale:
${scaleList}
If an answer gives no evidence for a competency, score it 2 and say the evidence was thin. ${NO_DASH_RULE}
Respond ONLY with JSON: {"scores": {"<competency id>": <1-5>}, "competency_notes": {"<competency id>": "<one or two sentences of evidence from the answers>"}, "strengths": "<2 to 3 sentences>", "concerns": "<2 to 3 sentences>", "recommendation": "strong_yes|yes|maybe|no"}.`;
  const user = `Interview: ${inv.title}\n\n${jobContext(inv)}\n\nCompetencies to score:\n${compList}\n\nCandidate answers:\n${script}`;

  const r = await complete({ purpose: 'draft', system, messages: [{ role: 'user', content: user }], maxTokens: 3000, meta: { ...meta, feature: 'interview_score', company_id: inv.company_id } });
  const text = r.text || '';
  let parsed;
  try { parsed = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)); }
  catch { throw new AIError(502, 'AI returned an unreadable score, try again'); }

  const scores = {}, notes = {};
  for (const c of comps) {
    const v = Number(parsed?.scores?.[c.id] ?? parsed?.scores?.[String(c.id)]);
    if (Number.isFinite(v)) scores[c.id] = Math.max(1, Math.min(5, Math.round(v)));
    const n = parsed?.competency_notes?.[c.id] ?? parsed?.competency_notes?.[String(c.id)];
    if (n) notes[c.id] = noDash(String(n).trim().slice(0, 600));
  }
  const rec = RECS.includes(parsed?.recommendation) ? parsed.recommendation : null;
  const strengths = noDash(String(parsed?.strengths || '').trim().slice(0, 2000));
  const concerns = noDash(String(parsed?.concerns || '').trim().slice(0, 2000));

  await pool.query("DELETE FROM interview_scorecards WHERE invite_id = ? AND source = 'ai'", [inviteId]);
  await pool.query(
    `INSERT INTO interview_scorecards (interview_id, invite_id, source, reviewer_name, scores, competency_notes, strengths, concerns, recommendation, model)
     VALUES (?, ?, 'ai', 'AI proposal', ?, ?, ?, ?, ?, ?)`,
    [inv.interview_id, inviteId, JSON.stringify(scores), JSON.stringify(notes), strengths || null, concerns || null, rec, r.model]
  );
  return { ok: true, model: r.model };
}

// Background pipeline after a candidate submits (transcribe, then score).
// Never throws — it records the outcome on the invite's ai_status.
export async function runAiReview(inviteId, meta) {
  if (!configured()) { await setStatus(inviteId, 'skipped'); return; }
  try {
    if (await budgetExceeded()) { await setStatus(inviteId, 'skipped'); return; }
    await setStatus(inviteId, 'pending');
    await transcribeAnswers(inviteId, meta);
    if (await budgetExceeded()) { await setStatus(inviteId, 'skipped'); return; }
    await scoreInterview(inviteId, meta);
    await setStatus(inviteId, 'ready');
  } catch (e) {
    console.error('interview AI review failed:', e.message);
    await setStatus(inviteId, 'failed');
  }
}
