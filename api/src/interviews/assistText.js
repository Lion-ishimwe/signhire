// Pure helpers of the live interview assistant (no database, no network):
// cleaning what speech-to-text returns, laying a transcript out for the AI,
// and reading the AI's JSON answers defensively. Kept apart so they can be
// tested on their own.

export const RECS = ['strong_yes', 'yes', 'maybe', 'no'];
export const ASSIST_LANGS = ['en', 'fr'];

// Speech-to-text models invent stock phrases when a clip is silence or noise.
// A short segment that is nothing but one of these is dropped.
const GHOSTS = [
  /^thanks?( you)?( so much| very much)?( for (watching|listening|your attention))?[.! ]*$/i,
  /^(please )?(like and )?subscribe.*$/i,
  /^(bye|goodbye|bye bye)[.! ]*$/i,
  /^you[.! ]*$/i,
  /^(okay|ok|so|um+|uh+|hmm+|mm+)[.!, ]*$/i,
  /^\[?(music|applause|silence|blank_audio|no audio|inaudible)\]?[.! ]*$/i,
  /^sous-?titres?.*$/i,
  /^merci (d'avoir regard[ée]|beaucoup)[^a-z]*.*$/i,
  /amara\.org/i,
  /^\.+$/,
];

// What one clip said, or '' when it is silence, noise or a known ghost phrase
export function cleanSpeech(text) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  if (!t) return '';
  if (!/[\p{L}\p{N}]/u.test(t)) return '';
  if (t.length <= 60 && GHOSTS.some((g) => g.test(t))) return '';
  // the same short phrase repeated over and over is another sign of noise
  const words = t.toLowerCase().split(' ');
  if (words.length >= 12 && new Set(words).size <= 3) return '';
  return t.slice(0, 4000);
}

export const wordCount = (s) => (String(s || '').trim().match(/\S+/g) || []).length;

// hh:mm:ss (or mm:ss) since the start of the conversation
export function clock(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  const two = (n) => String(n).padStart(2, '0');
  return h ? `${h}:${two(m)}:${two(sec)}` : `${two(m)}:${two(sec)}`;
}

// Consecutive segments of the same speaker read as one turn
export function turnsOf(rows) {
  const turns = [];
  for (const r of rows) {
    const last = turns[turns.length - 1];
    const at = new Date(r.spoken_at).getTime();
    if (last && last.role === r.role && last.speaker === r.speaker && (r.question_id || null) === last.question_id && at - last.end < 20_000) {
      last.body += ' ' + r.body; last.end = at + (r.duration_ms || 0); last.last_id = r.id;
    } else {
      turns.push({ role: r.role, speaker: r.speaker, question_id: r.question_id || null, body: r.body, at, end: at + (r.duration_ms || 0), first_id: r.id, last_id: r.id });
    }
  }
  return turns;
}

// The transcript as the AI reads it. maxChars keeps the END of a long
// conversation (the part being judged right now) and says what was cut.
export function scriptOf(rows, { maxChars = 0 } = {}) {
  const turns = turnsOf(rows);
  if (!turns.length) return '';
  const t0 = turns[0].at;
  const lines = turns.map((t) => `[${clock(t.at - t0)}] ${t.role === 'candidate' ? 'CANDIDATE' : `INTERVIEWER (${t.speaker || 'interviewer'})`}: ${t.body}`);
  let text = lines.join('\n');
  if (maxChars && text.length > maxChars) {
    text = text.slice(text.length - maxChars);
    text = '[... the earlier part of the conversation is not shown ...]\n' + text.slice(text.indexOf('\n') + 1);
  }
  return text;
}

export function parseAiJson(text) {
  const s = String(text || '');
  try { return JSON.parse(s.slice(s.indexOf('{'), s.lastIndexOf('}') + 1)); } catch { return null; }
}

const clean = (v, len) => String(v ?? '').replace(/\s+/g, ' ').replace(/\s*[—–]\s*/g, ', ').trim().slice(0, len);
const list = (v, n, len) => (Array.isArray(v) ? v : typeof v === 'string' && v.trim() ? [v] : []).map((x) => clean(x, len)).filter(Boolean).slice(0, n);
const score = (v) => { const n = Number(v); return Number.isFinite(n) && n >= 1 ? Math.max(1, Math.min(5, Math.round(n))) : null; };

// What the interviewer sees while the candidate answers
export function shapeLive(parsed, competencies) {
  const scores = {};
  for (const c of competencies) {
    const raw = parsed?.scores?.[c.id] ?? parsed?.scores?.[String(c.id)];
    const s = score(typeof raw === 'object' && raw ? raw.score : raw);
    const evidence = clean(typeof raw === 'object' && raw ? raw.evidence : '', 240);
    if (s || evidence) scores[c.id] = { score: s, evidence };
  }
  return {
    now: clean(parsed?.now, 300),
    strong_points: list(parsed?.strong_points, 4, 200),
    gaps: list(parsed?.gaps, 4, 200),
    follow_ups: list(parsed?.follow_ups, 3, 240),
    scores,
  };
}

// The report written when the interview ends
export function shapeReport(parsed, competencies) {
  const scores = {}, notes = {};
  for (const c of competencies) {
    const s = score(parsed?.scores?.[c.id] ?? parsed?.scores?.[String(c.id)]);
    if (s) scores[c.id] = s;
    const n = clean(parsed?.competency_notes?.[c.id] ?? parsed?.competency_notes?.[String(c.id)], 700);
    if (n) notes[c.id] = n;
  }
  const ids = new Set(competencies.map((c) => c.id));
  const answers = (Array.isArray(parsed?.answers) ? parsed.answers : []).map((a) => ({
    question: clean(a?.question, 400),
    summary: clean(a?.summary, 900),
    assessment: clean(a?.assessment, 400),
    competency_id: ids.has(Number(a?.competency_id)) ? Number(a.competency_id) : null,
  })).filter((a) => a.question && (a.summary || a.assessment)).slice(0, 40);
  return {
    summary: clean(parsed?.summary, 2500),
    scores, competency_notes: notes,
    strengths: list(parsed?.strengths, 8, 400),
    concerns: list(parsed?.concerns, 8, 400),
    answers,
    follow_up: list(parsed?.follow_up, 8, 300),
    recommendation: RECS.includes(parsed?.recommendation) ? parsed.recommendation : null,
    coverage: clean(parsed?.coverage, 500),
  };
}
