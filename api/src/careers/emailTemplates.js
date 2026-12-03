// Email templates of an organisation (Settings -> Career -> Email templates).
// A pipeline stage can pick one for candidates who enter it, and one for
// candidates who are dropped from it. The text is the organisation's own; the
// words in double braces are filled in for each candidate when it is sent.
import { pool } from '../db.js';

export const PLACEHOLDERS = [
  ['candidate_name', 'The candidate\'s name'],
  ['job_position_name', 'The position they applied for'],
  ['company_name', 'Your organisation\'s name'],
  ['stage_name', 'The stage they are in now'],
];
const KNOWN = new Set(PLACEHOLDERS.map(([k]) => k));

// {{candidate_name}} and friends; an unknown word in braces is left as written
export const fillTemplate = (text, vars) => String(text || '').replace(/\{\{\s*([a-z_]+)\s*\}\}/gi, (all, key) => (KNOWN.has(key.toLowerCase()) ? String(vars[key.toLowerCase()] ?? '') : all));

// A few ready-made templates, given once to each organisation. They are ordinary templates: edit or delete them.
const STARTERS = [
  { name: 'Candidate rejection', subject: 'Your application for {{job_position_name}}',
    body: 'Dear {{candidate_name}},\n\nThank you for your interest in the position of {{job_position_name}} at {{company_name}} and for the time you gave to your application.\n\nAfter careful consideration, we will not be taking your application further this time. This was not an easy decision, and we encourage you to apply again when a position matches your profile.\n\nWe wish you every success.\n\n{{company_name}}' },
  { name: 'Preselected', subject: 'Next steps in your application for {{job_position_name}}',
    body: 'Dear {{candidate_name}},\n\nGood news: your application for {{job_position_name}} has been preselected.\n\nWe will contact you shortly with the next step. Please keep an eye on your inbox.\n\n{{company_name}}' },
  { name: 'Assessment', subject: 'Next step: assessment for {{job_position_name}}',
    body: 'Dear {{candidate_name}},\n\nYour application for {{job_position_name}} has moved to the assessment step.\n\nYou will receive a separate email with your sign-in details and the assessment to complete. Please complete it by the date given.\n\n{{company_name}}' },
  { name: 'Invitation to interview', subject: '{{job_position_name}}: invitation to interview',
    body: 'Dear {{candidate_name}},\n\nWe were pleased with your application for {{job_position_name}} and would like to invite you to an interview.\n\nYou will receive the details of the interview in a separate email.\n\n{{company_name}}' },
  { name: 'Keeping candidates warm', subject: 'Your application for {{job_position_name}}',
    body: 'Dear {{candidate_name}},\n\nThank you for your patience. Your application for {{job_position_name}} is still being considered and we will come back to you as soon as a decision is made.\n\n{{company_name}}' },
];

export async function listTemplates(companyId) {
  const [[c]] = await pool.query('SELECT email_templates_seeded FROM companies WHERE id = ?', [companyId]);
  if (c && !c.email_templates_seeded) {
    // the flag is taken first, so two requests arriving together cannot both write the starters
    const [took] = await pool.query('UPDATE companies SET email_templates_seeded = 1 WHERE id = ? AND email_templates_seeded = 0', [companyId]);
    if (took.affectedRows) await pool.query('INSERT INTO email_templates (company_id, name, subject, body) VALUES ?', [STARTERS.map((t) => [companyId, t.name, t.subject, t.body])]);
  }
  const [rows] = await pool.query(
    `SELECT t.id, t.name, t.subject, t.body, t.created_by_name, t.created_at, t.updated_at,
            (SELECT COUNT(*) FROM pipeline_stages s WHERE s.company_id = t.company_id AND (s.enter_template_id = t.id OR s.drop_template_id = t.id)) AS used
     FROM email_templates t WHERE t.company_id = ? ORDER BY t.name, t.id`, [companyId]);
  return rows;
}
export async function templateOf(companyId, id) {
  if (!id) return null;
  const [[t]] = await pool.query('SELECT id, name, subject, body FROM email_templates WHERE id = ? AND company_id = ?', [id, companyId]);
  return t || null;
}
