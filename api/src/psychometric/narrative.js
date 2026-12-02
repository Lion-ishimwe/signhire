// Talent Insights AI narrative and the notifications sent after a submission.
import { pool } from '../db.js';
import { sendMail, APP_URL, L } from '../mailer.js';
import { complete } from '../ai.js';
import { noDash, NO_DASH_RULE } from '../routes/aiRoutes.js';
import { band } from './scoring.js';
import { loadActiveNorm, applyNorm } from './norms.js';

// Write the interpretive report from the SCORES only (never the raw answers),
// so the AI explains the profile rather than re-scoring it.
export async function writeNarrative(inviteId) {
  const [[ctx]] = await pool.query(
    `SELECT v.id, v.test_id, v.norm_group_id, t.title, u.company_id, u.name AS candidate_name, r.scores
     FROM psychometric_invites v
     JOIN psychometric_tests t ON t.id = v.test_id
     JOIN users u ON u.id = v.candidate_id
     JOIN psychometric_results r ON r.invite_id = v.id
     WHERE v.id = ?`, [inviteId]
  );
  if (!ctx) return;
  const scores = typeof ctx.scores === 'string' ? JSON.parse(ctx.scores) : ctx.scores;
  const [dims] = await pool.query(
    'SELECT id, name, description, cluster FROM psychometric_dimensions WHERE test_id = ? ORDER BY position, id', [ctx.test_id]
  );
  const normed = applyNorm(await loadActiveNorm(ctx.test_id, ctx.norm_group_id), scores);
  const profile = dims.map((d) => {
    const s = scores[d.id] || {};
    const nm = normed?.[d.id];
    const level = nm ? `${nm.band} (percentile ${nm.percentile} in the reference group, sten ${nm.sten})` : band(s.score10);
    return `- ${d.name} (id ${d.id})${d.cluster ? ` [${d.cluster}]` : ''}: ${s.score10 ?? 'n/a'}/10, ${level}${d.description ? `. Trait meaning: ${d.description}` : ''}`;
  }).join('\n');

  const system = `You are an occupational psychologist writing a personality assessment report for a recruiter.
You receive the participant's scores per dimension on a 1 to 10 scale (below 3.5 low, 3.5 to 7.4 moderate, 7.5 and above high). When a percentile in a reference group is given, interpret the level relative to that group rather than the raw scale. Interpret what each score suggests about how the person tends to think and behave at work. Be balanced: every level has strengths and points of attention. Never diagnose, never judge, never mention the numbers themselves in the text.
Write in clear, professional plain English with no markdown, no headings, no bullet symbols. ${NO_DASH_RULE}
Respond ONLY with a JSON object of this exact shape:
{"overall": "<general profile: four to six sentences describing how this person tends to operate at work, their likely strengths and points of attention>", "dimensions": [{"id": <dimension id>, "text": "<two to four sentences for that dimension>"}]}`;
  const user = `Assessment: ${ctx.title}\nParticipant first name: ${(ctx.candidate_name || 'The participant').split(' ')[0]}\n\nScores:\n${profile}`;

  const msg = await complete({ purpose: 'draft', system, messages: [{ role: 'user', content: user }], maxTokens: 4000, meta: { feature: 'talent_report', company_id: ctx.company_id } });
  const text = msg.text;
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end === -1) throw new Error('AI report was not valid JSON');
  const parsed = JSON.parse(text.slice(start, end + 1));
  const narrative = {
    overall: noDash(String(parsed.overall || '').trim()),
    dimensions: Object.fromEntries(
      (Array.isArray(parsed.dimensions) ? parsed.dimensions : [])
        .filter((d) => d && dims.some((x) => x.id === Number(d.id)))
        .map((d) => [Number(d.id), noDash(String(d.text || '').trim())])
    ),
  };
  await pool.query(
    "UPDATE psychometric_results SET narrative = ?, narrative_status = 'ready', model = ? WHERE invite_id = ?",
    [JSON.stringify(narrative), msg.model, inviteId]
  );
}

// Tell the inviter (email + bell) and every admin of the company (bell).
export async function notifySubmission(inviteId) {
  const [[v]] = await pool.query(
    `SELECT v.id, v.invited_by, t.title, u.company_id, u.name AS candidate_name, u.email AS candidate_email
     FROM psychometric_invites v JOIN psychometric_tests t ON t.id = v.test_id JOIN users u ON u.id = v.candidate_id
     WHERE v.id = ?`, [inviteId]
  );
  if (!v) return;
  const [admins] = await pool.query(
    "SELECT id, email, language FROM users WHERE company_id = ? AND role = 'admin' AND is_active = 1 AND deleted_at IS NULL", [v.company_id]
  );
  const [[inviter]] = v.invited_by
    ? await pool.query('SELECT id, email, language FROM users WHERE id = ? AND deleted_at IS NULL', [v.invited_by]) : [[null]];
  const targets = new Map(admins.map((a) => [a.id, a]));
  if (inviter) targets.set(inviter.id, inviter);
  const who = v.candidate_name || v.candidate_email;
  const subject = `Assessment submitted: ${who}`;
  const body = `${who} has completed "${v.title}". The report is ready to view.`;
  const subjectFr = `Évaluation soumise : ${who}`;
  const bodyFr = `${who} a terminé « ${v.title} ». Le rapport est prêt à être consulté.`;
  const link = `/psychometric/report/${v.id}`;
  for (const u of targets.values()) {
    await pool.query('INSERT INTO notices (user_id, subject, body, link) VALUES (?, ?, ?, ?)', [u.id, u.language === 'fr' ? subjectFr : subject, u.language === 'fr' ? bodyFr : body, link]);
  }
  if (inviter) {
    await sendMail({
      companyId: v.company_id, to: inviter.email, subject: L(subject, subjectFr),
      body: L(`${body}\n\nOpen the report: ${APP_URL}${link}`, `${bodyFr}\n\nOuvrir le rapport : ${APP_URL}${link}`),
    });
  }
}
