import { Router } from 'express';
import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import { pool } from '../db.js';
import { notifyStaff } from '../notify.js';
import { audit } from '../audit.js';
import { requireAuth, requireRole, companyOf, ASSESSOR_PERMS, ASSESSOR_OFF_BY_DEFAULT, GUEST_PERMS, normalizePerms, permsFor } from '../auth.js';
import { sendMail, APP_URL, L } from '../mailer.js';
// Role names as written in the French notices
const ROLE_FR = { superadmin: 'superadministrateur', admin: 'administrateur', assessor: 'évaluateur', guest: 'invité', candidate: 'candidat' };
const roleFr = (r) => ROLE_FR[r] || r;
import { guideAttachments, guideMailNote } from '../guide.js';

const router = Router();
router.use(requireAuth, requireRole('superadmin', 'admin', 'assessor'));

function tempPassword() {
  return crypto.randomBytes(9).toString('base64url'); // ~12 chars
}

// Next candidate number based on the highest existing one for the company —
// robust against role changes and gaps (a count would collide).
async function nextCandidateNo(companyId) {
  const prefix = `C-${String(companyId).padStart(2, '0')}`;
  const [[row]] = await pool.query(
    `SELECT MAX(CAST(SUBSTRING(candidate_no, ?) AS UNSIGNED)) AS mx
     FROM users WHERE company_id = ? AND candidate_no LIKE ?`,
    [prefix.length + 1, companyId, `${prefix}%`]
  );
  return `${prefix}${String((row.mx || 0) + 1).padStart(4, '0')}`;
}

router.get('/', async (req, res) => {
  const companyId = companyOf(req);
  const [rows] = await pool.query(
    `SELECT id, name, email, role, is_active, twofa_enabled, profile_completed,
            candidate_no, gender, age, phone, restrict_exams, guest_expires_at,
            guest_view_answers, guest_view_report, permissions, created_at
     FROM users WHERE company_id = ? AND deleted_at IS NULL ORDER BY role, id`,
    [companyId]
  );
  res.json(rows.map((u) => ({
    ...u,
    permissions: (u.role === 'assessor' || u.role === 'guest') ? permsFor(u) : null,
  })));
});

// Create user. Admin/superadmin: any role. Assessor: candidates and guests only.
router.post('/', async (req, res) => {
  const companyId = companyOf(req);
  const { name = '', email, role, guest_hours, guest_view_answers, guest_view_report, guest_exam_ids } = req.body || {};
  if (!email || !role) return res.status(400).json({ error: 'email and role required' });
  const allowed = req.user.role === 'assessor' ? ['candidate', 'guest'] : ['admin', 'assessor', 'candidate', 'guest'];
  if (!allowed.includes(role)) return res.status(403).json({ error: `You cannot create ${role} accounts` });
  if (role === 'guest' && req.user.role === 'assessor') {
    const [[me]] = await pool.query('SELECT permissions FROM users WHERE id = ?', [req.user.id]);
    if (normalizePerms(me?.permissions).manage_guests === false) {
      return res.status(403).json({ error: 'You do not have permission to manage guest accounts' });
    }
  }

  const password = tempPassword();
  const candidateNo = role === 'candidate' ? await nextCandidateNo(companyId) : null;
  try {
    const [r] = await pool.query(
      `INSERT INTO users (company_id, name, email, password_hash, role, must_change_password,
         profile_completed, candidate_no, guest_expires_at, guest_view_answers, guest_view_report, created_by)
       VALUES (?, ?, ?, ?, ?, 1, ?, ?, ${role === 'guest' ? 'DATE_ADD(NOW(), INTERVAL ? HOUR)' : '?'}, ?, ?, ?)`,
      [companyId, name, email, await bcrypt.hash(password, 10), role,
       role === 'candidate' ? 0 : 1, candidateNo,
       role === 'guest' ? (Number(guest_hours) || 72) : null,
       guest_view_answers ? 1 : 0, guest_view_report ? 1 : 0, req.user.id]
    );
    if (role === 'guest' && Array.isArray(guest_exam_ids)) {
      for (const eid of guest_exam_ids) {
        await pool.query('INSERT IGNORE INTO guest_exams (guest_id, exam_id) VALUES (?, ?)', [r.insertId, eid]);
      }
    }
    const [[company]] = await pool.query('SELECT name FROM companies WHERE id = ?', [companyId]);
    await sendMail({
      companyId,
      to: email,
      subject: L(`${company?.name || 'Signhire'} — your account`, `${company?.name || 'Signhire'} : votre compte`),
      body: L(`Hello ${name || ''},\n\nAn account has been created for you on ${company?.name || 'Signhire'}.\n\nLogin: ${APP_URL}/login\nEmail: ${email}\nTemporary password: ${password}\n\nYou will be asked to change this password on first login.${candidateNo ? `\nYour candidate number is ${candidateNo}.` : ''}${role === 'candidate' ? guideMailNote() : ''}`,
        `Bonjour ${name || ''},\n\nUn compte a été créé pour vous sur ${company?.name || 'Signhire'}.\n\nConnexion : ${APP_URL}/login\nE-mail : ${email}\nMot de passe temporaire : ${password}\n\nVous devrez changer ce mot de passe lors de votre première connexion.${candidateNo ? `\nVotre numéro de candidat est ${candidateNo}.` : ''}${role === 'candidate' ? guideMailNote('fr') : ''}`),
      attachments: role === 'candidate' ? guideAttachments() : [],
    });
    audit(req.user, 'user_created', `Created ${role} account for ${email}`);
    if (role !== 'candidate' && companyId) notifyStaff(companyId, 'user_changed', { subject: L(`New ${role} account: ${name || email}`, `Nouveau compte ${roleFr(role)} : ${name || email}`), body: L(`${req.user.name || req.user.email} created a ${role} account for ${email}.`, `${req.user.name || req.user.email} a créé un compte ${roleFr(role)} pour ${email}.`), link: '/settings?tab=users' }, { adminsOnly: true, exceptUserId: req.user.id }).catch(() => {});
    res.status(201).json({ id: r.insertId, candidate_no: candidateNo, temp_password: password });
  } catch (e) {
    if (e.code === 'ER_DUP_ENTRY') {
      const [[dead]] = await pool.query('SELECT deleted_at FROM users WHERE email = ?', [email]);
      return res.status(409).json({
        error: dead?.deleted_at
          ? 'This email belongs to a deleted account — a superadmin can restore it'
          : 'Email already exists',
      });
    }
    throw e;
  }
});

