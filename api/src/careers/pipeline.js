// Recruitment pipeline: ordered stages per company (two of them terminal:
// one "hired", one "rejected"), each applicant sits in one stage, every move
// is kept in a history with who, when and a note (a drop reason when rejected).
import { pool } from '../db.js';
import { ensureCandidateAccount } from './candidates.js';
import { sendMail, L } from '../mailer.js';
import { fillTemplate } from './emailTemplates.js';

export const DEFAULT_STAGES = [
  { name: 'New', kind: 'open' }, { name: 'Screening', kind: 'open' }, { name: 'Shortlisted', kind: 'open' },
  { name: 'Assessment', kind: 'open', creates_account: 1, assigns: 'exam' }, { name: 'Psychometrics', kind: 'open', creates_account: 1, assigns: 'psychometric' }, { name: 'Interview', kind: 'open', creates_account: 1 }, { name: 'Client submission', kind: 'open' },
  { name: 'Offered', kind: 'open' }, { name: 'Hired', kind: 'hired' }, { name: 'Rejected', kind: 'rejected' },
];
export const KINDS = ['open', 'hired', 'rejected'];
// Key milestones an admin maps to one stage each (never the rejected stage)
export const KEY_FLAGS = ['key_guests', 'key_interview', 'key_offer'];

export async function listStages(companyId) {
  // creates_account NULL (never set by an admin) falls back to the default: on for Assessment and Interview
  const [rows] = await pool.query("SELECT id, name, kind, position, color, CAST(COALESCE(creates_account, kind = 'open' AND name IN ('Assessment', 'Psychometrics', 'Interview')) AS UNSIGNED) AS creates_account, IF(kind = 'open', assigns, NULL) AS assigns, COALESCE(key_guests, 0) AS key_guests, COALESCE(key_interview, 0) AS key_interview, COALESCE(key_offer, 0) AS key_offer, IF(kind = 'open', COALESCE(notify_drop, 0), 0) AS notify_drop, enter_template_id, IF(kind = 'open', drop_template_id, NULL) AS drop_template_id FROM pipeline_stages WHERE company_id = ? ORDER BY FIELD(kind, 'open', 'hired', 'rejected'), position, id", [companyId]);
  return rows;
}

// Organisations that had a pipeline before the Psychometrics stage existed get it once, right after
// Assessment, and their Assessment stage starts asking for an exam. An admin may remove or rename
// it afterwards: this never runs twice for an organisation.
async function addPsychStage(companyId, stages) {
  const [[c]] = await pool.query('SELECT psych_stage_seeded FROM companies WHERE id = ?', [companyId]);
  if (!c || c.psych_stage_seeded) return false;
  const [done] = await pool.query('UPDATE companies SET psych_stage_seeded = 1 WHERE id = ? AND psych_stage_seeded = 0', [companyId]);
  if (!done.affectedRows) return false; // another request got there first
  const exam = stages.find((s) => s.kind === 'open' && /^assessments?$/i.test(s.name));
  if (exam && !exam.assigns) await pool.query("UPDATE pipeline_stages SET assigns = 'exam' WHERE id = ?", [exam.id]);
  if (stages.some((s) => s.assigns === 'psychometric' || /psychometric/i.test(s.name)) || stages.length >= 15) return true;
  const after = exam || stages.filter((s) => s.kind === 'open' && s.creates_account)[0] || stages.filter((s) => s.kind === 'open').slice(-1)[0];
  if (!after) return true;
  await pool.query('UPDATE pipeline_stages SET position = position + 1 WHERE company_id = ? AND position > ?', [companyId, after.position]);
  await pool.query("INSERT INTO pipeline_stages (company_id, name, kind, position, creates_account, assigns) VALUES (?, 'Psychometrics', 'open', ?, 1, 'psychometric')", [companyId, after.position + 1]);
  return true;
}

