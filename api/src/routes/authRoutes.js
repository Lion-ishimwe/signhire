import { Router } from 'express';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import QRCode from 'qrcode';
import { pool } from '../db.js';
import { audit } from '../audit.js';
import { signToken, verifyToken, requireAuth, permsFor } from '../auth.js';
import { generateSecret, verifyTotp, otpauthUri } from '../totp.js';
import { sendMail, APP_URL, L } from '../mailer.js';

const router = Router();

// Brute-force protection on credential endpoints. Keyed by IP + account so
// an exam hall (a whole room behind one router IP) never locks itself out:
// each account gets its own 20-failures-per-10-minutes budget. Successful
// logins don't count against the limit.
const authLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  limit: 20,
  skipSuccessfulRequests: true,
  keyGenerator: (req) =>
    `${ipKeyGenerator(req.ip)}|${String(req.body?.email || '').trim().toLowerCase()}`,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many attempts — try again in a few minutes' },
});

// Broad per-IP ceiling behind the per-account limiter: stops an attacker
// rotating emails from one IP, while staying far above what a full exam
// hall of real candidates can produce in failures.
const floodLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  limit: 600,
  skipSuccessfulRequests: true,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many attempts from this network — try again in a few minutes' },
});

function publicUser(u) {
  return {
    id: u.id, name: u.name, email: u.email, role: u.role, company_id: u.company_id,
    must_change_password: !!u.must_change_password, profile_completed: !!u.profile_completed,
    twofa_enabled: !!u.twofa_enabled, language: u.language, photo: u.photo,
    gender: u.gender, age: u.age, id_number: u.id_number, phone: u.phone,
    candidate_no: u.candidate_no,
    permissions: permsFor(u),
  };
}

async function loadUser(id) {
  const [[u]] = await pool.query('SELECT * FROM users WHERE id = ? AND deleted_at IS NULL', [id]);
  return u;
}

router.post('/login', floodLimiter, authLimiter, async (req, res) => {
  const { email, password } = req.body || {};
  if (!email || !password) return res.status(400).json({ error: 'Email and password required' });
  const [[user]] = await pool.query('SELECT * FROM users WHERE email = ? AND deleted_at IS NULL', [email]);
  if (!user || !(await bcrypt.compare(password, user.password_hash))) {
    return res.status(401).json({ error: 'Invalid credentials' });
  }
  if (!user.is_active) return res.status(403).json({ error: 'This account is disabled contact your administrator' });
  if (user.role === 'guest' && user.guest_expires_at && new Date(user.guest_expires_at) < new Date()) {
    return res.status(403).json({ error: 'This guest account has expired' });
  }
  if (user.company_id) {
    const [[c]] = await pool.query('SELECT is_active, suspend_reason FROM companies WHERE id = ?', [user.company_id]);
    if (c && !c.is_active) {
      return res.status(403).json({ error: c.suspend_reason ? `This organization is suspended: ${c.suspend_reason}` : 'This organization is suspended — contact support' });
    }
  }
  if (user.twofa_enabled) {
    return res.json({ twofa_required: true, pre_token: signToken(user, { pre2fa: true }) });
  }
  // One session at a time for candidates: this login becomes the only valid
  // one — any earlier session on another computer is signed out.
  if (user.role === 'candidate') {
    user.session_jti = crypto.randomBytes(12).toString('hex');
    await pool.query('UPDATE users SET session_jti = ? WHERE id = ?', [user.session_jti, user.id]);
  }
  audit(user, 'login', `Signed in (${user.role})`);
  res.json({
    token: signToken(user, { must_change_password: !!user.must_change_password }),
    user: publicUser(user),
  });
});

router.post('/2fa', floodLimiter, authLimiter, async (req, res) => {
  const { pre_token, code } = req.body || {};
  let payload;
  try { payload = verifyToken(pre_token); } catch { return res.status(401).json({ error: 'Session expired log in again' }); }
  if (!payload.pre2fa) return res.status(400).json({ error: 'Invalid token' });
  const user = await loadUser(payload.id);
  if (!user || !verifyTotp(user.totp_secret, code)) {
    return res.status(401).json({ error: 'Invalid authentication code' });
  }
  if (user.role === 'candidate') {
    user.session_jti = crypto.randomBytes(12).toString('hex');
    await pool.query('UPDATE users SET session_jti = ? WHERE id = ?', [user.session_jti, user.id]);
  }
  res.json({
    token: signToken(user, { must_change_password: !!user.must_change_password }),
    user: publicUser(user),
  });
});

router.get('/me', requireAuth, async (req, res) => {
  const user = await loadUser(req.user.id);
  if (!user) return res.status(404).json({ error: 'User not found' });
  res.json(publicUser(user));
});

// Change password (also clears the forced-change flag). Issues a fresh token.
router.post('/change-password', requireAuth, async (req, res) => {
  const { current_password, new_password } = req.body || {};
  if (!new_password || new_password.length < 8) {
    return res.status(400).json({ error: 'New password must be at least 8 characters' });
  }
  const user = await loadUser(req.user.id);
  if (!(await bcrypt.compare(current_password || '', user.password_hash))) {
    return res.status(401).json({ error: 'Current password is incorrect' });
  }
  await pool.query(
    'UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?',
    [await bcrypt.hash(new_password, 10), user.id]
  );
  const fresh = await loadUser(user.id);
  res.json({ ok: true, token: signToken(fresh), user: publicUser(fresh) });
});

