// The AI assistant of a LIVE interview (an interviewer meets the candidate in
// the interview room). Three jobs:
//
//   1. Listen. Every participant's browser cuts its own microphone into short
//      clips at natural pauses and posts them here; each clip is transcribed
//      and only the TEXT is kept (interview_transcript). The audio itself is
//      never stored.
//   2. Suggest, while the candidate is answering. Whenever the candidate has
//      said something new, the AI reads the conversation so far and gives the
//      interviewers a provisional score per competency with the evidence, what
//      the answer shows and lacks, and follow-up questions to ask.
//   3. Report, when the interview ends: scores per competency with evidence,
//      strengths, concerns, a summary of each answer, points to verify and a
//      recommendation. Stored as the invite's 'ai' scorecard (a PROPOSAL, as
//      for self-recorded interviews) plus the long form in interview_assist.
//
// The AI never decides: people score the candidate, the AI helps them do it.
// It judges what was SAID, never how anyone looks or sounds.
import { pool } from '../db.js';
import { complete, transcribe, canTranscribe, configured, budgetExceeded, AIError } from '../ai.js';
import { companyAiEnabled, NO_DASH_RULE } from '../routes/aiRoutes.js';
import { scaleOf, parseJson, jobContext } from './scoring.js';
import { currentQuestionOf } from '../interviewRoom.js';
import { cleanSpeech, wordCount, scriptOf, parseAiJson, shapeLive, shapeReport, ASSIST_LANGS } from './assistText.js';

const LIVE_MIN_GAP_MS = 9_000;   // at most one round of suggestions in this time
const LIVE_MIN_WORDS = 10;       // new candidate words that make a new round worth it
const GATE_TTL_MS = 30_000;
const MAX_SEGMENTS = 4000;       // per interview, a guard against runaway uploads
const REPORT_MIN_WORDS = 25;     // candidate words below which no report is written

// In-memory, per invite: transcriptions in flight, the suggestion round in
// flight, and how much the candidate has said since the last round.
const states = new Map();
const S = (id) => {
  let s = states.get(id);
  if (!s) { s = { pending: 0, running: false, timer: null, lastRun: 0, words: 0, gate: null, tail: {}, lastUpload: {}, error: null }; states.set(id, s); }
  return s;
};
export function forget(inviteId) { const s = states.get(inviteId); if (s?.timer) clearTimeout(s.timer); states.delete(inviteId); }

const langOf = (iv) => (ASSIST_LANGS.includes(iv?.assist_language) ? iv.assist_language : null);
const langRule = (iv) => (langOf(iv) === 'fr' ? 'Write in French.' : langOf(iv) === 'en' ? 'Write in English.' : 'Write in the language the interviewers speak in the transcript (English when unclear).');

// Is the assistant available for this live interview? iv needs mode,
// ai_assist and company_id. The answer is cached for a short while per invite.
export async function assistStatus(inviteId, iv) {
  const s = S(inviteId);
  if (s.gate && Date.now() - s.gate.at < GATE_TTL_MS) return s.gate.value;
  let reason = null;
  if (iv.mode !== 'live' || !Number(iv.ai_assist)) reason = 'off';
  else if (!configured() || !canTranscribe()) reason = 'not_configured';
  else if (!iv.company_id || !(await companyAiEnabled(iv.company_id))) reason = 'company_off';
  else if (await budgetExceeded()) reason = 'budget';
  const value = { enabled: !reason, reason };
  s.gate = { at: Date.now(), value };
  return value;
}
export const ASSIST_REASON = {
  off: 'The AI assistant is switched off for this interview.',
  not_configured: 'AI is not set up on this server, so the assistant cannot listen.',
  company_off: 'AI is not enabled for your organization.',
  budget: 'The AI monthly budget has been reached, so the assistant is paused.',
};

