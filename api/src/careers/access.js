// Who may use the Careers add-on: the company must have it switched on
// (superadmin), admins always may, assessors need the granted manage_careers
// permission (read fresh: a grant made after login is not in the token).
import { pool } from '../db.js';
import { permsFor } from '../auth.js';

export async function moduleEnabled(companyId) {
  const [[c]] = await pool.query('SELECT careers_enabled FROM companies WHERE id = ?', [companyId]);
  return !!c?.careers_enabled;
}

// 'agency': the organisation recruits for clients; 'own': it hires for itself (one silent client: itself)
export const HIRING_MODES = ['agency', 'own'];
export async function hiringMode(companyId) {
  if (!companyId) return 'agency';
  const [[c]] = await pool.query('SELECT hiring_mode FROM companies WHERE id = ?', [companyId]);
  return c?.hiring_mode === 'own' ? 'own' : 'agency';
}

export async function rights(user) {
  if (user.role === 'admin') return true;
  if (user.role !== 'assessor') return false;
  const [[u]] = await pool.query('SELECT permissions FROM users WHERE id = ?', [user.id]);
  return permsFor({ ...user, permissions: u?.permissions }).manage_careers === true;
}

export const staff = async (req, res, next) => {
  if (!req.user.company_id) return res.status(403).json({ error: 'Forbidden' });
  if (!(await moduleEnabled(req.user.company_id))) return res.status(403).json({ error: 'The Careers add-on is not enabled for your organisation' });
  if (!(await rights(req.user))) return res.status(403).json({ error: 'You do not have access to Careers' });
  next();
};

export const adminOnly = (req, res, next) => (req.user.role === 'admin' ? next() : res.status(403).json({ error: 'Admins only' }));

export const str = (v, n) => String(v ?? '').trim().slice(0, n);
export const img = (v) => (typeof v === 'string' && v.startsWith('data:image/') && v.length <= 2_800_000 ? v : null);

// Every position belongs to a client. Companies hiring for themselves get a
// default client named after the organisation, created on first use; positions
// without a client (created before clients existed) are attached to it.
export async function ensureDefaultClient(companyId) {
  const [[c]] = await pool.query('SELECT id FROM clients WHERE company_id = ? AND is_default = 1 AND deleted_at IS NULL', [companyId]);
  let id = c?.id;
  if (!id) {
    const [[co]] = await pool.query('SELECT name FROM companies WHERE id = ?', [companyId]);
    const [r] = await pool.query(
      "INSERT INTO clients (company_id, name, description, stage, is_default) VALUES (?, ?, ?, 'active', 1)",
      [companyId, co?.name || 'Our organisation', 'Positions of your own organisation.']
    );
    id = r.insertId;
  }
  await pool.query('UPDATE jobs SET client_id = ? WHERE company_id = ? AND client_id IS NULL', [id, companyId]);
  return id;
}