// Admin-only account controls
async function loadTarget(req, res) {
  const [[u]] = await pool.query('SELECT * FROM users WHERE id = ?', [req.params.id]);
  if (!u || u.deleted_at) { res.status(404).json({ error: 'User not found' }); return null; }
  if (req.user.role !== 'superadmin' && u.company_id !== req.user.company_id) {
    res.status(403).json({ error: 'Forbidden' }); return null;
  }
  return u;
}

// Refuse to remove the last active superadmin — prevents locking the platform
// out of its own top-level administration.
async function blocksLastSuperadmin(u) {
  if (u.role !== 'superadmin') return false;
  const [[{ n }]] = await pool.query(
    "SELECT COUNT(*) AS n FROM users WHERE role = 'superadmin' AND is_active = 1 AND id <> ?", [u.id]
  );
  return n === 0;
}

router.post('/:id/activate', requireRole('superadmin', 'admin'), async (req, res) => {
  const u = await loadTarget(req, res); if (!u) return;
  await pool.query('UPDATE users SET is_active = 1 WHERE id = ?', [u.id]);
  audit(req.user, 'user_activated', `Activated ${u.email}`);
  res.json({ ok: true });
});

router.post('/:id/disable', requireRole('superadmin', 'admin'), async (req, res) => {
  const u = await loadTarget(req, res); if (!u) return;
  if (u.id === req.user.id) return res.status(400).json({ error: 'Cannot disable yourself' });
  if (await blocksLastSuperadmin(u)) return res.status(400).json({ error: 'Cannot disable the last active superadmin' });
  await pool.query('UPDATE users SET is_active = 0 WHERE id = ?', [u.id]);
  audit(req.user, 'user_disabled', `Disabled ${u.email}`);
  res.json({ ok: true });
});

router.post('/:id/reset-password', requireRole('superadmin', 'admin'), async (req, res) => {
  const u = await loadTarget(req, res); if (!u) return;
  const password = tempPassword();
  await pool.query('UPDATE users SET password_hash = ?, must_change_password = 1 WHERE id = ?',
    [await bcrypt.hash(password, 10), u.id]);
  await sendMail({
    companyId: u.company_id, to: u.email,
    subject: L('Signhire — password reset by administrator', 'Signhire : mot de passe réinitialisé par un administrateur'),
    body: L(`Hello ${u.name || ''},\n\nYour password was reset by an administrator.\nTemporary password: ${password}\n\nYou will be asked to change it on next login.`,
      `Bonjour ${u.name || ''},\n\nVotre mot de passe a été réinitialisé par un administrateur.\nMot de passe temporaire : ${password}\n\nVous devrez le changer lors de votre prochaine connexion.`),
  });
  audit(req.user, 'password_reset', `Reset password for ${u.email}`);
  res.json({ ok: true, temp_password: password });
});

