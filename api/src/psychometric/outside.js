// Sending an assessment to someone who is not in the system yet. The organisation
// gives a name and an email; the person gets a candidate account of that
// organisation (the same kind every candidate has) and finds the assessment in it.
//
// For a paid assessment nothing is sent to the person until the platform owner
// approved the request: the account is made quietly, and the welcome email with
// the temporary password goes out with the approval. A request that is declined
// or withdrawn takes the unused account away again.
import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import { pool } from '../db.js';
import { audit } from '../audit.js';
import { sendMail, APP_URL, L } from '../mailer.js';

export const MAX_OUTSIDE = 50;
const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

// [{ name, email }] as typed: trimmed, one line per email, checked
export function cleanPeople(list) {
  if (list == null) return [];
  if (!Array.isArray(list)) throw fail('The people to send to must be a list');
  if (list.length > MAX_OUTSIDE) throw fail(`Add at most ${MAX_OUTSIDE} people at a time`);
  const out = new Map();
  for (const p of list) {
    const name = String(p?.name || '').trim().slice(0, 190), email = String(p?.email || '').trim().toLowerCase().slice(0, 190);
    if (!name) throw fail('Give the name of each person');
    if (!EMAIL.test(email)) throw fail(`"${email || name}" is not a valid email address`);
    if (!out.has(email)) out.set(email, { name, email });
  }
  return [...out.values()];
}

async function nextCandidateNo(companyId) {
  const prefix = `C-${String(companyId).padStart(2, '0')}`;
  const [[row]] = await pool.query('SELECT MAX(CAST(SUBSTRING(candidate_no, ?) AS UNSIGNED)) AS mx FROM users WHERE company_id = ? AND candidate_no LIKE ?', [prefix.length + 1, companyId, `${prefix}%`]);
  return `${prefix}${String((row.mx || 0) + 1).padStart(4, '0')}`;
}

// The welcome email: sets a fresh temporary password and sends it
export async function welcomeTaker(userId, companyId) {
  const [[u]] = await pool.query('SELECT id, name, email FROM users WHERE id = ? AND deleted_at IS NULL', [userId]);
  if (!u) return;
  const [[company]] = await pool.query('SELECT name FROM companies WHERE id = ?', [companyId]);
  const org = company?.name || 'Signhire';
  const password = crypto.randomBytes(9).toString('base64url');
  await pool.query('UPDATE users SET password_hash = ?, must_change_password = 1 WHERE id = ?', [await bcrypt.hash(password, 10), u.id]);
  await sendMail({
    companyId, to: u.email,
    subject: L(`${org} — your account to take an assessment`, `${org} : votre compte pour passer une évaluation`),
    body: L(
      `Hello ${u.name},\n\n${org} invites you to complete an assessment on Signhire and created an account for you.\n\nLogin: ${APP_URL}/login\nEmail: ${u.email}\nTemporary password: ${password}\n\nYou will be asked to change this password the first time you sign in. A second email tells you which assessment to take.`,
      `Bonjour ${u.name},\n\n${org} vous invite à passer une évaluation sur Signhire et a créé un compte pour vous.\n\nConnexion : ${APP_URL}/login\nE-mail : ${u.email}\nMot de passe temporaire : ${password}\n\nVous devrez changer ce mot de passe lors de votre première connexion. Un second e-mail vous indique quelle évaluation passer.`),
    buttons: [{ label: L('Sign in', 'Se connecter'), url: `${APP_URL}/login`, kind: 'primary' }],
  }).catch((e) => console.error('taker welcome email failed:', e.message));
}

// Make sure each person has a candidate account of this organisation.
// Returns { users: [{ id, name, email, created }], problems: [text] }.
//   welcomeNow: send the temporary password at once (a free assessment); otherwise the caller does it later.
export async function ensureTakers({ companyId, people, actor = null, welcomeNow = false }) {
  const users = [], problems = [];
  for (const p of people) {
    const [[u]] = await pool.query('SELECT id, name, company_id, role, deleted_at, is_active FROM users WHERE email = ?', [p.email]);
    if (u && u.company_id === companyId && u.role === 'candidate' && !u.deleted_at) {
      if (!u.is_active) { problems.push(`${p.email}: this account is switched off`); continue; }
      users.push({ id: u.id, name: u.name || p.name, email: p.email, created: false });
      continue;
    }
    if (u && u.company_id !== companyId) { problems.push(`${p.email}: this email already belongs to an account outside your organisation`); continue; }
    if (u && u.role !== 'candidate') { problems.push(`${p.email}: this is a member of staff, not a candidate`); continue; }
    const hash = await bcrypt.hash(crypto.randomBytes(18).toString('base64url'), 10); // nobody knows it: the welcome email sets the real one
    let id;
    if (u) { // a candidate account of this organisation that was deleted: it comes back
      await pool.query("UPDATE users SET deleted_at = NULL, deleted_by = NULL, deleted_by_name = NULL, deleted_by_role = NULL, is_active = 1, password_hash = ?, must_change_password = 1, name = ? WHERE id = ?", [hash, p.name, u.id]);
      id = u.id;
    } else {
      const [r] = await pool.query(
        "INSERT INTO users (company_id, name, email, password_hash, role, must_change_password, profile_completed, candidate_no, created_by) VALUES (?, ?, ?, ?, 'candidate', 1, 0, ?, ?)",
        [companyId, p.name, p.email, hash, await nextCandidateNo(companyId), actor?.id || null]);
      id = r.insertId;
    }
    if (actor) audit(actor, 'user_created', `Created candidate account ${p.email} to send an assessment`);
    if (welcomeNow) await welcomeTaker(id, companyId);
    users.push({ id, name: p.name, email: p.email, created: true });
  }
  return { users, problems };
}

// Accounts made for a request that was declined or withdrawn, and never used: taken away again
export async function dropUnusedTakers(userIds) {
  if (!userIds.length) return 0;
  const [r] = await pool.query(
    `DELETE u FROM users u
     WHERE u.id IN (?) AND u.role = 'candidate' AND u.must_change_password = 1
       AND NOT EXISTS (SELECT 1 FROM psychometric_invites v WHERE v.candidate_id = u.id)
       AND NOT EXISTS (SELECT 1 FROM assignments a WHERE a.candidate_id = u.id)
       AND NOT EXISTS (SELECT 1 FROM applicants ap WHERE ap.candidate_user_id = u.id)
       AND NOT EXISTS (SELECT 1 FROM psychometric_request_takers k JOIN psychometric_requests q ON q.id = k.request_id WHERE k.candidate_id = u.id AND q.status = 'pending')`, [userIds]);
  return r.affectedRows;
}