// One clip of one speaker. Returns the text kept ('' when it was silence).
// Never throws: a clip that cannot be transcribed is simply lost.
export async function addSpeech({ inviteId, iv, role, userId, speaker, buffer, mime, durationMs, questionId }) {
  const s = S(inviteId);
  const receivedAt = Date.now();
  s.pending++;
  try {
    const who = `${role}:${userId}`;
    const { text } = await transcribe({
      buffer, mime, language: langOf(iv), prompt: s.tail[who] || null,
      meta: { feature: 'interview_live_stt', company_id: iv.company_id, user_id: userId },
    });
    let body = cleanSpeech(text);
    // a silent clip sometimes comes back as an echo of the hint it was given
    if (body && s.tail[who] && s.tail[who].endsWith(body)) body = '';
    if (!body) return { ok: true, text: '' };
    const [[n]] = await pool.query('SELECT COUNT(*) AS n FROM interview_transcript WHERE invite_id = ?', [inviteId]);
    if (n.n >= MAX_SEGMENTS) return { ok: false, reason: 'full' };
    await pool.query(
      'INSERT INTO interview_transcript (invite_id, role, user_id, speaker, question_id, body, spoken_at, duration_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [inviteId, role, userId, String(speaker || '').slice(0, 190) || null, questionId || null, body, new Date(receivedAt - durationMs), durationMs]
    );
    s.tail[who] = `${s.tail[who] || ''} ${body}`.trim().slice(-220);
    s.error = null;
    if (role === 'candidate') { s.words += wordCount(body); kick(inviteId); }
    return { ok: true, text: body };
  } catch (e) {
    if (e instanceof AIError && (e.status === 503 || e.status === 429)) { s.error = e.message; s.gate = null; }
    console.error('live interview transcription failed:', e.message);
    return { ok: false, reason: 'failed' };
  } finally { s.pending--; }
}

// Not more than one clip every two seconds per person (a normal browser sends
// one every 8 to 25 seconds); the rest is refused before it costs anything.
export function uploadAllowed(inviteId, role, userId) {
  const s = S(inviteId), who = `${role}:${userId}`, now = Date.now();
  if (now - (s.lastUpload[who] || 0) < 2000) return false;
  s.lastUpload[who] = now;
  return true;
}

// ---------------- suggestions while the candidate answers ----------------
function kick(inviteId, force = false) {
  const s = S(inviteId);
  if (s.running || s.timer) return;
  if (!force && s.words < LIVE_MIN_WORDS) return;
  const wait = Math.max(0, LIVE_MIN_GAP_MS - (Date.now() - s.lastRun));
  s.timer = setTimeout(() => { s.timer = null; runLive(inviteId).catch((e) => console.error('live interview suggestions failed:', e.message)); }, wait);
  s.timer.unref?.();
}
// The interviewer moved to another question: look again even with few new words
export function nudge(inviteId) { if (S(inviteId).words > 0) kick(inviteId, true); }

async function loadContext(inviteId) {
  const [[inv]] = await pool.query(
    `SELECT v.id, v.interview_id, v.status, v.started_at, v.submitted_at, u.name AS candidate_name,
            i.title, i.mode, i.company_id, i.job_title, i.department, i.job_description, i.jd_analysis, i.scale_labels, i.ai_assist, i.assist_language
     FROM interview_invites v JOIN interviews i ON i.id = v.interview_id JOIN users u ON u.id = v.user_id WHERE v.id = ?`, [inviteId]
  );
  if (!inv) return null;
  const [comps] = await pool.query('SELECT id, name, description, weight FROM interview_competencies WHERE interview_id = ? ORDER BY position, id', [inv.interview_id]);
  const [questions] = await pool.query('SELECT id, prompt, competency_id FROM interview_questions WHERE interview_id = ? AND retired_at IS NULL ORDER BY position, id', [inv.interview_id]);
  const [rows] = await pool.query('SELECT id, role, speaker, question_id, body, spoken_at, duration_ms FROM interview_transcript WHERE invite_id = ? ORDER BY spoken_at, id', [inviteId]);
  return { inv, comps, questions, rows };
}

