import jwt from 'jsonwebtoken';
import { pool } from './db.js';

// No fallback: a missing JWT_SECRET would make every token forgeable.
const SECRET = process.env.JWT_SECRET;
if (!SECRET) {
  throw new Error('JWT_SECRET is not set — refusing to start. Add it to the environment (.env).');
}

// Per-user assessor permissions. Defaults are all-true so existing assessors
// keep full capability until an admin restricts them.
export const ASSESSOR_PERMS = [
  'create_exams', 'edit_exams', 'delete_exams', 'manage_guests',
  'view_marks', 'comment_marks', 'view_answers',
  'view_surveys', 'manage_surveys',
  'view_interviews', 'manage_interviews', 'second_chance_interviews', 'second_chance_exams', 'manage_careers', 'manage_documents', 'manage_people', 'manage_payroll',
];
// Surveys and interviews are granted capabilities: an assessor gets them only
// when the admin switches them on.
export const ASSESSOR_OFF_BY_DEFAULT = new Set(['view_surveys', 'manage_surveys', 'view_interviews', 'manage_interviews', 'second_chance_interviews', 'second_chance_exams', 'manage_careers', 'manage_documents', 'manage_people', 'manage_payroll']);
export const ASSESSOR_DEFAULTS = Object.fromEntries(ASSESSOR_PERMS.map((k) => [k, !ASSESSOR_OFF_BY_DEFAULT.has(k)]));

// Guest permissions: what an external reviewer may see/do. "comment" lets a
// guest leave internal notes that candidates never see.
export const GUEST_PERMS = ['view_marks', 'view_answers', 'comment'];
export const GUEST_DEFAULTS = { view_marks: true, view_answers: false, comment: false };

export function normalizePerms(raw) {
  let p = raw;
  if (typeof raw === 'string') { try { p = JSON.parse(raw); } catch { p = {}; } }
  return { ...ASSESSOR_DEFAULTS, ...(p || {}) };
}

// Guest permissions, falling back to the legacy guest_view_answers column
// when no explicit permissions JSON has been set yet.
export function normalizeGuestPerms(raw, legacy = {}) {
  let p = raw;
  if (typeof raw === 'string') { try { p = JSON.parse(raw); } catch { p = null; } }
  if (!p) p = { view_answers: !!legacy.guest_view_answers, view_report: !!legacy.guest_view_report };
  return { ...GUEST_DEFAULTS, ...p };
}

// Permission set for any role (assessors and guests carry fine-grained perms)
export function permsFor(user) {
  if (user.role === 'assessor') return normalizePerms(user.permissions);
  if (user.role === 'guest') return normalizeGuestPerms(user.permissions, user);
  return {};
}

// Gate an action behind a permission. Admin/superadmin always pass; assessors
// are checked against their stored permissions; everyone else is forbidden.
export function requirePerm(key) {
  return async (req, res, next) => {
    if (req.user.role === 'admin' || req.user.role === 'superadmin') return next();
    if (req.user.role !== 'assessor') return res.status(403).json({ error: 'Forbidden' });
    const [[u]] = await pool.query('SELECT permissions FROM users WHERE id = ?', [req.user.id]);
    if (normalizePerms(u?.permissions)[key] === false) {
      return res.status(403).json({ error: 'You do not have permission for this action' });
    }
    next();
  };
}

export function signToken(user, extra = {}) {
  const expiresIn = extra.pre2fa ? '10m' : extra.impersonated_by ? '1h' : '12h';
  return jwt.sign(
    {
      id: user.id, role: user.role, name: user.name,
      company_id: user.company_id,
      // Carry the user's current session id so re-issued tokens (password
      // change, profile save) stay valid under the one-device rule.
      ...(user.session_jti ? { jti: user.session_jti } : {}),
      ...extra,
    },
    SECRET,
    { expiresIn }
  );
}

export function verifyToken(token) {
  return jwt.verify(token, SECRET);
}

export async function requireAuth(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'Missing token' });
  try {
    req.user = jwt.verify(token, SECRET);
  } catch {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
  if (req.user.pre2fa) return res.status(401).json({ error: 'Two-factor verification required' });
  // Re-validate the account on every request so disabling or deleting a user
  // kills their existing tokens immediately (JWTs alone can't be revoked).
  const [[account]] = await pool.query(
    'SELECT is_active, deleted_at, session_jti FROM users WHERE id = ?', [req.user.id]
  );
  if (!account || account.deleted_at || !account.is_active) {
    return res.status(401).json({ error: 'This account is no longer active' });
  }
  // Candidates hold one session at a time: each login stamps a fresh session
  // id, so a login on another computer signs the previous one out.
  if (req.user.role === 'candidate' && account.session_jti && req.user.jti !== account.session_jti) {
    return res.status(401).json({ error: 'You signed in on another device — this session was signed out' });
  }
  // A user who must change their password may only hit /api/auth/* routes
  if (req.user.must_change_password && !req.path.startsWith('/auth') && !req.baseUrl.includes('/auth')) {
    return res.status(403).json({ error: 'Password change required', must_change_password: true });
  }
  next();
}

export function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user || !roles.includes(req.user.role)) {
      return res.status(403).json({ error: 'Forbidden' });
    }
    next();
  };
}

// Company scoping helper: superadmin passes ?company_id, others use their own.
export function companyOf(req) {
  if (req.user.role === 'superadmin') {
    return Number(req.query.company_id || req.body?.company_id) || null;
  }
  return req.user.company_id;
}