// Change a user's role — admins can move anyone to any role
router.post('/:id/role', requireRole('superadmin', 'admin'), async (req, res) => {
  const u = await loadTarget(req, res); if (!u) return;
  const { role } = req.body || {};
  if (!['admin', 'assessor', 'candidate', 'guest'].includes(role)) {
    return res.status(400).json({ error: 'Invalid role' });
  }
  if (u.id === req.user.id) return res.status(400).json({ error: 'You cannot change your own role' });

  // Assign a candidate number when someone becomes a candidate and lacks one
  let candidateNo = u.candidate_no;
  if (role === 'candidate' && !candidateNo) {
    candidateNo = await nextCandidateNo(u.company_id);
  }
  // Becoming a candidate requires profile completion before exams
  const profileComplete = role === 'candidate'
    ? (u.gender && u.age && u.id_number ? 1 : 0)
    : 1;
  await pool.query(
    'UPDATE users SET role = ?, candidate_no = ?, profile_completed = ? WHERE id = ?',
    [role, candidateNo, profileComplete, u.id]
  );
  audit(req.user, 'role_changed', `Changed ${u.email} from ${u.role} to ${role}`);
  res.json({ ok: true });
});

// Change a user's login email. Admin/superadmin: any account in the company.
// Assessor: candidate and guest accounts only.
router.post('/:id/email', async (req, res) => {
  const u = await loadTarget(req, res); if (!u) return;
  if (req.user.role === 'assessor' && !['candidate', 'guest'].includes(u.role)) {
    return res.status(403).json({ error: 'Assessors can only change candidate and guest emails' });
  }
  const email = String(req.body?.email || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ error: 'Enter a valid email address' });
  }
  if (email === u.email) return res.json({ ok: true });
  try {
    await pool.query('UPDATE users SET email = ? WHERE id = ?', [email, u.id]);
  } catch (e) {
    if (e.code === 'ER_DUP_ENTRY') return res.status(409).json({ error: 'Email already exists' });
    throw e;
  }
  await sendMail({
    companyId: u.company_id, to: email,
    subject: L('Signhire — your login email was updated', 'Signhire : votre adresse e-mail de connexion a été modifiée'),
    body: L(`Hello ${u.name || ''},\n\nYour account email was changed from ${u.email} to ${email} by an administrator.\nFrom now on, sign in with ${email}. Your password is unchanged.`,
      `Bonjour ${u.name || ''},\n\nL'adresse e-mail de votre compte a été modifiée de ${u.email} à ${email} par un administrateur.\nDésormais, connectez-vous avec ${email}. Votre mot de passe reste inchangé.`),
  });
  audit(req.user, 'email_changed', `Changed email for ${u.email} to ${email}`);
  res.json({ ok: true });
});

// Adjust how long a guest account stays active (from now). Admins always;
// assessors only with the manage_guests permission.
router.post('/:id/guest-expiry', async (req, res) => {
  const u = await loadTarget(req, res); if (!u) return;
  if (u.role !== 'guest') return res.status(400).json({ error: 'Only guest accounts have an expiry' });
  if (!['superadmin', 'admin', 'assessor'].includes(req.user.role)) {
    return res.status(403).json({ error: 'Forbidden' });
  }
  if (req.user.role === 'assessor') {
    const [[me]] = await pool.query('SELECT permissions FROM users WHERE id = ?', [req.user.id]);
    if (normalizePerms(me?.permissions).manage_guests === false) {
      return res.status(403).json({ error: 'You do not have permission to manage guest accounts' });
    }
  }
  const days = Number(req.body?.days);
  if (!Number.isFinite(days) || days < 0.5 || days > 365) {
    return res.status(400).json({ error: 'days must be between 0.5 and 365' });
  }
  await pool.query(
    'UPDATE users SET guest_expires_at = DATE_ADD(NOW(), INTERVAL ? HOUR) WHERE id = ?',
    [Math.round(days * 24), u.id]
  );
  audit(req.user, 'user_updated', `Set guest access for ${u.email} to ${days} day(s) from now`);
  res.json({ ok: true });
});

