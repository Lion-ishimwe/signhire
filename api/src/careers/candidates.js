// An applicant becomes a candidate: a candidate account of the company (temporary
// password by email, same as any candidate), linked back to the applicant. Used by
// the "Create candidate account" button and automatically when an applicant enters
// a pipeline stage marked "creates a candidate account" (Assessment, Interview).
import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import { pool } from '../db.js';
import { audit } from '../audit.js';
import { sendMail, APP_URL, L } from '../mailer.js';
import { guideAttachments, guideMailNote } from '../guide.js';

async function nextCandidateNo(companyId) {
  const prefix = `C-${String(companyId).padStart(2, '0')}`;
  const [[row]] = await pool.query('SELECT MAX(CAST(SUBSTRING(candidate_no, ?) AS UNSIGNED)) AS mx FROM users WHERE company_id = ? AND candidate_no LIKE ?', [prefix.length + 1, companyId, `${prefix}%`]);
  return `${prefix}${String((row.mx || 0) + 1).padStart(4, '0')}`;
}

async function welcome(a, password, candidateNo) {
  const [[company]] = await pool.query('SELECT name FROM companies WHERE id = ?', [a.company_id]);
  try {
    await sendMail({
      companyId: a.company_id, to: a.email,
      subject: L(`${company?.name || 'Signhire'} — your candidate account`, `${company?.name || 'Signhire'} : votre compte candidat`),
      body: L(`Hello ${a.name},\n\nFollowing your application${a.job_title ? ` for ${a.job_title}` : ''}, ${company?.name || 'we'} created a candidate account for you so you can take the next steps of the process.\n\nLogin: ${APP_URL}/login\nEmail: ${a.email}\nTemporary password: ${password}\n\nYou will be asked to change this password on first login.\nYour candidate number is ${candidateNo}.${guideMailNote()}`,
        `Bonjour ${a.name},\n\nÀ la suite de votre candidature${a.job_title ? ` au poste ${a.job_title}` : ''}, ${company?.name ? `${company.name} a créé` : 'nous avons créé'} un compte candidat pour vous, afin que vous puissiez poursuivre les prochaines étapes du processus.\n\nConnexion : ${APP_URL}/login\nE-mail : ${a.email}\nMot de passe temporaire : ${password}\n\nVous devrez changer ce mot de passe lors de votre première connexion.\nVotre numéro de candidat est ${candidateNo}.${guideMailNote('fr')}`),
      attachments: guideAttachments(),
    });
  } catch { /* best effort */ }
}

// Returns { user_id, candidate_no?, linked, created, restored? }. A linked account that
// was deleted since does not count: the account is restored (fresh temporary password)
// or created again. Throws {status 409} when the email belongs to another organisation
// (the move itself still goes on).
export async function ensureCandidateAccount({ applicant: a, actor = null }) {
  if (a.candidate_user_id) {
    const [[u]] = await pool.query('SELECT id, deleted_at FROM users WHERE id = ?', [a.candidate_user_id]);
    if (u && !u.deleted_at) return { user_id: u.id, linked: false, created: false };
  }
  const [[existing]] = await pool.query('SELECT id, company_id, role, candidate_no, deleted_at FROM users WHERE email = ?', [a.email]);
  if (existing) {
    if (existing.company_id !== a.company_id) throw Object.assign(new Error('This email already belongs to an account outside your organisation'), { status: 409 });
    if (!existing.deleted_at) {
      await pool.query('UPDATE applicants SET candidate_user_id = ? WHERE id = ?', [existing.id, a.id]);
      return { user_id: existing.id, linked: true, created: false };
    }
    const password = crypto.randomBytes(9).toString('base64url');
    const candidateNo = existing.candidate_no || await nextCandidateNo(a.company_id);
    await pool.query(
      `UPDATE users SET deleted_at = NULL, deleted_by = NULL, deleted_by_name = NULL, deleted_by_role = NULL, is_active = 1,
              password_hash = ?, must_change_password = 1, role = 'candidate', candidate_no = ?, name = ?, phone = COALESCE(phone, ?) WHERE id = ?`,
      [await bcrypt.hash(password, 10), candidateNo, a.name, a.phone || null, existing.id]
    );
    await pool.query('UPDATE applicants SET candidate_user_id = ? WHERE id = ?', [existing.id, a.id]);
    await welcome(a, password, candidateNo);
    if (actor) audit(actor, 'user_restored', `Restored the deleted candidate account ${a.email} (applicant entered a stage that creates accounts)`);
    return { user_id: existing.id, candidate_no: candidateNo, linked: false, created: true, restored: true };
  }
  const password = crypto.randomBytes(9).toString('base64url');
  const candidateNo = await nextCandidateNo(a.company_id);
  const [r] = await pool.query(
    `INSERT INTO users (company_id, name, email, password_hash, role, must_change_password, profile_completed, candidate_no, phone, created_by)
     VALUES (?, ?, ?, ?, 'candidate', 1, 0, ?, ?, ?)`,
    [a.company_id, a.name, a.email, await bcrypt.hash(password, 10), candidateNo, a.phone || null, actor?.id || null]
  );
  await pool.query('UPDATE applicants SET candidate_user_id = ? WHERE id = ?', [r.insertId, a.id]);
  await welcome(a, password, candidateNo);
  if (actor) audit(actor, 'user_created', `Created candidate account for applicant ${a.email}`);
  return { user_id: r.insertId, candidate_no: candidateNo, linked: false, created: true };
}
