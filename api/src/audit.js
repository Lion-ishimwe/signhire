import { pool } from './db.js';

// Fire-and-forget audit trail. Never lets a logging failure break the
// action being logged.
export function audit(user, action, detail = '') {
  pool.query(
    'INSERT INTO audit_logs (company_id, user_id, user_name, action, detail) VALUES (?, ?, ?, ?, ?)',
    [user?.company_id ?? null, user?.id ?? null, user?.name || user?.email || null,
     String(action).slice(0, 60), String(detail).slice(0, 400)]
  ).catch((e) => console.error('audit log failed:', e.message));
}