// Seed the defaults once; give a stage to applicants that still have none
// (their old status decides where they land).
export async function ensureStages(companyId) {
  let stages = await listStages(companyId);
  if (!stages.length) {
    for (const [i, s] of DEFAULT_STAGES.entries()) await pool.query('INSERT INTO pipeline_stages (company_id, name, kind, position, creates_account, assigns) VALUES (?, ?, ?, ?, ?, ?)', [companyId, s.name, s.kind, i, s.creates_account ? 1 : 0, s.assigns || null]);
    await pool.query('UPDATE companies SET psych_stage_seeded = 1 WHERE id = ?', [companyId]);
    stages = await listStages(companyId);
  } else if (await addPsychStage(companyId, stages)) stages = await listStages(companyId);
  const first = stages.find((s) => s.kind === 'open') || stages[0];
  const hired = stages.find((s) => s.kind === 'hired');
  const rejected = stages.find((s) => s.kind === 'rejected');
  const shortlisted = stages.find((s) => /shortlist/i.test(s.name) && s.kind === 'open') || first;
  const map = [['hired', hired], ['rejected', rejected], ['shortlisted', shortlisted], ['new', first]];
  for (const [status, stage] of map) {
    if (stage) await pool.query('UPDATE applicants SET stage_id = ?, stage_changed_at = COALESCE(stage_changed_at, applied_at, NOW()) WHERE company_id = ? AND stage_id IS NULL AND status = ?', [stage.id, companyId, status]);
  }
  return stages;
}

// The legacy status column follows the stage kind, so older screens keep working
export const statusForStage = (stage, stages) => stage.kind === 'hired' ? 'hired' : stage.kind === 'rejected' ? 'rejected' : stage.id === (stages.find((s) => s.kind === 'open') || stages[0])?.id ? 'new' : 'shortlisted';

// Built-in drop reasons: always offered, cannot be edited. "Other" stays last
// (the dialog asks for details then). Custom reasons sit between the two.
export const DEFAULT_DROP_REASONS = ['Does not meet the requirements', 'Not enough experience', 'Salary expectations', 'Withdrew', 'Did not respond', 'No show', 'Position filled'];
export const OTHER_REASON = 'Other';
export async function listDropReasons(companyId) {
  const [custom] = await pool.query('SELECT id, label FROM drop_reasons WHERE company_id = ? ORDER BY position, id', [companyId]);
  return { defaults: DEFAULT_DROP_REASONS, custom, all: [...DEFAULT_DROP_REASONS, ...custom.map((r) => r.label), OTHER_REASON] };
}

export async function moveApplicant({ applicant, stageId, user, note = '', dropReason = '' }) {
  const stages = await ensureStages(applicant.company_id);
  const to = stages.find((s) => s.id === Number(stageId));
  if (!to) throw Object.assign(new Error('Unknown stage'), { status: 400 });
  const status = statusForStage(to, stages);
  const reason = to.kind === 'rejected' ? String(dropReason || '').trim().slice(0, 200) : null;
  await pool.query('UPDATE applicants SET stage_id = ?, stage_changed_at = NOW(), status = ?, drop_reason = ? WHERE id = ?', [to.id, status, reason, applicant.id]);
  if (applicant.stage_id !== to.id) {
    await pool.query('INSERT INTO applicant_stage_history (applicant_id, from_stage_id, to_stage_id, by_user_id, note) VALUES (?, ?, ?, ?, ?)',
      [applicant.id, applicant.stage_id || null, to.id, user?.id || null, String(note || reason || '').slice(0, 500) || null]);
  }
  const out = { stage: to, status };
  // Entering an Assessment / Interview stage: the candidate account exists from that moment
  // (exams and interviews need it). A refused account never blocks the move.
  if (to.creates_account) {
    try { out.account = await ensureCandidateAccount({ applicant, actor: user }); }
    catch (e) { out.account_warning = e.message; }
  }
  return out;
}