const compList = (comps) => comps.map((c) => `- id ${c.id}: ${c.name}${Number(c.weight) > 0 ? ` (weight ${c.weight}%)` : ''}${c.description ? `: ${c.description}` : ''}`).join('\n') || '(no competency defined: give no scores)';
const scaleList = (inv) => scaleOf(inv).map((x) => `${x.value} = ${x.label}: ${x.description}`).join('\n');
const questionList = (questions, comps, currentId) => questions.map((q, i) => {
  const c = comps.find((x) => x.id === q.competency_id);
  return `${i + 1}. ${q.prompt}${c ? ` [${c.name}]` : ''}${q.id === currentId ? '   <== BEING ASKED NOW' : ''}`;
}).join('\n') || '(none prepared)';

const FAIRNESS = `- Judge only what the CANDIDATE said, in light of the job and the competency definitions. What the interviewers say is context, never evidence about the candidate.
- The transcript comes from automatic speech-to-text: expect small errors, missing words and misheard names, and read through them. Never mark the candidate down for them.
- Never infer or use age, gender, ethnicity, religion, nationality, disability, accent, appearance or any other protected characteristic. Mark the content of the answers, not grammar or fluency, unless a competency is explicitly about communication.
- A competency with no evidence gets score null. Do not guess.`;

async function runLive(inviteId) {
  const s = S(inviteId);
  if (s.running) return;
  s.running = true; s.words = 0;
  try {
    const ctx = await loadContext(inviteId);
    if (!ctx || !ctx.rows.some((r) => r.role === 'candidate')) return;
    const { inv, comps, questions, rows } = ctx;
    if (!(await assistStatus(inviteId, inv)).enabled) return;
    const current = currentQuestionOf(inviteId) ?? [...rows].reverse().find((r) => r.question_id)?.question_id ?? null;
    const [[prev]] = await pool.query('SELECT live FROM interview_assist WHERE invite_id = ?', [inviteId]);
    const earlier = parseJson(prev?.live)?.scores;
    const system = `You assist the interviewers during a LIVE job interview. You read the running transcript and help them mark the candidate fairly while the candidate is still answering.
You are NOT the decision maker: everything you give is a suggestion that a human interviewer confirms or changes.
Rules:
${FAIRNESS}
- Keep your earlier provisional scores unless what was said since changes the picture.
- Be brief: the interviewer reads this at a glance, in the middle of the conversation.
- Follow-up questions are open questions the interviewer could ask next to test a gap or get a concrete example. Never repeat a question that was already asked.
Rating scale:
${scaleList(inv)}
${langRule(inv)} ${NO_DASH_RULE}
Respond ONLY with JSON: {"now": "<one sentence: what the candidate is saying in the answer in progress>", "strong_points": ["<up to 3 short points this answer shows>"], "gaps": ["<up to 3 things missing, vague or unproven in this answer>"], "follow_ups": ["<up to 3 questions to ask next>"], "scores": {"<competency id>": {"score": <1 to 5, or null>, "evidence": "<at most 25 words, from what the candidate said>"}}}`;
    const user = `Interview: ${inv.title}\n\n${jobContext(inv)}\n\nCompetencies to score:\n${compList(comps)}\n\nPrepared questions (the interviewers may ask them in any order, or in their own words):\n${questionList(questions, comps, current)}\n\n${earlier && Object.keys(earlier).length ? `Your earlier provisional scores:\n${JSON.stringify(earlier)}\n\n` : ''}Transcript so far:\n${scriptOf(rows, { maxChars: 16000 })}`;
    const upto = rows[rows.length - 1].id;
    const r = await complete({ purpose: 'mark', system, messages: [{ role: 'user', content: user }], maxTokens: 3000, effort: 'low', meta: { feature: 'interview_live', company_id: inv.company_id, user_id: null } });
    const parsed = parseAiJson(r.text);
    if (!parsed) return;
    const live = { ...shapeLive(parsed, comps), question_id: current, model: r.model };
    await pool.query(
      'INSERT INTO interview_assist (invite_id, live, live_at, live_upto) VALUES (?, ?, NOW(), ?) ON DUPLICATE KEY UPDATE live = VALUES(live), live_at = VALUES(live_at), live_upto = VALUES(live_upto)',
      [inviteId, JSON.stringify(live), upto]
    );
    s.error = null;
  } catch (e) {
    if (e instanceof AIError) { s.error = e.message; if (e.status === 503) s.gate = null; }
    throw e;
  } finally {
    s.running = false; s.lastRun = Date.now();
    if (s.words >= LIVE_MIN_WORDS) kick(inviteId);
  }
}