// Candidate profile completion / account settings
router.put('/profile', requireAuth, async (req, res) => {
  const { name, gender, age, id_number, phone, photo } = req.body || {};
  const language = ['en', 'fr'].includes(req.body?.language) ? req.body.language : undefined; // anything else leaves the language as it is
  const user = await loadUser(req.user.id);
  const complete =
    (name ?? user.name) && (gender ?? user.gender) && (age ?? user.age) && (id_number ?? user.id_number);
  await pool.query(
    `UPDATE users SET
       name = COALESCE(?, name), gender = COALESCE(?, gender), age = COALESCE(?, age),
       id_number = COALESCE(?, id_number), phone = COALESCE(?, phone),
       photo = COALESCE(?, photo), language = COALESCE(?, language),
       profile_completed = ?
     WHERE id = ?`,
    [name ?? null, gender ?? null, age ?? null, id_number ?? null, phone ?? null,
     photo ?? null, language ?? null, complete ? 1 : user.profile_completed, req.user.id]
  );
  const fresh = await loadUser(req.user.id);
  res.json({ ok: true, user: publicUser(fresh), token: signToken(fresh) });
});

// --- Two-factor authentication ---
router.post('/2fa/setup', requireAuth, async (req, res) => {
  const secret = generateSecret();
  await pool.query('UPDATE users SET totp_secret = ? WHERE id = ? AND twofa_enabled = 0', [secret, req.user.id]);
  const [[u]] = await pool.query('SELECT email, totp_secret, twofa_enabled FROM users WHERE id = ?', [req.user.id]);
  if (u.twofa_enabled) return res.status(409).json({ error: '2FA is already enabled' });
  const uri = otpauthUri(u.totp_secret, u.email);
  const qr = await QRCode.toDataURL(uri, { margin: 1, width: 220 });
  res.json({ secret: u.totp_secret, otpauth: uri, qr });
});

router.post('/2fa/enable', requireAuth, async (req, res) => {
  const { code } = req.body || {};
  const user = await loadUser(req.user.id);
  if (!user.totp_secret || !verifyTotp(user.totp_secret, code)) {
    return res.status(400).json({ error: 'Invalid code scan the QR and try again' });
  }
  await pool.query('UPDATE users SET twofa_enabled = 1 WHERE id = ?', [req.user.id]);
  res.json({ ok: true });
});

router.post('/2fa/disable', requireAuth, async (req, res) => {
  const { code } = req.body || {};
  const user = await loadUser(req.user.id);
  if (!user.twofa_enabled) return res.json({ ok: true });
  if (!verifyTotp(user.totp_secret, code)) return res.status(400).json({ error: 'Invalid authentication code' });
  await pool.query('UPDATE users SET twofa_enabled = 0, totp_secret = NULL WHERE id = ?', [req.user.id]);
  res.json({ ok: true });
});

// --- Forgot / reset password (public) ---
router.post('/forgot-password', floodLimiter, authLimiter, async (req, res) => {
  const { email } = req.body || {};
  const [[user]] = await pool.query(
    'SELECT * FROM users WHERE email = ? AND is_active = 1 AND deleted_at IS NULL', [email || '']
  );
  if (user) {
    const token = crypto.randomBytes(24).toString('hex');
    await pool.query(
      'INSERT INTO password_resets (user_id, token, expires_at) VALUES (?, ?, DATE_ADD(NOW(), INTERVAL 1 HOUR))',
      [user.id, token]
    );
    await sendMail({
      companyId: user.company_id,
      to: user.email,
      subject: L('Signhire, reset your password', 'Signhire, réinitialisez votre mot de passe'),
      body: L(`Hello ${user.name || ''},\n\nA password reset was requested for your account.\nOpen this link to set a new password (valid 1 hour):\n\n${APP_URL}/reset/${token}\n\nIf you did not request this, ignore this email.`,
        `Bonjour ${user.name || ''},\n\nUne réinitialisation du mot de passe a été demandée pour votre compte.\nOuvrez ce lien pour définir un nouveau mot de passe (valable 1 heure) :\n\n${APP_URL}/reset/${token}\n\nSi vous n'êtes pas à l'origine de cette demande, ignorez cet e-mail.`),
    });
  }
  // Same response either way do not leak which emails exist
  res.json({ ok: true, message: 'If that email exists, a reset link has been sent.' });
});

router.post('/reset-password', floodLimiter, authLimiter, async (req, res) => {
  const { token, new_password } = req.body || {};
  if (!new_password || new_password.length < 8) {
    return res.status(400).json({ error: 'Password must be at least 8 characters' });
  }
  const [[row]] = await pool.query(
    'SELECT * FROM password_resets WHERE token = ? AND used = 0 AND expires_at > NOW()', [token || '']
  );
  if (!row) return res.status(400).json({ error: 'This reset link is invalid or has expired' });
  await pool.query('UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?',
    [await bcrypt.hash(new_password, 10), row.user_id]);
  await pool.query('UPDATE password_resets SET used = 1 WHERE id = ?', [row.id]);
  res.json({ ok: true });
});

export default router;
