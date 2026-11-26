// Creates the first platform superadmin on an empty Signhire database.
// Nothing else is inserted: no demo company, users or exams (that is seed.js,
// for local development and the test suites only).
//
//   SUPERADMIN_EMAIL=you@company.com SUPERADMIN_PASSWORD='a strong password' npm run create-superadmin
//
// SUPERADMIN_NAME is optional. The account must change its password at first sign-in.
import bcrypt from 'bcryptjs';
import { pool, initSchema } from './db.js';

async function main() {
  const email = String(process.env.SUPERADMIN_EMAIL || '').trim().toLowerCase();
  const password = String(process.env.SUPERADMIN_PASSWORD || '');
  const name = String(process.env.SUPERADMIN_NAME || 'Platform Owner').trim();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error('Set SUPERADMIN_EMAIL to a valid email address');
  if (password.length < 10) throw new Error('Set SUPERADMIN_PASSWORD to at least 10 characters');

  await initSchema();
  const [[existing]] = await pool.query("SELECT COUNT(*) AS n FROM users WHERE role = 'superadmin'");
  if (existing.n > 0) throw new Error('A superadmin already exists: add further ones from the Superadmin screen');
  const [[taken]] = await pool.query('SELECT id FROM users WHERE email = ?', [email]);
  if (taken) throw new Error('That email is already in use');

  await pool.query(
    "INSERT INTO users (company_id, name, email, password_hash, role, must_change_password) VALUES (NULL, ?, ?, ?, 'superadmin', 1)",
    [name, email, bcrypt.hashSync(password, 10)]
  );
  console.log('Superadmin created: ' + email + ' (password change required at first sign-in)');
}

main()
  .then(() => process.exit(0))
  .catch((e) => { console.error(e.message); process.exit(1); });