// What the interviewer's screen polls: transcript lines after `after`, and the latest suggestions
export async function liveState(inviteId, after = 0) {
  const s = S(inviteId);
  const [rows] = await pool.query(
    'SELECT id, role, speaker, question_id, body, spoken_at FROM interview_transcript WHERE invite_id = ? AND id > ? ORDER BY id LIMIT 500',
    [inviteId, Number(after) || 0]
  );
  const [[a]] = await pool.query('SELECT live, live_at, live_upto FROM interview_assist WHERE invite_id = ?', [inviteId]);
  return { transcript: rows, live: parseJson(a?.live) || null, live_at: a?.live_at || null, live_upto: a?.live_upto || null, thinking: s.running || !!s.timer, hearing: s.pending > 0, error: s.error };
}

// ---------------- the report, once the interview has ended ----------------
const setStatus = (inviteId, status) => pool.query('UPDATE interview_invites SET ai_status = ? WHERE id = ?', [status, inviteId]);
const saveReport = (inviteId, report, model, error) => pool.query(
  'INSERT INTO interview_assist (invite_id, report, report_model, report_at, report_error) VALUES (?, ?, ?, NOW(), ?) ON DUPLICATE KEY UPDATE report = VALUES(report), report_model = VALUES(report_model), report_at = VALUES(report_at), report_error = VALUES(report_error)',
  [inviteId, report ? JSON.stringify(report) : null, model || null, error ? String(error).slice(0, 255) : null]
);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Never throws: the outcome is on the invite's ai_status (pending, ready,
// skipped, failed) and, when there is no report, the reason in report_error.
const reporting = new Set();
export const isReporting = (inviteId) => reporting.has(Number(inviteId));
export async function runLiveReport(inviteId, meta = {}, { settleMs = 0 } = {}) {
  if (reporting.has(Number(inviteId))) return;
  reporting.add(Number(inviteId));
  try {
    await setStatus(inviteId, 'pending');
    // the last clips are still on their way when the room has just ended
    if (settleMs) await sleep(settleMs);
    for (let i = 0; i < 40 && S(inviteId).pending > 0; i++) await sleep(500);
    const ctx = await loadContext(inviteId);
    if (!ctx) return;
    const { inv, comps, questions, rows } = ctx;
    const said = rows.filter((r) => r.role === 'candidate').reduce((n, r) => n + wordCount(r.body), 0);
    if (said < REPORT_MIN_WORDS) {
      await saveReport(inviteId, null, null, rows.length ? 'Too little of what the candidate said was captured to write a report.' : 'Nothing was transcribed during this interview, so there is no report.');
      await setStatus(inviteId, 'skipped');
      return;
    }
    S(inviteId).gate = null;
    const gate = await assistStatus(inviteId, { ...inv, ai_assist: 1 });
    if (!gate.enabled) { await saveReport(inviteId, null, null, ASSIST_REASON[gate.reason]); await setStatus(inviteId, 'skipped'); return; }
    const system = `You write the report of a job interview for the people who conducted it, from the transcript of the conversation.
You are NOT the decision maker: the interviewers score the candidate themselves and decide. Your report is a proposal that helps them, so be fair, concrete and evidence-based.
Rules:
${FAIRNESS}
- Evidence means what the candidate actually said: refer to it closely, with short quotations where useful.
- Say plainly when the interview gave little or no evidence for something. A short or unclear transcript gives a cautious report.
- "answers" lists the questions the interviewers really asked, in order, each with what the candidate answered. Merge small talk and repeated questions; skip greetings.
- "follow_up" lists what a next interview round or a reference check should verify.
Rating scale:
${scaleList(inv)}
${langRule(inv)} ${NO_DASH_RULE}
Respond ONLY with JSON: {"summary": "<4 to 6 sentences: how the interview went and what it showed about the candidate for this job>", "scores": {"<competency id>": <1 to 5, or null when there is no evidence>}, "competency_notes": {"<competency id>": "<1 to 3 sentences of evidence>"}, "strengths": ["<up to 5>"], "concerns": ["<up to 5>"], "answers": [{"question": "<the question asked>", "summary": "<what the candidate answered, 1 to 3 sentences>", "assessment": "<one sentence on the quality of the answer>", "competency_id": <id or null>}], "follow_up": ["<up to 5>"], "recommendation": "strong_yes|yes|maybe|no", "coverage": "<one sentence: how much evidence this interview gave, and what limits the report>"}`;
    const user = `Interview: ${inv.title}\nCandidate: ${inv.candidate_name || 'the candidate'}\n\n${jobContext(inv)}\n\nCompetencies to score:\n${compList(comps)}\n\nPrepared questions:\n${questionList(questions, comps, null)}\n\nTranscript of the interview:\n${scriptOf(rows, { maxChars: 120000 })}`;
    const r = await complete({ purpose: 'draft', system, messages: [{ role: 'user', content: user }], maxTokens: 8000, meta: { ...meta, feature: 'interview_report', company_id: inv.company_id } });
    const parsed = parseAiJson(r.text);
    if (!parsed) throw new AIError(502, 'AI returned an unreadable report, try again');
    const report = { ...shapeReport(parsed, comps), candidate_words: said, segments: rows.length };
    await saveReport(inviteId, report, r.model, null);
    // The same proposal as a scorecard, so the review page, "Start from AI" and
    // the results list treat it like the AI proposal of a self-recorded interview
    await pool.query("DELETE FROM interview_scorecards WHERE invite_id = ? AND source = 'ai'", [inviteId]);
    await pool.query(
      `INSERT INTO interview_scorecards (interview_id, invite_id, source, reviewer_name, scores, competency_notes, strengths, concerns, recommendation, model)
       VALUES (?, ?, 'ai', 'AI assistant', ?, ?, ?, ?, ?, ?)`,
      [inv.interview_id, inviteId, JSON.stringify(report.scores), JSON.stringify(report.competency_notes), report.strengths.join(' ').slice(0, 2000) || null, report.concerns.join(' ').slice(0, 2000) || null, report.recommendation, r.model]
    );
    await setStatus(inviteId, 'ready');
  } catch (e) {
    console.error('live interview report failed:', e.message);
    await saveReport(inviteId, null, null, e instanceof AIError ? e.message : 'The report could not be written. Try again.').catch(() => {});
    await setStatus(inviteId, 'failed').catch(() => {});
  } finally {
    reporting.delete(Number(inviteId));
    const s = states.get(inviteId);
    if (s && !s.pending && !s.running) forget(inviteId);
  }
}

// For the review page and the PDF
export async function reportOf(inviteId) {
  const [[a]] = await pool.query('SELECT report, report_model, report_at, report_error FROM interview_assist WHERE invite_id = ?', [inviteId]);
  const [[n]] = await pool.query('SELECT COUNT(*) AS n FROM interview_transcript WHERE invite_id = ?', [inviteId]);
  return { report: parseJson(a?.report) || null, model: a?.report_model || null, at: a?.report_at || null, error: a?.report_error || null, segments: Number(n.n) };
}
export async function transcriptOf(inviteId) {
  const [rows] = await pool.query('SELECT id, role, speaker, question_id, body, spoken_at, duration_ms FROM interview_transcript WHERE invite_id = ? ORDER BY spoken_at, id', [inviteId]);
  return rows;
}