// Tell the applicant that their application moved (only when the organisation switched it on:
// Settings -> Notifications). The wording follows the kind of stage; a drop reason is never sent.
export async function stageChangeEnabled(companyId) {
  const [[c]] = await pool.query('SELECT notify_stage_change FROM companies WHERE id = ?', [companyId]);
  return !!c?.notify_stage_change;
}
// force: send it even when the organisation's general switch is off (a stage set to tell candidates dropped from it)
// template: the organisation's own email for this move ({ subject, body }); it is sent as written, whatever the general switch
export async function notifyStageChange(applicant, stage, { force = false, template = null } = {}) {
  if (!applicant?.email || !applicant.job_id || (!force && !template && !(await stageChangeEnabled(applicant.company_id)))) return false;
  const [[c]] = await pool.query('SELECT name FROM companies WHERE id = ?', [applicant.company_id]);
  const org = c?.name || 'Signhire';
  if (template) {
    const vars = { candidate_name: applicant.name || '', job_position_name: applicant.job_title || 'the position you applied for', company_name: org, stage_name: stage.name };
    await sendMail({ companyId: applicant.company_id, to: applicant.email, subject: fillTemplate(template.subject, vars), body: fillTemplate(template.body, vars) });
    return true;
  }
  const job = applicant.job_title ? `the position "${applicant.job_title}"` : 'the position you applied for';
  const text = stage.kind === 'hired'
    ? ['good news about your application', `We are pleased to tell you that you have been selected for ${job}. We will contact you shortly about the next steps.`]
    : stage.kind === 'rejected'
      ? ['an update on your application', `Thank you for your interest in ${job} and for the time you gave to your application. After careful consideration, we will not be taking it further this time. We wish you every success.`]
      : ['your application has moved forward', `Your application for ${job} has moved to a new step: ${stage.name}. We will contact you if anything is needed from you.`];
  const jobFr = applicant.job_title ? `le poste « ${applicant.job_title} »` : 'le poste auquel vous avez postulé';
  const textFr = stage.kind === 'hired'
    ? ['bonne nouvelle concernant votre candidature', `Nous avons le plaisir de vous annoncer que vous avez été retenu(e) pour ${jobFr}. Nous vous contacterons prochainement au sujet des prochaines étapes.`]
    : stage.kind === 'rejected'
      ? ['des nouvelles de votre candidature', `Nous vous remercions de votre intérêt pour ${jobFr} et du temps que vous avez consacré à votre candidature. Après un examen attentif, nous ne donnerons pas suite à celle-ci cette fois. Nous vous souhaitons beaucoup de succès.`]
      : ['votre candidature a avancé', `Votre candidature pour ${jobFr} est passée à une nouvelle étape : ${stage.name}. Nous vous contacterons si nous avons besoin de quoi que ce soit de votre part.`];
  await sendMail({ companyId: applicant.company_id, to: applicant.email,
    subject: L(`${org}: ${text[0]}`, `${org} : ${textFr[0]}`),
    body: L(`Hello ${applicant.name},\n\n${text[1]}\n\n${org}`, `Bonjour ${applicant.name},\n\n${textFr[1]}\n\n${org}`) });
  return true;
}

// Old status values (new / shortlisted / rejected / hired) map onto stages
export async function stageForStatus(companyId, status) {
  const stages = await ensureStages(companyId);
  if (status === 'hired') return stages.find((s) => s.kind === 'hired');
  if (status === 'rejected') return stages.find((s) => s.kind === 'rejected');
  if (status === 'shortlisted') return stages.find((s) => /shortlist/i.test(s.name) && s.kind === 'open') || stages.find((s) => s.kind === 'open');
  return stages.find((s) => s.kind === 'open') || stages[0];
}

export async function historyOf(applicantId) {
  const [rows] = await pool.query(
    `SELECT h.id, h.from_stage_id, f.name AS from_name, h.to_stage_id, t.name AS to_name, t.kind AS to_kind, h.note, h.created_at, u.name AS by_name
     FROM applicant_stage_history h LEFT JOIN pipeline_stages f ON f.id = h.from_stage_id LEFT JOIN pipeline_stages t ON t.id = h.to_stage_id LEFT JOIN users u ON u.id = h.by_user_id
     WHERE h.applicant_id = ? ORDER BY h.created_at DESC, h.id DESC`, [applicantId]
  );
  return rows;
}