router.post('/:id/name', requireRole('superadmin', 'admin'), async (req, res) => {
  const u = await loadTarget(req, res); if (!u) return;
  const name = String(req.body?.name || '').trim().slice(0, 190);
  await pool.query('UPDATE users SET name = ? WHERE id = ?', [name, u.id]);
  audit(req.user, 'user_updated', `Renamed ${u.email} to "${name}"`);
  res.json({ ok: true });
});

// Update an assessor's or guest's fine-grained permissions
router.put('/:id/permissions', requireRole('superadmin', 'admin'), async (req, res) => {
  const u = await loadTarget(req, res); if (!u) return;
  const keys = u.role === 'assessor' ? ASSESSOR_PERMS : u.role === 'guest' ? GUEST_PERMS : null;
  if (!keys) return res.status(400).json({ error: 'Permissions apply only to assessors and guests' });
  const incoming = req.body?.permissions || {};
  const perms = {};
  for (const k of keys) perms[k] = ASSESSOR_OFF_BY_DEFAULT.has(k) ? incoming[k] === true : incoming[k] !== false;
  await pool.query('UPDATE users SET permissions = ? WHERE id = ?', [JSON.stringify(perms), u.id]);
  audit(req.user, 'permissions_updated', `Updated access for ${u.email}`);
  res.json({ ok: true, permissions: perms });
});

router.post('/:id/reset-2fa', requireRole('superadmin', 'admin'), async (req, res) => {
  const u = await loadTarget(req, res); if (!u) return;
  await pool.query('UPDATE users SET twofa_enabled = 0, totp_secret = NULL WHERE id = ?', [u.id]);
  audit(req.user, '2fa_reset', `Reset 2FA for ${u.email}`);
  res.json({ ok: true });
});

// Restrict / open assessor exam access (admin)
router.post('/:id/restrict-exams', requireRole('superadmin', 'admin'), async (req, res) => {
  const u = await loadTarget(req, res); if (!u) return;
  const { restrict, exam_ids } = req.body || {};
  await pool.query('UPDATE users SET restrict_exams = ? WHERE id = ?', [restrict ? 1 : 0, u.id]);
  if (restrict && Array.isArray(exam_ids)) {
    await pool.query('DELETE FROM assessor_exams WHERE assessor_id = ?', [u.id]);
    for (const eid of exam_ids) {
      await pool.query('INSERT IGNORE INTO assessor_exams (assessor_id, exam_id) VALUES (?, ?)', [u.id, eid]);
    }
  }
  res.json({ ok: true });
});

// Soft delete: the account disappears from listings and can no longer log
// in, but stays in the database with a record of who deleted it and when.
// Assessors may delete candidate/guest accounts only; their deletions are
// visible to admins + superadmins. Admin deletions are visible to
// superadmins only. A superadmin can restore any deleted account.
router.delete('/:id', requireRole('superadmin', 'admin', 'assessor'), async (req, res) => {
  const u = await loadTarget(req, res); if (!u) return;
  if (u.id === req.user.id) return res.status(400).json({ error: 'Cannot delete yourself' });
  if (req.user.role === 'assessor' && !['candidate', 'guest'].includes(u.role)) {
    return res.status(403).json({ error: 'Assessors can only delete candidate and guest accounts' });
  }
  if (await blocksLastSuperadmin(u)) return res.status(400).json({ error: 'Cannot delete the last active superadmin' });
  // Superadmin deletions are permanent (cascades attempts, assignments, …);
  // company-level deletions are soft so a superadmin can review/restore them.
  if (req.user.role === 'superadmin') {
    await pool.query('DELETE FROM users WHERE id = ?', [u.id]);
    audit(req.user, 'user_deleted', `Permanently deleted account ${u.email}`);
    return res.json({ ok: true });
  }
  await pool.query(
    'UPDATE users SET deleted_at = NOW(), deleted_by = ?, deleted_by_name = ?, deleted_by_role = ?, is_active = 0 WHERE id = ?',
    [req.user.id, req.user.name || null, req.user.role, u.id]
  );
  audit(req.user, 'user_deleted', `Deleted account ${u.email}`);
  if (u.role !== 'candidate' && u.company_id) notifyStaff(u.company_id, 'user_changed', { subject: L(`Account removed: ${u.name || u.email}`, `Compte supprimé : ${u.name || u.email}`), body: L(`${req.user.name || req.user.email} deleted the ${u.role} account of ${u.email}.`, `${req.user.name || req.user.email} a supprimé le compte ${roleFr(u.role)} de ${u.email}.`), link: '/settings?tab=users' }, { adminsOnly: true, exceptUserId: req.user.id }).catch(() => {});
  res.json({ ok: true });
});

export default router;
