// Careers → AI screening of an application: how well the CV (plus the form
// answers and cover letter) matches the position's description, as a 0..100
// percentage, with the basics read from the CV (experience, education,
// skills...) and the main strengths and gaps. It is a PROPOSAL for the
// recruiter, never a decision: nothing moves in the pipeline because of it.
// Runs in the background after each application and on demand ("Re-evaluate").
import { pool } from '../db.js';
import { complete, configured, budgetExceeded, AIError, BUDGET_MESSAGE } from '../ai.js';
import { noDash, NO_DASH_RULE } from '../assistant/text.js';

const parse = (s, fallback) => { if (!s) return fallback; try { return JSON.parse(s); } catch { return fallback; } };
const clean = (v, max) => (v == null ? null : noDash(String(v).trim().slice(0, max)) || null);
const list = (v, n, max) => (Array.isArray(v) ? v.map((x) => clean(x, max)).filter(Boolean).slice(0, n) : []);

export async function companyAi(companyId) {
  const [[c]] = await pool.query('SELECT ai_enabled FROM companies WHERE id = ?', [companyId]);
  return !!c?.ai_enabled;
}

// null when a review can run now, otherwise {status, error} to report
export async function screeningGate(companyId) {
  if (!configured()) return { status: 503, error: 'AI is not configured on this server' };
  if (!(await companyAi(companyId))) return { status: 403, error: 'AI is not enabled for your organization' };
  if (await budgetExceeded()) return { status: 503, error: BUDGET_MESSAGE };
  return null;
}

// The stored review, as sent to the web app
export function reviewOf(row) {
  const r = parse(row.ai_review, null);
  return r && typeof r === 'object' ? r : null;
}

export async function screenApplicant(applicantId, { userId = null } = {}) {
  const [[a]] = await pool.query(
    `SELECT a.*, j.title AS job_title, j.department, j.location AS job_location, j.employment_type, j.description AS job_description
     FROM applicants a LEFT JOIN jobs j ON j.id = a.job_id WHERE a.id = ?`, [applicantId]);
  if (!a) throw new AIError(404, 'Applicant not found');
  const cv = String(a.cv_text || '').trim().slice(0, 60_000);
  if (!cv) {
    await pool.query("UPDATE applicants SET ai_status = 'failed', ai_review = ? WHERE id = ?", [JSON.stringify({ error: 'The CV text could not be read (scanned or image-only file)' }), a.id]);
    throw new AIError(422, 'The CV text could not be read, so it cannot be evaluated. Open the file to review it yourself.');
  }
  const answers = parse(a.answers, {});
  const answerLines = Object.entries(answers).filter(([, v]) => v != null && String(v).trim()).map(([k, v]) => `${k.replace(/_/g, ' ')}: ${String(v).slice(0, 500)}`).join('\n');
  const hasJob = !!a.job_id && !!(a.job_description || a.job_title);

  const system = `You are an impartial recruitment screening assistant. You read a candidate's CV and compare it with a job description.
You are NOT the decision maker: a recruiter reads your assessment and decides. Be factual, evidence-based and concise. Only use what the documents say; never guess.
Never infer or mention age, gender, ethnicity, religion, nationality, marital status, disability or any other protected characteristic, and never let such factors affect the score.
${hasJob ? `Score the match between the CV and the position from 0 to 100 (a percentage): 70 to 100 means the candidate clearly meets the requirements, 50 to 69 a partial match, below 50 a weak match. Weigh must-have requirements, relevant experience and skills most; ignore formatting and writing style.` : 'There is no job description (talent pool): set "score" to null and only describe the candidate.'}
${NO_DASH_RULE}
Respond ONLY with JSON:
{"score": <0-100 or null>, "summary": "<2 to 3 sentences on the fit>", "basics": {"headline": "<one line: current or latest role and field>", "years_experience": <number or null>, "current_role": "<title or null>", "current_company": "<name or null>", "education": "<highest qualification, field, institution, or null>", "location": "<city, country from the CV or null>", "languages": ["<language>"], "skills": ["<up to 12 key skills or tools>"]}, "strengths": ["<up to 4, each one sentence, with the evidence>"], "gaps": ["<up to 4 requirements not shown in the CV, each one sentence>"]}`;
  const user = [
    hasJob ? `POSITION\nTitle: ${a.job_title}${a.department ? ` (${a.department})` : ''}${a.job_location ? `\nLocation: ${a.job_location}` : ''}${a.employment_type ? `\nType: ${a.employment_type}` : ''}\n\nJob description:\n${String(a.job_description || '').slice(0, 20_000) || '(no description written; judge against the title)'}` : 'TALENT POOL (no specific position)',
    `CANDIDATE\nName: ${a.name}${answerLines ? `\n\nApplication form answers:\n${answerLines}` : ''}${a.cover_note ? `\n\nCover letter:\n${String(a.cover_note).slice(0, 6000)}` : ''}\n\nCV text:\n${cv}`,
  ].join('\n\n');

  const r = await complete({ purpose: 'mark', system, messages: [{ role: 'user', content: user }], maxTokens: 2500, meta: { feature: 'cv_screen', company_id: a.company_id, user_id: userId } });
  const text = r.text || '';
  let p;
  try { p = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)); }
  catch { await pool.query("UPDATE applicants SET ai_status = 'failed' WHERE id = ?", [a.id]); throw new AIError(502, 'AI returned an unreadable review, try again'); }
  const score = hasJob && Number.isFinite(Number(p?.score)) ? Math.max(0, Math.min(100, Math.round(Number(p.score)))) : null;
  const b = p?.basics && typeof p.basics === 'object' ? p.basics : {};
  const years = Number.isFinite(Number(b.years_experience)) ? Math.max(0, Math.min(60, Math.round(Number(b.years_experience)))) : null;
  const review = {
    summary: clean(p?.summary, 1200),
    basics: { headline: clean(b.headline, 160), years_experience: years, current_role: clean(b.current_role, 120), current_company: clean(b.current_company, 120), education: clean(b.education, 200), location: clean(b.location, 120), languages: list(b.languages, 8, 40), skills: list(b.skills, 12, 60) },
    strengths: list(p?.strengths, 4, 300),
    gaps: list(p?.gaps, 4, 300),
    model: r.model || null,
    job_id: a.job_id || null,
  };
  await pool.query("UPDATE applicants SET ai_score = ?, ai_review = ?, ai_status = 'done', ai_scored_at = NOW() WHERE id = ?", [score, JSON.stringify(review), a.id]);
  return { score, review };
}

// After an application: never throws, never blocks the response
export function screenInBackground(applicantId, companyId) {
  setImmediate(async () => {
    try {
      if (await screeningGate(companyId)) return;
      await pool.query("UPDATE applicants SET ai_status = 'pending' WHERE id = ?", [applicantId]);
      await screenApplicant(applicantId);
    } catch (e) {
      await pool.query("UPDATE applicants SET ai_status = 'failed' WHERE id = ? AND ai_status = 'pending'", [applicantId]).catch(() => {});
      if (!(e instanceof AIError)) console.error('CV screening failed:', e.message);
    }
  });
}
